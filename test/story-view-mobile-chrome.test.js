'use strict';
/**
 * A long story on a phone: the impression ref sits on the compact header, so it can reach the 50% visibility threshold
 * while the full article (many screens tall) cannot. In a real headless Chrome at 390×844 with touch.
 *
 * Skipped (exit 0) without Chrome, or with OV_SKIP_BROWSER=1; OV_REQUIRE_BROWSER=1 makes a missing Chrome an error.
 */
const assert = require('assert');
const h = require('openvibe-shared/browser-harness');
const c = require('./helpers/chrome');
c.needChrome('story-view-mobile-chrome');
const { boot, launchReports } = require('./helpers/boot');

(async () => {
    const t = await boot();
    let browser;
    try {
        const reports = launchReports(t.sources, { a: { fields: { body: 'Report A' } } });
        await t.pull();
        const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
        const made = await t.api('/stories', { json: { cluster: clusterId, headline: 'A long story on a phone' } });
        assert.strictEqual(made.status, 201, made.text);
        const story = made.json().story;
        const body = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}: the report continues with enough detail to make a story many phone screens long. [1]`).join('\n\n');
        const rev = await t.api(`/stories/${story.id}/revisions`, { json: { body, expected_revision: 0 } });
        assert.strictEqual(rev.status, 201, rev.text);
        const pub = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(pub.status, 200, pub.text);

        browser = await c.start();
        const ctx = await browser.newContext();
        const page = await h.openPage(browser, ctx, { width: 390, height: 844 });
        await page.goto(`${t.base}/stories/${pub.json().story.slug}`);
        assert.strictEqual(page.state.doc && page.state.doc.status, 200);
        await c.until(page, "document.querySelector('article.story')", { why: 'the story is on the page' });
        const seen = await page.evaluate(`(() => {
            const article = document.querySelector('article.story');
            const tracked = article && article.querySelector('[data-ov-view]');
            const ratio = (el) => {
                const r = el.getBoundingClientRect();
                const iw = Math.max(0, Math.min(r.right, window.innerWidth) - Math.max(r.left, 0));
                const ih = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
                return r.width > 0 && r.height > 0 ? (iw * ih) / (r.width * r.height) : 0;
            };
            return {
                trackedIsHeader: !!tracked && tracked.tagName === 'HEADER',
                articleHasRef: !!article && article.hasAttribute('data-ov-view'),
                headerRatio: tracked ? ratio(tracked) : 0,
                articleRatio: article ? ratio(article) : 1,
                articleHeight: article ? article.getBoundingClientRect().height : 0,
            };
        })()`);
        assert.strictEqual(seen.trackedIsHeader, true, 'the compact header carries the impression ref');
        assert.strictEqual(seen.articleHasRef, false, 'the whole article is not observed');
        assert.ok(seen.headerRatio >= 0.5, `on a 390×844 phone the header is at least half visible (${seen.headerRatio})`);
        assert.ok(seen.articleRatio < 0.5, `the whole long article cannot reach the 50% threshold (${seen.articleRatio})`);
        assert.ok(seen.articleHeight > 844, `the article is many screens tall (${seen.articleHeight}px)`);
        await ctx.dispose();
        c.say('story-view-mobile-chrome: a long phone story tracks its compact header, not the whole article');
    } finally {
        if (browser) await browser.close().catch(() => {});
        await t.close();
    }
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
