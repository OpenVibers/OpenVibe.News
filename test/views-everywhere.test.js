'use strict';
/**
 * Views on every story and brief (the owner, 12-25: "add the views feature to everything else … so we can see how
 * many engagement"). Each card and page of an item everyone may read names it as news:story:<id> or news:brief:<id>
 * (the same ref on every list), has <span data-ov-view-count> in its meta line for openvibe-shared's ov-views.js to
 * fill, and an opened page calls OpenVibeViews.open once. A draft, an editor's preview and a story its owner narrowed
 * carry neither, for anyone.
 */
const assert = require('assert');
const vm = require('vm');
const { boot, check, done, launchReports } = require('./helpers/boot');

const run = (output) => ({ status: 201, run: { id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7V1', status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });
/** Every element that names a view ref, with what it holds up to the next element of the same kind. */
const cards = (html, ref) => {
    const out = [];
    const re = new RegExp(`<(li|header)\\b[^>]*data-ov-view="${ref}"[^>]*>([\\s\\S]*?)</\\1>`, 'g');
    for (let m; (m = re.exec(html));) out.push(m[0]);
    return out;
};
const COUNT = /<p class="(?:meta|byline|eyebrow)">(?:(?!<\/p>)[\s\S])*<span class="news-views" data-ov-view-count><\/span>/;
const OPENS = (ref) => new RegExp(`data-ov-view-open="${ref}"[\\s\\S]*/shared/ov-views\\.js\\?v=[\\s\\S]*OpenVibeViews[\\s\\S]*\\.open\\(`);

/** The page's own inline open handler, as served. */
const openScript = (html) => {
    const found = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((src) => /data-ov-view-open/.test(src));
    assert.strictEqual(found.length, 1, 'one inline open handler on the page');
    return found[0];
};
/**
 * A browser just big enough for the handler: a document in a given ready state, one counted element, the history
 * listeners and a views client. show(src) runs a page's handler the way the browser (a fresh load) or boost.js (a
 * swapped <main>: inline scripts run after the document is ready) does.
 */
function browser({ readyState = 'loading', client = 'ok', path = '/' } = {}) {
    const calls = [], reloads = [], listeners = { doc: [], win: [] }, html = new Map();
    const add = (bag) => (type, fn, opts) => bag.push({ type, fn, once: Boolean(opts && opts.once) });
    const fire = (bag, type, ev) => {
        const hit = bag.filter((l) => l.type === type);
        for (const l of hit) if (l.once) bag.splice(bag.indexOf(l), 1);
        for (const l of hit) { if (ev && ev.stopped) break; l.fn(ev); }
    };
    let shown = null;
    const document = {
        readyState,
        querySelector: (sel) => (sel === '[data-ov-view-open]' ? shown : null),
        addEventListener: add(listeners.doc),
        documentElement: { setAttribute: (k, v) => html.set(k, v), hasAttribute: (k) => html.has(k) },
    };
    const location = { pathname: path, search: '', reload: () => reloads.push(location.pathname + location.search) };
    const views = { open: (ref) => { calls.push(JSON.parse(JSON.stringify(ref))); if (client === 'throws') throw new Error('views down'); } };
    const window = { location, addEventListener: add(listeners.win), OpenVibeViews: client === 'missing' ? undefined : views };
    return {
        calls, reloads, document, location,
        noBoost: () => html.has('data-no-boost'),
        show(src, ref) {
            shown = ref ? { getAttribute: (n) => (n === 'data-ov-view-open' ? ref : null) } : null;
            vm.runInNewContext(src, { window, document });
        },
        rerun(src) { vm.runInNewContext(src, { window, document }); },
        ready() { document.readyState = 'interactive'; fire(listeners.doc, 'DOMContentLoaded', {}); },
        back(to) {
            const [p, q = ''] = to.split('?');
            location.pathname = p; location.search = q ? `?${q}` : '';
            const ev = { stopped: false, stopImmediatePropagation() { this.stopped = true; } };
            fire(listeners.win, 'popstate', ev);
            return ev;
        },
    };
}

(async () => {
    const t = await boot({ ai: true });
    try {
        const reader = t.network.addUser('rita');
        const reports = launchReports(t.sources, { a: { fields: { body: 'Report A' } } });
        await t.pull();
        const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
        const make = async (headline) => {
            const r = await t.api('/stories', { json: { cluster: clusterId, headline } });
            assert.strictEqual(r.status, 201, r.text);
            const story = r.json().story;
            const rev = await t.api(`/stories/${story.id}/revisions`, { json: { paragraphs: [{ text: `${headline}: what happened at the bridge, as the reports put it. [1]`, sources: [1] }], expected_revision: 0 } });
            assert.strictEqual(rev.status, 201, rev.text);
            return story;
        };
        const publish = async (story) => {
            const pub = await t.api(`/stories/${story.id}/publish`, { json: {} });
            assert.strictEqual(pub.status, 200, pub.text);
            return pub.json().story;
        };

        const open = await publish(await make('The open bridge story'));
        const narrowed = await publish(await make('The narrowed bridge story'));
        const put = await t.get(`/api/v1/story/${narrowed.id}/share`, { as: t.editor, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] } });
        assert.strictEqual(put.status, 200, put.text);
        const draft = await make('The draft bridge story');

        await check('a public story: its card on the front page and its page, carry the ref and the views place', async () => {
            const ref = `news:story:${open.id}`;
            const home = await t.get('/');
            assert.strictEqual(home.status, 200);
            const homeCards = cards(home.text, ref);
            assert.strictEqual(homeCards.length, 1, 'one card for the story on the front page');
            assert.match(homeCards[0], COUNT, 'the card has the views place in its meta line');
            assert.match(homeCards[0], /data-ov-view-site="news"/);
            const page = await t.get(`/stories/${open.slug}`);
            assert.strictEqual(page.status, 200);
            const head = cards(page.text, ref);
            assert.strictEqual(head.length, 1, 'the story header carries the ref');
            assert.match(head[0], COUNT, 'the byline has the views place');
            assert.match(page.text, OPENS(ref), 'the opened page calls OpenVibeViews.open with its own ref');
            assert.strictEqual((page.text.match(/data-ov-view-open=/g) || []).length, 1, 'one open per page');
        });

        await check('a narrowed story: neither its reader nor its editor sees a ref, a views place or an open call', async () => {
            for (const as of [reader, t.editor]) {
                const page = await t.get(`/stories/${narrowed.slug}`, { as });
                assert.strictEqual(page.status, 200, page.text.slice(0, 200));
                assert.ok(page.text.includes('The narrowed bridge story'), 'the story itself is shown');
                assert.doesNotMatch(page.text, /data-ov-view|ov-views\.js|OpenVibeViews/, 'nothing counts or names it');
            }
            const home = await t.get('/');
            assert.ok(!home.text.includes(`news:story:${narrowed.id}`), 'not on the front page');
        });

        await check('a draft and its shared preview: no ref, no views place, no open call', async () => {
            const page = await t.get(`/stories/${draft.slug}`, { as: t.editor });
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('The draft bridge story'));
            assert.doesNotMatch(page.text, /data-ov-view|ov-views\.js|OpenVibeViews/);
        });

        await check('a brief: its cards on /briefs and the front page, and its page, carry news:brief and the views place', async () => {
            t.ai.setNext(run({ headline: 'The bridge, in brief', summary: 'The bridge opened.', key_points: [{ text: 'It carries two lanes.', citations: [1] }], timeline: [], citations: [0, 1], gaps: [] }));
            await t.ctx.briefs.sweep();
            const ref = `news:brief:${clusterId}`;
            for (const p of ['/briefs', '/']) {
                const r = await t.get(p);
                const got = cards(r.text, ref);
                assert.ok(got.length >= 1, `${p} lists the brief with its ref`);
                for (const c of got) assert.match(c, COUNT, `${p}: the brief card has the views place in its meta line`);
            }
            const page = await t.get(`/briefs/${clusterId}`);
            assert.strictEqual(page.status, 200);
            const head = cards(page.text, ref);
            assert.strictEqual(head.length, 1, 'the brief header carries the ref');
            assert.match(head[0], COUNT, 'the brief header has the views place');
            assert.match(page.text, OPENS(ref), 'the opened brief calls OpenVibeViews.open');
        });

        await check('the open handler: one open per shown page, after a fresh load and after a boosted swap, and leaving ends it', async () => {
            const ref = `news:brief:${clusterId}`;
            const want = { service: 'news', kind: 'brief', id: String(clusterId), site: 'news' };
            const neutral = openScript((await t.get(`/briefs/${clusterId}`)).text);
            const short = openScript((await t.get(`/briefs/${clusterId}?tone=brief`)).text);
            const story = openScript((await t.get(`/stories/${open.slug}`)).text);

            // A fresh load: nothing before the document is ready, one open however often readiness is announced.
            const fresh = browser({ path: `/briefs/${clusterId}` });
            fresh.show(neutral, ref);
            assert.strictEqual(fresh.calls.length, 0, 'waits for the document');
            fresh.ready(); fresh.ready();
            assert.deepStrictEqual(fresh.calls, [want], 'one open on a fresh load');
            assert.ok(fresh.noBoost(), 'its links leave by a real page load, so pagehide ends its clock');

            // Boost swapped the page in (a tone switch, or any boosted move): the document was ready long before.
            const swapped = browser({ readyState: 'complete', path: '/briefs' });
            swapped.location.pathname = `/briefs/${clusterId}`; swapped.location.search = '?tone=brief';
            swapped.show(short, ref);
            assert.deepStrictEqual(swapped.calls, [want], 'a page boost shows is opened at once, once');
            swapped.rerun(short);
            assert.strictEqual(swapped.calls.length, 1, 'the same shown page is not opened twice');
            assert.ok(swapped.noBoost(), 'and it is left by a real page load too');
            const part = swapped.back(`/briefs/${clusterId}?tone=brief`);
            assert.deepStrictEqual(swapped.reloads, [], 'a move within the page is not leaving it');
            assert.ok(!part.stopped);
            const away = swapped.back('/briefs');
            assert.deepStrictEqual(swapped.reloads, ['/briefs'], 'Back to the page boost came from loads it, ending this page');
            assert.ok(away.stopped, 'boost does not swap it in place of that load');

            // The story page runs the same handler for its own ref.
            const s = browser({ readyState: 'complete', path: `/stories/${open.slug}` });
            s.show(story, `news:story:${open.id}`);
            assert.deepStrictEqual(s.calls, [{ service: 'news', kind: 'story', id: String(open.id), site: 'news' }]);

            const none = browser({ readyState: 'complete' });
            none.show(neutral, null);
            assert.strictEqual(none.calls.length, 0, 'no counted element, no open');

            // No client: no open and links keep boost. A client that throws: nothing escapes, the page stays usable.
            for (const client of ['missing', 'throws']) {
                const b = browser({ readyState: 'complete', client });
                assert.doesNotThrow(() => b.show(neutral, ref), client);
                assert.strictEqual(b.calls.length, client === 'throws' ? 1 : 0, client);
                if (client === 'missing') assert.ok(!b.noBoost(), 'nothing opened, nothing to end');
            }
        });
    } finally {
        await t.close();
    }
    await done();
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
