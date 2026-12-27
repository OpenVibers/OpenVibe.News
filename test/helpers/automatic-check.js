'use strict';
const evidence = (now = Date.now(), writer = 'test-model', sources = []) => ({ policy: 'publication-check-1', checked_at: new Date(now).toISOString(), writer_model: writer, reader_model: 'independent-reader', sources: sources.map((s) => ({ url: s.url, retrieved_at: new Date(now).toISOString(), sha256: 'a'.repeat(64) })) });
async function approve(t, id, revision) {
    return t.ctx.store.reviews.recordAiEditor({ entityId: id, revision, principal: 'svc:automatic-test', decision: 'approved', note: 'Test fixture for a completed independent check', automaticCheck: evidence(t.clock.now()) });
}
async function approveBrief(t, id) {
    const got = await t.ctx.briefs.get(id);
    await t.db().prepare(`INSERT INTO news_brief_reviews (cluster_id, kind, tone, brief_created_at, reviewer, reviewer_kind, decision, note, reviewed_at, automatic_check) VALUES (?, 'summary', 'neutral', ?, 'svc:automatic-test', 'ai_editor', 'approved', 'Completed independent check fixture', ?, ?::jsonb)`).run(id, got.brief.created_at, t.clock.now(), JSON.stringify(evidence(t.clock.now(), got.brief.model, got.reports)));
}
module.exports = { evidence, approve, approveBrief };
