'use strict';
/**
 * Plan 201, the review of #529: a brief is current only for the exact reports it was written from. Each check runs on
 * a fixed clock, so nothing here can lean on a clock tick to notice a change:
 *
 *   - a report replaced by another (the same count): the sitemap drops it, the sweep writes it again
 *   - a report corrected under the same id: the review queue drops it, the sweep writes it again, the sitemap drops it
 *   - a report no longer eligible (its date moved past the window): held back on /briefs, on a warm front page and on a
 *     warm menu card, like a withdrawn one
 *   - a report moved by a split: held back on a warm front page and a warm menu card
 *   - the list of briefs is filled past the briefs that have nothing grounded left (no filter after the LIMIT)
 *   - two runs for one brief: the run started on reports that have since changed never overwrites, in either order
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

let runs = 0;
const summary = (tag, lead, points = []) => ({ headline: `HEADLINE ${tag}`, summary: `LEAD ${tag}.`, citations: lead,
    key_points: points.map(([text, citations]) => ({ text, citations })), timeline: [], gaps: [] });
const run = (output) => ({ status: 201, run: { id: `run_01J8Z3V9Q6N1X2Y3Z4A5B6C${String(++runs).padStart(3, '0')}`, status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });

(async () => {
    const t = await boot({ ai: true });
    try {
        const reports = launchReports(t.sources);
        t.sources.addSource('desk-d', { name: 'Desk D' });
        t.sources.addSource('city-e', { name: 'City E' });
        await t.pull();
        const itemOf = async (sid) => await t.db().prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
        const clusterId = (await itemOf(reports.a.id)).cluster_id;
        const approve = async (id) => { const r = await t.api(`/briefs/${id}/reviews`, { json: { kind: 'summary', tone: 'neutral', decision: 'approved' } }); assert.strictEqual(r.status, 201, r.text); };
        const inSitemap = async (id) => (await t.get('/sitemaps/briefs.xml')).text.includes(`/briefs/${id}`);
        const queued = async (id) => (await t.api('/review-queue')).json().items.some((i) => i.kind === 'ai_brief' && i.id === id);
        const menu = async () => (await t.get('/.well-known/openvibe-menu.json')).text;
        let dItem = null;

        await check('a report replaced by another, the count unchanged: the brief is not current, leaves the sitemap and is written again', async () => {
            t.ai.setNext(run(summary('ONE', [0, 1], [['B-AND-C point.', [1, 2]]])));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            await approve(clusterId);
            assert.ok(await inSitemap(clusterId), 'approved and current: in the sitemap');
            t.sources.removeItem(reports.a.id, 'licence withdrawn by the publisher');
            dItem = t.sources.addItem({ source_key: 'desk-d', title: 'NASA Europa Clipper launch: the probe heads for Jupiter moon Europa', url: 'https://desk-d.example/europa-clipper', summary: null, authors: [], published_at: '2026-09-22T10:30:00Z' });
            await t.pull();
            assert.strictEqual((await itemOf(dItem.id)).cluster_id, clusterId, 'the new report joined the story');
            const got = await t.ctx.briefs.get(clusterId);
            assert.strictEqual(got.reports.length, 3, 'three reports, as before');
            assert.strictEqual(got.fresh, false);
            assert.ok(!await inSitemap(clusterId), 'a brief resting on a withdrawn report leaves the sitemap');
            assert.ok((await t.get(`/briefs/${clusterId}`)).text.includes('noindex'));
            t.ai.setNext(run(summary('TWO', [0, 1], [['C-AND-D point.', [1, 2]]])));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'the sweep writes it again');
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).fresh, true);
        });

        await check('a report corrected under the same id: not current, out of the review queue and the sitemap, written again', async () => {
            assert.ok(await queued(clusterId), 'the new text waits for a review');
            t.sources.updateItem(reports.b.id, { title: 'Europa Clipper lifts off as NASA begins long trip to Jupiter (corrected)' });
            await t.pull();
            assert.strictEqual((await itemOf(reports.b.id)).cluster_id, clusterId);
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).fresh, false, 'written from the report before its correction');
            assert.ok(!await queued(clusterId), 'a brief that is not current is not offered for review');
            t.ai.setNext(run(summary('THREE', [0, 1], [['C-AND-D point.', [1, 2]]])));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'the sweep writes it again');
            await approve(clusterId);
            assert.ok(await inSitemap(clusterId));
            t.sources.updateItem(reports.b.id, { title: 'Europa Clipper lifts off as NASA begins long trip to Jupiter (corrected twice)' });
            await t.pull();
            assert.ok(!await inSitemap(clusterId), 'an approval of the text before the correction no longer indexes it');
            const page = await t.get(`/briefs/${clusterId}`);
            assert.ok(page.text.includes('noindex') && !page.text.includes('Reviewed by a person'));
        });

        await check('a report no longer eligible (its date moved past the window): held back on /briefs, a warm front page and a warm menu card', async () => {
            // Reports now: b 09:30, c 10:00, d 10:30. The lead rests on Site C alone.
            t.ai.setNext(run(summary('FOUR', [1], [['B-ONLY point.', [0]]])));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.ok((await t.get('/')).text.includes('LEAD FOUR'), 'the front page is warm with the lead');
            assert.ok((await menu()).includes('HEADLINE FOUR'), 'the menu card is warm with the headline');
            t.sources.updateItem(reports.c.id, { published_at: '2026-12-01T00:00:00Z' });
            await t.pull();
            const got = await t.ctx.briefs.get(clusterId);
            assert.ok(!got.reports.some((r) => r.sources_item_id === reports.c.id), 'not a live report now');
            assert.deepStrictEqual(got.brief.paragraphs.map((p) => p.text), ['B-ONLY point.']);
            const list = await t.get('/briefs');
            assert.ok(!list.text.includes('LEAD FOUR') && !list.text.includes('HEADLINE FOUR'), 'the list holds the lead back');
            assert.ok(list.text.includes('B-ONLY point.'));
            const home = await t.get('/');
            assert.ok(!home.text.includes('LEAD FOUR') && !home.text.includes('HEADLINE FOUR'), 'the warm front page is built again');
            assert.ok(!(await menu()).includes('HEADLINE FOUR'), 'the warm menu card is built again');
        });

        let bikeId = null;
        await check('the list of briefs is filled past a brief with nothing grounded left; a moved report leaves warm caches', async () => {
            t.sources.addItem({ source_key: 'paper-b', title: 'City council approves new bike lanes downtown', url: 'https://paper-b.example/bike-lanes', published_at: '2026-09-22T08:00:00Z' });
            t.sources.addItem({ source_key: 'city-e', title: 'City council approves downtown bike lanes plan', url: 'https://city-e.example/bike-lanes', published_at: '2026-09-22T08:10:00Z' });
            t.sources.updateItem(reports.c.id, { published_at: '2026-09-22T10:00:00Z' });
            await t.pull();
            bikeId = (await t.db().prepare("SELECT cluster_id FROM news_source_items WHERE canonical_url = 'https://city-e.example/bike-lanes'").get()).cluster_id;
            assert.notStrictEqual(bikeId, clusterId);
            assert.strictEqual((await t.db().prepare("SELECT cluster_id FROM news_source_items WHERE canonical_url = 'https://paper-b.example/bike-lanes'").get()).cluster_id, bikeId, 'the bike lane reports are one story');
            t.ai.setNext(run(summary('BIKE', [0, 1])));
            await t.ctx.briefs.make(bikeId);
            // Europa again from b, c, d: every paragraph rests on Desk D.
            t.ai.setNext(run(summary('FIVE', [2], [['D-ONLY point.', [2]]])));
            await t.ctx.briefs.make(clusterId);
            assert.deepStrictEqual((await t.ctx.briefs.latest(2)).map((b) => b.cluster_id), [clusterId, bikeId], 'Europa is the newer story');
            assert.ok((await t.get('/')).text.includes('LEAD FIVE'), 'the front page is warm');
            assert.ok((await menu()).includes('HEADLINE FIVE'), 'the menu card is warm');
            const r = await t.api(`/clusters/${clusterId}/split`, { json: { items: [(await itemOf(dItem.id)).id], reason: 'a different story' } });
            assert.strictEqual(r.status, 201, r.text);
            assert.deepStrictEqual((await t.ctx.briefs.latest(1)).map((b) => b.cluster_id), [bikeId], 'one asked for, one given: the next grounded brief');
            const home = await t.get('/');
            assert.ok(!home.text.includes('LEAD FIVE') && !home.text.includes('D-ONLY point'));
            assert.ok(home.text.includes('LEAD BIKE'));
            const card = await menu();
            assert.ok(!card.includes('HEADLINE FIVE') && card.includes('HEADLINE BIKE'), 'the warm menu card is built again');
        });

        // Two runs for one brief: the older started before a report was corrected, the newer after it.
        async function race(order) {
            const real = t.ctx.ai.run;
            const waiting = [];
            let reached = null;
            t.ctx.ai.run = (workflow, input) => new Promise((resolve) => { waiting.push({ input, resolve }); reached(); });
            const started = () => new Promise((r) => { reached = r; });
            const settle = (p) => p.then(() => null, (err) => err);
            try {
                let at = started();
                const older = settle(t.ctx.briefs.make(bikeId));
                await at;
                t.sources.updateItem(t.sources.items.find((i) => i.canonical_url === 'https://city-e.example/bike-lanes').id, { title: `City council approves downtown bike lanes plan (${order})` });
                await t.pull();
                at = started();
                const newer = settle(t.ctx.briefs.make(bikeId));
                await at;
                const answer = (tag) => ({ output: summary(tag, [0, 1]), runId: `run_${tag}`, workflow: { model: 'test-model' }, stub: false });
                const out = {};
                if (order === 'older last') {
                    waiting[1].resolve(answer('NEWER')); out.newer = await newer;
                    waiting[0].resolve(answer('OLDER')); out.older = await older;
                } else {
                    waiting[0].resolve(answer('OLDER')); out.older = await older;
                    waiting[1].resolve(answer('NEWER')); out.newer = await newer;
                }
                return out;
            } finally {
                t.ctx.ai.run = real;
            }
        }

        await check('the older run finishes last: it does not overwrite the brief written from the corrected report', async () => {
            const out = await race('older last');
            assert.strictEqual(out.newer, null);
            assert.strictEqual(out.older && out.older.code, 'brief.sources_changed');
            const got = await t.ctx.briefs.get(bikeId);
            assert.deepStrictEqual([got.brief.run_id, got.brief.headline, got.fresh], ['run_NEWER', 'HEADLINE NEWER', true]);
        });

        await check('the older run finishes first: it is refused; the newer one is stored', async () => {
            const out = await race('older first');
            assert.strictEqual(out.older && out.older.code, 'brief.sources_changed');
            assert.strictEqual(out.newer, null);
            const got = await t.ctx.briefs.get(bikeId);
            assert.deepStrictEqual([got.brief.run_id, got.fresh], ['run_NEWER', true]);
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
