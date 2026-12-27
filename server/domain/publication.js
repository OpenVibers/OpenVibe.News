'use strict';

/**
 * Publication mechanics shared by the routes, the worker and ingestion:
 *   - canonical paths and URLs
 *   - the indexability gate (openvibe-publishing/seo) with News' editorial policy
 *   - the Search document and the publication events (openvibe-publishing/index-hooks), enqueued
 *     in the same transaction as the change through the SDK outbox
 *
 * News' gate policy: at least NEWS_MIN_INDEPENDENT_SOURCES (2) independent sources, at least 40
 * words. The sources counted are the Sources items the published revision's paragraphs cite and
 * that are still live upstream, grouped by normalize.independentSources: items from the same Sources
 * source, the same publisher's domain, the same outlet, or copies of the same original report are
 * one source. A story on fewer is still published and readable, but noindex ('unsourced'), so it
 * stays out of sitemaps. A paragraph whose every source was removed upstream counts as an
 * unsupported claim (noindex until an editor revises); a retraction is noindex; AI-generated text
 * is hidden until a person reviews it.
 *
 * Search receives ONLY published (not retracted), listable stories. Everything else is a tombstone,
 * so a retraction or an unpublish removes the old copy; a story that was never indexed gets no tombstone.
 */
const seo = require('openvibe-publishing/seo');
const hooks = require('openvibe-publishing/index-hooks');
const authorship = require('openvibe-publishing/authorship');
const reviewKind = require('./review-kind');
const { createPublication: createPublicationGlue } = require('openvibe-publishing/publication');
const { normalize } = require('openvibe-publishing/ingest');

// Publishing defaults to optional AI review; News requires it for both publication and indexing.
const EDITORIAL_REVIEW = Object.freeze({ requireAiReview: true });
// minSources counts independent sources; config.indexing.minIndependentSources overrides it.
const POLICY = Object.freeze({ minWords: 40, requireSources: true, minSources: 2, ...EDITORIAL_REVIEW });
const OWNER = 'news';

/**
 * AI-assisted text (hybrid: a person edited an AI draft) is held like AI-generated text: hidden
 * from indexes and not publishable until a person or the AI editor records an approving review of
 * that revision.
 */
function gateAuthorship(rec, review) {
    const reviewed = reviewKind.isAiEditorReview(review);
    return { authorship: { mode: rec.mode === 'hybrid' ? 'ai' : rec.mode, reviewed }, ...(rec.stubProvider ? { stubProvider: true } : {}) };
}
function canPublish(rec, review) {
    if (rec.mode === 'hybrid' && !reviewKind.isAiEditorReview(review)) return { ok: false, reason: 'ai_assisted_unreviewed' };
    if (authorship.needsReview(rec, EDITORIAL_REVIEW) && !reviewKind.isAiEditorReview(review)) return { ok: false, reason: rec.mode === 'ai' ? 'ai_generated_unreviewed' : 'stub_provider' };
    return { ok: true, reason: null };
}
/**
 * The disclosure at the item, with the review of each kind (a person's, the AI editor's, both):
 * "Checked by OpenVibe's AI editor on 2026-11-06" is never "Reviewed by a person".
 */
function disclosure(rec, kinds = { person: null, ai_editor: null }) {
    const d = rec ? authorship.disclosure(rec, null) : null;
    if (!d) return null;
    if (['ai', 'hybrid'].includes(rec?.mode)) {
        const label = reviewKind.aiEditorLabel(kinds.ai_editor);
        return { ...d, long: label || 'Written with AI; automatic check pending.', reviewed: Boolean(label) };
    }
    const person = reviewKind.isPersonReview(kinds.person);
    const ai = reviewKind.aiEditorLabel(kinds.ai_editor);
    const hybrid = rec.mode === 'hybrid';
    if (!person && !ai) {
        if (!hybrid) return { ...d, reviewed: false };   // the library says "not yet reviewed by a person"
        return { ...d, long: `${d.long.replace(/\.\s*$/, '')}. Not yet reviewed by a person.`, reviewed: false };
    }
    const base = d.long.replace(/,\s*(?:not yet )?reviewed by a person\.?\s*$/, '').replace(/\.\s*$/, '');
    let long = base;
    if (person) long += hybrid ? '. Reviewed by a person.' : ', reviewed by a person.';
    if (ai) long += `${long.endsWith('.') ? ' ' : '. '}${ai}.`;
    return { ...d, long, reviewed: true };
}

