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
 *   - a report corrected while OpenVibe.AI is unavailable: the headline and the paragraphs citing it are held on every
 *     page, the paragraphs citing only unchanged reports stay; a brief stored before source_basis is held and stale too
 *   - a front page built from rows read before a correction is neither shown nor kept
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

        // ── brief-lifecycle::correction-and-legacy (the review of #529 on e9f4e034) ──
        const cityE = () => t.sources.items.find((i) => i.canonical_url === 'https://city-e.example/bike-lanes');
        let corrections = 0;
        const correctCityE = async () => { t.sources.updateItem(cityE().id, { title: `City council approves downtown bike lanes plan (correction ${++corrections})` }); await t.pull(); };
        const everywhere = async (id) => [
            (await t.get(`/briefs/${id}`)).text, (await t.get('/briefs')).text, (await t.get('/')).text, await menu(), (await t.get(`/social/briefs/${id}.svg`)).text,
        ];

        await check('a report corrected under the same id while OpenVibe.AI is unavailable: what rested on it is held, the rest stays', async () => {
            // Bike lanes: Paper B is report 0, City E report 1. The lead rests on Paper B, the point on City E.
            t.ai.setNext(run(summary('SIX', [0], [['E-ONLY six.', [1]]])));
            await t.ctx.briefs.make(bikeId);
            await approve(bikeId);
            assert.ok(await inSitemap(bikeId));
            assert.ok((await t.get(`/briefs/${bikeId}`)).text.includes('HEADLINE SIX'));
            t.ai.setNext(null);   // OpenVibe.AI answers 503 from here: nothing can be written again
            await correctCityE();
            const got = await t.ctx.briefs.get(bikeId);
            assert.strictEqual(got.fresh, false);
            assert.deepStrictEqual([got.brief.headline, got.brief.paragraphs.map((p) => p.text), got.brief.gaps, got.brief.corrected, got.brief.withdrawn, got.brief.held],
                [null, ['LEAD SIX.'], [], 1, 0, 1], 'the headline and the paragraph citing the corrected report are held; the lead resting on Paper B stays');
            assert.strictEqual(await t.ctx.briefs.sweep(), 0, 'OpenVibe.AI is unavailable: nothing is written again');
            assert.strictEqual((await t.ctx.briefs.get(bikeId)).brief.headline, null, 'and the superseded text stays held');
            for (const text of await everywhere(bikeId)) {
                assert.ok(!text.includes('HEADLINE SIX') && !text.includes('E-ONLY six.'), 'no reader sees the text written before the correction');
            }
            const page = await t.get(`/briefs/${bikeId}`);
            assert.ok(page.text.includes('LEAD SIX.'), 'the part resting on Paper B, unchanged, is still shown');
            assert.ok(page.text.includes('A report this was written from was corrected since, so the part that rested on it is hidden until it is written again.'));
            assert.ok(page.text.includes('noindex') && !await inSitemap(bikeId) && !await queued(bikeId));
            assert.ok((await t.get('/briefs')).text.includes('LEAD SIX.'), 'the list keeps the grounded part');
        });

        await check('a brief stored before source_basis (legacy): a correction at or after it was written holds it and makes it stale', async () => {
            // On the fixed clock the cluster's updated_at does not move on the correction, as on a busy minute in production:
            // only the report itself says it was corrected after the brief was written.
            const t1 = t.clock.advance(60_000);
            await t.db().prepare('UPDATE news_story_clusters SET updated_at = ? WHERE id = ?').run(t1, bikeId);
            t.ai.setNext(run(summary('SEVEN', [0], [['E-ONLY seven.', [1]]])));
            await t.ctx.briefs.make(bikeId);
            await t.db().prepare("UPDATE news_cluster_briefs SET source_basis = NULL WHERE cluster_id = ? AND kind = 'summary' AND tone = 'neutral'").run(bikeId);
            t.ai.setNext(null);
            const before = await t.ctx.briefs.get(bikeId);
            assert.deepStrictEqual([before.fresh, before.brief.headline, before.brief.paragraphs.length], [true, 'HEADLINE SEVEN', 2], 'legacy and nothing corrected since: current, shown whole');
            await approve(bikeId);
            assert.ok(await inSitemap(bikeId));
            await correctCityE();
            assert.strictEqual(Number((await t.db().prepare('SELECT updated_at FROM news_story_clusters WHERE id = ?').get(bikeId)).updated_at), t1, 'the cluster row reads as before');
            const got = await t.ctx.briefs.get(bikeId);
            assert.strictEqual(got.fresh, false, 'a legacy brief is not current once a report it rests on is corrected after it');
            assert.deepStrictEqual([got.brief.headline, got.brief.paragraphs.map((p) => p.text), got.brief.corrected], [null, ['LEAD SEVEN.'], 1]);
            assert.ok(!await inSitemap(bikeId) && !await queued(bikeId), 'out of the sitemap and the review queue');
            for (const text of await everywhere(bikeId)) assert.ok(!text.includes('HEADLINE SEVEN') && !text.includes('E-ONLY seven.'));
            t.ai.setNext(run(summary('SEVEN-B', [0, 1])));
            assert.ok(await t.ctx.briefs.sweep() >= 1, 'with OpenVibe.AI back, the sweep writes it again');
            assert.strictEqual((await t.ctx.briefs.get(bikeId)).fresh, true);
        });

        await check('a front page built from rows read before a correction is neither shown nor kept', async () => {
            // The lead rests on City E, the point on Paper B.
            t.ai.setNext(run(summary('EIGHT', [1], [['B-ONLY eight.', [0]]])));
            await t.ctx.briefs.make(bikeId);
            t.clock.advance(60_000);   // a new minute: the next front page is built
            const real = t.ctx.briefs.latest;
            let entered = null;
            let release = null;
            const reached = new Promise((r) => { entered = r; });
            const held = new Promise((r) => { release = r; });
            t.ctx.briefs.latest = async (...a) => { t.ctx.briefs.latest = real; const out = await real(...a); entered(); await held; return out; };
            try {
                const first = t.get('/');
                await reached;   // its briefs are read: the lead resting on City E is among them
                await correctCityE();
                release();
                const home = (await first).text;
                assert.ok(!home.includes('HEADLINE EIGHT') && !home.includes('LEAD EIGHT'), 'the reader who asked during the correction gets the page as it is now');
                assert.ok(home.includes('B-ONLY eight.'));
                const again = (await t.get('/')).text;
                assert.ok(!again.includes('HEADLINE EIGHT') && !again.includes('LEAD EIGHT'), 'and the next reader too');
            } finally {
                t.ctx.briefs.latest = real;
                release();
            }
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
