'use strict';
// The menu's network card for OpenVibe.News (frame.menu-card@1): GET /.well-known/openvibe-menu.json.
//
// News publishes "Top stories": the published stories first published today (UTC), newest first, each linking to
// its story page. When nothing was published today the card falls back to the newest published stories of any
// age and says so: "Latest stories". The rows come from the same public listing the home page uses
// (stories.listPublished + reading.listItems), so the card can only show what an anonymous reader can already
// read: drafts, unpublished and private stories, and retracted stories never appear.
// The file is public and CORS *, cached for five minutes (the card's ttl); Network fetches it every five minutes.
// With no published story at all (11-07: none yet), the card is "Latest AI briefs": OpenVibe.AI's source-linked briefs,
// each row saying it is one and how many reports it rests on, the same briefs the home shows. Only with neither is the
// card served empty, and Network skips it.
const BASE = 'https://openvibe.news';
const CARD_ID = 'top-stories';
const SITE = 'news';
const CARD_TTL_S = 300;
const CACHE_MS = CARD_TTL_S * 1000;
const LIMIT = 5;
const DAY = 24 * 60 * 60_000;

/** Plain words for a card: no markup, no control characters, one line, within the schema's limit. */
function plain(value, max) {
    return String(value == null ? '' : value)
        .replace(/<[^>]*>/g, ' ')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}

/** A publication instant in epoch ms: first_published_at is epoch milliseconds (int8 → Number), ISO works too. */
function instantOf(value) {
    const at = typeof value === 'number' ? value : Date.parse(String(value || ''));
    return Number.isFinite(at) ? at : NaN;
}

/** The UTC day a build time falls in starts here. "Today" is UTC, as on the rest of the network. */
function startOfDay(value) {
    const at = instantOf(value);
    return Number.isFinite(at) ? Date.parse(`${new Date(at).toISOString().slice(0, 10)}T00:00:00.000Z`) : NaN;
}

/** "just now", "12m ago", "3h ago" or "2d ago" for a story's first publication; empty when unknown. */
function ago(value, now) {
    const at = instantOf(value);
    if (!Number.isFinite(at)) return '';
    const mins = Math.max(0, Math.floor((now - at) / 60_000));
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
}

/**
 * The card itself. `items` are reading.listItems() rows: { headline, url (path), outlets, published_at,
 * retracted }. The newest published story wins; a story first published today (UTC) is a top story, and
 * when there is none the card is the latest stories of any age — the title says which it is.
 */
function cardFrom(items, at = Date.now()) {
    const since = startOfDay(at);
    const valid = [];
    for (const it of Array.isArray(items) ? items : []) {
        if (!it || it.retracted) continue;
        const title = plain(it.headline, 80);
        const path = String(it.url || '');
        if (!title || !path.startsWith('/')) continue;
        const published = instantOf(it.published_at);
        valid.push({
            it, title, path, published,
            top: Number.isFinite(since) && Number.isFinite(published) && published >= since && published < since + DAY,
        });
    }
    // The public listing is newest-first already; sort here too so the fallback is the newest by first publication.
    valid.sort((a, b) => ((Number.isFinite(b.published) ? b.published : 0) - (Number.isFinite(a.published) ? a.published : 0)) || (a.path < b.path ? -1 : 1));
    const top = valid.filter((v) => v.top);
    const chosen = (top.length ? top : valid).slice(0, LIMIT);
    const out = chosen.map(({ it, title, path }) => {
        const outlets = Array.isArray(it.outlets) ? it.outlets : [];
        const meta = [plain(outlets[0], 60), ago(it.published_at, at)].filter(Boolean).join(' · ');
        return { title, ...(meta ? { meta: plain(meta, 120) } : {}), url: `${BASE}${path}` };
    });
    return {
        id: CARD_ID,
        site: SITE,
        title: top.length ? 'Top stories' : 'Latest stories',
        kind: 'rows',
        items: out,
        more: { label: 'All stories', url: `${BASE}/` },
        updated_at: new Date(at).toISOString(),
        ttl_s: CARD_TTL_S,
    };
}

/**
 * The card when no story is published: the newest AI briefs (briefs.latest(), summaries only, no stub, with text),
 * each linking to its /briefs/:cluster_id page, its meta saying it is an AI brief and how many reports it rests on.
 */
