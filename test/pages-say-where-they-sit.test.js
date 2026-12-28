'use strict';
/**
 * Public pages below the home say where they sit (the owner, 12-27: pages say what they belong to; easy to read for a
 * program): the trail is on the page and in its structured data, the site's feeds are named in the head, and a story
 * links to what else OpenVibe has on its subject in the HTML the server sends.
 *
 * The relatives come from openvibe-shared/related, which the pinned Shared may not have yet: News starts without it,
 * and the tests here use a stand-in for the library (t.ctx.related) to check what News asks it and when.
 *   node test/pages-say-where-they-sit.test.js
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');
const { optional } = require('../server/http/public');

const BODY = [
    'NASA launched the Europa Clipper spacecraft on a Falcon Heavy rocket from Kennedy Space Center, starting a cruise of several years toward Jupiter and its moon Europa. [1, 2]',
    'Reports differ on emphasis: one outlet focused on the rocket and the launch itself, another on when the probe will arrive at Jupiter and what it will study there. [1, 2, 3]',
].join('\n\n');
const SLUG = 'europa-clipper-begins-its-trip-to-jupiter';
const NARROWED = 'Members-only Europa notes';
// What the public Search Fabric answers for the story's headline (the stand-in returns them as cards).
const ROWS = [
    { url: 'https://openvibe.wiki/Europa_Clipper', title: 'Europa Clipper', site: 'OpenVibe.Wiki' },
    { url: 'https://openvibe.community/p/clipper-thread', title: 'A thread on the launch', site: 'OpenVibe.Community' },
    { url: 'https://openvibe.video/watch?v=clipper', title: 'The launch stream', site: 'OpenVibe.Video' },
];
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
(async () => {
    const t = await boot();
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const ed = t.editor;
    const csrf = t.csrf(ed);
    // The library's stand-in: it records what News asks, and whether the Community side of the page (discussion.status,
    // commentsFor's first step) had already finished when it was asked.
    const asked = [];
    let statusDone = false;
    const status = t.ctx.discussion.status;
    t.ctx.discussion.status = async (...args) => { const out = await status(...args); statusDone = true; return out; };
    t.ctx.related = {
        search: async (q, opts) => { asked.push({ q, ...opts, afterComments: statusDone }); return ROWS; },
        render: ({ items, q, site, css }) => (items.length ? `<link id="ov-related-css" rel="stylesheet" href="${esc(css)}"><section class="ovrl" data-ov-related data-ov-ssr data-q="${esc(q)}" data-site="${esc(site)}"><h2 class="ovrl-h">Elsewhere on OpenVibe</h2><ul class="ovrl-row">${items.map((i) => `<li><a class="ovrl-card" href="${esc(i.url)}">${esc(i.title)}</a></li>`).join('')}</ul></section>` : ''),
    };
    const fresh = async () => { await t.ctx.discussion.idle(); asked.length = 0; statusDone = false; };

    await check('open, write and publish a story', async () => {
        let r = await t.get('/clusters/' + clusterId + '/stories', { as: ed, form: { _csrf: csrf, headline: 'Europa Clipper begins its trip to Jupiter' } });
        assert.strictEqual(r.status, 303, r.text);
        const storyId = (await t.db().prepare('SELECT id FROM news_stories ORDER BY created_at DESC LIMIT 1').get()).id;
        r = await t.get('/edit/stories/' + storyId + '/revise', { as: ed, form: { _csrf: csrf, expectedRevision: '0', headline: 'Europa Clipper begins its trip to Jupiter', body: BODY, topic: 'space', noindex: '0' } });
        assert.strictEqual(r.status, 303, r.text);
        r = await t.get('/edit/stories/' + storyId + '/publish', { as: ed, form: { _csrf: csrf, revision: '1', correctionKind: '', correctionNote: '' } });
        assert.strictEqual(r.status, 303, r.text);
        r = await t.get('/stories/' + SLUG);
        assert.strictEqual(r.status, 200);
    });

    for (const [path, name] of [['/topics', 'Topics'], ['/wire', 'The wire'], ['/briefs', 'AI briefs'], ['/updates', 'What shipped']]) {
        await check(path + ' shows its trail, names the feeds and carries the trail as BreadcrumbList', async () => {
            const page = await t.get(path);
            assert.strictEqual(page.status, 200);
            assert.match(page.text, new RegExp('<nav class="ov-breadcrumbs" aria-label="Breadcrumb"><ol><li><a href="/">OpenVibe.News</a></li><li aria-current="page">' + name + '</li></ol></nav>'));
            assert.match(page.text, /<link rel="alternate" type="application\/rss\+xml"/);
            const ld = [...page.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
            const crumbs = ld.find((n) => n['@type'] === 'BreadcrumbList');
            assert.ok(crumbs, 'the page carries a BreadcrumbList');
            assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.name), ['OpenVibe.News', name]);
            assert.deepStrictEqual(crumbs.itemListElement.map((i) => i.item), ['https://openvibe.news/', 'https://openvibe.news' + path]);
        });
    }

    await check('a story links to what else OpenVibe has on its subject, in the HTML, asked alongside the comments', async () => {
        await fresh();
        const page = await t.get('/stories/' + SLUG);
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<link id="ov-related-css" rel="stylesheet" href="[^"]*\/shared\/ov-related\.css/);
        const section = page.text.match(/<section class="ovrl" data-ov-related data-ov-ssr[\s\S]*?<\/section>/);
        assert.ok(section, 'the section is in the HTML the server sends');
        assert.strictEqual((section[0].match(/<li>/g) || []).length, 3, 'three rows on other sites');
        for (const row of ROWS) assert.ok(section[0].includes('href="' + row.url + '"'), 'links to ' + row.url);
        assert.strictEqual(asked.length, 1, 'one question to Search');
        assert.strictEqual(asked[0].q, 'Europa Clipper begins its trip to Jupiter');
        assert.strictEqual(asked[0].site, 'openvibe.news');
        assert.strictEqual(asked[0].here, 'https://openvibe.news/stories/' + SLUG);
        assert.strictEqual(asked[0].afterComments, false, 'Search is asked while the Community thread is still being read, not after it');
    });

    await check('an editor preview shows no relatives and asks Search nothing', async () => {
        const storyId = (await t.db().prepare('SELECT id FROM news_stories WHERE slug = ?').get(SLUG)).id;
        await fresh();
        const prev = await t.get('/edit/stories/' + storyId + '/preview?revision=1', { as: ed });
        assert.strictEqual(prev.status, 200);
        assert.ok(!prev.text.includes('data-ov-related'), 'a preview is not a public page');
        assert.strictEqual(asked.length, 0);
    });

    await check('without openvibe-shared/related (a Shared release that lacks it) News starts and the story serves', async () => {
        const missing = (code) => () => { const err = new Error('not there'); err.code = code; throw err; };
        assert.strictEqual(optional(missing('ERR_PACKAGE_PATH_NOT_EXPORTED')), null);
        assert.strictEqual(optional(missing('MODULE_NOT_FOUND')), null);
        assert.throws(() => optional(() => { throw new SyntaxError('broken library'); }), /broken library/, 'a broken library still fails loudly');
        assert.doesNotThrow(() => optional(() => require('openvibe-shared/related')), 'the pinned Shared, with or without the library');
        const stub = t.ctx.related;
        t.ctx.related = null;
        try {
            const page = await t.get('/stories/' + SLUG);
            assert.strictEqual(page.status, 200);
            assert.ok(page.text.includes('NASA launched the Europa Clipper spacecraft'));
            assert.ok(!page.text.includes('data-ov-related'));
        } finally { t.ctx.related = stub; }
    });

    await check('a story not everyone may read never sends its headline to Search', async () => {
        const reader = t.network.addUser('rita');
        const r = await t.api('/stories', { json: { cluster: clusterId, headline: NARROWED, topic: 'space', body: BODY } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        assert.strictEqual((await t.api('/stories/' + story.id + '/publish', { json: {} })).status, 200);
        const put = await t.get('/api/v1/story/' + story.id + '/share', { as: ed, method: 'PUT', headers: { 'x-requested-with': 'ov-share' }, json: { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] } });
        assert.strictEqual(put.status, 200, put.text);
        const slug = (await t.db().prepare('SELECT slug FROM news_stories WHERE id = ?').get(story.id)).slug;
        await fresh();
        const page = await t.get('/stories/' + slug, { as: reader });
        assert.strictEqual(page.status, 200, 'the named reader reads it');
        assert.ok(page.text.includes(NARROWED));
        assert.deepStrictEqual(asked, [], 'no Search query carries the headline');
        assert.ok(!page.text.includes('data-ov-related') && !page.text.includes('data-q='), 'no relatives, no headline in data-q');
    });

    await check('a retracted story does not end with "Elsewhere on OpenVibe"', async () => {
        const storyId = (await t.db().prepare('SELECT id FROM news_stories WHERE slug = ?').get(SLUG)).id;
        const r = await t.api('/stories/' + storyId + '/retract', { json: { note: 'The launch date reported in this story was wrong: our sources described a rehearsal.' } });
        assert.strictEqual(r.status, 200, r.text);
        await fresh();
        const page = await t.get('/stories/' + SLUG);
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<div class="retraction" role="alert">/);
        assert.ok(!page.text.includes('data-ov-related') && !page.text.includes('Elsewhere on OpenVibe'));
        assert.deepStrictEqual(asked, [], 'Search is not asked for a retracted story');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
