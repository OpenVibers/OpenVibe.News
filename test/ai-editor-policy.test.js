'use strict';
/**
 * News' AI editor and a policy refusal (12-13). One brief was refused by OpenVibe.AI's floor 540 times since 12-09, a tick
 * at a time: the failed run reached News as ai.no_result, the sweep took it for "AI is down" and stopped, and as the oldest
 * brief it stopped every sweep, so no other brief was reviewed. A failed run now says why; a policy refusal is recorded as
 * the editor's rejection (a person reviews it) and is not asked again, and the sweep goes on to the next brief.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const run = (output, { key = 'news.summarize_story', synthetic = false, id = 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E1' } = {}) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key, version: 1 }, synthetic, provenance: { model: 'test-model' }, output } });

(async () => {
    const t = await boot({ ai: true });
    try {
        launchReports(t.sources);
        await t.pull();
        const clusterId = (await t.db().prepare("SELECT cluster_id, count(*) AS n FROM news_source_items WHERE status = 'active' GROUP BY cluster_id ORDER BY n DESC").get()).cluster_id;
        t.ai.setNext(run({ headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [1] }], timeline: [], citations: [0], gaps: [] }));
        assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'a brief to review');
        const reviews = () => t.db().prepare('SELECT reviewer_kind, decision, note FROM news_brief_reviews WHERE cluster_id = ? ORDER BY id').all(clusterId);

        await check('a policy refusal is the editor\'s rejection, recorded once, and the brief is not asked again', async () => {
            t.ai.setNext({ status: 201, run: { id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7F1', status: 'failed', error: { code: 'policy.floor_refused', detail: 'this request breaks the hard floor (non-consensual sexual content)' } } });
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 1, 'decided');
            const rows = await reviews();
            assert.deepStrictEqual(rows.map((r) => [r.reviewer_kind, r.decision]), [['ai_editor', 'rejected']]);
            assert.match(rows[0].note, /would not review this brief \(policy\.floor_refused: The news\.review_brief run failed: this request breaks the hard floor/);
            assert.match(rows[0].note, /A person reviews it\.$/);
            const before = t.ai.requests.length;
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'not asked again');
            assert.strictEqual(t.ai.requests.length, before);
        });
    } finally { await done(t); }
})();
