'use strict';
/**
 * The site's own feed list (plan §10c feed coverage v2): GET /api/v1/feed/public serves the newest
 * published stories through openvibe-shared/feed-source, so Network's one reader picks News up with no
 * change there. Drafts never appear; the list is public, CORS-open, ETag-cached.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const BODY = [
    'The Europa Clipper left the pad on a Falcon Heavy rocket on Tuesday morning, beginning a six year cruise to Jupiter. [1, 2]',
    'Mission control confirmed the spacecraft deployed its solar arrays and phoned home in good health after separation. [2, 3]',
].join('\n\n');

(async () => {
    const t = await boot();
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;

    await check('feed/public: a published story is listed for anonymous readers; the draft beside it is not', async () => {
        let r = await t.api('/stories', { json: { cluster: clusterId, headline: 'Europa Clipper launches for Jupiter' } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        r = await t.api(`/stories/${story.id}/revisions`, { json: { body: BODY, expected_revision: 0 } });
        assert.strictEqual(r.status, 201, r.text);
        r = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(r.status, 200, r.text);
        assert.strictEqual(r.json().story.state, 'published');

        r = await t.api('/stories', { json: { headline: 'Draft that must stay out of the feed' } });
        assert.strictEqual(r.status, 201, r.text);

        const feed = await t.get('/api/v1/feed/public');
        assert.strictEqual(feed.status, 200, feed.text);
        assert.strictEqual(feed.headers.get('access-control-allow-origin'), '*');
        const body = feed.json();
        assert.strictEqual(body.site, 'news');
        assert.strictEqual(body.items.length, 1);
        const [item] = body.items;
        assert.strictEqual(item.type, 'story');
        assert.strictEqual(item.kind, 'news');
        assert.strictEqual(item.title, 'Europa Clipper launches for Jupiter');
        assert.ok(item.url.startsWith('https://openvibe.news/stories/'), item.url);
        assert.ok(Number.isFinite(Date.parse(item.at)), item.at);
        assert.ok(!feed.text.includes('Draft that must stay out of the fee'), 'drafts are not feed items');

        const etag = feed.headers.get('etag');
        assert.ok(etag, 'an ETag rides the list (Network re-reads it every pass)');
        const again = await t.get('/api/v1/feed/public', { headers: { 'if-none-match': etag } });
        assert.strictEqual(again.status, 304);
    });

    await t.close();
    done();
})();
