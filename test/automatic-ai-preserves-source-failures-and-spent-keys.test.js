'use strict';
const assert = require('node:assert/strict');
const { createAutomaticAi } = require('../server/domain/automatic-ai');
(async () => {
    const bodies = [];
    let mode = 'interrupted';
    const client = createAutomaticAi({ baseUrl: 'https://ai.example', tokenClient: { authHeaders: async () => ({}) }, fetch: async (_url, init) => {
        bodies.push(JSON.parse(init.body));
        if (mode === 'unreachable') throw new TypeError('test outage');
        const run = mode === 'success' ? { id: 'run_fixture', status: 'succeeded', provenance: { model: 'writer' }, output: { paragraphs: [] } }
            : { id: 'run_fixture', status: 'failed', error: { code: mode === 'interrupted' ? 'run.interrupted' : 'publication.source_unavailable', detail: 'Controlled fixture failure' } };
        return { ok: true, status: 201, json: async () => ({ run }) };
    } });
    await assert.rejects(client.run('publishing.repair_cited', {}, { idempotencyKey: 'fixture:r0' }), (e) => e.code === 'run.interrupted' && e.runFinished === true);
    assert.equal(bodies[0].idempotency_key, 'fixture:r0');
    mode = 'source';
    await assert.rejects(client.run('publishing.review_cited', {}), (e) => e.code === 'publication.source_unavailable' && e.runFinished === true);
    mode = 'unreachable';
    await assert.rejects(client.run('publishing.review_cited', {}), (e) => e.code === 'ai.unreachable' && !e.runFinished);
    mode = 'success';
    assert.equal((await client.run('publishing.repair_cited', {})).workflow.model, 'writer');
    const sent = bodies.length;
    await assert.rejects(client.run('publishing.repair_cited', {}, { beforeSend: async () => false }), (e) => e.code === 'run.cancelled_before_send');
    assert.equal(bodies.length, sent);
    console.log('automatic AI retains policy failures, completed keys, unknown outcomes and writer provenance');
})().catch((e) => { console.error(e); process.exitCode = 1; });
