'use strict';
/**
 * Plan 201: the wire's "N reports (A, B, C)" line, on the front page, on a topic page and on /wire, says when its
 * outlet names are fewer independent outlets (domain/briefs.js independentOf, the count a brief's line and Breaking
 * use). Three releases from one entity, under three names on one publisher's domain, read "3 reports by 1 independent
 * outlet, under 3 names"; the same reports on three publishers read "3 reports (…)" as before. A report withdrawn
 * upstream moves the count with it, and an item without its feed key never makes the line say "one outlet".
 */
const assert = require('assert');
const { boot, check, done, makeClock, launchReports } = require('./helpers/boot');
const pages = require('../server/render/pages');
const { MISSING_SOURCE_KEY } = require('../server/domain/source-items');

const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
// The line under the lead headline of each wire cluster (the front page and topic pages).
const leadLines = (html) => [...html.matchAll(/<p class="wire-lead">[\s\S]*?<\/p><p class="meta">([\s\S]*?)<\/p>/g)].map((m) => text(m[1]));

(async () => {
    const t = await boot({ clock: makeClock(Date.parse('2026-09-22T10:30:00Z')) });
    try {
        const reports = launchReports(t.sources, {
            a: { url: 'https://acme-space.example/press/europa-clipper-launch' },
            b: { url: 'https://newsroom.acme-space.example/2026/09/22/europa-clipper' },
            c: { url: 'https://blog.acme-space.example/europa-clipper-why' },
        });
        await t.pull();
        const [cluster] = await t.ctx.clusters.wire({ limit: 40 });

        await check('the fixture: one cluster, three names, three feeds, one publisher', async () => {
            assert.strictEqual(cluster.items.length, 3);
            assert.strictEqual(new Set(cluster.items.map((i) => i.outlet)).size, 3);
        });

        await check('the front page says three names are one independent outlet', async () => {
            const r = await t.get('/');
            assert.strictEqual(r.status, 200);
            assert.ok(leadLines(r.text).some((l) => l.endsWith('· 3 reports by 1 independent outlet, under 3 names (Site C, Paper B, Wire A)')), leadLines(r.text).join(' | '));
        });

        await check('the topic page\'s wire says the same (its items carry their feed keys too)', async () => {
            const r = await t.get('/topics/space');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('From the wire on'), 'the cluster is on the space topic');
            assert.ok(leadLines(r.text).some((l) => l.endsWith('· 3 reports by 1 independent outlet, under 3 names (Site C, Paper B, Wire A)')), leadLines(r.text).join(' | '));
        });

        await check('/wire says it above the cluster\'s reports', async () => {
            const r = await t.get('/wire');
            assert.strictEqual(r.status, 200);
            assert.ok(r.text.includes('<p class="meta">3 reports by 1 independent outlet, under 3 names</p>'));
        });

        await check('a report withdrawn upstream moves the count: two names, one outlet', async () => {
            t.sources.removeItem(reports.b.id, 'withdrawn by the publisher');
            await t.pull();
            assert.ok(leadLines((await t.get('/')).text).some((l) => l.endsWith('· 2 reports by 1 independent outlet, under 2 names (Site C, Wire A)')));
        });

        await check('on two publishers\' domains it says two of three names, and on three it says nothing more', async () => {
            t.sources.addItem({ source_key: 'paper-b', title: 'Europa Clipper lifts off as NASA begins long trip to Jupiter', url: 'https://paper-b.example/2026/09/22/europa-clipper-2', published_at: '2026-09-22T09:35:00Z' });
            await t.pull();
            assert.strictEqual((await t.ctx.clusters.wire({ limit: 40 }))[0].items.length, 3, 'the new report joined the cluster');
            assert.ok(leadLines((await t.get('/')).text).some((l) => l.endsWith('· 3 reports by 2 independent outlets, under 3 names (Site C, Paper B, Wire A)')));
            // Site C's report moves to its own domain upstream: withdrawn there and published again.
            t.sources.removeItem(reports.c.id, 'moved');
            t.sources.addItem({ source_key: 'site-c', title: 'Why NASA is sending Europa Clipper to Jupiter', url: 'https://site-c.example/europa-clipper-why', published_at: '2026-09-22T10:00:00Z' });
            await t.pull();
            assert.strictEqual((await t.ctx.clusters.wire({ limit: 40 }))[0].items.length, 3);
            const lines = leadLines((await t.get('/')).text);
            assert.ok(lines.some((l) => l.endsWith('· 3 reports (Site C, Paper B, Wire A)')), lines.join(' | '));
            assert.ok(!lines.some((l) => l.includes('independent')), 'three publishers: the names are the outlets');
            assert.ok(!(await t.get('/wire')).text.includes('independent outlet'));
        });

        await check('an item without its feed key never makes the line say one outlet', async () => {
            const items = ['a', 'b', 'c'].map((x) => ({ id: x, headline: `Report ${x}`, url: `https://${x}.example/s`, outlet: x.toUpperCase(), published_at: '2026-09-22T10:00:00Z' }));
            const html = pages.wireSection([{ id: 'c1', items }]);
            assert.ok(!html.includes('independent'), html);
            assert.ok(pages.wireSection([{ id: 'c1', items: items.map((i) => ({ ...i, source_key: 'one-feed' })) }]).includes('3 reports by 1 independent outlet, under 3 names (A, B, C)'));
        });

        await check('stored-missing-key: the placeholder ingest stores for a missing feed key never makes the line say one outlet', async () => {
            // domain/source-items.js stores String(item.source_key || 'unknown'); the wire reads that value back.
            assert.strictEqual(MISSING_SOURCE_KEY, 'unknown');
            const items = ['a', 'b', 'c'].map((x) => ({ id: x, headline: `Report ${x}`, url: `https://${x}.example/s`, outlet: x.toUpperCase(), published_at: '2026-09-22T10:00:00Z' }));
            const stored = pages.wireSection([{ id: 'c1', items: items.map((i) => ({ ...i, source_key: 'unknown' })) }]);
            assert.ok(!stored.includes('independent'), stored);
            assert.ok(stored.includes('3 reports (A, B, C)'), stored);
            // One item with the placeholder among real keys is enough to keep the claim away.
            const mixed = pages.wireSection([{ id: 'c1', items: items.map((i, n) => ({ ...i, source_key: n === 0 ? 'unknown' : 'one-feed' })) }]);
            assert.ok(!mixed.includes('independent'), mixed);
            // A real shared feed key still says one outlet; three distinct real keys on three domains say nothing more.
            assert.ok(pages.wireSection([{ id: 'c1', items: items.map((i) => ({ ...i, source_key: 'one-feed' })) }]).includes('3 reports by 1 independent outlet, under 3 names (A, B, C)'));
            const distinct = pages.wireSection([{ id: 'c1', items: items.map((i) => ({ ...i, source_key: `feed-${i.id}` })) }]);
            assert.ok(!distinct.includes('independent'), distinct);
            assert.ok(distinct.includes('3 reports (A, B, C)'), distinct);
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
