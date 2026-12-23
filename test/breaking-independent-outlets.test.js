'use strict';
/**
 * Plan 201: Breaking on /live and a brief's "N reports by N outlets" line use one count, the independent outlets of
 * normalize.independentSources (domain/briefs.js independentOf). Three releases in an hour from one entity, under three
 * outlet names and three feeds on one publisher's domain, are one outlet: not Breaking, and the brief's line says so.
 * The same reports on three publishers' domains are Breaking and read "by 3 outlets".
 */
const assert = require('assert');
const { boot, check, done, makeClock, launchReports } = require('./helpers/boot');
const { isBreaking } = require('../server/domain/briefs');

const breakingCount = (html) => (html.match(/class="wire-cluster is-breaking"/g) || []).length;
const eyebrow = (html) => {
    const m = /<p class="eyebrow">([\s\S]*?)<\/p>/.exec(html);
    return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
};

(async () => {
    // 10:30: the three reports (09:00, 09:30, 10:00) are all in the last two hours.
    const t = await boot({ ai: true, clock: makeClock(Date.parse('2026-09-22T10:30:00Z')) });
    try {
        const reports = launchReports(t.sources, {
            a: { url: 'https://acme-space.example/press/europa-clipper-launch' },
            b: { url: 'https://newsroom.acme-space.example/2026/09/22/europa-clipper' },
            c: { url: 'https://blog.acme-space.example/europa-clipper-why' },
        });
        await t.pull();
        const itemOf = async (sid) => await t.db().prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
        const clusterId = (await itemOf(reports.a.id)).cluster_id;

        await check('the fixture: one story on /live, three reports, outlet names and feeds, one publisher domain', async () => {
            const rows = await Promise.all([reports.a, reports.b, reports.c].map((r) => itemOf(r.id)));
            assert.ok(rows.every((r) => r.cluster_id === clusterId && r.status === 'active'));
            assert.strictEqual(new Set(rows.map((r) => r.outlet)).size, 3);
            assert.strictEqual(new Set(rows.map((r) => r.source_key)).size, 3);
            const wire = await t.ctx.clusters.wire({ limit: 40 });
            assert.deepStrictEqual(wire.map((c) => c.id), [clusterId]);
        });

        await check('one entity\'s burst of releases is not Breaking, and the brief says one independent outlet', async () => {
            const live = await t.get('/live');
            assert.strictEqual(live.status, 200);
            assert.strictEqual(breakingCount(live.text), 0, 'not Breaking');
            assert.match(live.text, /marks a subject that three or more reports from 2 or more independent outlets covered in the last two hours\. Outlets that share a publisher or a feed count as one\./);
            const page = await t.get(`/briefs/${clusterId}`);
            assert.strictEqual(eyebrow(page.text), 'Reports 3 reports by 1 independent outlet, under 3 names: Wire A, Paper B, Site C');
        });

        await check('the same reports on three publishers are Breaking, and the brief says three outlets', async () => {
            for (const [r, host] of [[reports.a, 'wire-a'], [reports.b, 'paper-b'], [reports.c, 'site-c']]) {
                await t.db().prepare('UPDATE news_source_items SET canonical_url = ? WHERE sources_item_id = ?').run(`https://${host}.example/europa-clipper`, r.id);
            }
            assert.strictEqual(breakingCount((await t.get('/live')).text), 1, 'Breaking');
            assert.strictEqual(eyebrow((await t.get(`/briefs/${clusterId}`)).text), 'AI brief from 3 reports by 3 outlets: Wire A, Paper B, Site C');
        });

        await check('two of the three on one domain: Breaking needs the configured independent count, not the names', async () => {
            await t.db().prepare('UPDATE news_source_items SET canonical_url = ? WHERE sources_item_id = ?').run('https://wire-a.example/europa-clipper-2', reports.b.id);
            assert.strictEqual(breakingCount((await t.get('/live')).text), 1, 'two independent outlets are enough at the default 2');
            const [c] = await t.ctx.clusters.wire({ limit: 40 });
            assert.strictEqual(isBreaking(c.items, { now: t.clock.now(), minOutlets: 3 }), false, 'not at 3');
            assert.strictEqual(isBreaking(c.items, { now: t.clock.now(), minOutlets: 2 }), true);
            assert.match((await t.get(`/briefs/${clusterId}`)).text, /3 reports by 2 independent outlets, under 3 names: Wire A, Paper B, Site C/);
        });

        await check('the clock moved on: two reports in the last two hours are not Breaking', async () => {
            t.clock.set(Date.parse('2026-09-22T11:15:00Z'));
            assert.strictEqual(breakingCount((await t.get('/live')).text), 0);
        });

        await check('an item without its feed key can only take Breaking away, never give it', async () => {
            const now = Date.parse('2026-09-22T10:30:00Z');
            const items = ['a', 'b', 'c'].map((x) => ({ id: x, url: `https://${x}.example/s`, outlet: x.toUpperCase(), published_at: '2026-09-22T10:00:00Z' }));
            assert.strictEqual(isBreaking(items, { now }), false);
            assert.strictEqual(isBreaking(items.map((i) => ({ ...i, source_key: i.id })), { now }), true);
            assert.strictEqual(isBreaking(null, { now }), false);
        });

        await check('the front page\'s questions give the same rule', async () => {
            const home = await t.get('/');
            assert.ok(home.text.includes('Breaking marks a subject that three or more reports from 2 or more independent outlets covered in the last two hours.'));
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
