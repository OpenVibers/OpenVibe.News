'use strict';
// View impression references on OpenVibe.News story and brief surfaces (12-18 plan-views-analytics: site adoption).
const assert = require('node:assert');
const pages = require('../server/render/pages');
const briefs = require('../server/render/briefs');

const storyList = String(pages.storyList([{
    story: { id: 'story-7' }, url: '/2026/12/18/a-story', headline: 'A story', published_at: '2026-12-18T10:00:00Z',
    sourceCount: 2, outlets: ['Example Daily'], lede: 'What happened.',
}]));
assert.match(storyList, /data-ov-view="news:story:story-7"/, 'a story card names its own news:story view');
assert.match(storyList, /data-ov-view-site="news"/, 'the listing cards identify the site');

const briefList = String(briefs.briefsIndex({ briefs: [{ cluster_id: 'cluster-9', headline: 'A brief', window_end: '2026-12-18T10:00:00Z', item_count: 3, outlets: 2, paragraphs: [] }] }));
assert.match(briefList, /data-ov-view="news:brief:cluster-9"/, 'a brief card names its own news:brief view');
assert.match(briefList, /data-ov-view-site="news"/, 'the brief cards identify the site');

console.log('news views: story and brief cards carry news:story / news:brief refs');
