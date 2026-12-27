'use strict';
// Exact-text automatic evidence, one repair, dated holds, and expiry without model availability.
const assert = require('assert');
const { boot, launchReports } = require('./helpers/boot');
const { evidence } = require('./helpers/automatic-check');
(async () => {
    const t = await boot({ ai: true });
    try {
        launchReports(t.sources); await t.pull();
        const clusterId = (await t.db().prepare("SELECT cluster_id, count(*) AS n FROM news_source_items WHERE status = 'active' GROUP BY cluster_id ORDER BY n DESC").get()).cluster_id;
        const draft = { headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [1] }], timeline: [], citations: [0], gaps: [] };
        t.ai.setNext({ status: 201, run: { id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E1', status: 'succeeded', workflow: { key: 'news.summarize_story', version: 1 }, synthetic: false, provenance: { model: 'writer-one' }, output: draft } });
        assert.strictEqual(await t.ctx.briefs.sweep(), 1);
        const calls = []; let mode = 'stub';
        t.ctx.ai.run = async (workflow, input) => {
            calls.push({ workflow, input });
            if (mode === 'down') throw Object.assign(new Error('offline'), { code: 'ai.unavailable' });
            if (workflow === 'news.repair_brief') return { stub: false, runId: 'run_repair', workflow: { model: 'writer-two' }, output: { paragraphs: [{ text: 'NASA launched Europa Clipper to investigate Jupiter’s moon, with arrival planned for 2030.', citations: [0, 1] }], gaps: [] } };
            if (workflow === 'news.summarize_story') return { stub: false, runId: 'run_remake', workflow: { model: 'writer-one' }, output: draft };
            return { stub: mode === 'stub', output: { decision: mode === 'reject' ? 'rejected' : 'approved', note: mode === 'reject' ? 'A claim is unsupported.' : 'All checks passed.', problems: [], gaps: [], automatic_check: evidence(t.clock.now(), input.writer_model, input.sources) } };
        };
        const reviews = () => t.db().prepare('SELECT * FROM news_brief_reviews WHERE cluster_id = ? ORDER BY id').all(clusterId);
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 0);
        t.clock.advance(60001); mode = 'down';
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 0);
        assert.deepStrictEqual(await reviews(), [], 'synthetic and unavailable runs are never approvals');
        t.clock.advance(60001); mode = 'approve';
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 1);
        const first = calls.find((r) => r.workflow === 'news.review_brief');
        assert.strictEqual(first.input.automatic, true);
        assert.strictEqual(first.input.writer_model, 'writer-one');
        assert.deepStrictEqual(first.input.paragraphs.map((p) => p.text), [draft.summary, draft.key_points[0].text]);
        const page = await t.get(`/briefs/${clusterId}`);
        assert.ok(page.text.includes('Written with AI, checked automatically on'));
        assert.ok(!page.text.includes('Reviewed by a person'));
        assert.ok(!page.text.includes('content="noindex'));
        assert.ok((await t.get('/sitemaps/briefs.xml')).text.includes(`/briefs/${clusterId}</loc>`));
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'a checked exact text is not read twice');
        t.clock.advance(60001);
        await t.ctx.briefs.make(clusterId);
        mode = 'reject';
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 1, 'first failure repairs once');
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 1, 'the repair is independently checked and held');
        assert.strictEqual(calls.filter((c) => c.workflow === 'news.repair_brief').length, 1);
        assert.ok((await t.get(`/briefs/${clusterId}`)).text.includes('content="noindex'));
        assert.deepStrictEqual(await t.ctx.briefs.pendingReviews(), []);
        const held = await t.db().prepare('SELECT check_expires_at, check_repairs FROM news_cluster_briefs WHERE cluster_id = ?').get(clusterId);
        assert.strictEqual(Number(held.check_repairs), 1);
        assert.strictEqual(Number(held.check_expires_at), t.clock.now() + 30 * 86400000);
        assert.match((await reviews()).pop().note, /unsupported/);
        assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'no repeated repair or manual task');
        t.clock.advance(30 * 86400000 + 1); t.ctx.ai.enabled = false;
        await t.ctx.briefs.editorSweep();
        assert.deepStrictEqual((await t.ctx.briefs.get(clusterId)).brief.paragraphs, []);
        assert.strictEqual((await t.db().prepare('SELECT check_dropped FROM news_cluster_briefs WHERE cluster_id = ?').get(clusterId)).check_dropped, true);
        console.log('brief checks repair once, keep honest evidence and drop failed text after thirty days');
    } finally { await t.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
