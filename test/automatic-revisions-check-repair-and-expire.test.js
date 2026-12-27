'use strict';
// Real revision storage: an outage is retryable, only independent evidence opens search, and repair is silent.
const assert = require('node:assert/strict');
const { boot, launchReports } = require('./helpers/boot');
const { evidence } = require('./helpers/automatic-check');
const { createAutomaticRevisions } = require('../server/domain/automatic-revisions');
const wf = { id: 'news.summarize_story', runId: 'run_01J8Z3K4M5N6P7Q8R9S0T1V2W3', model: 'writer-one' };
(async () => {
    const t = await boot({ ai: true });
    const reports = launchReports(t.sources);
    await t.pull();
    const cluster = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const row = (await t.api('/stories', { json: { cluster, headline: 'Independent source checks', topic: 'space' } })).json().story;
    const token = t.network.serviceToken('ai', ['news.story.revise']);
    const response = await t.get(`/api/v1/stories/${row.id}/revisions`, { as: token, headers: { 'X-OV-Origin': 'ai' }, json: { headline: 'Independent source checks', expected_revision: 0, paragraphs: [{ text: 'The source describes a fictional launch. '.repeat(30), sources: [reports.a.id, reports.b.id] }], authorship: { workflow: wf } } });
    assert.equal(response.status, 201, response.text);
    const publish = async () => t.api(`/stories/${row.id}/publish`, { json: { revision: (await t.ctx.store.revisions.head(row.id)).number } });
    const page = () => t.get(`/stories/${row.slug}`);

    try {
        let mode = 'down', repairs = 0;
        const keys = [];
        let interrupted = true;
        const aiClient = { async run(name, input, opts) {
            keys.push(opts.idempotencyKey);
            if (interrupted) { interrupted = false; throw Object.assign(new Error('AI restarted'), { code: 'run.interrupted', runFinished: true }); }
            if (mode === 'down') throw Object.assign(new Error('Test outage'), { code: 'provider.unavailable' });
            if (name.includes('repair')) {
                repairs++;
                return { runId: wf.runId, workflow: { model: 'writer-two' }, output: { paragraphs: [{ text: 'A repaired explanation of the fictional launch and its context. '.repeat(30), citations: [0] }], gaps: [] } };
            }
            assert.equal(input.automatic, true);
            assert.ok(input.sources.length);
            return { synthetic: mode === 'stub', output: { decision: mode === 'reject' ? 'rejected' : 'approved', note: 'Source check result', automatic_check: evidence(t.clock.now(), input.writer_model, input.sources) } };
        } };
        const worker = createAutomaticRevisions({ ...t.ctx, site: 'news', aiClient });
        assert.equal(await worker.sweep(), 0);
        t.clock.advance(60001);
        assert.equal(await worker.sweep(), 0);
        assert.match(keys[0], /:r0$/);
        assert.match(keys[1], /:r1$/, 'a terminal interrupted run gets a fresh key');
        assert.equal((await publish()).status, 409);
        assert.equal((await t.ctx.store.reviews.history(row.id)).length, 0);
        t.clock.advance(60001); mode = 'stub';
        assert.equal(await worker.sweep(), 0);
        assert.equal((await t.ctx.store.reviews.history(row.id)).length, 0);
        assert.equal(keys[1], keys[2], 'an unknown network outcome preserves the key');
        t.clock.advance(60001); mode = 'pass';
        assert.equal(await worker.sweep(), 1);
        const pub = await publish();
        assert.equal(pub.status, 200, pub.text);
        assert.match((await page()).text, /Written with AI, checked automatically on/);
        await require('./automatic-check-browser')(`${t.base}/stories/${row.slug}`, 'news');
        const db = t.ctx.store.db;
        const before = await db.prepare('SELECT * FROM news_stories WHERE id = ?').get(row.id);
        const nonIndexEvents = async () => (await t.events()).filter((event) => !/^news\.index_document\.(upserted|deleted)$/.test(event.event_type));
        const beforeEvents = await nonIndexEvents();
        // Remove only the fixture's completed check to exercise the held published-revision lifecycle.
        const rev = await t.ctx.store.revisions.head(row.id);
        await t.ctx.store.reviews.recordAiEditor({ entityId: row.id, revision: rev.number, principal: 'svc:news-editor', decision: 'rejected', note: 'Recheck requested in fixture' });
        t.clock.advance(60001); mode = 'reject';
        assert.equal(await worker.sweep(), 1);
        assert.equal(repairs, 1);
        assert.equal((await t.ctx.store.revisions.head(row.id)).number, rev.number + 1);
        assert.equal((await db.prepare('SELECT * FROM news_stories WHERE id = ?').get(row.id)).published_at, before.published_at);
        assert.deepEqual(await nonIndexEvents(), beforeEvents, 'repair emits only search-index updates, no publication or notification');
        assert.equal(await worker.sweep(), 1);
        assert.equal(repairs, 1, 'a second rejection never repairs twice');
        assert.match((await page()).text, /noindex/);
        const held = await db.prepare('SELECT * FROM news_automatic_checks WHERE entity_id = ? AND revision = ?').get(row.id, rev.number + 1);
        assert.ok(held.reason);
        assert.equal(Number(held.expires_at), t.clock.now() + 30 * 86400000);
        t.clock.advance(30 * 86400000); mode = 'down';
        await worker.sweep();
        assert.equal((await db.prepare('SELECT state FROM news_stories WHERE id = ?').get(row.id)).state, 'unpublished');
        assert.deepEqual(await nonIndexEvents(), beforeEvents, 'expiry emits only search-index updates');
        console.log('automatic revisions: outage and stub defer; independent check opens search; one silent repair; 30-day expiry');
    } finally { await t.close(); }
})().catch((err) => { console.error(err); process.exitCode = 1; });
