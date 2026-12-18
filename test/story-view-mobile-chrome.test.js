'use strict';
/**
 * A long story on a phone: the impression ref sits on the compact header, so it can reach the
 * 50% visibility threshold while the full article (many screens tall) cannot. Skipped without Chrome.
 */
const assert = require('assert');
const fs = require('fs');
const { boot, launchReports } = require('./helpers/boot');

let playwright = null;
try { playwright = require('playwright'); } catch {
    try { playwright = require(process.env.PLAYWRIGHT_MODULE || '/home/workstation/openvibe/work/OpenVibe.Games/node_modules/playwright'); } catch { playwright = null; }
}
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome';
if (process.env.OV_SKIP_BROWSER === '1' || !playwright || !fs.existsSync(CHROME)) {
    console.log('story-view-mobile-chrome: skipped (no Chrome; set CHROME_BIN)');
    process.exit(0);
}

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

        browser = await playwright.chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const page = await ctx.newPage();
        const res = await page.goto(`${t.base}/stories/${pub.json().story.slug}`, { waitUntil: 'load', timeout: 15000 });
        assert.strictEqual(res.status(), 200);
        const seen = await page.evaluate(() => {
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
        });
        assert.strictEqual(seen.trackedIsHeader, true, 'the compact header carries the impression ref');
        assert.strictEqual(seen.articleHasRef, false, 'the whole article is not observed');
        assert.ok(seen.headerRatio >= 0.5, `on a 390×844 phone the header is at least half visible (${seen.headerRatio})`);
        assert.ok(seen.articleRatio < 0.5, `the whole long article cannot reach the 50% threshold (${seen.articleRatio})`);
        assert.ok(seen.articleHeight > 844, `the article is many screens tall (${seen.articleHeight}px)`);
        console.log('story-view-mobile-chrome: a long phone story tracks its compact header, not the whole article');
    } finally {
        if (browser) await browser.close();
        await t.close();
    }
})().catch((err) => {
    console.error(err && err.stack || err);
    process.exit(1);
});
