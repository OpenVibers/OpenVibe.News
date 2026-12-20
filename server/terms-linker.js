'use strict';
/**
 * Registry terms in News story bodies (plan-link-graph-1218 piece 5, the News consumer): the shared
 * linker (openvibe-shared/ov-terms-server) runs over the rendered story body — the paragraphs between
 * the story-body markers pages.storyPage emits — and nowhere else: headline, byline, sources table and
 * notices stay exactly as written (the linker's own skip rules cover headings, code, existing links and
 * quotes inside the body).
 *
 * The registry is Network's GET /api/v1/terms ({ version, terms }); the matcher compiles once per
 * fetched version and rides a short cache, so a story render never waits on more than the one fetch in
 * flight. Fail-open everywhere: no registry, a bad answer, or markup we do not recognise serves the
 * page unlinked rather than broken. Deterministic per registry version, like every consumer.
 */
const OVTerms = require('openvibe-shared/ov-terms');

const BODY_OPEN = '<div class="story-body">';
const REFRESH_MS = 5 * 60 * 1000;

function createTermsLinker({ baseUrl, fetchImpl = fetch, now = Date.now, log = console, refreshMs = REFRESH_MS } = {}) {
    let cache = null; // { matcher, at }
    let inflight = null;

    async function matcher() {
        if (!baseUrl) return null;
        if (cache && now() - cache.at < refreshMs) return cache.matcher;
        if (!inflight) {
            inflight = (async () => {
                const res = await fetchImpl(`${baseUrl}/api/v1/terms`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
                if (!res.ok) throw new Error(`registry answered ${res.status}`);
                const body = await res.json();
                const terms = Array.isArray(body.terms) ? body.terms : [];
                cache = { matcher: OVTerms.compile(terms, { version: body.version || null }), at: now() };
                return cache.matcher;
            })().catch((e) => {
                log.warn(`[terms] registry unavailable, serving unlinked: ${e.message}`);
                return cache ? cache.matcher : null;
            }).finally(() => { inflight = null; });
        }
        return inflight;
    }

    /** Link the story-body fragment of a rendered story page; anything unrecognised passes through. */
    async function linkStoryBody(html, { self = null } = {}) {
        const open = String(html).indexOf(BODY_OPEN);
        if (open < 0) return html;
        const start = open + BODY_OPEN.length;
        const end = html.indexOf('</div>', start); // paragraphs hold <p>/<a>/<span> only: no nested div
        if (end < 0) return html;
        const m = await matcher();
        if (!m || !m.size) return html;
        const { html: linked } = OVTerms.linkHtml(html.slice(start, end), { matcher: m, self });
        return html.slice(0, start) + linked + html.slice(end);
    }

    return { linkStoryBody };
}

module.exports = { createTermsLinker };
