'use strict';
// A revision-bound lease owns both the check and its one repair. Late results cannot change newer text.
const { serviceAuth } = require('openvibe-contracts');
const { createAutomaticAi } = require('./automatic-ai');
const authorship = require('openvibe-publishing/authorship');
const reviewKind = require('./review-kind');
const DAY = 86400000;
const key = (s) => String(s || '').toLowerCase().split('/').pop().replace(/^(openai|anthropic|google):/, '');
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function createAutomaticRevisions({ store, config, publication, fetchImpl = globalThis.fetch, log = console, site, aiClient = null }) {
    const { db } = store;
    const news = site === 'news';
    const table = news ? 'news_stories' : 'blog_posts';
    const states = `${site}_automatic_checks`;
    const baseUrl = news ? config.ai.internalUrl : config.aiUrl;
    const tokenClient = baseUrl && config.oauth.clientSecret ? serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret, audience: 'openvibe.ai', scope: 'ai.run.create ai.run.read', fetchImpl,
    }) : null;
    const ai = aiClient || createAutomaticAi({ baseUrl, tokenClient, fetch: fetchImpl });
    const sync = async (row) => news ? publication.syncIndex(row)
        : publication.syncIndex(await db.prepare('SELECT * FROM blogs WHERE id = ?').get(row.blog_id), row);
    const revision = async (row) => row.state === 'published' ? store.revisions.get(row.id, row.published_revision) : store.revisions.head(row.id);
    const title = (rev) => rev.fields[news ? 'headline' : 'title'] || '';
    const text = (rev) => news ? (rev.fields.paragraphs || []).map((p) => p.text).join('\n\n') : `${rev.fields.summary || ''}\n${rev.content || ''}\n${(rev.fields.sections || []).map((s) => `${s.heading || ''} ${s.author || ''}`).join('\n')}`;
    async function inputFor(row, rev) {
        const citations = await store.citations.forRevision(row.id, rev.number);
        const sources = news ? (rev.fields.sources || []).map((s) => ({ source_type: 'news.article', source_id: s.sources_item_id, url: s.url, title: s.headline, snippet: s.summary || '' }))
            : [...new Map(citations.filter((c) => c.url).map((c) => [c.url, { source_type: 'source', url: c.url, title: c.title || '' }])).values()];
        const all = sources.map((_, n) => n);
        const parts = news ? [...(rev.fields.paragraphs || []).map((p) => ({ text: p.text, citations: (p.sources || []).map((n) => (rev.fields.sources || []).findIndex((s) => s.n === n)).filter((n) => n >= 0) })),
            ...(rev.fields.timeline || []).map((t) => ({ text: `${t.occurred_on}: ${t.text}`, citations: all })),
            ...(rev.fields.perspectives || []).map((p) => ({ text: `${p.label}: ${p.description}`, citations: all }))]
            : [{ text: text(rev), citations: all }];
        const paragraphs = parts.flatMap((p) => Array.from({ length: Math.ceil(p.text.length / 4000) }, (_, i) => ({ text: p.text.slice(i * 4000, (i + 1) * 4000), citations: p.citations })));
        return { site, kind: news ? 'story' : 'post', title: title(rev), paragraphs, sources };
    }
    let busy = false;
    async function sweep({ limit = 8 } = {}) {
        if (busy) return 0;
        busy = true;
        let done = 0;
        try {
            // Expiration does not need a working model and takes precedence over new checks.
            for (const due of await db.prepare(`SELECT * FROM ${states} WHERE expires_at <= ? AND NOT dropped ORDER BY expires_at LIMIT 100`).all(store.now())) {
                await store.tx(async () => {
                    const row = await db.prepare(`SELECT * FROM ${table} WHERE id = ? FOR UPDATE`).get(due.entity_id);
                    const rev = row && await revision(row);
                    if (row && rev?.number === due.revision && row.state === 'published') {
                        await db.prepare(`UPDATE ${table} SET state = 'unpublished' WHERE id = ?`).run(row.id);
                        await sync({ ...row, state: 'unpublished' });
                    }
                    await db.prepare(`UPDATE ${states} SET dropped = true WHERE entity_id = ? AND revision = ?`).run(due.entity_id, due.revision);
                });
                done++;
            }
            if (!tokenClient && !aiClient) return done;
            const rows = await db.prepare(`SELECT * FROM ${table} WHERE state IN ('draft', 'published') ORDER BY created_at, id`).all();
            const candidates = [];
            for (const row of rows) {
                const rev = await revision(row);
                if (rev) candidates.push({ row, rev });
            }
            let tried = 0;
            for (const { row, rev } of candidates) {
                if (tried >= limit) break;
                const rec = publication.authorshipOf(rev);
                if (!rec || !['ai', 'hybrid'].includes(rec.mode)) continue;
                if (reviewKind.isAiEditorReview((await store.reviews.latestByKind(row.id, rev.number)).ai_editor)) continue;
                await db.prepare(`INSERT INTO ${states} (entity_id, revision) VALUES (?, ?) ON CONFLICT DO NOTHING`).run(row.id, rev.number);
                const lease = store.now() + 15 * 60000;
                const claim = await db.prepare(`UPDATE ${states} SET lease_until = ? WHERE entity_id = ? AND revision = ? AND lease_until <= ? AND expires_at IS NULL AND NOT dropped RETURNING *`).get(lease, row.id, rev.number, store.now());
                if (!claim) continue;
                tried++;
                let spent = false;
                const current = async () => {
                    const fresh = await db.prepare(`SELECT * FROM ${table} WHERE id = ? FOR UPDATE`).get(row.id);
                    const state = await db.prepare(`SELECT * FROM ${states} WHERE entity_id = ? AND revision = ?`).get(row.id, rev.number);
                    return fresh && ['draft', 'published'].includes(fresh.state) && (await revision(fresh))?.number === rev.number && Number(state?.lease_until) === lease && lease > store.now() ? fresh : null;
                };
                const save = async (decision, reason, evidence) => store.tx(async () => {
                    const fresh = await current();
                    if (!fresh) return false;
                    await store.reviews.recordAiEditor({ entityId: row.id, revision: rev.number, principal: `svc:${site}-editor`, decision, note: reason.slice(0, 2000), automaticCheck: evidence });
                    await db.prepare(`UPDATE ${states} SET lease_until = 0, expires_at = ?, reason = ? WHERE entity_id = ? AND revision = ?`).run(decision === 'rejected' ? store.now() + 30 * DAY : null, reason, row.id, rev.number);
                    await sync(fresh);
                    return true;
                });
                const input = await inputFor(row, rev);
                const validInput = input.sources.length > 0 && input.sources.length <= 50 && input.paragraphs.length > 0 && input.paragraphs.length <= 60;
                const repair = async (reason) => {
                    if (!validInput || Number(claim.repairs)) return save('rejected', reason, null);
                    const result = await ai.run(news ? 'news.repair_brief' : 'publishing.repair_cited', { title: input.title, paragraphs: input.paragraphs, sources: input.sources, reason }, { beforeSend: current, idempotencyKey: `${site}.repair:${row.id}:${rev.number}:r${claim.spent}` });
                    const output = result.output;
                    const model = result.workflow?.model || result.provenance?.model;
                    const paragraphs = output?.paragraphs;
                    if (result.synthetic || !model || !paragraphs?.length || output.gaps?.length || paragraphs.some((p) => !p.text || !p.citations?.length || p.citations.some((n) => !Number.isInteger(n) || !input.sources[n]))) return save('rejected', `${reason} Repair returned no fully cited text with known provenance.`, null);
                    return store.tx(async () => {
                        const fresh = await current();
                        if (!fresh || (await store.revisions.head(row.id))?.number !== rev.number) return false;
                        const fields = news ? { ...rev.fields, paragraphs: paragraphs.map((p) => ({ text: p.text, sources: p.citations.map((n) => rev.fields.sources[n].n) })), timeline: [], perspectives: [] }
                            : { ...rev.fields, summary: '', sections: [], layout: 'article' };
                        const out = await store.revisions.create({ entityId: row.id, expectedRevision: rev.number,
                            content: paragraphs.map((p) => p.text).join('\n\n'), fields,
                            meta: { authorship: authorship.record({ mode: 'ai', workflow: { id: news ? 'news.repair_brief' : 'publishing.repair_cited', runId: result.runId, model } }) },
                            author: `svc:${site}`, message: 'Automatic repair before source check' });
                        if (!out.created) {
                            await store.reviews.recordAiEditor({ entityId: row.id, revision: rev.number, principal: `svc:${site}-editor`, decision: 'rejected', note: `${reason} Repair did not change the text.`.slice(0, 2000) });
                            await db.prepare(`UPDATE ${states} SET lease_until = 0, expires_at = ?, reason = ? WHERE entity_id = ? AND revision = ?`).run(store.now() + 30 * DAY, reason, row.id, rev.number);
                            await sync(fresh);
                            return true;
                        }
                        await store.citations.carryForward({ entityId: row.id, fromRevision: rev.number, toRevision: out.revision.number, attachedBy: `svc:${site}` });
                        if (fresh.state === 'published') await db.prepare(`UPDATE ${table} SET published_revision = ? WHERE id = ?`).run(out.revision.number, row.id);
                        await db.prepare(`INSERT INTO ${states} (entity_id, revision, repairs) VALUES (?, ?, 1) ON CONFLICT DO NOTHING`).run(row.id, out.revision.number);
                        await sync({ ...fresh, published_revision: fresh.state === 'published' ? out.revision.number : fresh.published_revision });
                        return true;
                    });
                };
                try {
                    let reason = !validInput ? 'The complete text and its sources do not fit the check; no partial approval is allowed.' : !rec.workflow?.model ? 'The writer model is unknown.' : '';
                    const others = candidates.filter((x) => x.row.id !== row.id && x.row.state === 'published');
                    if (!reason && others.some((x) => plain(text(x.rev)) === plain(text(rev)))) reason = 'This is a copy of an existing page.';
                    if (reason) { if (await repair(reason)) done++; continue; }
                    const words = new Set(plain(`${input.title} ${text(rev)}`).split(' '));
                    const nearby = others.map((x) => ({ x, score: plain(`${title(x.rev)} ${text(x.rev)}`).split(' ').reduce((n, w) => n + Number(words.has(w)), 0) })).sort((a, b) => b.score - a.score).slice(0, 20);
                    const checkInput = { ...input, automatic: true, writer_model: rec.workflow.model, existing_pages: nearby.map(({ x }) => ({ title: title(x.rev).slice(0, 300), text: text(x.rev).slice(0, 4000) })) };
                    if (news) { delete checkInput.site; delete checkInput.kind; delete checkInput.title; checkInput.headline = input.title; }
                    const result = await ai.run(news ? 'news.review_brief' : 'publishing.review_cited', checkInput, { beforeSend: current, idempotencyKey: `${site}.check:${row.id}:${rev.number}:r${claim.spent}` });
                    const output = result.output || {};
                    const evidence = output.automatic_check;
                    if (result.synthetic) spent = true;
                    const passed = !result.synthetic && output.decision === 'approved' && !output.problems?.length && !output.gaps?.length && evidence?.policy === 'publication-check-1' && key(evidence.writer_model) === key(rec.workflow.model) && key(evidence.reader_model) && key(evidence.reader_model) !== key(rec.workflow.model) && evidence.sources?.length === input.sources.length;
                    if (passed) { if (await save('approved', output.note || 'All automatic checks passed.', evidence)) done++; }
                    else if (!result.synthetic && await repair(output.note || 'The independent source check did not pass.')) done++;
                } catch (err) {
                    if (err.runFinished) spent = true;
                    if (/^(publication|policy|input|output)\./.test(err.code || '')) {
                        try { if (await repair(String(err.message))) done++; } catch (repairError) { if (repairError.runFinished) spent = true; if (/^(publication|policy|input|output)\./.test(repairError.code || '') && await save('rejected', `Check and repair failed: ${repairError.code}`, null)) done++; }
                    } else log.warn(`[${site}] automatic check deferred: ${err.code || 'unavailable'}`);
                } finally {
                    await db.prepare(`UPDATE ${states} SET lease_until = ?, spent = spent + ? WHERE entity_id = ? AND revision = ? AND lease_until = ?`).run(store.now() + 60000, Number(spent), row.id, rev.number, lease);
                }
            }
            return done;
        } finally { busy = false; }
    }
    return { sweep };
}
module.exports = { createAutomaticRevisions };
