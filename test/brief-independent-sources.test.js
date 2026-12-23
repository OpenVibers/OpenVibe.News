'use strict';
/**
 * Plan 201: an AI brief needs independent outlets, counted the way a story's sources are (normalize.independentSources:
 * a shared Sources source, publisher domain or outlet is one account). Three releases from one entity under three outlet
 * names and three feeds unlock nothing: no summary is written, made, listed or queued for review, and the page says
 * why in plain words. The same reports on three publishers' domains do.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const run = (output, id) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });
const SUMMARY = { headline: 'ONE ENTITY BRIEF', summary: 'Europa Clipper launched toward Jupiter.', key_points: [{ text: 'It arrives in 2030.', citations: [1] }], timeline: [], citations: [0, 1], gaps: [] };

(async () => {
    const t = await boot({ ai: true });
    try {
        // One entity's newsroom, investor and blog sites, each a separate Sources source with its own outlet name.
        const reports = launchReports(t.sources, {
            a: { url: 'https://acme-space.example/press/europa-clipper-launch' },
            b: { url: 'https://newsroom.acme-space.example/2026/09/22/europa-clipper' },
            c: { url: 'https://blog.acme-space.example/europa-clipper-why' },
        });
        await t.pull();
        const itemOf = async (sid) => await t.db().prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
        const clusterId = (await itemOf(reports.a.id)).cluster_id;

        await check('the fixture: one story, three outlet names and feeds, one publisher domain', async () => {
            const rows = await Promise.all([reports.a, reports.b, reports.c].map((r) => itemOf(r.id)));
            assert.ok(rows.every((r) => r.cluster_id === clusterId && r.status === 'active'), 'the three reports are one story');
            assert.strictEqual(new Set(rows.map((r) => r.outlet)).size, 3);
            assert.strictEqual(new Set(rows.map((r) => r.source_key)).size, 3);
        });

        await check('releases from one entity are one independent outlet: nothing is written, made or shown', async () => {
            const got = await t.ctx.briefs.get(clusterId);
            assert.deepStrictEqual([got.outlets, got.enough], [1, false]);
            const before = t.ai.requests.length;
            assert.strictEqual(await t.ctx.briefs.sweep(), 0, 'the sweep does not ask AI about it');
            await assert.rejects(() => t.ctx.briefs.make(clusterId, { kind: 'summary', tone: 'neutral' }), (e) => e.code === 'brief.too_few_outlets' && e.status === 422);
            await assert.rejects(() => t.ctx.briefs.make(clusterId, { kind: 'perspectives', tone: 'neutral' }), (e) => e.code === 'brief.one_outlet');
            assert.strictEqual(t.ai.requests.length, before, 'AI was never asked');
            const page = await t.get(`/briefs/${clusterId}`);
            assert.strictEqual(page.status, 200);
            assert.match(page.text, /No AI summary: these 3 outlets share a publisher or a feed, so they count as one independent outlet, and we write one only once 2 independent outlets have\./);
            assert.ok(!page.text.includes('Write it with AI') && !page.text.includes('Compare the outlets with AI'));
        });

        await check('a brief written before the reports were known to be one entity is not listed, queued or in the sitemap', async () => {
            // The same story on three publishers: a summary is written.
            for (const [r, host] of [[reports.a, 'wire-a'], [reports.b, 'paper-b'], [reports.c, 'site-c']]) {
                await t.db().prepare('UPDATE news_source_items SET canonical_url = ? WHERE sources_item_id = ?').run(`https://${host}.example/europa-clipper`, r.id);
            }
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).outlets, 3);
            t.ai.setNext(run(SUMMARY, 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7I1'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.ok((await t.ctx.briefs.latest(12)).some((b) => b.cluster_id === clusterId && b.outlets === 3));
            assert.ok((await t.ctx.briefs.pendingReviews()).some((i) => i.id === clusterId));
            // Then the reports turn out to be one entity's (their canonical URLs now share its domain).
            for (const r of [reports.a, reports.b, reports.c]) {
                await t.db().prepare('UPDATE news_source_items SET canonical_url = ? WHERE sources_item_id = ?').run(`https://acme-space.example/${r.id}`, r.id);
            }
            assert.ok(!(await t.ctx.briefs.latest(12)).some((b) => b.cluster_id === clusterId), 'not among the latest briefs');
            assert.ok(!(await t.ctx.briefs.pendingReviews()).some((i) => i.id === clusterId), 'not waiting for review');
            assert.ok(!(await t.ctx.briefs.reviewed()).some((b) => b.cluster_id === clusterId));
            assert.ok(!(await t.get('/briefs')).text.includes(`/briefs/${clusterId}`), 'not on /briefs');
            const page = await t.get(`/briefs/${clusterId}`);
            assert.ok(!page.text.includes('ONE ENTITY BRIEF') && page.text.includes('count as one independent outlet'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
