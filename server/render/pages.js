'use strict';

/**
 * Public pages (HTML bodies; layout.js wraps them). Everything a reader needs is in the HTML: the
 * text with its source numbers, the source table (factual fields from the sources, kept apart from
 * the editors' text), the timeline, perspectives, the correction history and any retraction or
 * upstream-change notice, then the story's OpenVibe.Community thread with a plain comment form.
 * Values are escaped by ssr.html unless wrapped in raw().
 */
const ssr = require('openvibe-publishing/ssr');

const { html: h, raw } = ssr;
const kit = require('openvibe-shared/kit');
const glyphs = require('openvibe-shared/glyphs');
const ovServe = require('openvibe-shared/serve');
const { independentOf } = require('../domain/briefs');
const { MISSING_SOURCE_KEY } = require('../domain/source-items');

const dateLabel = (v) => (v ? new Date(v).toISOString().slice(0, 10) : null);
const time = (v) => raw(ssr.timeTag(v == null ? null : new Date(v).toISOString(), { label: dateLabel(v) || undefined }));
// A source's link comes from a publisher through OpenVibe.Sources: only http(s) becomes a link (never javascript: or data:).
const httpHref = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; } };
// Views (openvibe-shared ov-views.js; the owner 12-25: "add the views feature to everything else"): a card names its
// item as news:<kind>:<id> (news:story, news:brief, the same ref wherever it is shown), and the place in its meta line
// fills itself with the eye and Media's public number; nothing is drawn while the number is unknown. An opened page
// is counted once through OpenVibeViews.open. Only an item everyone may read carries either: never a draft, a
// preview or a story its owner narrowed.
const viewCount = raw('<span class="news-views" data-ov-view-count></span>');
// The page's own open, run in the browser. A fresh load waits for the document (ov-views.js is deferred); a page that
// openvibe-shared boost.js swapped in runs this once the document is long ready, so it opens at once. One open per shown
// page (the element remembers it). Shared's open has no stop of its own: its visible-time clock ends on pagehide. So a
// shown counted page is left by a real page load: its links skip boost (data-no-boost on <html>, which boost.js checks
// with closest()), and Back or Forward to another address of this document reloads instead of swapping. A missing ref
// or client opens nothing; a client that throws leaves the page as it is.
function viewOpenClient() {
    var d = document, w = window;
    function go() {
        var e = d.querySelector('[data-ov-view-open]');
        if (!e || e.ovViewOpened) return;
        e.ovViewOpened = true;
        var s = e.getAttribute('data-ov-view-open') || '', a = s.indexOf(':'), b = s.indexOf(':', a + 1), v = w.OpenVibeViews;
        if (!v || typeof v.open !== 'function' || a < 1 || b <= a + 1) return;
        var here = w.location.pathname + w.location.search;
        d.documentElement.setAttribute('data-no-boost', '');
        w.addEventListener('popstate', function (ev) {
            if (w.location.pathname + w.location.search === here) return;
            ev.stopImmediatePropagation();
            w.location.reload();
        }, true);
        try { v.open({ service: s.slice(0, a), kind: s.slice(a + 1, b), id: s.slice(b + 1), site: 'news' }); } catch (x) { return; }
    }
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', go, { once: true });
    else go();
}
const VIEW_OPEN = `<script src="${ovServe.url('ov-views.js')}" defer></script><script>(${viewOpenClient})();</script>`;
/** The attributes of a page's own counted item, its open call beside them. */
const viewOpen = (ref) => h` data-ov-view="${ref}" data-ov-view-site="news" data-ov-view-open="${ref}"`;
const cites = (ns) => h`<sup class="cites">${ns.map((n, i) => h`${i ? ',' : ''}<a href="#source-${n}" aria-label="source ${n}">${n}</a>`)}</sup>`;