function createPublication({ store, config, outbox, indexnow }) {
    const { db } = store;
    const policy = Object.freeze({ ...POLICY, minSources: (config.indexing && config.indexing.minIndependentSources) || POLICY.minSources });
    // The chassis owns the mechanics: the sequencer revision, the search.index-document@1 event, the
    // outbox write and the IndexNow ping — all on the caller's transaction handle (this product's
    // gate, document builder and canonical path stay here).
    const glue = createPublicationGlue({ owner: OWNER, sequencer: store.sequencer, outbox, baseUrl: config.baseUrl, indexnow, db, now: store.now });
    const storyById = db.prepare('SELECT * FROM news_stories WHERE id = ?');
    const itemById = db.prepare('SELECT * FROM news_source_items WHERE id = ?');
    const topicById = db.prepare('SELECT * FROM news_topics WHERE id = ?');

    const abs = (p) => seo.canonicalUrl(config.baseUrl, p);
    const storyPath = (story) => `/stories/${story.slug}`;
    const storyUrl = (story) => abs(storyPath(story));
    const topicPath = (topic) => `/topics/${topic.slug}`;
    const feedId = (story) => `tag:openvibe.news,2026:story/${story.id}`;   // stable across slug changes

    const authorshipOf = (rev) => (rev && rev.meta && rev.meta.authorship) || null;
    const reviewOf = async (story, rev) => (rev ? (await store.reviews.latestByKind(story.id, rev.number)).ai_editor : null);
    /** The review of each kind for one revision: { person, ai_editor }. */
    const reviewsOf = async (story, rev) => (rev ? await store.reviews.latestByKind(story.id, rev.number) : { person: null, ai_editor: null });
    const paragraphsOf = (rev) => (rev && rev.fields && Array.isArray(rev.fields.paragraphs) ? rev.fields.paragraphs : []);
    const snapshotOf = (rev) => (rev && rev.fields && Array.isArray(rev.fields.sources) ? rev.fields.sources : []);

    /** Live upstream state of every source a revision names: n → news_source_items row (or null). */
    async function liveSources(rev) {
        const out = new Map();
        for (const s of snapshotOf(rev)) out.set(s.n, await itemById.get(s.id) || null);
        return out;
    }

    /** What the revision rests on, against the live source records. */
    async function support(rev) {
        const live = await liveSources(rev);
        const alive = (n) => { const it = live.get(n); return Boolean(it && it.status !== 'removed'); };
        const cited = new Set();
        let unsupported = 0;
        for (const p of paragraphsOf(rev)) {
            const ns = Array.isArray(p.sources) ? p.sources : [];
            for (const n of ns) if (alive(n)) cited.add(n);
            if (!ns.some(alive)) unsupported++;
        }
        const groups = normalize.independentSources([...cited].map((n) => live.get(n)));
        return { citedLive: cited.size, independent: groups.length, groups, unsupported, live };
    }

    const plain = (rev) => (rev ? `${rev.fields.headline || ''}\n${paragraphsOf(rev).map((p) => p.text).join('\n')}` : '');

    function gateState(story, override) {
        const s = override || story.state;
        if (s === 'published' || s === 'retracted') return 'published';
        if (s === 'unpublished') return 'unpublished';
        return 'draft';
    }

    /** The gate's decision for a story at one revision (the published one by default). */
    async function decide(story, rev, { state } = {}) {
        const sup = await support(rev);
        const rec = authorshipOf(rev);
        const facts = {
            state: gateState(story, state),
            visibility: story.audience === 'public' ? 'public' : 'private',
            canonicalUrl: storyUrl(story),
            text: plain(rev),
            citationCount: sup.independent,
            unsupportedClaims: sup.unsupported,
            retracted: (state || story.state) === 'retracted',
            noindex: Boolean(story.noindex),
        };
        if (rec) Object.assign(facts, gateAuthorship(rec, await reviewOf(story, rev)));
        return seo.evaluate(facts, { policy, now: store.now() });
    }

    async function topicOf(story) { return story.topic_id ? await topicById.get(story.topic_id) : null; }

    /**
     * The index document as it would describe this story (for the product events), or a tombstone
     * when it is not published (or retracted).
     */
    async function documentFor(story, { forSearch }) {
        const rev = story.published_revision ? await store.revisions.get(story.id, story.published_revision) : null;
        const identity = { owner: OWNER, type: 'story', id: story.id, revision: 0 };
        if (!rev || story.state !== 'published') return { doc: hooks.tombstone(identity), decision: rev ? await decide(story, rev) : null };
        const decision = await decide(story, rev);
        if (forSearch && !decision.listable) return { doc: hooks.tombstone(identity), decision };
        const topic = await topicOf(story);
        const outlets = [...new Set(snapshotOf(rev).map((s) => s.outlet).filter(Boolean))].slice(0, 50);
        const citations = (await store.citations.forRevision(story.id, rev.number)).filter((c) => !c.anchor || !c.anchor.startsWith('t'));
        const seen = new Set();
        const uniqueCites = citations.filter((c) => { const k = c.sourceItemId || c.url; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 49);
        const doc = hooks.buildIndexDocument({
            ...identity,
            state: 'published',
            visibility: 'public',
            canonicalUrl: storyUrl(story),
            title: rev.fields.headline,
            summary: paragraphsOf(rev)[0] ? paragraphsOf(rev)[0].text : null,
            body: paragraphsOf(rev).map((p) => p.text).join('\n\n'),
            facets: { ...(topic ? { topic: topic.slug } : {}), outlets, sources: snapshotOf(rev).length },
            authorship: authorshipOf(rev),
            citations: uniqueCites,
            decision,
            publishedAt: story.first_published_at,
            updatedAt: rev.createdAt,
            language: 'en',
        });
        return { doc, decision };
    }

    /** Stamp and enqueue the Search document when it changed. Inside the caller's transaction. */
    async function syncIndex(story, { traceparent } = {}) {
        const { doc } = await documentFor(story, { forSearch: true });
        return await glue.index(store.db, { document: doc, page: storyPath(story), traceparent });
    }

    function snapshot(story) {
        return story ? { state: story.state, visibility: story.audience === 'public' ? 'public' : 'private', revision: story.published_revision, url: storyUrl(story) } : null;
    }

    /**
     * Emit the product event for a transition (news.story.published|updated|unpublished|retracted)
     * and re-sync Search. Inside the caller's transaction, after the row changed.
     */
    async function afterChange(before, storyId, { actor, traceparent, extra = {} } = {}) {
        const story = await storyById.get(storyId);
        const after = snapshot(story);
        let event = null;
        let decision = null;
        if (after.state === 'retracted' && (!before || before.state !== 'retracted')) {
            decision = await decide(story, await store.revisions.get(story.id, story.published_revision));
            event = await outbox.emit({
                event_type: 'news.story.retracted', version: 1, source: OWNER, actor: actorRef(actor),
                timestamp: new Date(store.now()).toISOString(),
                visibility: decision.listable ? 'public' : 'internal',
                subject: { type: 'story', id: story.id, revision: story.published_revision || 0 },
                payload: { canonical_url: storyUrl(story), publication_state: 'retracted', indexability: hooks.searchIndexability(decision), ...extra },
            }, { traceparent });
        } else {
            // A retracted story is still published (with its notice) for the product events.
            const norm = (s) => (s && s.state === 'retracted' ? { ...s, state: 'published' } : s);
            let action = hooks.actionFor(norm(before), norm(after));
            if (!action && before && before.state === 'published' && after.state === 'published' && before.url !== after.url) action = 'updated';
            if (action) {
                const { doc, decision: dec } = await documentFor(story, { forSearch: false });
                decision = dec;
                const topic = await topicOf(story);
                event = await glue.publication(store.db, {
                    type: 'story', action, id: story.id, revision: story.published_revision || 0,
                    actor: ['ai', 'hybrid'].includes(doc.authorship?.mode) ? actorRef({ kind: 'service', service: 'svc:news' }) : actorRef(actor), document: doc, decision, traceparent,
                    extra: { ...(topic ? { topic: topic.slug } : {}), ...extra },
                });
            }
        }
        // The chassis pings IndexNow inside syncIndex when the stamped document is an indexable page
        // that appeared or changed, or a page Search already had that went away; never a draft,
        // private or noindex page.
        await syncIndex(story, { traceparent });
        return { story, event };
    }

    return {
        POLICY: policy, OWNER, abs, storyPath, storyUrl, topicPath, feedId,
        authorshipOf, reviewOf, reviewsOf, paragraphsOf, snapshotOf, liveSources, support, decide, topicOf,
        documentFor, syncIndex, snapshot, afterChange, plain,
    };
}

/** Event actor from a viewer (or svc:news for the system). */
function actorRef(actor) {
    if (!actor) return { type: 'service', id: 'news' };
    if (typeof actor === 'string') return hooks.subjectRef(actor);
    if (actor.kind === 'user' && actor.subject) return { type: 'user', id: actor.subject };
    if (actor.kind === 'service') {
        if (actor.subject && actor.origin !== 'ai') return { type: 'user', id: actor.subject };
        return { type: 'service', id: String(actor.service || '').replace(/^svc:/, '') || 'unknown' };
    }
    if (actor.type && actor.id) return { type: actor.type, id: actor.id };
    return { type: 'service', id: 'news' };
}

module.exports = { createPublication, actorRef, POLICY, canPublish, disclosure, gateAuthorship };
