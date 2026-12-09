'use strict';
/**
 * A background AI run that outlasts the wait (12-09). OpenVibe.AI's background routes (the sweep's summaries, the AI
 * editor's reviews) may take up to 180 s on a slow tier; News waited 30 s and dropped the run as ai.no_result while AI
 * finished it, so briefs and reviews were lost. Now the client reads a run that is still going until it ends, for at
 * most NEWS_AI_FOLLOW_MS; an answer AI gives from an identical earlier run ('cached') counts; a reader asking on a
 * brief's page still waits for one answer only.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const OUTPUT = { headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [1] }], timeline: [], citations: [0], gaps: [] };
const run = (status, extra = {}) => ({ id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7F1', status, workflow: { key: 'news.summarize_story', version: 1 }, synthetic: false, provenance: { model: 'test-model' }, ...extra });
const SAME = { 'sec-fetch-site': 'same-origin' };

(async () => {
    const t = await boot({ ai: true, env: { NEWS_AI_POLL_MS: '250', NEWS_AI_FOLLOW_MS: '3000' } });
    try {
        launchReports(t.sources);
        await t.pull();
        const clusterId = (await t.db().prepare("SELECT cluster_id, count(*) AS n FROM news_source_items WHERE status = 'active' GROUP BY cluster_id ORDER BY n DESC").get()).cluster_id;
        const stale = () => t.db().prepare('UPDATE news_story_clusters SET updated_at = updated_at + 1 WHERE id = ?').run(clusterId);

        await check('a run still going when the wait ends is read again until it succeeds: the brief is made', async () => {
            t.ai.setNext({ status: 202, run: run('running') });
            t.ai.setReads((id, n) => (n < 3 ? run('running') : run('succeeded', { output: OUTPUT })));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.strictEqual(t.ai.reads(), 3, 'read until it ended, not past it');
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.headline, 'Europa Clipper is on its way');
        });

        await check("AI's cached answer counts as a result", async () => {
            await stale();
            t.ai.setReads(null);
            t.ai.setNext({ status: 201, run: run('cached', { output: { ...OUTPUT, headline: 'Europa Clipper, cached' } }) });
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.headline, 'Europa Clipper, cached');
        });

        await check('a run that never ends gives up at NEWS_AI_FOLLOW_MS and makes nothing', async () => {
            await stale();
            t.ai.setNext({ status: 202, run: run('queued') });
            t.ai.setReads(() => run('running'));
            const began = Date.now();
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            const took = Date.now() - began;
            assert.ok(took >= 2500 && took < 10000, `followed for about the limit (${took} ms)`);
            assert.ok(t.ai.reads() >= 5, 'read every poll');
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.headline, 'Europa Clipper, cached', 'the last brief stands');
        });

        await check("a reader's request waits for one answer only, never minutes", async () => {
            t.ai.setNext({ status: 202, run: run('running') });
            t.ai.setReads(() => run('succeeded', { output: OUTPUT }));
            const r = await t.get(`/briefs/${clusterId}/make`, { method: 'POST', form: { kind: 'summary', tone: 'explained' }, headers: SAME });
            assert.strictEqual(r.status, 303);
            assert.match(r.headers.get('location'), /failed=/, 'no result inside the wait: the reader is told, the page does not hang');
            assert.strictEqual(t.ai.reads(), 0, 'and the run is not followed');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