function storyListItem(it, i = null) {
    // On the front page a phone picks one story at a time (the owner's short-pages rule): each story carries the
    // index its chip picks. The index is a number, so it needs no quotes.
    // The lists read only Everyone's stories; a row that says otherwise is still not counted.
    const counted = it.story.audience === 'public';
    return h`<li${i == null ? '' : ` data-i=${i}`} class="story-item${it.retracted ? ' retracted' : ''}"${counted ? h` data-ov-view="news:story:${it.story.id}" data-ov-view-site="news"` : ''}>
<h2 class="story-item-title"><a href="${it.url}">${it.headline}</a>${it.retracted ? h` <span class="badge badge-retracted">Retracted</span>` : ''}</h2>
<p class="meta">${time(it.published_at)}${counted ? h` ${viewCount}` : ''}${it.topic ? h` · <a href="${it.topic.url}">${it.topic.name}</a>` : ''} · ${it.sourceCount} ${it.sourceCount === 1 ? 'source' : 'sources'}${it.outlets.length ? h` (${it.outlets.join(', ')})` : ''}</p>
${it.lede ? h`<p class="summary">${it.lede}</p>` : ''}
</li>`;
}

function storyList(items, empty, { pick = false } = {}) {
    if (!items.length) return h`<p class="empty">${empty}</p>`;
    // On the front page a phone picks one story at a time (the owner's short-pages rule): each story carries the
    // index its chip picks.
    return h`<ol class="story-list${pick ? ' pick-list' : ''}">${items.map((it, i) => storyListItem(it, pick ? i : null))}</ol>`;
}

function feedLinksHtml(feeds) {
    if (!feeds.length) return '';
    return h`<p class="feeds">Follow: ${feeds.map((f) => h`<a href="${f.href}">${f.label}</a> `)}</p>`;
}

// The front page's later pages (page 1 is render/home.js): the site's own h1 and lede, then the stories.
function home({ items, pager, topics, feeds }) {
    return String(h`<header class="site-header">
<h1>OpenVibe.News</h1>
<p class="lede">Source-backed stories. Every paragraph cites the reports it rests on; corrections and retractions stay on the record.</p>
${raw(feedLinksHtml(feeds))}
</header>
<section id="stories" aria-label="Stories">${storyList(items, 'No stories on this page.')}</section>
${raw(ssr.paginationHtml(pager))}
${topics.length ? h`<section class="side" aria-label="Topics"><h2>Topics</h2><ul class="topic-list">${topics.map((t) => h`<li><a href="/topics/${t.slug}">${t.name}</a></li>`)}</ul></section>` : ''}`);
}

/** The front page's latest AI briefs (server/domain/briefs.js), labelled as AI, each opening on its first paragraph. */
// With no editor's story yet (`lead`), the briefs are the front page's latest stories, under its "Latest stories"
// heading: still labelled AI, and an editor's story takes the top when one is published.
function briefsSection(briefs, { lead = false } = {}) {
    if (!briefs.length) return '';
    return String(h`<section class="home-briefs" aria-labelledby="briefs-h">${lead ? '' : h`<h2 id="briefs-h">AI briefs</h2>`}
<p class="meta"${lead ? raw(' id="briefs-h"') : ''}>What the reports on each subject say, summarized by OpenVibe.AI with every paragraph linked to its reports. Written by AI, not by an editor${lead ? '; stories by editors appear here first when they are published' : ''}.</p>
<ol class="story-list">${briefs.map((b) => h`<li class="story-item" data-ov-view="news:brief:${b.cluster_id}" data-ov-view-site="news"><h3 class="story-item-title"><a href="/briefs/${b.cluster_id}">${b.headline || b.label}</a> <span class="badge">AI</span></h3>
<p class="meta">${time(b.window_end)} ${viewCount} · from ${b.item_count} reports</p>${b.paragraphs[0] ? h`<p class="summary">${b.paragraphs[0].text.length > 240 ? `${b.paragraphs[0].text.slice(0, 237)}…` : b.paragraphs[0].text}</p>` : ''}</li>`)}</ol>
<p><a href="/briefs">All AI briefs</a></p></section>`);
}

// The wire: what the sources report, grouped, before (or without) an editor's story. Each line is the outlet's own
// headline and link; nothing here is written by News.
const WIRE_NOTE = 'Grouped automatically from the reports OpenVibe.Sources collects. Nothing here is written by OpenVibe.News: each line is the outlet\'s own headline and links to its report.';