function cardFromBriefs(briefs, at = Date.now()) {
    const out = [];
    for (const b of Array.isArray(briefs) ? briefs : []) {
        if (!b || b.kind !== 'summary' || b.stub || !Array.isArray(b.paragraphs) || !b.paragraphs.length) continue;
        const title = plain(b.headline || b.label, 80);
        const id = String(b.cluster_id || '');
        if (!title || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) continue;
        const reports = Number(b.item_count) || 0;
        const meta = ['AI brief', reports ? `${reports} ${reports === 1 ? 'report' : 'reports'}` : '', ago(b.window_end, at)].filter(Boolean).join(' · ');
        out.push({ title, meta: plain(meta, 120), url: `${BASE}/briefs/${id}` });
        if (out.length >= LIMIT) break;
    }
    return {
        id: CARD_ID,
        site: SITE,
        title: 'Latest AI briefs',
        kind: 'rows',
        items: out,
        more: { label: 'All AI briefs', url: `${BASE}/briefs` },
        updated_at: new Date(at).toISOString(),
        ttl_s: CARD_TTL_S,
    };
}

/**
 * The route. `load(at)` returns reading.listItems() rows; `loadBriefs(at)` (optional) returns briefs.latest() rows
 * for when no story is published; `now` is injectable for the test.
 *
 * `version()` (optional; domain/home.js version) names the state the card is built from. With it, a kept card is
 * served only while that state is unchanged: a report withdrawn, moved or corrected changes what a brief on the card
 * may show (plan 201), so the card is built again at once instead of up to five minutes later.
 *
 * A build is a snapshot only when the state reads the same before and after it: a build that read rows before a change
 * and finishes after it, in whatever order it finishes beside a newer build, is neither kept nor served. Its reader
 * gets the card a build stored for the state as it is now, or the card built again (at most BUILDS times). A failed
 * build keeps the last good card only while the state that card was built from is still the state now, checked when
 * the build ends, never when it started; otherwise the card is served empty (Network skips it) rather than show what
 * may rest on a withdrawn or corrected report. A card stored by a newer build is never replaced by an older one, nor
 * cleared by an older one's failure. When the state cannot be read, a card is built for that request and not kept.
 */
const BUILDS = 3;
function createMenuCard({ load, loadBriefs = null, version = null, now = Date.now } = {}) {
    let cached = null;
    let cachedAt = 0;
    let cachedVersion = null;
    let cachedSeq = 0;
    let seq = 0;
    let pending = null;
    const UNKNOWN = Symbol('unknown');
    const readVersion = async () => {
        if (!version) return null;
        try { return String(await version()); } catch { return UNKNOWN; }
    };
    const keep = (next, at, v, mine) => {
        if (mine < cachedSeq) return;   // a build started later already stored its card
        cached = next; cachedAt = at; cachedVersion = v; cachedSeq = mine;
    };

    async function build(at, first) {
        let before = first;
        for (let attempt = 0; attempt < BUILDS; attempt += 1) {
            if (attempt) before = await readVersion();
            const mine = ++seq;
            let next = null;
            try {
                next = cardFrom(await load(at), at);
                if (!next.items.length && loadBriefs) next = cardFromBriefs(await loadBriefs(at), at);
            } catch {
                next = null;
            }
            const after = await readVersion();
            const known = before !== UNKNOWN && after !== UNKNOWN;
            if (next && known && after === before) { keep(next, at, after, mine); return next; }
            if (next && !known) return next;   // the state cannot be read: built for this request only
            // The card a build stored for the state as it is now (the last good one, on a failure).
            if (cached && after !== UNKNOWN && after === cachedVersion) return cached;
            if (!known || before === after) break;   // a failure with nothing changed (or nothing readable): no retry
        }
        // Nothing verified for the state now. Without version() the empty card is kept, as before (no hammering).
        const empty = cardFrom([], at);
        if (!version && !cached) keep(empty, at, null, ++seq);
        return empty;
    }

    async function card() {
        const at = now();
        const v = await readVersion();
        if (cached && v !== UNKNOWN && v === cachedVersion && at - cachedAt < CACHE_MS) return cached;
        if (pending && pending.v === v && v !== UNKNOWN) return pending.p;
        const p = build(at, v);
        pending = { v, p };
        p.finally(() => { if (pending && pending.p === p) pending = null; });
        return p;
    }

    async function handler(_req, res) {
        const body = await card();
        res.set('Cache-Control', 'public, max-age=60')
            .set('Access-Control-Allow-Origin', '*')
            .set('Cross-Origin-Resource-Policy', 'cross-origin')
            .json([body]);
    }

    return { card, handler, cardFrom, cacheMs: CACHE_MS };
}

module.exports = { createMenuCard, cardFrom, cardFromBriefs, startOfDay, ago, plain, BASE, CARD_ID, SITE, CARD_TTL_S, DAY, LIMIT };
