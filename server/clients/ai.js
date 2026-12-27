'use strict';

/**
 * OpenVibe.AI seam (optional): run news.summarize_story or news.compare_perspectives over a story's
 * source items and turn the result into a DRAFT revision with AI authorship. Nothing here publishes:
 * the story's publish step refuses an AI revision until the independent automatic source check passes.
 *
 *   POST {OV_AI_INTERNAL_URL}/api/v1/runs?wait=…  { workflow, input: { topic, sources } }
 *   (service token for audience openvibe.ai, capability ai.run.create, namespace news)
 *
 * Only what News itself stores goes to the model: headline, URL, outlet, authors, dates and the
 * licensed short summary. Article bodies are never stored, so they can never be sent.
 * Claims the model does not cite are dropped (and listed as gaps), never kept uncited; a failed or
 * unfinished run produces no text at all.
 */
const { serviceAuth } = require('openvibe-contracts');

const WORKFLOWS = ['news.summarize_story', 'news.compare_perspectives', 'news.review_brief', 'news.repair_brief'];

const TERMINAL = new Set(['succeeded', 'cached', 'failed', 'cancelled']);   // OpenVibe.AI's server/runs.js
const DONE = new Set(['succeeded', 'cached']);

class AiError extends Error {
    constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

function createAi({ config, fetchImpl = globalThis.fetch }) {
    const enabled = Boolean(config.ai.internalUrl && config.oauth.clientSecret);
    const tokens = enabled ? serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.ai', scope: 'ai.run.create', fetchImpl,
    }) : null;

    /** sources: [{ id (nsi_…), sources_item_id, headline, url, outlet, authors, published_at, retrieved_at, summary }] in citation order. */
    /**
     * news.review_brief (12-09, News' AI editor) also takes the brief: headline and paragraphs, each paragraph's
     * citations as indexes into `sources`.
     */
    // followMs: how long to keep reading a run that is still going (default config.ai.followMs; 0 for a reader waiting).
    async function run(workflow, { topic, sources, tone = null, headline = null, paragraphs = null, followMs = null, automatic = false, writer_model = null, existing_pages = [], reason = null }) {
        if (!enabled) throw new AiError('ai.not_configured', 'OpenVibe.AI is not configured (OV_AI_INTERNAL_URL)', 503);
        if (!WORKFLOWS.includes(workflow)) throw new AiError('ai.unknown_workflow', `workflow must be one of ${WORKFLOWS.join(', ')}`, 422);
        if (['news.review_brief', 'news.repair_brief'].includes(workflow) && (sources.length > 50 || !paragraphs?.length || paragraphs.length > 60 || paragraphs.some((p) => String(p.text || '').length > 4000))) {
            throw new AiError('input.too_large', 'The complete text and its sources must fit the automatic check; partial approval is not allowed', 422);
        }
        const input = {
            ...(workflow === 'news.review_brief' ? { automatic, ...(writer_model ? { writer_model } : {}), existing_pages } : {}),
            ...(workflow === 'news.repair_brief' ? { title: headline || topic, reason } : {}),
            ...(topic ? { topic: String(topic).slice(0, 300) } : {}),
            ...(tone && workflow === 'news.summarize_story' ? { tone } : {}),
            ...(['news.review_brief', 'news.repair_brief'].includes(workflow) ? {
                ...(headline ? { headline: String(headline).slice(0, 300) } : {}),
                paragraphs: (Array.isArray(paragraphs) ? paragraphs : []).slice(0, 60).map((p) => ({
                    text: String(p.text || '').slice(0, 4000),
                    citations: (Array.isArray(p.citations) ? p.citations : []).filter((n) => Number.isInteger(n) && n >= 0 && n < 50).slice(0, 50),
                })),
            } : {}),
            sources: sources.slice(0, 50).map((s) => ({
                source_type: 'news.article', source_id: s.sources_item_id, title: s.headline, ...(s.url ? { url: s.url } : {}),
                ...(s.authors && s.authors.length ? { author: s.authors.join(', ').slice(0, 200) } : {}),
                ...(s.published_at ? { published_at: s.published_at } : {}), ...(s.retrieved_at ? { retrieved_at: s.retrieved_at } : {}),
                ...(s.summary ? { snippet: s.summary } : {}),
                provenance: { outlet: s.outlet, news_item: s.id },
            })),
        };
        if (workflow === 'news.repair_brief') { delete input.topic; delete input.headline; }
        let res;
        try {
            res = await fetchImpl(`${config.ai.internalUrl}/api/v1/runs?wait=${config.ai.waitMs}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(await tokens.authHeaders()) },
                body: JSON.stringify({ workflow, input }),
                signal: AbortSignal.timeout(config.ai.waitMs + 5000),
            });
        } catch (err) {
            throw new AiError('ai.unavailable', `OpenVibe.AI is unreachable: ${err.message}`);
        }
        const body = await res.json().catch(() => null);
        if (!res.ok && res.status !== 202) throw new AiError(`ai.http_${res.status}`, `OpenVibe.AI answered ${res.status}${body && body.code ? ` (${body.code})` : ''}`);
        let r = body && body.run;
        // A run still going when the wait ends (a background run on a slow tier) is read again until it ends, for at most
        // followMs (12-09: summaries and reviews were lost as ai.no_result while AI went on to finish them).
        const deadline = Date.now() + (followMs == null ? config.ai.followMs || 0 : followMs);
        while (r && r.id && !TERMINAL.has(r.status) && Date.now() < deadline) {
            await new Promise((ok) => setTimeout(ok, config.ai.pollMs || 5000));
            try {
                const g = await fetchImpl(`${config.ai.internalUrl}/api/v1/runs/${encodeURIComponent(r.id)}`, {
                    headers: { Accept: 'application/json', ...(await tokens.authHeaders()) }, signal: AbortSignal.timeout(15000),
                });
                const gb = g.ok ? await g.json().catch(() => null) : null;
                if (gb && gb.run) r = gb.run;
            } catch { /* AI blinked: the next read, until the deadline */ }
        }
        // 'cached' is AI's answer from an identical earlier run: as good as a new one.
        // 12-13: a run that failed says why (its own code: policy.floor_refused, provider.unavailable …), never only
        // ai.no_result: the AI editor took every failure for "AI is down" and stopped its sweep at the one brief AI refuses,
        // so no other brief was reviewed from 12-09.
        if (r && r.status === 'failed' && r.error && r.error.code) {
            throw new AiError(String(r.error.code).slice(0, 80), `The ${workflow} run failed: ${String(r.error.detail || r.error.message || r.error.code).slice(0, 300)}`, 422);
        }
        if (!r || !DONE.has(r.status) || !r.output || typeof r.output !== 'object') {
            throw new AiError('ai.no_result', `The ${workflow} run did not finish with a result (${r ? r.status : 'no run'}); no draft was made`);
        }
        return {
            runId: String(r.id), workflow: { id: workflow, runId: String(r.id), version: r.workflow && r.workflow.version != null ? r.workflow.version : undefined, model: r.provenance && r.provenance.model ? r.provenance.model : undefined },
            stub: Boolean(r.synthetic), output: r.output,
        };
    }

    return { enabled, WORKFLOWS, run };
}

/**
 * Turn a workflow output into paragraphs that each cite source item ids. citations are indexes
 * into the sources array sent. Uncited or out-of-range claims are dropped and reported as gaps.
 * → { headline, paragraphs: [{ text, sources }], gaps: [] }
 */
function draftFromOutput(workflow, output, sourceIds) {
    const gaps = Array.isArray(output.gaps) ? output.gaps.map(String).slice(0, 20) : [];
    const cite = (list) => [...new Set((Array.isArray(list) ? list : []).filter((n) => Number.isInteger(n) && n >= 0 && n < sourceIds.length).map((n) => sourceIds[n]))];
    const paragraphs = [];
    const add = (textValue, citations, what) => {
        const t = String(textValue || '').replace(/\s+/g, ' ').trim();
        if (!t) return;
        const s = cite(citations);
        if (!s.length) { gaps.push(`dropped an uncited ${what}: "${t.slice(0, 120)}"`); return; }
        paragraphs.push({ text: t.slice(0, workflow === 'news.repair_brief' ? 4000 : 2000), sources: s });
    };
    if (workflow === 'news.summarize_story') {
        add(output.summary, output.citations, 'summary');
        for (const k of Array.isArray(output.key_points) ? output.key_points : []) add(k && k.text, k && k.citations, 'key point');
        for (const t of Array.isArray(output.timeline) ? output.timeline : []) if (t && t.what) add(`${t.when ? `${t.when}: ` : ''}${t.what}`, t.citations, 'timeline entry');
    } else if (workflow === 'news.repair_brief') {
        for (const p of output.paragraphs || []) add(p.text, p.citations, 'repaired paragraph');
    } else {
        for (const p of Array.isArray(output.perspectives) ? output.perspectives : []) if (p) add(`${p.label ? `${p.label}: ` : ''}${p.summary || ''}`, p.citations, 'perspective');
        for (const a of Array.isArray(output.agreements) ? output.agreements : []) add(a && a.text, a && a.citations, 'agreement');
        for (const d of Array.isArray(output.disagreements) ? output.disagreements : []) add(d && d.text, d && d.citations, 'disagreement');
    }
    const headline = typeof output.headline === 'string' && output.headline.trim() ? output.headline.trim().slice(0, 200)
        : typeof output.question === 'string' && output.question.trim() ? output.question.trim().slice(0, 200) : null;
    return { headline, paragraphs, gaps };
}

module.exports = { createAi, draftFromOutput, AiError, WORKFLOWS };
