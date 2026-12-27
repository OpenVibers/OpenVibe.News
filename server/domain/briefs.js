'use strict';

/**
 * AI briefs: what a cluster's reports say, written by OpenVibe.AI and labelled as AI (migrations/0004_cluster_briefs.sql).
 * The owner's April ask for News: multi-source summarization, tone controls and perspective/slant controls, and a live
 * breaking view. Stories stay what they were: editor-written, every paragraph cited, never AI text without a person's
 * approval. A brief is the other thing: an AI summary of a cluster, shown as such, beside the wire.
 *
 *   summary        news.summarize_story over the cluster's live reports, in a tone: brief, neutral (made by the sweep
 *                  for every cluster with at least MIN_REPORTS reports) or explained (made when a reader asks)
 *   perspectives   news.compare_perspectives: how the outlets frame it (when a reader asks; two outlets or more)
 *
 * Below minOutlets independent outlets (the market research's lesson from Ground News: withhold the summary when too
 * few distinct outlets covered a story) no summary is written, made or shown: the page lists the reports and says why.
 * It is the same number that decides whether a story may be indexed (config.indexing.minIndependentSources), and the
 * outlets are counted the way a story's sources are (plan 201): normalize.independentSources joins reports that share a
 * Sources source, a publisher's domain or an outlet, so several releases from one entity under different names are one.
 *
 * Only News' stored fields go to AI (headline, outlet, date, URL, and the short summary its terms allow). A paragraph the
 * model did not cite is dropped (clients/ai.js draftFromOutput) and listed as a gap; a run with no cited text makes no
 * brief. The stub provider's synthetic output is stored but never shown. A brief made from a cluster that has since
 * changed is stale and is made again (the sweep for neutral summaries, the next reader's request for the rest).
 */

const { normalize } = require('openvibe-publishing/ingest');
const { draftFromOutput } = require('../clients/ai');
const reviewKind = require('./review-kind');
const { checkCapability, CAPABILITIES } = require('../auth/capabilities');

const TONES = ['brief', 'neutral', 'explained'];
const TONE_TEXT = { brief: 'In brief', neutral: 'Summary', explained: 'Explained' };
const KINDS = ['summary', 'perspectives'];
const MIN_REPORTS = 2;
const SWEEP_PER_TICK = 6;
// News' own AI editor (12-09): briefs it reviews on each tick. Nothing reviewed the first 152, so none was indexed.
const EDITOR_PER_TICK = 8;
const EDITOR_PRINCIPAL = 'svc:news.ai-editor';
// A brief the AI editor rejected is written again, at most this many times for the same story (12-09: a rejected
// brief otherwise stayed out of search until a person reviewed it). A person's decision is never overridden.
const modelKey = (s) => String(s || '').toLowerCase().split('/').pop().replace(/^(openai|anthropic|google):/, '');
const plainText = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const SWEEP_WINDOW_MS = 72 * 3_600_000;
// Plan 201: the share of a tick for briefs of stories quiet for longer than SWEEP_WINDOW_MS (at least one), so a
// backlog of them never keeps the recent stories waiting.
const QUIET_SHARE = 0.5;
// How many quiet stories' attempts sweep() remembers (one per cluster) before it forgets them all.
const QUIET_TRIED_MAX = 5000;
// The quiet pass reads its candidates this many at a time, and at most QUIET_SCAN of them a tick: more than it can
// remember, so the ones it skips (tried already, too few independent outlets) never keep the rest from being read.
const QUIET_PAGE = 200;
const QUIET_SCAN = QUIET_TRIED_MAX + 1000;
// A quiet brief's run that failed for good at this state of its reports: no cited text, a policy refusal, its input
// refused. It is not asked again until they change. Any other failure (the provider down, AI restarted mid-run, the
// reports changed meanwhile) is asked again on the next tick.
const QUIET_FINAL = /^(brief\.nothing_cited$|policy\.|input\.)/;
// latest() reads this many briefs at most to fill its list past the ones with nothing grounded left.
const LATEST_SCAN = 1000;
// A live report: what a brief may rest on (the same rule as q.reports; `?` is the published_at cutoff).
const LIVE = (cluster) => `i.cluster_id = ${cluster} AND i.status = 'active' AND i.removed_at IS NULL AND (i.published_at IS NULL OR i.published_at <= ?)`;
// "id@sources_revision@upstream_updated_at" of each live report, sorted by id (parseLive): the first two parts are what a
// brief was written from (migrations/0012_brief_basis.sql); the last dates a correction for a brief stored without them.
const LIVE_SET = (cluster) => `(SELECT COALESCE(string_agg(i.id || '@' || i.sources_revision::text || '@' || COALESCE(i.upstream_updated_at, 0)::text, ',' ORDER BY i.id COLLATE "C"), '') FROM news_source_items i WHERE ${LIVE(cluster)})`;
// Distinct outlet names: never fewer than the independent outlets, so a cheap first filter; INDEPENDENCE decides.
const OUTLETS = (cluster) => `(SELECT count(DISTINCT i.outlet) FROM news_source_items i WHERE ${LIVE(cluster)})`;
// What independence is judged on, for each live report (independentOf).
const INDEPENDENCE_FIELDS = "json_build_object('id', i.id, 'source_key', i.source_key, 'canonical_url', i.canonical_url, 'outlet', i.outlet, 'duplicate_of', i.duplicate_of)";
const INDEPENDENCE = (cluster) => `(SELECT COALESCE(json_agg(${INDEPENDENCE_FIELDS} ORDER BY i.id COLLATE "C"), '[]'::json) FROM news_source_items i WHERE ${LIVE(cluster)})`;

