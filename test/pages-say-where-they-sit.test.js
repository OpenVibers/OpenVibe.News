'use strict';
/**
 * Public pages below the home say where they sit (the owner, 12-27: pages say what they belong to; easy to read for a
 * program): the trail is on the page and in its structured data, the site's feeds are named in the head, and a story
 * links to what else OpenVibe has on its subject in the HTML the server sends.
 *   node test/pages-say-where-they-sit.test.js
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');
const audit = require('openvibe-shared/crawler-readability');

const BODY = [
    'NASA launched the Europa Clipper spacecraft on a Falcon Heavy rocket from Kennedy Space Center, starting a cruise of several years toward Jupiter and its moon Europa. [1, 2]',
    'Reports differ on emphasis: one outlet focused on the rocket and the launch itself, another on when the probe will arrive at Jupiter and what it will study there. [1, 2, 3]',
].join('\n\n');
const SLUG = 'europa-clipper-begins-its-trip-to-jupiter';
// What the public Search Fabric answers for the story's headline: rows on other sites, one on this site, one private.
const ROWS = [
    { url: 'https://openvibe.wiki/Europa_Clipper', title: 'Europa Clipper', type: 'wiki', snippet: 'The spacecraft and its instruments.' },
    { url: 'https://openvibe.community/p/clipper-thread', title: 'A thread on the launch', type: 'thread' },
    { url: 'https://openvibe.video/watch?v=clipper', title: 'The launch stream', type: 'vod' },
    { url: 'https://openvibe.news/stories/' + SLUG, title: 'This story again', type: 'page' },
    { url: 'https://openvibe.pics/p/1?token=abc', title: 'A private picture', type: 'pic' },
];
(async () => {
    const t = await boot();
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const ed = t.editor;
    const csrf = t.csrf(ed);
    const asked = [];
    t.ctx.relatedFetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ results: ROWS }) }; };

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
            const problems = audit.page(page.text, { url: 'https://openvibe.news' + path, type: 'page' }).problems.map((p) => p.code);
            for (const code of ['no-breadcrumbs', 'no-feed-link', 'no-structured-data', 'date-not-time']) assert.ok(!problems.includes(code), path + ' is not named for ' + code);
        });
    }

    await check('a story links to what else OpenVibe has on its subject, in the HTML', async () => {
        const page = await t.get('/stories/' + SLUG);
        assert.strictEqual(page.status, 200);
        assert.match(page.text, /<link id="ov-related-css" rel="stylesheet" href="[^"]*\/shared\/ov-related\.css/);
        const section = page.text.match(/<section class="ovrl" data-ov-related data-ov-ssr[\s\S]*?<\/section>/);
        assert.ok(section, 'the section is in the HTML the server sends');
        assert.strictEqual((section[0].match(/<li>/g) || []).length, 3, 'three rows on other sites');
        for (const href of ['https://openvibe.wiki/Europa_Clipper', 'https://openvibe.community/p/clipper-thread', 'https://openvibe.video/watch?v=clipper']) assert.ok(section[0].includes('href="' + href + '"'), 'links to ' + href);
        assert.ok(!section[0].includes('href="https://openvibe.news'), 'never a card for this site');
        assert.ok(!section[0].includes('token='), 'never a link carrying a secret');
        assert.match(section[0], /<h2 class="ovrl-h">Elsewhere on OpenVibe<\/h2>/);
        assert.ok(asked.some((u) => u.startsWith('https://openvibe.network/api/frame/query?q=Europa%20Clipper%20begins')), 'the rows come from the public Search Fabric');
        const problems = audit.page(page.text, { url: 'https://openvibe.news/stories/' + SLUG, type: 'news' }).problems.map((p) => p.code);
        assert.ok(!problems.includes('no-related-links'), 'the main content links to another OpenVibe site');
    });

    await check('an editor preview shows no relatives', async () => {
        const storyId = (await t.db().prepare('SELECT id FROM news_stories ORDER BY created_at DESC LIMIT 1').get()).id;
        const prev = await t.get('/edit/stories/' + storyId + '/preview?revision=1', { as: ed });
        assert.strictEqual(prev.status, 200);
        assert.ok(!prev.text.includes('data-ov-related'), 'a preview is not a public page');
    });

    await t.close();
    done();
})().catch((e) => { console.error(e); process.exit(1); });
