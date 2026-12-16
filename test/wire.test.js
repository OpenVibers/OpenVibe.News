'use strict';
/**
 * The wire (GET /wire, and "From the wire" on the front page): what the sources report, grouped by cluster, with each
 * outlet's own headline and link, labelled as not written by News. A report removed upstream leaves it; a javascript:
 * link never becomes one; the page is indexed and its links followed (12-09: every page crawlable); the front page still says no story is
 * published, and points at the wire.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

(async () => {
    const t = await boot();
    const reports = launchReports(t.sources);
    const [A, B, C] = ['https://wire-a.example/space/europa-clipper-launch', 'https://paper-b.example/2026/09/22/europa-clipper', 'https://site-c.example/europa-clipper-why'];
    t.sources.addSource('odd', { name: 'Odd' });
    t.sources.addItem({ source_key: 'odd', title: 'A link that is not a web address', url: 'javascript:alert(1)', published_at: '2026-09-22T11:00:00Z' });
    t.sources.addItem({ source_key: 'site-c', title: 'Local bakery wins regional sourdough prize', url: 'https://site-c.example/bakery', published_at: '2026-09-22T10:40:00Z' });
    await t.pull();

    try {
        await check('the wire lists every cluster with the outlets’ own headlines and links, labelled, indexed (12-09)', async () => {
            const r = await t.get('/wire');
            assert.strictEqual(r.status, 200);
            [A, B, C].forEach((u) => assert.ok(r.text.includes(u), u));
            assert.ok(r.text.includes('Local bakery wins regional sourdough prize'));
            assert.ok(r.text.includes('Nothing here is written by OpenVibe.News'));
            assert.ok(!r.text.includes('href="javascript:'), 'never a javascript: link');
            assert.doesNotMatch(r.headers.get('x-robots-tag') || '', /noindex/, 'the wire is in search (the owner, 12-09: hide no page)');
            assert.doesNotMatch(r.text, /<meta name="robots" content="noindex/);
            assert.match(r.headers.get('cache-control') || '', /public/);
        });

        await check('the front page shows the latest clusters from the wire, and no "no stories yet" apology', async () => {
            const r = await t.get('/');
            assert.ok(!r.text.includes('No stories have been published yet'));
            assert.ok(r.text.includes('From the wire') && r.text.includes('href="/wire"'));
            assert.ok(r.text.includes('Europa Clipper'));
            assert.ok(!/noindex/.test(r.headers.get('x-robots-tag') || ''), 'with the wire, the front page is not empty: it is indexed');
        });

        await check('a report removed upstream leaves the wire', async () => {
            t.sources.removeItem(reports.b.id, 'licence review');
            await t.pull();
            const r = await t.get('/wire');
            assert.ok(!r.text.includes(B));
            assert.ok(r.text.includes(A));
        });

        await check('a topic page carries the wire on its topic; a quiet topic says so and shows the latest wire', async () => {
            const { topicsFor } = require('../server/domain/topic-match');
            assert.deepStrictEqual(topicsFor({ label: 'europa clipper · nasa', headlines: [] }), ['space']);
            assert.deepStrictEqual(topicsFor({ label: 'recall', headlines: [], sources: ['fda-food-recalls'] }), ['health']);
            assert.deepStrictEqual(topicsFor({ label: 'bakery · prize', headlines: ['Local bakery wins regional sourdough prize'] }), [], 'one stray word places nothing');
            assert.deepStrictEqual(topicsFor({ label: 'minister', headlines: ['New tariffs on steel', 'Trade talks resume as inflation eases'] }), ['business'], 'two different words across the headlines');
            // 12-16 (UI note #1317): a UN statement on youth and peace, twelve headlines read, two business words in two of
            // them, led Business. The words must run through a third of the headlines read.
            const un = ['UK statement at the UN Security Council: youth, peace and security'].concat(Array.from({ length: 9 }, (_, i) => `Youth participation in peace processes, statement ${i + 1}`),
                'Statement notes the economic cost of conflict', 'Statement welcomes trade envoy remarks');
            assert.ok(!topicsFor({ label: 'youth · peace · security council', headlines: un }).includes('business'), 'two stray words in a large cluster place no topic');
            const biz = ['Rates held as inflation eases', 'Markets rise on jobs data', 'Tariff talks resume', 'Retail sales beat forecasts'].concat(Array.from({ length: 8 }, (_, i) => `Statement ${i + 1}`));
            assert.ok(topicsFor({ label: 'week in review', headlines: biz }).includes('business'), 'words through a third of the headlines still place it');
            // 12-16 (UI note #1362): financial crime is not information security; online fraud and phishing are.
            assert.ok(!topicsFor({ label: 'mortgage fraud · sentenced', headlines: ['Man sentenced for mortgage fraud', 'Tax fraud scheme leader jailed'] }).includes('security'), 'tax and mortgage fraud are not Security');
            assert.ok(topicsFor({ label: 'online fraud · phishing', headlines: ['Phishing campaign targets bank customers'] }).includes('security'), 'online fraud and phishing are');
            const space = await t.get('/topics/space');
            assert.strictEqual(space.status, 200);
            assert.ok(space.text.includes('From the wire on Space'));
            assert.ok(space.text.includes('Europa Clipper'));
            assert.ok(!space.text.includes('sourdough'), 'only the topic\'s clusters');
            assert.ok(!/have been published yet/.test(space.text));
            const games = await t.get('/topics/games');
            assert.strictEqual(games.status, 200);
            assert.ok(games.text.includes('have not reported on Games in the last 30 days. The latest from the wire:'));
            assert.ok(games.text.includes('Europa Clipper') && games.text.includes('href="/wire"'));
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
