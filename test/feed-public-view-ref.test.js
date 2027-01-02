'use strict';
/**
 * What News hands the one feed (openvibe-shared/feed-source, GET /api/v1/feed/public): every listed story names its
 * own view ref, news:story:<id> — the ref its own page and cards already carry — so a site that shows a News story
 * from the list counts and shows its views under the same ref — on the wire too, not only in list(). The list itself
 * is unchanged: a draft is never listed, a retracted story is left out, and the endpoint still serves the same rows.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');
const { createFeedList, storyViewRef } = require('../server/feed-public');

const BODY = [
    'The Europa Clipper left the pad on a Falcon Heavy rocket on Tuesday morning, beginning a six year cruise to Jupiter. [1, 2]',
    'Mission control confirmed the spacecraft deployed its solar arrays and phoned home in good health after separation. [2, 3]',
].join('\n\n');

(async () => {
    const t = await boot();
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const list = createFeedList({ stories: t.ctx.stories, reading: t.ctx.reading, publication: t.ctx.publication });

    const publish = async (headline) => {
        let r = await t.api('/stories', { json: { cluster: clusterId, headline } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        r = await t.api(`/stories/${story.id}/revisions`, { json: { body: BODY, expected_revision: 0 } });
        assert.strictEqual(r.status, 201, r.text);
        r = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(r.status, 200, r.text);
        return story;
    };

    await check('feed rows: a published story names the view ref its own page carries; a retracted story and a draft are not listed', async () => {
        const story = await publish('Europa Clipper launches for Jupiter');
        const withdrawn = await publish('A second story that is withdrawn');
        let r = await t.api(`/stories/${withdrawn.id}/retract`, { json: { note: 'The launch date reported in this story was wrong: our sources described a rehearsal.' } });
        assert.strictEqual(r.status, 200, r.text);
        r = await t.api('/stories', { json: { headline: 'Draft that must stay out of the feed' } });
        assert.strictEqual(r.status, 201, r.text);

        const rows = await list({ limit: 50 });
        assert.deepStrictEqual(rows.map((x) => x.id), [String(story.id)], 'only the published, unretracted story is listed');
        assert.strictEqual(rows[0].view_ref, `news:story:${story.id}`, 'the row names the story\'s own ref');

        // One item, one ref: the story page carries the same one.
        const page = await t.get(new URL(rows[0].url).pathname);
        assert.strictEqual(page.status, 200, page.text);
        assert.ok(page.text.includes(`data-ov-view="news:story:${story.id}"`), 'the story page counts under the ref the feed row names');

        // The endpoint serves the same rows, and the ref reaches the wire: the shared feed-source keeps view_ref
        // (openvibe-shared >= 4.590.0), so the Network reader sees the ref, not only list().
        const feed = await t.get('/api/v1/feed/public');
        assert.strictEqual(feed.status, 200, feed.text);
        const body = feed.json();
        assert.strictEqual(body.site, 'news');
        assert.deepStrictEqual(body.items.map((x) => x.id), [String(story.id)]);
        assert.strictEqual(body.items[0].view_ref, `news:story:${story.id}`, 'the endpoint row names the story\'s own ref');
        assert.ok(!feed.text.includes('Draft that must stay out of the fee'), 'drafts are not feed items');
    });

    await check('feed rows: a story whose id is not one the view store accepts is still listed, without a ref', async () => {
        assert.strictEqual(storyViewRef({ id: 12 }), 'news:story:12');
        assert.strictEqual(storyViewRef({ id: '' }), null);
        assert.strictEqual(storyViewRef(null), null);
        const rows = await createFeedList({
            stories: { listPublished: async () => ({ stories: [{ id: '' }] }) },
            reading: { listItems: async () => [{ story: { id: '' }, headline: 'A story with no id', url: '/stories/x', lede: '', retracted: false, published_at: Date.now() }] },
            publication: { abs: (p) => `https://openvibe.news${p}` },
        })({ limit: 5 });
        assert.strictEqual(rows.length, 1);
        assert.ok(!('view_ref' in rows[0]), 'no ref the view store would refuse');
    });

    await t.close();
    done();
})();