const parse = (v, d) => { try { return typeof v === 'string' ? JSON.parse(v) : (v == null ? d : v); } catch { return d; } };
/** How many independent outlets reports come from: the rule a story's index gate uses (domain/publication.js support). */
const independentOf = (reports) => normalize.independentSources(Array.isArray(reports) ? reports : []).length;

// Breaking on /live: BREAKING_REPORTS or more reports in the last BREAKING_MS, from at least minOutlets independent
// outlets by independentOf, the count a brief's eyebrow names (plan 201). One entity's burst of releases is one outlet.
const BREAKING_MS = 2 * 3_600_000;
const BREAKING_REPORTS = 3;
/**
 * Whether a wire cluster's items (clusters.wire) are breaking at `now`. An item needs its source_key: without it
 * independentSources joins every such item into one outlet, so a missing field can only take the label away.
 */
function isBreaking(items, { now, minOutlets = 2 } = {}) {
    const recent = (Array.isArray(items) ? items : []).filter((i) => i && i.published_at && now - Date.parse(i.published_at) <= BREAKING_MS);
    if (recent.length < BREAKING_REPORTS) return false;
    const reports = recent.map((i) => ({ id: i.id, source_key: i.source_key, duplicate_of: i.duplicate_of, outlet: i.outlet, canonical_url: i.canonical_url || i.url }));
    return independentOf(reports) >= Math.max(1, Number(minOutlets) || 2);
}