/**
 * How many independent outlets a wire cluster's names are (plan 201), by domain/briefs.js independentOf, the count a
 * brief's line and Breaking use: names that share a publisher or a feed are one. Null when it would only say as many as
 * there are names, or when an item lacks its feed key, absent or stored as MISSING_SOURCE_KEY (the placeholder ingest
 * writes for one Sources did not send): every such item would join one outlet by it, so a missing key never makes the
 * wire say "one outlet".
 */
function wireIndependent(items, outlets) {
    if (outlets.length < 2 || !items.every((i) => i && i.source_key && i.source_key !== MISSING_SOURCE_KEY)) return null;
    const n = independentOf(items.map((i) => ({ id: i.id, source_key: i.source_key, duplicate_of: i.duplicate_of, outlet: i.outlet, canonical_url: i.canonical_url || i.url })));
    return n >= 1 && n < outlets.length ? n : null;
}

function wireCluster(c, { brief = false, i = null } = {}) {
    const items = brief ? c.items.slice(0, 1) : c.items;
    const outlets = [...new Set(c.items.map((i) => i.outlet).filter(Boolean))];
    const reports = `${c.items.length} ${c.items.length === 1 ? 'report' : 'reports'}`;
    const independent = wireIndependent(c.items, outlets);
    // "3 reports by 1 independent outlet, under 3 names (A, B, C)": the words of a brief's line (render/briefs.js coverage).
    const by = independent ? ` by ${independent} independent ${independent === 1 ? 'outlet' : 'outlets'}, under ${outlets.length} names` : '';
    return h`<li class="wire-cluster" id="wire-${c.id}"${i == null ? '' : ` data-i=${i}`}>
${brief ? h`<p class="wire-lead">${wireLink(items[0])}</p><p class="meta">${time(items[0].published_at)} · ${reports}${by}${outlets.length ? h` (${outlets.slice(0, 4).join(', ')}${outlets.length > 4 ? ` and ${outlets.length - 4} more` : ''})` : ''}</p>`
        : h`${by ? h`<p class="meta">${reports}${by}</p>` : ''}<ul class="wire-items">${items.map((i) => h`<li>${wireLink(i)} <span class="meta">${i.outlet ? h`${i.outlet} · ` : ''}${time(i.published_at)}</span></li>`)}</ul>`}
</li>`;
}
function wireLink(i) {
    const href = httpHref(i.url);
    return href ? h`<a href="${href}" rel="nofollow noopener" target="_blank">${i.headline}</a>` : h`${i.headline}`;
}

/** The front page's wire section: the latest clusters, one line each. */
function wireSection(clusters) {
    if (!clusters.length) return '';
    // The front page picks one cluster at a time on a phone (the owner's short-pages rule): each cluster carries the
    // index its chip picks.
    return String(h`<section class="wire" id="wire" aria-labelledby="wire-h"><h2 id="wire-h">From the wire</h2>
<p class="meta">${WIRE_NOTE}</p>
<ol class="wire-list pick-list">${clusters.map((c, i) => wireCluster(c, { brief: true, i }))}</ol>
<p><a href="/wire">The whole wire</a></p></section>`);
}

function wirePage({ clusters, breadcrumbs = [] }) {
    return String(h`${raw(ssr.breadcrumbsHtml(breadcrumbs))}
<header class="site-header"><h1>The wire</h1><p class="lede">${WIRE_NOTE} Stories, which editors write with every paragraph cited, are on <a href="/">the front page</a>.</p></header>
${clusters.length ? h`<ol class="wire-list wide">${clusters.map((c) => wireCluster(c))}</ol>` : h`<p class="empty">The sources have not reported anything new yet.</p>`}`);
}

function topicsIndex({ topics, breadcrumbs = [] }) {
    return String(h`${raw(ssr.breadcrumbsHtml(breadcrumbs))}
<header class="site-header"><h1>Topics</h1></header>
<ul class="topic-list wide">${topics.map((t) => h`<li><a href="/topics/${t.slug}">${t.name}</a>${t.description ? h` <span class="meta">— ${t.description}</span>` : ''}</li>`)}</ul>`);
}

