'use strict';
/**
 * The "not on the list" gate in a real headless Chrome (openvibe-shared 4.123.0's [data-ov-share-gate]): the story
 * page carries markup only, ov-share.js draws the gate when it loads, signed out it offers Sign in, and a signed-in
 * person who is not on the list is offered Ask for access — with no console error and no CSP refusal.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error. The
 * page is served by this repo's own app on a temporary database, so the CSP headers the browser sees are News'.
 */
const assert = require('assert');
const h = require('openvibe-shared/browser-harness');
const c = require('./helpers/chrome');
c.needChrome('share-gate-chrome');
const { boot, check, done, launchReports } = require('./helpers/boot');

const REFUSED = /Content Security Policy|Refused to (?:load|execute|apply)|Uncaught SyntaxError/i;

(async () => {
    const t = await boot();
    const sam = t.network.addUser('sam');

    let browser;
    let url;
    const pages = [];
    // Every console error, page error and browser log entry (a CSP refusal is one) of every page this test opened.
    const errors = () => pages.flatMap((p) => p.state.errors.map((e) => e.text));
    const settled = async (p) => {
        await c.until(p, "document.querySelector('#share-gate .ov-share-gate')", { timeout: 8000, why: 'the gate is drawn' });
        return await p.evaluate("document.querySelector('#share-gate').textContent.replace(/\\s+/g, ' ').trim()");
    };
    const open = async (token) => {
        const ctx = await browser.newContext();
        const p = await h.openPage(browser, ctx);
        pages.push(p);
        if (token) await c.setCookie(p, 'ov_token', token, t.base);
        await p.goto(url);
        return { p, ctx };
    };

    try {
        await check('a story shared with Specific people, with nobody on the list yet', async () => {
            const reports = launchReports(t.sources, { a: { fields: { body: 'Report A' } } });
            await t.pull();
            const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
            const made = await t.api('/stories', { json: { cluster: clusterId, headline: 'The LOOI bridge notes' } });
            assert.strictEqual(made.status, 201, made.text);
            const story = made.json().story;
            const rev = await t.api(`/stories/${story.id}/revisions`, { json: { paragraphs: [{ text: 'SECRET-LOOI text about a bridge and the words around it. [1]', sources: [1] }], expected_revision: 0 } });
            assert.strictEqual(rev.status, 201, rev.text);
            await t.ctx.sharing.shares.setAudience(
                { subject: { type: 'user', id: t.editor.subject } }, { service: 'news', kind: 'story', id: story.id }, 'people',
            );
            url = `${t.base}/stories/${story.slug}`;
        });

        await check('headless Chrome: the gate draws itself, signed out, with Sign in', async () => {
            browser = await c.start();
            const { p, ctx } = await open(null);
            assert.strictEqual(p.state.doc && p.state.doc.status, 404, 'the gate answers 404, never the story');
            const text = await settled(p);
            assert.ok(/Sign in/.test(text), `signed out the gate offers Sign in, got: ${text}`);
            const href = await p.evaluate("document.querySelector('#share-gate .ov-share-gate a').getAttribute('href')");
            assert.match(href, /^\/auth\/login\?next=/);
            await ctx.dispose();
        });

        await check('headless Chrome: signed in as somebody not on the list, Ask for access', async () => {
            const { p, ctx } = await open(t.network.userToken(sam));
            const text = await settled(p);
            assert.ok(/Ask for access/.test(text), `a stranger is offered Ask for access, got: ${text}`);
            assert.ok(/@sam/.test(text), 'the gate names the account it is signed in as');
            await ctx.dispose();
        });

        await check('headless Chrome: no console error and no CSP refusal on the gate page', async () => {
            const refused = errors().filter((e) => REFUSED.test(e));
            assert.deepStrictEqual(refused, [], `the gate page was refused: ${refused.join(' | ')}`);
        });
    } finally {
        if (browser) await browser.close().catch(() => {});
        await t.close();
        done();
    }
})();
