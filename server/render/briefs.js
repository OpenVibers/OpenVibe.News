'use strict';

/**
 * AI briefs and the live view (server/domain/briefs.js; routes in http/public.js). Everything here that OpenVibe.AI
 * wrote is labelled as AI, and every paragraph links the reports it rests on, numbered in the table below it. The
 * reports' own headlines and links are the outlets'.
 */
const ssr = require('openvibe-publishing/ssr');
const kit = require('openvibe-shared/kit');
const ovServe = require('openvibe-shared/serve');
const { time, httpHref, viewCount, viewOpen, VIEW_OPEN } = require('./pages');

const { html: h, raw } = ssr;
const TONES = [['brief', 'In brief'], ['neutral', 'Summary'], ['explained', 'Explained']];

const AI_NOTE = 'Written by OpenVibe.AI from the reports listed below, not by an editor. Each paragraph links the reports it rests on; read them before relying on it.';

/**
 * What a story is called where a person reads it: its newest report's headline. The cluster's label (its top extracted
 * names, lower-cased and joined, "arathusa · hayley ovell") is an index for matching reports, not a headline (12-08).
 */
function storyName(cluster, reports) {
    const lead = (reports || []).find((r) => r && String(r.headline || '').trim());
    if (lead) return String(lead.headline).trim();
    return String((cluster && cluster.label) || 'A story').split(' · ').map((w) => w.replace(/(^|\s)\S/g, (c) => c.toUpperCase())).join(', ');
}

function sourceTable(reports) {
    return h`<table class="sources brief-sources"><thead><tr><th>#</th><th>Report</th><th>Outlet</th><th>Date</th></tr></thead><tbody>
${reports.map((r, i) => h`<tr id="source-${i + 1}"><td>${i + 1}</td><td>${httpHref(r.canonical_url) ? h`<a href="${httpHref(r.canonical_url)}" rel="noopener nofollow" target="_blank">${r.headline}</a>` : r.headline}${r.summary ? h`<p class="source-summary">${r.summary}</p>` : ''}</td><td>${r.outlet}</td><td>${time(r.published_at ? Date.parse(r.published_at) : null)}</td></tr>`)}
</tbody></table>`;
}

/** Paragraphs whose sources are news item ids, cited by their place in `reports` (1-based). */
function paragraphs(brief, reports) {
    const n = new Map(reports.map((r, i) => [r.id, i + 1]));
    return brief.paragraphs.map((p) => {
        const nums = p.sources.map((id) => n.get(id)).filter(Boolean);
        return h`<p class="brief-p">${p.text}${nums.length ? h` <sup class="cites">${nums.map((x, i) => h`${i ? ',' : ''}<a href="#source-${x}" aria-label="report ${x}">${x}</a>`)}</sup>` : ''}</p>`;
    });
}