// A topic slug OpenVibe.Network takes for a follow (its notifications/topic-alerts.js TOPIC_RE): any other gets no link.
const FOLLOWABLE_TOPIC = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Follow a topic (Network #1555): a plain link to the person's notifications on OpenVibe.Network, which asks with its
 * Follow button (or offers the sign-in first and comes back to it). Network keeps the follow and sends the notices;
 * News only links there. The same link for every reader, so a cached anonymous page stays one page for all.
 */
function followTopicLink(topic, networkUrl) {
    if (!networkUrl || !topic || !FOLLOWABLE_TOPIC.test(String(topic.slug || ''))) return '';
    const href = `${String(networkUrl).replace(/\/+$/, '')}/my?topic=${encodeURIComponent(topic.slug)}#notifications`;
    const tip = `Get a notice on OpenVibe.Network when something new on ${topic.name} is published`;
    return h`<a class="topic-follow" href="${href}" title="${tip}">${raw(glyphs.svg('bell', { size: 18 }))}<span>Follow</span></a>`;
}

function topicPage({ topic, items, pager, feeds, breadcrumbs, topicBriefs = [], topicWire = [], latestWire = [], networkUrl = null }) {
    const first = !pager || pager.page === 1;
    const quiet = first && !items.length && !topicBriefs.length && !topicWire.length;
    return String(h`${raw(ssr.breadcrumbsHtml(breadcrumbs))}
<header class="site-header"><div class="topic-head"><h1>${topic.name}</h1>${followTopicLink(topic, networkUrl)}</div>${topic.description ? h`<p class="lede">${topic.description}</p>` : ''}${raw(feedLinksHtml(feeds))}</header>
${items.length ? h`<section aria-label="Stories">${storyList(items, '')}</section>` : ''}
${raw(briefsSection(topicBriefs))}
${topicWire.length ? h`<section class="wire" aria-labelledby="topic-wire-h"><h2 id="topic-wire-h">From the wire on ${topic.name}</h2>
<p class="meta">${WIRE_NOTE}</p><ol class="wire-list">${topicWire.map((c) => wireCluster(c, { brief: true }))}</ol></section>` : ''}
${quiet ? h`<p class="meta">The sources OpenVibe.News follows have not reported on ${topic.name} in the last 30 days. The latest from the wire:</p>
${latestWire.length ? h`<ol class="wire-list">${latestWire.map((c) => wireCluster(c, { brief: true }))}</ol>` : ''}<p><a href="/wire">The whole wire</a> · <a href="/topics">Every topic</a></p>` : ''}
${raw(ssr.paginationHtml(pager))}`);
}

function sourceRow(s) {
    if (s.status === 'removed' && !s.headline) {
        return h`<tr id="source-${s.n}" class="removed"><td>${s.n}</td><td colspan="4"><strong>${s.outlet}</strong> — this source was removed by the source registry${s.removed_at ? h` on ${time(Date.parse(s.removed_at))}` : ''}. Its headline, summary and link are no longer shown.</td></tr>`;
    }
    return h`<tr id="source-${s.n}"${s.upstream_changed ? raw(' class="changed"') : ''}>
<td>${s.n}</td>
<td>${httpHref(s.url) ? h`<a href="${httpHref(s.url)}" rel="noopener nofollow">${s.headline}</a>` : s.headline}${s.summary ? h`<p class="source-summary">${s.summary}</p>` : ''}${s.upstream_changed ? h`<p class="notice small">The source changed after this revision; editors are checking it.</p>` : ''}${s.status === 'removed' ? h`<p class="notice small">Removed upstream${s.removed_reason ? h`: ${s.removed_reason}` : ''}.</p>` : ''}</td>
<td>${s.outlet}</td>
<td>${s.authors && s.authors.length ? s.authors.join(', ') : raw('<span class="meta">not stated</span>')}</td>
<td>${s.published_at ? time(Date.parse(s.published_at)) : raw('<span class="meta">not stated</span>')}</td>
</tr>`;
}

function sourceTable(m, group) {
    const table = (rows) => h`<table class="sources"><thead><tr><th scope="col">#</th><th scope="col">Headline (as published by the source)</th><th scope="col">Outlet</th><th scope="col">Author</th><th scope="col">Published</th></tr></thead><tbody>${rows.map(sourceRow)}</tbody></table>`;
    const byN = new Map(m.sources.map((s) => [s.n, s]));
    const tabs = h`<p class="framing">Group sources by: ${['number', 'outlet', 'perspective'].map((g) => (g === group ? h`<strong>${g}</strong> ` : h`<a href="?group=${g}#sources" rel="nofollow">${g}</a> `))}</p>`;
    if (group === 'outlet') {
        return h`${tabs}${m.outletGroups.map((g) => h`<h3>${g.outlet}</h3>${table(g.sources.map((n) => byN.get(n)))}`)}`;
    }
    if (group === 'perspective') {
        if (!m.perspectives.length) return h`${tabs}<p class="empty">Editors have not grouped these sources into perspectives.</p>${table(m.sources)}`;
        const grouped = new Set(m.perspectives.flatMap((p) => p.sources));
        const rest = m.sources.filter((s) => !grouped.has(s.n));
        return h`${tabs}<p class="meta">Perspective labels are written by OpenVibe.News editors; they describe how the sources are grouped, not a verdict.</p>
${m.perspectives.map((p) => h`<h3>${p.label}</h3>${p.description ? h`<p>${p.description}</p>` : ''}${p.sources.length ? table(p.sources.map((n) => byN.get(n))) : h`<p class="empty">No sources in this group.</p>`}`)}
${rest.length ? h`<h3>Not grouped</h3>${table(rest)}` : ''}`;
    }
    return h`${tabs}${table(m.sources)}`;
}

const CLOSED = {
    retracted: 'Comments are closed: this story was retracted.',
    source_removed: 'Comments are paused while editors revise this story: a source it rests on was removed.',
    not_published: 'Comments are available on published stories only.',
};

/** The Community thread (read from Community on this render), or why there is none. */
function commentsSection(c, { path, csrf, signedIn, loginUrl }) {
    const wrap = (inner) => String(h`<section id="comments" class="comments" aria-labelledby="comments-h"><h2 id="comments-h">Comments</h2>${raw(String(inner))}</section>`);
    if (c.state === 'closed') return wrap(h`<p class="empty">${CLOSED[c.reason] || CLOSED.not_published}</p>`);
    if (c.state === 'off') return wrap(h`<p class="empty">Comments are not connected on this server.</p>`);
    if (c.state !== 'ok') return wrap(h`<p class="notice" role="status">Comments are unavailable: they could not be loaded from OpenVibe.Community right now. Reload later.</p>`);
    const one = (x) => h`<li class="comment" id="comment-${x.id}">
<p class="meta"><strong>${x.deleted ? '[deleted]' : (x.display_name || 'Anonymous')}</strong>${x.origin === 'ai' ? h` <span class="badge">AI</span>` : ''}${Number.isFinite(Date.parse(x.created_at)) ? h` · ${time(Date.parse(x.created_at))}` : ''}</p>
${x.deleted ? h`<p class="empty">This comment was deleted.</p>` : raw(`<p>${ssr.escapeHtml(String(x.message || '')).replace(/\n/g, '<br>')}</p>`)}
${x.replies && x.replies.length ? h`<ol class="replies">${x.replies.map(one)}</ol>` : ''}
</li>`;
    const list = c.comments.length ? h`<ol class="comment-list">${c.comments.map(one)}</ol>` : h`<p class="empty">No comments yet.</p>`;
    const more = c.nextCursor ? h`<p><a href="${path}?comments_after=${c.nextCursor}#comments" rel="nofollow">More comments</a></p>` : '';
    const form = c.thread && c.thread.visibility === 'locked'
        ? h`<p class="empty">This thread is locked.</p>`
        : signedIn
            ? h`<form method="post" action="${path}/comments" class="comment-form">
<input type="hidden" name="_csrf" value="${csrf}">
<label for="comment-message">Add a comment</label>
<textarea id="comment-message" name="message" rows="4" maxlength="5000" required></textarea>
<button type="submit">Post comment</button>
</form>`
            : h`<p><a href="${loginUrl}">Sign in with OpenVibe</a> to comment.</p>`;
    return wrap(h`<p class="meta">Comments are hosted by <a href="${c.communityUrl}">OpenVibe.Community</a>.</p>${list}${more}${form}`);
}

/** One story. */
function storyPage(m, { group = 'number', breadcrumbs, jsonUrl, editUrl = null, decisionNote = null, comments = null, signedIn = false, csrf = '', loginUrl = '/auth/login', counted = false }) {
    const notices = [];
    if (m.retraction) notices.push(h`<div class="retraction" role="alert"><h2>Retracted</h2><p>${m.retraction.note}</p><p class="meta">Retracted ${time(Date.parse(m.retraction.at))}. The story is kept here for the record and is not offered to search engines.</p></div>`);
    for (const u of m.upstream) {
        notices.push(h`<p class="notice" role="status">${u.kind === 'source_removed'
            ? h`Source ${u.n ? `[${u.n}]` : ''} (${u.outlet || 'a source'}) was removed by the source registry after publication. Editors are reviewing this story.`
            : h`Source ${u.n ? `[${u.n}]` : ''} (${u.outlet || 'a source'}) changed after publication. Editors are checking whether the text needs a correction.`}</p>`);
    }
    // The views number stands with the author and the time in the byline; a named author's line leaves out the site's
    // name (the navbar and the title say it), so the number fits a 390 px line.
    return String(h`${raw(ssr.breadcrumbsHtml(breadcrumbs))}
<article class="story" data-story-id="${m.story.id}" data-revision="${m.rev.number}">
<header${counted ? viewOpen(`news:story:${m.story.id}`) : ''}>
${raw(notices.join(''))}
<h1>${m.headline}</h1>
<p class="byline">${m.authors.length ? h`By ${m.authors.map((a) => a.name).join(', ')}` : 'OpenVibe.News'}${m.first_published_at ? h` · ${time(Date.parse(m.first_published_at))}` : ''}${counted ? h` ${viewCount}` : ''}${m.rev.number > 1 && m.first_published_at && Date.parse(m.updated_at) > Date.parse(m.first_published_at) + 60000 ? h` · updated ${time(Date.parse(m.updated_at))}` : ''}${m.topic ? h` · <a href="/topics/${m.topic.slug}">${m.topic.name}</a>` : ''}${m.story.state !== 'published' && m.story.state !== 'retracted' ? h` <span class="badge">${m.story.state}</span>` : ''}</p>
${m.disclosure ? h`<p class="disclosure" role="note">${m.disclosure.long}</p>` : ''}
<p class="story-share">${raw(kit.share({ title: m.headline, url: m.url, text: m.paragraphs[0] ? m.paragraphs[0].text.slice(0, 200) : '', kind: 'story', id: m.story.id }))} ${raw(kit.askAgent({ text: `About the story “${m.headline}” (${m.url}): ` }))} ${m.retraction ? '' : h`<button data-ov-save data-site="openvibe.news" data-kind="brief" data-id="${String(m.story.id)}" data-title="${m.headline}" data-url="${m.url}" hidden></button><script src="${ovServe.url('ov-save.js')}" defer></script>`}</p>
</header>
<div class="story-body">${m.paragraphs.map((p) => h`<p${p.supported ? '' : raw(' class="unsupported"')}>${p.text} ${cites(p.sources)}${p.supported ? '' : h` <span class="badge">source removed</span>`}</p>`)}</div>
<p class="meta">Numbers in brackets point to the sources below. Headlines, outlets, authors and dates in the table are as each source published them; the text above is written by OpenVibe.News.</p>
${m.timeline.length ? h`<section class="timeline" aria-labelledby="timeline-h"><h2 id="timeline-h">Timeline</h2><ol>${m.timeline.map((t) => h`<li><time datetime="${t.occurred_on}">${t.occurred_on.slice(0, 10)}</time> — ${t.text} ${cites([t.source])}</li>`)}</ol></section>` : ''}
<section id="sources" class="source-table" aria-labelledby="sources-h"><h2 id="sources-h">Sources</h2>${sourceTable(m, group)}</section>
${m.perspectives.length && group !== 'perspective' ? h`<section class="perspectives" aria-labelledby="persp-h"><h2 id="persp-h">Perspectives</h2><p class="meta">Groupings by OpenVibe.News editors.</p><ul>${m.perspectives.map((p) => h`<li><strong>${p.label}</strong>${p.description ? h` — ${p.description}` : ''} ${p.sources.length ? cites(p.sources) : ''}</li>`)}</ul></section>` : ''}
<section class="corrections" aria-labelledby="corr-h"><h2 id="corr-h">Corrections and updates</h2>
${m.corrections.length || m.retraction ? h`<ol>${m.corrections.map((c) => h`<li><strong>${c.kind === 'correction' ? 'Correction' : 'Update'}</strong> (${time(Date.parse(c.at))}, revision ${c.revision}): ${c.note}</li>`)}${m.retraction ? h`<li><strong>Retraction</strong> (${time(Date.parse(m.retraction.at))}): ${m.retraction.note}</li>` : ''}</ol>` : h`<p class="empty">None.</p>`}
</section>
<footer class="story-footer"><p class="meta">Revision ${m.rev.number}${decisionNote ? h` · ${decisionNote}` : ''} · <a href="${jsonUrl}">JSON</a>${editUrl ? h` · <a href="${editUrl}">Edit</a>` : ''}</p></footer>
</article>
${raw(comments ? commentsSection(comments, { path: m.path, csrf, signedIn, loginUrl }) : '')}${counted ? raw(VIEW_OPEN) : ''}`);
}

/**
 * The page a person who is not on the list sees (design 2026-11-06): the audience, never the
 * headline, the text or the sources. OVShare.gate offers "Ask for access" when signed in.
 */
function sharedGate({ id, signedInAs = null, signInUrl = '/auth/login' }) {
    return String(h`<section class="message">
<h1>A story on OpenVibe.News</h1>
<p>This is shared with specific people.</p>
<div id="share-gate" data-ov-share-gate data-kind="story" data-id="${String(id)}" data-signed-in-as="${signedInAs || ''}" data-sign-in-url="${signInUrl}">
<p>This story is shared with specific people on OpenVibe.News.</p>
<p><a class="button" href="${signInUrl}">Sign in</a></p>
</div>
<link rel="stylesheet" href="${ovServe.url('ov-share.css')}">
<script src="${ovServe.url('ov-share.js')}" defer></script>
</section>`);
}

/**
 * A page with one thing to say is openvibe-shared's kit.gone (12-13, the owner, of a not-found page on a phone: "the
 * button styles are lame, need icons, and the overall layout and design for these kinda pages needs overhaul"): its icon
 * by what happened, the way on given first and News' front page with their icons, a report link on a 404.
 */
function message({ heading, text, action, status = null, icon = null, more = [] }) {
    const code = Number(status) || null;
    const ic = icon || (code === 401 || code === 403 ? 'lock' : code && code >= 500 ? 'alert' : 'link-off');
    const actions = [];
    if (action && action.href) actions.push({ href: action.href, label: action.label, icon: action.icon });
    if (!actions.some((a) => a.href === '/')) actions.push({ href: '/', label: 'OpenVibe.News', icon: 'home' });
    for (const m of Array.isArray(more) ? more : []) if (m && m.href && !actions.some((a) => a.href === m.href)) actions.push(m);
    return kit.gone({ status: code, title: heading, text, icon: ic, actions,
        report: code === 404 ? { href: 'https://openvibe.help/tickets/new?site=openvibe.news', label: 'Report a broken link' } : null });
}

module.exports = { home, topicsIndex, topicPage, followTopicLink, storyPage, commentsSection, sharedGate, message, storyList, time, dateLabel, cites, httpHref, wireSection, wirePage, viewCount, viewOpen, VIEW_OPEN };