function createBriefs({ store, ai, log = console, minOutlets = 2 }) {
    const MIN_OUTLETS = Math.max(1, Number(minOutlets) || 2);
    const db = store.db;
    const q = {
        cluster: db.prepare("SELECT * FROM news_story_clusters WHERE id = ? AND status = 'open'"),
        reports: db.prepare("SELECT * FROM news_source_items WHERE cluster_id = ? AND status = 'active' AND removed_at IS NULL AND (published_at IS NULL OR published_at <= ?) ORDER BY published_at, first_seen_at, seq"),
        get: db.prepare('SELECT * FROM news_cluster_briefs WHERE cluster_id = ? AND kind = ? AND tone = ?'),
        put: db.prepare(`INSERT INTO news_cluster_briefs (cluster_id, kind, tone, headline, paragraphs, source_ids, gaps, run_id, model, stub, item_count, cluster_updated_at, created_at, source_basis)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (cluster_id, kind, tone) DO UPDATE SET headline = excluded.headline, paragraphs = excluded.paragraphs, source_ids = excluded.source_ids,
                gaps = excluded.gaps, run_id = excluded.run_id, model = excluded.model, stub = excluded.stub, item_count = excluded.item_count,
                cluster_updated_at = excluded.cluster_updated_at, created_at = excluded.created_at, source_basis = excluded.source_basis, check_repairs = 0, check_expires_at = NULL, check_lease_until = 0, check_dropped = false`),
        // The cluster's row, locked until the brief is written: an ingest or a split that changes its reports recomputes
        // this row in the same transaction, so it waits for the write, or the write waits for it and sees its reports.
        lock: db.prepare("SELECT id, updated_at FROM news_story_clusters WHERE id = ? AND status = 'open' FOR UPDATE"),
        reviewLatest: db.prepare('SELECT * FROM news_brief_reviews WHERE cluster_id = ? AND kind = ? AND tone = ? ORDER BY id DESC LIMIT 1'),
        editorRejections: db.prepare("SELECT count(*)::int AS n FROM news_brief_reviews WHERE cluster_id = ? AND kind = 'summary' AND tone = 'neutral' AND reviewer_kind = 'ai_editor' AND decision = 'rejected'"),
        reviewByKind: db.prepare('SELECT DISTINCT ON (reviewer_kind) * FROM news_brief_reviews WHERE cluster_id = ? AND kind = ? AND tone = ? ORDER BY reviewer_kind, id DESC'),
        reviewInsert: db.prepare(`INSERT INTO news_brief_reviews (cluster_id, kind, tone, brief_created_at, reviewer, reviewer_kind, decision, note, reviewed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`),
        pending: db.prepare(`SELECT b.*, c.label, c.window_end, c.updated_at AS cluster_updated_at_now, ${OUTLETS('c.id')} AS outlets, ${INDEPENDENCE('c.id')} AS independence, ${LIVE_SET('c.id')} AS live_now
            FROM news_cluster_briefs b JOIN news_story_clusters c ON c.id = b.cluster_id
            WHERE b.kind = 'summary' AND b.tone = 'neutral' AND b.stub = false AND c.status = 'open'
            ORDER BY b.created_at, b.cluster_id LIMIT 1000`),
        latest: db.prepare(`SELECT * FROM (SELECT b.*, c.label, c.window_end, ${OUTLETS('c.id')} AS outlets, ${INDEPENDENCE('c.id')} AS independence, ${LIVE_SET('c.id')} AS live_now
              FROM news_cluster_briefs b JOIN news_story_clusters c ON c.id = b.cluster_id
             WHERE b.kind = 'summary' AND b.tone = 'neutral' AND b.stub = false AND c.status = 'open') x
            WHERE x.outlets >= ? ORDER BY x.window_end DESC, x.created_at DESC, x.cluster_id LIMIT ? OFFSET ?`),
        // Open clusters active in the window with at least MIN_REPORTS live reports, newest activity first.
        due: db.prepare(`SELECT c.id, c.updated_at, count(i.id) AS n, string_agg(i.id || '@' || i.sources_revision::text || '@' || COALESCE(i.upstream_updated_at, 0)::text, ',' ORDER BY i.id COLLATE "C") AS live, json_agg(${INDEPENDENCE_FIELDS}) AS independence FROM news_story_clusters c JOIN news_source_items i ON i.cluster_id = c.id AND i.status = 'active' AND i.removed_at IS NULL AND (i.published_at IS NULL OR i.published_at <= ?)
            WHERE c.status = 'open' AND c.window_end >= ? GROUP BY c.id, c.updated_at, c.window_end HAVING count(i.id) >= ? AND count(DISTINCT i.outlet) >= ? ORDER BY c.window_end DESC LIMIT 200`),
        // Plan 201: neutral summaries of open clusters quiet for longer than the window (`due` never reads them) whose
        // reports changed after the brief was written: a report withdrawn, moved or corrected leaves the cluster's
        // window_end where it was. A brief with source_basis compares it with its live reports now (a change in the same
        // millisecond as the brief counts too); one stored before it, by the cluster's clock. sweep() keeps those whose
        // cited reports are gone or revised. Only those with a report of its basis gone or at another revision, and with
        // MIN_REPORTS live reports from MIN_OUTLETS outlet names, are read: what the sweep would skip for good never
        // fills a page. Read a page at a time (sweepQuiet).
        quiet: db.prepare(`SELECT * FROM (SELECT b.*, c.updated_at AS cluster_updated_at_now, ${OUTLETS('c.id')} AS outlets,
                (SELECT count(*) FROM news_source_items i WHERE ${LIVE('c.id')}) AS reports_now, ${INDEPENDENCE('c.id')} AS independence, ${LIVE_SET('c.id')} AS live_now
              FROM news_cluster_briefs b JOIN news_story_clusters c ON c.id = b.cluster_id
             WHERE b.kind = 'summary' AND b.tone = 'neutral' AND b.stub = false AND c.status = 'open'
               AND (c.window_end IS NULL OR c.window_end < ?)
               AND CASE WHEN b.source_basis IS NULL THEN b.cluster_updated_at IS DISTINCT FROM c.updated_at
                        ELSE EXISTS (SELECT 1 FROM unnest(string_to_array(b.source_basis, ',')) AS w(x)
                                      WHERE w.x NOT IN (SELECT i.id || '@' || i.sources_revision::text FROM news_source_items i WHERE ${LIVE('c.id')})) END) x
            WHERE x.reports_now >= ? AND x.outlets >= ?
            ORDER BY x.cluster_updated_at_now DESC, x.cluster_id LIMIT ? OFFSET ?`),
    };
    // Quiet stories already tried at this state of their cluster (cluster id -> its updated_at and live reports then,
    // each at its revision, so two changes within one millisecond are two states): a run that made
    // nothing (no cited text, a policy refusal) is not asked again until the cluster changes. AI being down is not a try.
    const quietTried = new Map();

    // A report as the AI client sends it (clients/ai.js run), in citation order.
    const asSource = (r) => ({ id: r.id, sources_item_id: r.sources_item_id, headline: r.headline, url: r.canonical_url, outlet: r.outlet,
        authors: parse(r.authors, []), published_at: r.published_at, retrieved_at: r.retrieved_at, summary: r.summary });
    const cutoffNow = () => new Date(store.now() + 24 * 3_600_000).toISOString();
    /** What a brief rests on: "id@sources_revision" of each live report, sorted by id (the SQL BASIS gives the same). */
    const basisOf = (reports) => reports.map((r) => `${r.id}@${r.sources_revision}`).sort().join(',');
    /** The cluster's live reports as id -> { rev, at } (at: when Sources last corrected it; 0 when never). */
    const liveOf = (reports) => new Map(reports.map((r) => [String(r.id), { rev: String(r.sources_revision), at: Number(r.upstream_updated_at) || 0 }]));
    /** The same from LIVE_SET's "id@rev@at,…". */
    const parseLive = (s) => new Map(String(s || '').split(',').filter(Boolean).map((x) => {
        const [id, rev, at] = x.split('@');
        return [id, { rev: String(rev), at: Number(at) || 0 }];
    }));
    const basisOfLive = (live) => [...live].map(([id, x]) => `${id}@${x.rev}`).sort().join(',');

    /**
     * Whether a stored brief is current: written from exactly the cluster's live reports now, each at the revision it
     * has now, while the cluster was as it is. A report withdrawn, moved to another story, no longer eligible, replaced
     * by another (the count unchanged) or corrected under the same id makes it stale (plan 201): it is written again,
     * and an approval of it no longer indexes it. A clock tick is not needed to notice any of these. A brief written
     * before source_basis was stored compares by its report ids, and a report Sources corrected at or after the brief
     * was written (upstream_updated_at) makes it stale too: its revision then is not known, so any later one may differ.
     */
    function current(row, live, clusterUpdatedAt) {
        if (!row || Number(row.cluster_updated_at) !== Number(clusterUpdatedAt)) return false;
        if (row.source_basis != null) return row.source_basis === basisOfLive(live);
        const ids = [...live.keys()].sort();
        const was = parse(row.source_ids, []).map(String).sort();
        if (Number(row.item_count) !== ids.length || was.join(',') !== ids.join(',')) return false;
        return ![...live.values()].some((x) => x.at >= Number(row.created_at));
    }

    /** The stored brief, and whether it still matches its cluster. */
    async function get(clusterId, { kind = 'summary', tone = 'neutral' } = {}) {
        const cluster = await q.cluster.get(clusterId);
        if (!cluster) return null;
        const reports = await q.reports.all(cluster.id, cutoffNow());
        const row = await q.get.get(cluster.id, kind, tone);
        const outlets = independentOf(reports);
        const live = liveOf(reports);
        const brief = row ? ground(shape(row), live, row.source_basis) : null;
        // A brief citing a report that is gone or corrected is not current, whatever the counts say: an old approval no
        // longer holds.
        return { cluster, reports, brief, fresh: current(row, live, cluster.updated_at) && !(brief && (brief.withdrawn || brief.corrected)), outlets, enough: outlets >= MIN_OUTLETS, minOutlets: MIN_OUTLETS };
    }

    function shape(row) {
        return {
            cluster_id: row.cluster_id, kind: row.kind, tone: row.tone, headline: row.headline || null,
            paragraphs: row.check_dropped ? [] : parse(row.paragraphs, []), source_ids: parse(row.source_ids, []), gaps: parse(row.gaps, []),
            run_id: row.run_id || null, model: row.model || null, stub: Boolean(row.stub), item_count: Number(row.item_count), created_at: Number(row.created_at),
        };
    }

    /**
     * Plan 201: a brief shows only what still rests on its cluster's live reports as they are now. When a report it was
     * written from is removed upstream (a takedown, a licence withdrawn), leaves the cluster (a split that repairs a
     * mixed one) or is corrected under the same id (its revision is not the one in source_basis; for a brief stored
     * without source_basis, Sources corrected it at or after the brief was written), every paragraph citing it is held
     * back, and so are the headline and the list of what the AI left out, which were written with that text in view.
     * Paragraphs citing only unchanged reports stay. Nothing is rewritten here, so this holds while OpenVibe.AI is
     * unavailable too: the next run writes it again from what is there. `withdrawn` counts the reports gone,
     * `corrected` those revised since, `held` the paragraphs held back.
     */
    function ground(brief, live, sourceBasis = null) {
        const wrote = sourceBasis == null ? null
            : new Map(String(sourceBasis).split(',').filter(Boolean).map((x) => [x.slice(0, x.lastIndexOf('@')), x.slice(x.lastIndexOf('@') + 1)]));
        const cited = [...new Set([...brief.source_ids, ...brief.paragraphs.flatMap((p) => p.sources || [])].map(String))];
        const gone = cited.filter((id) => !live.has(id));
        const corrected = cited.filter((id) => live.has(id) && (wrote ? wrote.get(id) !== live.get(id).rev : live.get(id).at >= Number(brief.created_at)));
        if (!gone.length && !corrected.length) return { ...brief, withdrawn: 0, corrected: 0, held: 0 };
        const hold = new Set([...gone, ...corrected]);
        const kept = brief.paragraphs.filter((p) => (p.sources || []).length && p.sources.every((id) => !hold.has(String(id))));
        return { ...brief, headline: null, paragraphs: kept, gaps: [], withdrawn: gone.length, corrected: corrected.length, held: brief.paragraphs.length - kept.length };
    }

    const reviewShape = (r) => (r ? { id: Number(r.id), clusterId: r.cluster_id, kind: r.kind, tone: r.tone, briefCreatedAt: Number(r.brief_created_at), reviewer: r.reviewer, reviewerKind: r.reviewer_kind === reviewKind.AI_EDITOR ? reviewKind.AI_EDITOR : reviewKind.PERSON, decision: r.decision, note: r.note, automaticCheck: r.automatic_check || null, reviewedAt: Number(r.reviewed_at) } : null);

    /**
     * The AI editor records a review as itself: a first-party service principal (svc:…) with no
     * person named, holding news.review.ai_editor. A service acting for a person is that person.
     */
    function isAiEditor(viewer) {
        if (!viewer || viewer.kind !== 'service' || viewer.subject || !/^svc:/.test(String(viewer.service))) return false;
        return checkCapability(viewer.claims, CAPABILITIES.REVIEW_AI_EDITOR).allowed;
    }

    /** The latest review of one brief (any decision), or null. */
    async function reviewOf(clusterId, { kind = 'summary', tone = 'neutral' } = {}) {
        return reviewShape(await q.reviewLatest.get(clusterId, kind, tone));
    }

    /** The review of each kind for one brief: { person, ai_editor }. */
    async function reviewsOf(clusterId, { kind = 'summary', tone = 'neutral' } = {}) {
        const out = { person: null, ai_editor: null };
        for (const row of await q.reviewByKind.all(clusterId, kind, tone)) {
            out[row.reviewer_kind === reviewKind.AI_EDITOR ? reviewKind.AI_EDITOR : reviewKind.PERSON] = reviewShape(row);
        }
        return out;
    }

    /** An approval counts only for the exact brief it reviewed (a remake changes created_at). */
    function isApproved(brief, review) {
        return Boolean(brief && review && review.decision === 'approved' && review.reviewerKind === 'ai_editor' && review.automaticCheck?.policy === 'publication-check-1' && Number(review.briefCreatedAt) === Number(brief.created_at));
    }

    /**
     * A review of a brief: a signed-in person's, or the AI editor's (a svc:… principal acting as
     * itself with news.review.ai_editor). The review log is the audit.
     */
    async function review(viewer, clusterId, { kind = 'summary', tone = 'neutral', decision, note = null } = {}) {
        const aiEditor = isAiEditor(viewer);
        if (!aiEditor && (!viewer || viewer.kind !== 'user' || !viewer.subject)) throw Object.assign(new Error('Only a signed-in person (or the AI editor) can review a brief'), { code: 'review.person_required', status: 403 });
        if (!KINDS.includes(kind) || !TONES.includes(tone)) throw Object.assign(new Error('kind or tone not known'), { code: 'brief.invalid', status: 422 });
        if (decision !== 'approved' && decision !== 'rejected') throw Object.assign(new Error('decision is approved or rejected'), { code: 'review.invalid_decision', status: 422 });
        const got = await get(clusterId, { kind, tone });
        if (!got || !got.brief) throw Object.assign(new Error('No such brief'), { code: 'brief.not_found', status: 404 });
        if (got.brief.stub || !got.enough) throw Object.assign(new Error('This brief is not shown to readers'), { code: 'brief.not_public', status: 422 });
        const row = await q.reviewInsert.get(String(clusterId), kind, tone, Number(got.brief.created_at),
            aiEditor ? viewer.service : viewer.subject, aiEditor ? reviewKind.AI_EDITOR : reviewKind.PERSON,
            decision, note == null ? null : String(note).slice(0, 2000), store.now());
        return reviewShape(row);
    }

    /**
     * Every current brief nobody has reviewed yet, oldest first: what the reviewer queue lists. An
     * ai_editor decision is named in `reviewed`: its approval publishes and indexes the brief and
     * leaves the queue; its rejection stays until a person decides.
     */
    async function pendingReviews() { return []; }

    /** Reviewed briefs that still match their review, newest review first, for the sitemap. */
    async function reviewed(limit = 1000) {
        const out = [];
        const cutoff = cutoffNow();
        for (const row of await q.pending.all(cutoff, cutoff, cutoff)) {
            if (Number(row.outlets) < MIN_OUTLETS || independentOf(parse(row.independence, [])) < MIN_OUTLETS) continue;
            if (!current(row, parseLive(row.live_now), row.cluster_updated_at_now)) continue;
            const brief = shape(row);
            const review = await reviewOf(row.cluster_id);
            if (!isApproved(brief, review)) continue;
            out.push({ ...brief, label: row.label, window_end: Number(row.window_end), review });
            if (out.length >= limit) break;
        }
        return out.sort((a, b) => b.review.reviewedAt - a.review.reviewedAt);
    }

    /** Make (or remake) one brief. Throws the AI client's error when the run fails; makes nothing without cited text. */
    async function make(clusterId, { kind = 'summary', tone = 'neutral', followMs = null, repair = null } = {}) {
        if (!ai || !ai.enabled) throw Object.assign(new Error('OpenVibe.AI is not configured on this server'), { code: 'ai.not_configured', status: 503 });
        if (!KINDS.includes(kind) || !TONES.includes(tone)) throw Object.assign(new Error('kind or tone not known'), { code: 'brief.invalid', status: 422 });
        const cluster = await q.cluster.get(clusterId);
        if (!cluster) throw Object.assign(new Error('No such cluster'), { code: 'cluster.not_found', status: 404 });
        const reports = await q.reports.all(cluster.id, cutoffNow());
        if (!reports.length) throw Object.assign(new Error('This cluster has no live reports'), { code: 'brief.no_reports', status: 422 });
        const outlets = independentOf(reports);
        if (kind === 'summary' && outlets < MIN_OUTLETS) throw Object.assign(new Error(`Only ${outlets === 1 ? 'one independent outlet has' : `${outlets} independent outlets have`} reported this; a summary needs ${MIN_OUTLETS}`), { code: 'brief.too_few_outlets', status: 422 });
        if (kind === 'perspectives' && outlets < 2) throw Object.assign(new Error('Comparing how outlets frame it needs two outlets or more'), { code: 'brief.one_outlet', status: 422 });
        const workflow = repair ? 'news.repair_brief' : kind === 'perspectives' ? 'news.compare_perspectives' : 'news.summarize_story';
        const result = await ai.run(workflow, { topic: cluster.label, tone: kind === 'summary' ? tone : null, sources: reports.map(asSource), followMs, ...(repair ? { headline: repair.headline || cluster.label, paragraphs: repair.paragraphs, reason: repair.reason } : {}) });
        if (repair && (result.stub || !result.workflow?.model)) throw Object.assign(new Error('Repair has no real writer provenance'), { code: 'publication.repair_unverified' });
        const ids = reports.map((r) => r.id);
        const draft = draftFromOutput(workflow, result.output, ids);
        if (repair) draft.headline = repair.headline || cluster.label;
        if (repair && draft.gaps.length) throw Object.assign(new Error('Repair left unsupported text'), { code: 'publication.repair_incomplete' });
        if (!draft.paragraphs.length) throw Object.assign(new Error('The AI run returned no cited text; no brief was made'), { code: 'brief.nothing_cited', status: 422 });
        // Stored only if the reports are still the ones the run was given (plan 201): a run that started before a report
        // was withdrawn, moved or corrected, and finishes after a newer run wrote the brief, never overwrites it.
        const basis = basisOf(reports);
        const stored = await store.tx(async () => {
            if (!await q.lock.get(cluster.id)) return false;
            if (basisOf(await q.reports.all(cluster.id, cutoffNow())) !== basis) return false;
            // A new text always has a new created_at, even within the same millisecond: a review counts only for the
            // created_at it names (isApproved), so an approval of the text it replaces never carries over.
            const prev = await q.get.get(cluster.id, kind, tone);
            if (repair && (!prev || Number(prev.created_at) !== repair.createdAt || Number(prev.check_repairs) >= 1 || Number(prev.check_lease_until) !== repair.lease || repair.lease <= store.now())) return false;
            const at = Math.max(store.now(), prev ? Number(prev.created_at) + 1 : 0);
            await q.put.run(cluster.id, kind, tone, draft.headline, JSON.stringify(draft.paragraphs), JSON.stringify(ids), JSON.stringify(draft.gaps),
                result.runId, (result.workflow && result.workflow.model) || null, Boolean(result.stub), reports.length, Number(cluster.updated_at), at, basis);
            if (repair) await db.prepare('UPDATE news_cluster_briefs SET check_repairs = 1 WHERE cluster_id = ? AND kind = ? AND tone = ?').run(cluster.id, kind, tone);
            return true;
        });
        if (!stored) throw Object.assign(new Error('The reports changed while this was being written, so it was not kept. Ask again to write it from the reports as they are now.'), { code: 'brief.sources_changed', status: 409 });
        return get(cluster.id, { kind, tone });
    }

    /**
     * Plan 201: the briefs of stories quiet for longer than SWEEP_WINDOW_MS that cite a report since withdrawn, moved to
     * another story or corrected. Their held-back text (ground()) is otherwise never written again, as no new report
     * brings the story back into the window. Only a brief that exists is rewritten (a quiet story never gets a first
     * one), and only while enough reports from enough independent outlets are left: below that, the page and the lists
     * already drop it. `limit` counts the runs asked for, made or not, so failing runs never take more of a tick.
     * Returns { made, aiDown }.
     */
    async function sweepQuiet(limit) {
        let made = 0;
        let tries = 0;
        if (limit <= 0) return { made, aiDown: false };
        const cutoff = cutoffNow();
        if (quietTried.size > QUIET_TRIED_MAX) quietTried.clear();
        for (let offset = 0; tries < limit && offset < QUIET_SCAN; offset += QUIET_PAGE) {
            const rows = await q.quiet.all(cutoff, cutoff, cutoff, cutoff, store.now() - SWEEP_WINDOW_MS, cutoff, MIN_REPORTS, MIN_OUTLETS, QUIET_PAGE, offset);
            for (const row of rows) {
                if (tries >= limit) break;
                const live = parseLive(row.live_now);
                if (live.size < MIN_REPORTS || independentOf(parse(row.independence, [])) < MIN_OUTLETS) continue;
                const held = ground(shape(row), live, row.source_basis);
                if (!held.withdrawn && !held.corrected) continue;
                const state = `${row.cluster_updated_at_now}|${row.live_now}`;
                if (quietTried.get(row.cluster_id) === state) continue;
                tries += 1;
                try {
                    await make(row.cluster_id, { kind: 'summary', tone: 'neutral' });
                    made += 1;
                    quietTried.set(row.cluster_id, state);
                } catch (err) {
                    (log.warn || log.log)(`[News] brief for quiet ${row.cluster_id}: ${err.code || err.message}`);
                    if (String(err.code || '').startsWith('ai.')) return { made, aiDown: true };   // try again next tick
                    if (QUIET_FINAL.test(String(err.code || ''))) quietTried.set(row.cluster_id, state);
                }
            }
            if (rows.length < QUIET_PAGE) break;
        }
        return { made, aiDown: false };
    }

    /**
     * The sweep: neutral summaries for the busiest recent clusters that have none, or a stale one, and first the briefs
     * of quiet stories resting on a report withdrawn or corrected since (sweepQuiet), at most half the tick.
     */
    async function sweep({ limit = SWEEP_PER_TICK } = {}) {
        if (!ai || !ai.enabled) return 0;
        const quiet = await sweepQuiet(Math.min(limit, Math.max(1, Math.floor(limit * QUIET_SHARE))));
        if (quiet.aiDown) return quiet.made;
        let made = quiet.made;
        for (const c of await q.due.all(cutoffNow(), store.now() - SWEEP_WINDOW_MS, MIN_REPORTS, MIN_OUTLETS)) {
            if (made >= limit) break;
            if (independentOf(parse(c.independence, [])) < MIN_OUTLETS) continue;
            const row = await q.get.get(c.id, 'summary', 'neutral');
            if (current(row, parseLive(c.live), c.updated_at)) continue;
            try { await make(c.id, { kind: 'summary', tone: 'neutral' }); made += 1; } catch (err) {
                (log.warn || log.log)(`[News] brief for ${c.id}: ${err.code || err.message}`);
                if (String(err.code || '').startsWith('ai.')) break;   // AI is down or refusing: try again next tick
            }
        }
        return made;
    }

    /**
     * News' AI editor (12-09): OpenVibe.AI's news.review_brief checks one current neutral summary against the reports
     * it cites and the verdict is recorded as an ai_editor review of that exact text (review-kind.js: an approval
     * indexes the brief with its automatic-check date; one failed repair is held for 30 days). The
     * stub provider's synthetic verdict is never recorded. Returns the review, or null when there was nothing to check.
     */
    async function editorReview(clusterId) {
        const got = await get(clusterId, { kind: 'summary', tone: 'neutral' });
        if (!got?.brief) return null;
        const stamp = got.brief.created_at;
        const lease = store.now() + 15 * 60000;
        const claimed = await db.prepare(`UPDATE news_cluster_briefs SET check_lease_until = ?
            WHERE cluster_id = ? AND kind = 'summary' AND tone = 'neutral' AND created_at = ?
            AND check_lease_until <= ? AND check_expires_at IS NULL AND NOT check_dropped RETURNING *`).get(lease, clusterId, stamp, store.now());
        if (!claimed) return null;
        const at = new Map(got.reports.map((r, i) => [r.id, i]));
        const paragraphs = got.brief.paragraphs.map((p) => ({ text: p.text, citations: (p.sources || []).map((id) => at.get(id)).filter(Number.isInteger) }));
        const save = async (decision, note, evidence = null) => store.tx(async () => {
            if (!await q.lock.get(clusterId)) return null;
            const row = await q.get.get(clusterId, 'summary', 'neutral');
            if (!row || Number(row.created_at) !== stamp || Number(row.check_lease_until) !== lease || lease <= store.now() ||
                (decision === 'approved' && !current(row, liveOf(await q.reports.all(clusterId, cutoffNow())), got.cluster.updated_at))) return null;
            const review = await db.prepare(`INSERT INTO news_brief_reviews
                (cluster_id, kind, tone, brief_created_at, reviewer, reviewer_kind, decision, note, reviewed_at, automatic_check)
                VALUES (?, 'summary', 'neutral', ?, ?, 'ai_editor', ?, ?, ?, ?::jsonb) RETURNING *`)
                .get(clusterId, stamp, EDITOR_PRINCIPAL, decision, String(note || '').slice(0, 2000), store.now(), evidence ? JSON.stringify(evidence) : null);
            await db.prepare(`UPDATE news_cluster_briefs SET check_lease_until = 0, check_expires_at = ?
                WHERE cluster_id = ? AND kind = 'summary' AND tone = 'neutral' AND created_at = ?`)
                .run(decision === 'rejected' ? store.now() + 30 * 86400000 : null, clusterId, stamp);
            return reviewShape(review);
        });
        const repair = async (reason) => {
            if (!Number(claimed.check_repairs)) {
                try {
                    await make(clusterId, { repair: { createdAt: stamp, lease, headline: got.brief.headline, paragraphs, reason } });
                    return { decision: 'repaired' };
                } catch (err) {
                    if (!/^(policy|publication|input|output|brief)\./.test(err.code || '')) throw err;
                    reason += ` Repair failed: ${err.code}.`;
                }
            }
            return save('rejected', reason);
        };
        try {
            if (!got.enough) {
                return await save('rejected', 'The complete brief no longer has enough current, verifiable source reports. It remains out of search and expires after 30 days.');
            }
            if (got.brief.stub || !got.fresh || !got.brief.paragraphs.length) return await repair('The brief needs to be remade from its current source reports.');
            if (!got.brief.model) return await repair('The original writer model is unknown. Remake with recorded provenance before checking.');
            const other = await q.pending.all(cutoffNow(), cutoffNow(), cutoffNow());
            const text = (r) => parse(r.paragraphs, []).map((p) => p.text).join(' ');
            const ownText = paragraphs.map((p) => p.text).join(' ');
            const others = other.filter((r) => r.cluster_id !== clusterId);
            if (others.some((r) => plainText(text(r)) === plainText(ownText))) return await repair('This is a copy of an existing brief.');
            const words = new Set(plainText(got.brief.headline + ' ' + ownText).split(' '));
            others.sort((a, b) => plainText(text(b)).split(' ').reduce((n, w) => n + Number(words.has(w)), 0) - plainText(text(a)).split(' ').reduce((n, w) => n + Number(words.has(w)), 0));
            const result = await ai.run('news.review_brief', { topic: got.cluster.label, headline: got.brief.headline, paragraphs,
                sources: got.reports.map(asSource), automatic: true, writer_model: got.brief.model,
                existing_pages: others.slice(0, 20).map((r) => ({ title: r.headline || r.label, text: parse(r.paragraphs, []).map((p) => p.text).join(' ').slice(0, 4000) })) });
            if (result.stub) return null;
            const out = result.output || {};
            const evidence = out.automatic_check;
            const problems = (out.problems || []).map((p) => String(p.text || '').slice(0, 300)).filter(Boolean);
            const note = [out.note, ...problems].filter(Boolean).join('\n');
            if (out.decision === 'approved' && !problems.length && !out.gaps?.length && evidence?.policy === 'publication-check-1' &&
                modelKey(evidence.writer_model) === modelKey(got.brief.model) && modelKey(evidence.reader_model) && modelKey(evidence.reader_model) !== modelKey(got.brief.model) && evidence.sources?.length === got.reports.length) {
                return await save('approved', note, evidence);
            }
            return await repair(note || 'The independent automatic check did not pass.');
        } catch (err) {
            if (/^(policy|publication|input|output)\./.test(err?.code || '')) return await repair(`Automatic check failed: ${err.code}.`);
            throw err;
        } finally {
            await db.prepare(`UPDATE news_cluster_briefs SET check_lease_until = ? WHERE cluster_id = ? AND kind = 'summary'
                AND tone = 'neutral' AND created_at = ? AND check_lease_until = ?`).run(store.now() + 60000, clusterId, stamp, lease);
        }
    }

    async function editorSweep({ limit = EDITOR_PER_TICK } = {}) {
        // Expiry is independent of model availability. Keep the audit and source reports; drop the failing text.
        await db.prepare(`UPDATE news_cluster_briefs SET check_dropped = true, paragraphs = '[]', headline = NULL
            WHERE check_expires_at <= ? AND NOT check_dropped`).run(store.now());
        if (!ai?.enabled || !(ai.WORKFLOWS || []).includes('news.review_brief')) return 0;
        let done = 0;
        let tried = 0;
        for (const row of await q.pending.all(cutoffNow(), cutoffNow(), cutoffNow())) {
            if (tried >= limit) break;
            if (row.check_dropped || row.check_expires_at || Number(row.check_lease_until) > store.now()) continue;
            if (isApproved(shape(row), await reviewOf(row.cluster_id))) continue;
            tried++;
            try { if (await editorReview(row.cluster_id)) done += 1; }
            catch (err) {
                (log.warn || log.log)(`[News] automatic check on ${row.cluster_id}: ${err.code || err.message}`);
                if (String(err.code || '').startsWith('ai.')) break;
            }
        }
        return done;
    }

    /**
     * The newest briefs, each showing only what rests on its live reports. A brief with nothing left that does is not
     * listed (plan 201; its page says why) and the next one takes its place: the list is read a page at a time until it
     * has `limit` briefs, at most LATEST_SCAN read.
     */
    async function latest(limit = 12) {
        const want = Math.max(0, Math.floor(Number(limit) || 0));
        const page = Math.max(want, 50);
        const cutoff = cutoffNow();
        const out = [];
        for (let offset = 0; out.length < want && offset < LATEST_SCAN; offset += page) {
            const rows = await q.latest.all(cutoff, cutoff, cutoff, MIN_OUTLETS, page, offset);
            for (const r of rows) {
                const outlets = independentOf(parse(r.independence, []));
                if (outlets < MIN_OUTLETS) continue;
                const b = { ...ground(shape(r), parseLive(r.live_now), r.source_basis), label: r.label, window_end: Number(r.window_end), outlets };
                if (b.paragraphs.length) out.push(b);
                if (out.length >= want) break;
            }
            if (rows.length < page) break;
        }
        return out;
    }

    return { TONES, TONE_TEXT, KINDS, MIN_REPORTS, MIN_OUTLETS, EDITOR_PRINCIPAL, get, make, sweep, editorReview, editorSweep, latest, review, reviewOf, reviewsOf, isApproved, pendingReviews, reviewed };
}

module.exports = { createBriefs, TONES, TONE_TEXT, MIN_REPORTS, BREAKING_REPORTS, independentOf, isBreaking };