function makeButton(clusterId, { kind, tone, label }) {
    return h`<form class="brief-make" method="post" action="/briefs/${clusterId}/make"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="tone" value="${tone}"><button type="submit">${label}</button></form>`;
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/**
 * "3 reports by 2 outlets: Reuters, AP" — how many covered it, and who (market outcome 2). The number is domain/briefs.js'
 * independent count, the one Breaking on /live uses (plan 201): names that share a publisher or a feed are one outlet,
 * "3 reports by 1 independent outlet, under 3 names: …". Without a count it falls back to the names.
 */
const coverage = (reports, outlets, independent = null) => {
    const n = Number.isInteger(independent) && independent < outlets.length ? independent : outlets.length;
    const by = n < outlets.length ? `${plural(n, 'independent outlet')}, under ${outlets.length} names` : plural(n, 'outlet');
    return `${plural(reports.length, 'report')} by ${by}${outlets.length ? `: ${outlets.slice(0, 6).join(', ')}${outlets.length > 6 ? ` and ${outlets.length - 6} more` : ''}` : ''}`;
};

/**
 * Why there is no summary. `independent` is domain/briefs.js' count (plan 201): outlet names that share a publisher's
 * domain or a Sources source are one account, so the page says so instead of naming a count that looks like enough.
 */
function heldWhy(names, independent, minOutlets) {
    const n = Number.isInteger(independent) ? independent : names;
    const until = `and we write one only once ${minOutlets} independent outlets have`;
    if (n >= names) return `No AI summary: ${names === 1 ? 'only one outlet has' : `only ${names} outlets have`} reported this, ${until}.`;
    return `No AI summary: these ${names} outlets share a publisher or a feed, so they count as ${n === 1 ? 'one independent outlet' : `${n} independent outlets`}, ${until}.`;
}

/**
 * A story fewer outlets than the threshold have covered: the reports, and why there is no summary (market outcome 4).
 * One outlet's three reports are one outlet's account; a summary of it would read as more than it is.
 */
function reportsOnlyPage({ cluster, reports, outlets, independent, minOutlets }) {
    return String(h`<header class="site-header"${viewOpen(`news:brief_reports:${cluster.id}`)}><p class="eyebrow"><span class="badge badge-reports">Reports</span> ${coverage(reports, outlets, independent)} ${viewCount}</p>
<h1>${storyName(cluster, reports)}</h1>
<p class="meta brief-held">${heldWhy(outlets.length, independent, minOutlets)} Until then, here is what was reported, as each outlet put it.</p></header>
<section aria-labelledby="reports-h"><h2 id="reports-h">The reports</h2>${sourceTable(reports)}</section>
<p class="meta"><a href="/briefs">All AI briefs</a> · <a href="/live">Live</a> · <a href="/wire">The wire</a></p>${raw(VIEW_OPEN)}`);
}

/** Whether part of a brief is held back (domain/briefs.js ground). */
const heldBack = (brief) => Boolean(brief && (brief.withdrawn || brief.corrected));

/**
 * Why part of a brief is hidden: a report it rests on was withdrawn upstream, moved to another story or corrected
 * since it was written (plan 201).
 */
function withdrawnNote(brief) {
    const gone = Number(brief.withdrawn) || 0;
    const fixed = Number(brief.corrected) || 0;
    const n = gone + fixed;
    const what = n === 1 ? 'A report this was written from was' : `${n} reports this was written from were`;
    const how = !fixed ? 'withdrawn or moved to another story' : !gone ? 'corrected since' : 'withdrawn, moved to another story or corrected since';
    const them = n === 1 ? 'it' : 'them';
    const hidden = !brief.paragraphs.length ? 'so it is hidden'
        : brief.held === 1 ? `so the part that rested on ${them} is hidden`
            : brief.held ? `so the ${brief.held} parts that rested on ${them} are hidden` : 'so its headline is hidden';
    return `${what} ${how}, ${hidden} until it is written again.`;
}

/** /briefs/:id */
function briefPage({ cluster, reports, brief, fresh, tone, perspectives, canMake, notice = null, enough = true, minOutlets = 2, review = null, reviews = null, url = null, outlets: independent = null }) {
    const outlets = [...new Set(reports.map((r) => r.outlet))];
    if (!enough) return reportsOnlyPage({ cluster, reports, outlets, independent, minOutlets });
    // Two kinds of approval can stand behind a brief: a person's and the AI editor's. Each is named.
    const kinds = reviews || { person: review, ai_editor: null };
    const reviewLabels = [];
    if (kinds.person && kinds.person.decision === 'approved') {
        reviewLabels.push(h`Reviewed by a person <time datetime="${new Date(kinds.person.reviewedAt).toISOString()}">${time(kinds.person.reviewedAt)}</time>.`);
    }
    if (kinds.ai_editor?.decision === 'approved' && kinds.ai_editor.automaticCheck?.policy === 'publication-check-1') {
        reviewLabels.push(h`Written with AI, checked automatically on <time datetime="${new Date(kinds.ai_editor.reviewedAt).toISOString()}">${new Date(kinds.ai_editor.reviewedAt).toISOString().slice(0, 10)}</time>.`);
    }
    const reviewed = reviewLabels.map((l) => `${l} `).join('');
    const shown = brief && !brief.stub ? brief : null;
    const tabs = h`<nav class="brief-tones" aria-label="How to tell it">${TONES.map(([t, label]) => (t === tone
        ? h`<span class="brief-tone on" aria-current="page">${label}</span>`
        : h`<a class="brief-tone" href="/briefs/${cluster.id}${t === 'neutral' ? '' : `?tone=${t}`}">${label}</a>`))}</nav>`;
    const persp = perspectives && !perspectives.stub && perspectives.paragraphs.length ? perspectives : null;
    return String(h`<header class="site-header"${viewOpen(`news:${shown ? 'brief' : 'brief_unwritten'}:${cluster.id}`)}><p class="eyebrow"><span class="badge badge-ai">AI brief</span> from ${coverage(reports, outlets, independent)} ${viewCount}</p>
<h1>${shown && shown.headline ? shown.headline : heldBack(shown) ? storyName(cluster, reports) : cluster.label}</h1>
<p class="meta">${reviewed ? raw(reviewed) : ''}${AI_NOTE}</p>${url ? h`<p class="story-share"><button data-ov-save data-site="openvibe.news" data-kind="brief" data-id="${String(cluster.id)}" data-title="${shown && shown.headline ? shown.headline : cluster.label}" data-url="${url}" hidden></button><script src="${ovServe.url('ov-save.js')}" defer></script></p>` : ''}</header>
${notice ? h`<p class="notice">${notice}</p>` : ''}
${tabs}
<section class="brief" aria-label="The brief">
${shown ? h`${paragraphs(shown, reports)}${heldBack(shown) ? h`<p class="notice small">${withdrawnNote(shown)} ${canMake ? makeButton(cluster.id, { kind: 'summary', tone, label: 'Write it again' }) : ''}</p>`
        : !fresh ? h`<p class="notice small">New reports arrived since this was written. ${canMake ? makeButton(cluster.id, { kind: 'summary', tone, label: 'Write it again' }) : ''}</p>` : ''}`
        : h`<p class="empty">${canMake ? h`Not written in this tone yet. ${makeButton(cluster.id, { kind: 'summary', tone, label: 'Write it with AI' })}` : 'No brief yet.'}</p>`}
</section>
${(Number.isInteger(independent) ? independent : outlets.length) >= 2 ? h`<section class="brief-frames" aria-labelledby="frames-h"><h2 id="frames-h">How the outlets put it</h2>
${persp ? h`<p class="meta">${AI_NOTE}</p>${paragraphs(persp, reports)}` : h`<p class="meta">How each outlet frames this, side by side, with what they agree and differ on.</p>${canMake ? makeButton(cluster.id, { kind: 'perspectives', tone: 'neutral', label: 'Compare the outlets with AI' }) : ''}`}
</section>` : ''}
<section aria-labelledby="reports-h"><h2 id="reports-h">The reports</h2>${sourceTable(reports)}</section>
${shown && shown.gaps.length ? h`<details class="brief-gaps"><summary>What the AI left out (${shown.gaps.length})</summary><ul>${shown.gaps.map((g) => h`<li>${g}</li>`)}</ul></details>` : ''}
<p class="meta"><a href="/briefs">All AI briefs</a> · <a href="/live">Live</a> · <a href="/wire">The wire</a></p>${raw(VIEW_OPEN)}`);
}

/** /briefs */
function briefsIndex({ briefs }) {
    return String(h`<header class="site-header"><h1>AI briefs</h1><p class="lede">What the reports on a subject say, summarized by OpenVibe.AI with every paragraph linked to its reports, and labelled as AI. Editors' stories are on <a href="/">the front page</a>.</p></header>
${briefs.length ? h`<ol class="story-list">${briefs.map((b) => h`<li class="story-item" data-ov-view="news:brief:${b.cluster_id}" data-ov-view-site="news"><h2 class="story-item-title"><a href="/briefs/${b.cluster_id}">${b.headline || b.label}</a> <span class="badge badge-ai">AI</span></h2>
<p class="meta">${time(b.window_end)} ${viewCount} · from ${b.item_count} reports${b.outlets ? ` by ${b.outlets} outlets` : ''}</p>${b.paragraphs[0] ? h`<p class="summary">${b.paragraphs[0].text.slice(0, 280)}${b.paragraphs[0].text.length > 280 ? '…' : ''}</p>` : ''}</li>`)}</ol>`
        : raw(kit.empty({ icon: 'book', title: 'No briefs yet', text: 'One is written once two or more independent outlets have reported a subject.', action: { href: '/live', label: 'See the newest reports', icon: 'live' } }))}`);
}

/** What Breaking means (domain/briefs.js isBreaking), in the words /live and the front page's questions use. */
const breakingRule = (minOutlets = 2) => {
    const n = Math.max(1, Number(minOutlets) || 2);
    return `three or more reports from ${n === 1 ? 'any outlet' : `${n} or more independent outlets`} covered in the last two hours. Outlets that share a publisher or a feed count as one`;
};

/** /live: the newest reports as they arrive, grouped, with what is breaking. */
function livePage({ clusters, briefIds, breaking, minOutlets = 2 }) {
    return String(h`<header class="site-header"><h1>Live <span class="live-dot" aria-hidden="true"></span></h1><p class="lede">The newest reports from the sources OpenVibe.News follows, as they arrive. This page refreshes itself every minute. <span class="badge badge-breaking">Breaking</span> marks a subject that ${breakingRule(minOutlets)}.</p></header>
${clusters.length ? h`<ol class="wire-list wide live-list">${clusters.map((c) => h`<li class="wire-cluster${breaking.has(c.id) ? ' is-breaking' : ''}">
<p class="wire-lead">${breaking.has(c.id) ? h`<span class="badge badge-breaking">Breaking</span> ` : ''}<strong>${c.items[0] && httpHref(c.items[0].url) ? h`<a href="${httpHref(c.items[0].url)}" rel="nofollow noopener" target="_blank">${c.items[0].headline}</a>` : storyName(c, c.items)}</strong>${c.items[0] ? h` <span class="meta">${c.items[0].outlet}</span>` : ''}${briefIds.has(c.id) ? h` · <a href="/briefs/${c.id}">AI brief</a>` : ''}</p>
<ul class="wire-items">${c.items.slice(1, 5).map((i) => h`<li>${httpHref(i.url) ? h`<a href="${httpHref(i.url)}" rel="nofollow noopener" target="_blank">${i.headline}</a>` : i.headline} <span class="meta">${i.outlet} · ${time(i.published_at ? Date.parse(i.published_at) : null)}</span></li>`)}</ul></li>`)}</ol>`
        : raw(kit.empty({ icon: 'live', title: 'Nothing new from the sources yet', text: 'New reports appear here as the sources publish them.', action: { href: '/wire', label: 'Read the wire', icon: 'list' } }))}`);
}

module.exports = { briefPage, briefsIndex, livePage, storyName, breakingRule, AI_NOTE, TONES };
