'use strict';
// View impression references on OpenVibe.News story and brief surfaces (12-18 plan-views-analytics: site adoption).
const assert = require('node:assert');
const pages = require('../server/render/pages');
const briefs = require('../server/render/briefs');

const storyList = String(pages.storyList([{
    story: { id: 'story-7', audience: 'public' }, url: '/2026/12/18/a-story', headline: 'A story', published_at: '2026-12-18T10:00:00Z',
    sourceCount: 2, outlets: ['Example Daily'], lede: 'What happened.',
}]));
assert.match(storyList, /data-ov-view="news:story:story-7"/, 'a story card names its own news:story view');
assert.match(storyList, /data-ov-view-site="news"/, 'the listing cards identify the site');
assert.match(storyList, /<p class="meta">.*<span class="news-views" data-ov-view-count><\/span>/, 'the card has its views place in the meta line');
const narrowed = String(pages.storyList([{
    story: { id: 'story-8', audience: 'private' }, url: '/2026/12/18/narrowed', headline: 'Narrowed', published_at: '2026-12-18T10:00:00Z',
    sourceCount: 1, outlets: [], lede: '',
}]));
assert.doesNotMatch(narrowed, /data-ov-view/, 'a story not shared with everyone carries no ref and no views place');

const briefList = String(briefs.briefsIndex({ briefs: [{ cluster_id: 'cluster-9', headline: 'A brief', window_end: '2026-12-18T10:00:00Z', item_count: 3, outlets: 2, paragraphs: [] }] }));
assert.match(briefList, /data-ov-view="news:brief:cluster-9"/, 'a brief card names its own news:brief view');
assert.match(briefList, /data-ov-view-site="news"/, 'the brief cards identify the site');

const long = String(pages.storyPage({
    headline: 'A long story on a phone', url: 'https://openvibe.news/stories/long',
    story: { id: 'story-42', state: 'published' }, rev: { number: 1 },
    authors: [], first_published_at: null, updated_at: null, topic: null, disclosure: null,
    paragraphs: Array.from({ length: 160 }, (_, i) => ({ text: `Paragraph ${i} of a very long reported story.`, supported: true, sources: [] })),
    timeline: [], perspectives: [], corrections: [], retraction: null, upstream: [], sources: [], outletGroups: [], path: '/stories/long',
}, { breadcrumbs: [], jsonUrl: '/stories/long.json', counted: true }));
assert.match(long, /<header data-ov-view="news:story:story-42" data-ov-view-site="news" data-ov-view-open="news:story:story-42">/, 'the compact story header carries the impression ref and opens it');
assert.doesNotMatch(long, /<article[^>]*data-ov-view=/,'the long article itself is not observed');
const reported = String(briefs.briefPage({ cluster: { id: 'cluster-7', label: 'A subject' }, reports: [{ n: 1, headline: 'A report', outlet: 'Wire', url: 'https://wire.test/a', authors: [], published_at: null, status: 'current' }], brief: null, fresh: true, tone: 'neutral', perspectives: null, canMake: false, enough: false }));
assert.match(reported, /data-ov-view="news:brief_reports:cluster-7"/);
assert.doesNotMatch(reported, /data-ov-view="news:brief:cluster-7"/);
const unwritten = String(briefs.briefPage({ cluster: { id: 'cluster-7', label: 'A subject' }, reports: [], brief: null, fresh: true, tone: 'neutral', perspectives: null, canMake: false, enough: true }));
assert.match(unwritten, /data-ov-view="news:brief_unwritten:cluster-7"/);
assert.doesNotMatch(unwritten, /data-ov-view="news:brief:cluster-7"/);
const published = String(briefs.briefPage({ cluster: { id: 'cluster-7', label: 'A subject' }, reports: [], brief: { headline: 'The written brief', paragraphs: [], gaps: [] }, fresh: true, tone: 'neutral', perspectives: null, canMake: false, enough: true }));
assert.match(published, /data-ov-view="news:brief:cluster-7"/);
console.log('news views: story/brief impressions, compact header, and distinct reports/unwritten refs');
