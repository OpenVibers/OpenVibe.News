'use strict';
/**
 * Plan 201: an AI brief stays grounded through a correction. When a report it was written from is removed upstream
 * (a licence withdrawn) or moved to another story by a split that repairs a mixed cluster, the paragraphs that cite it,
 * the headline and the list of what the AI left out are held back everywhere the brief is shown (its page, /briefs,
 * the front page, its share card) until it is written again; the page says why. Paragraphs that rest only on live
 * reports stay.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const run = (output, id) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });

(async () => {
    const t = await boot({ ai: true });
    try {
        const reports = launchReports(t.sources);
        await t.pull();
        const itemOf = async (sid) => await t.db().prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
        const clusterId = (await itemOf(reports.a.id)).cluster_id;

        await check('the fixture: one story from three outlets, with a brief citing each report', async () => {
            for (const r of [reports.b, reports.c]) assert.strictEqual((await itemOf(r.id)).cluster_id, clusterId, 'the three reports are one story');
            t.ai.setNext(run({
                headline: 'HEADLINE WRITTEN WITH WIRE A',
                summary: 'LEAD resting on Wire A and Paper B.', citations: [0, 1],
                key_points: [{ text: 'ONLY-WIRE-A point.', citations: [0] }, { text: 'PAPER-B point.', citations: [1] }, { text: 'SITE-C point.', citations: [2] }],
                timeline: [], gaps: ['GAP written with Wire A in view'],
            }, 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C701'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            const got = await t.ctx.briefs.get(clusterId);
            assert.deepStrictEqual([got.brief.withdrawn, got.brief.held, got.brief.paragraphs.length], [0, 0, 4]);
            assert.ok((await t.get(`/briefs/${clusterId}`)).text.includes('HEADLINE WRITTEN WITH WIRE A'));
        });

        await check('a report removed upstream: what cited it, the headline and the gaps leave the page; the rest stays, with why', async () => {
            t.sources.removeItem(reports.a.id, 'licence withdrawn by the publisher');
            const d = await t.deliver({ event_type: 'sources.item.removed', subject: { type: 'item', id: reports.a.id, revision: 2 }, payload: { item_id: reports.a.id, source_key: 'wire-a', category: 'news', revision: 2, reason: 'licence withdrawn by the publisher' } });
            assert.strictEqual(d.status, 204, d.text);
            const got = await t.ctx.briefs.get(clusterId);
            assert.ok(got.enough, 'two outlets are left');
            assert.strictEqual(got.fresh, false, 'a brief citing a gone report is not current');
            assert.deepStrictEqual(got.brief.paragraphs.map((p) => p.text), ['PAPER-B point.', 'SITE-C point.']);
            assert.deepStrictEqual([got.brief.withdrawn, got.brief.held, got.brief.headline, got.brief.gaps], [1, 2, null, []]);
            const page = await t.get(`/briefs/${clusterId}`);
            assert.strictEqual(page.status, 200);
            for (const gone of ['LEAD resting on Wire A', 'ONLY-WIRE-A point', 'HEADLINE WRITTEN WITH WIRE A', 'GAP written with Wire A']) assert.ok(!page.text.includes(gone), `${gone} is held back`);
            assert.ok(page.text.includes('PAPER-B point.') && page.text.includes('SITE-C point.'));
            assert.ok(page.text.includes('A report this was written from was withdrawn or moved to another story, so the 2 parts that rested on it are hidden until it is written again.'));
            assert.ok(!page.text.includes('New reports arrived since this was written'));
            assert.ok(page.text.includes('noindex'));
            const list = await t.get('/briefs');
            assert.ok(list.text.includes(`/briefs/${clusterId}`), 'still listed: grounded text is left');
            assert.ok(!list.text.includes('LEAD resting on Wire A') && !list.text.includes('HEADLINE WRITTEN WITH WIRE A'));
            assert.ok(list.text.includes('PAPER-B point.'), 'the list shows the first paragraph still grounded');
            const home = await t.get('/');
            assert.ok(!home.text.includes('HEADLINE WRITTEN WITH WIRE A') && !home.text.includes('LEAD resting on Wire A'));
            const card = await t.get(`/social/briefs/${clusterId}.svg`);
            assert.ok(!card.text.includes('HEADLINE WRITTEN WITH WIRE A'));
        });

        await check('a split that repairs a mixed cluster: paragraphs citing the moved report are held back; nothing grounded is left, so it is unlisted', async () => {
            t.sources.addSource('desk-d', { name: 'Desk D' });
            const dItem = t.sources.addItem({ source_key: 'desk-d', title: 'NASA Europa Clipper launch: the probe heads for Jupiter moon Europa', url: 'https://desk-d.example/europa-clipper', summary: null, authors: [], published_at: '2026-09-22T10:30:00Z' });
            await t.pull();
            const d = await itemOf(dItem.id);
            assert.strictEqual(d.cluster_id, clusterId, 'the fourth report joined the story');
            t.ai.setNext(run({
                headline: 'HEADLINE WRITTEN WITH DESK D', summary: 'LEAD resting on Desk D.', citations: [2],
                key_points: [{ text: 'BOTH-B-AND-D point.', citations: [0, 2] }], timeline: [], gaps: [],
            }, 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C702'));
            await t.ctx.briefs.make(clusterId);   // written again with the new report (the sweep's job; called here directly)
            assert.ok((await t.get(`/briefs/${clusterId}`)).text.includes('HEADLINE WRITTEN WITH DESK D'));
            const r = await t.api(`/clusters/${clusterId}/split`, { json: { items: [d.id], reason: 'a different story' } });
            assert.strictEqual(r.status, 201, r.text);
            const got = await t.ctx.briefs.get(clusterId);
            assert.strictEqual(got.fresh, false, 'same count, same clock: still not current once a cited report moved');
            assert.deepStrictEqual([got.brief.paragraphs.length, got.brief.withdrawn, got.brief.held], [0, 1, 2]);
            const page = await t.get(`/briefs/${clusterId}`);
            assert.ok(!page.text.includes('HEADLINE WRITTEN WITH DESK D') && !page.text.includes('LEAD resting on Desk D') && !page.text.includes('BOTH-B-AND-D point'));
            assert.ok(page.text.includes('A report this was written from was withdrawn or moved to another story, so it is hidden until it is written again.'));
            assert.ok(!(await t.get('/briefs')).text.includes(`/briefs/${clusterId}`), 'a brief with nothing grounded left is not listed');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
