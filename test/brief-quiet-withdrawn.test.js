'use strict';
/**
 * Plan 201: the sweep reads only stories active in the last 72 hours, and a report withdrawn or corrected upstream
 * leaves a story's window where it was. So a brief of a story that had gone quiet kept its held-back text for good. The
 * sweep now writes such a brief again too: only one that exists, only when a report it cites is gone or revised, only
 * while enough independent outlets are left, once per change of its cluster (AI being down is not a try).
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const DAY = 24 * 3_600_000;
const run = (output, id) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });
const summary = (word, id) => run({
    headline: `HEADLINE ${word}`, summary: `LEAD ${word} on the first two.`, citations: [0, 1],
    key_points: [{ text: `FIRST-ONLY ${word}.`, citations: [0] }, { text: `SECOND-ONLY ${word}.`, citations: [1] }], timeline: [], gaps: [],
}, id);

(async () => {
    const t = await boot({ ai: true });
    try {
        const reports = launchReports(t.sources);
        await t.pull();
        const itemOf = async (sid) => await t.db().prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
        const clusterId = (await itemOf(reports.a.id)).cluster_id;
        const asked = () => t.ai.requests.filter((r) => r.workflow === 'news.summarize_story').length;
        const remove = async (item, rev) => {
            t.sources.removeItem(item.id, 'licence withdrawn by the publisher');
            const d = await t.deliver({ event_type: 'sources.item.removed', subject: { type: 'item', id: item.id, revision: rev }, payload: { item_id: item.id, source_key: item.source_key, category: 'news', revision: rev, reason: 'licence withdrawn by the publisher' } });
            assert.strictEqual(d.status, 204, d.text);
        };

        await check('the fixture: a brief of one story from three outlets, then four quiet days', async () => {
            t.ai.setNext(summary('ONE', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C801'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            t.clock.advance(4 * DAY);
            const n = asked();
            assert.strictEqual(await t.ctx.briefs.sweep(), 0, 'nothing changed: a quiet story is not asked about');
            assert.strictEqual(asked(), n);
        });

        await check('a cited report withdrawn after the story went quiet: AI down is not a try, the next tick writes it again', async () => {
            await remove(reports.a, 2);
            const before = await t.ctx.briefs.get(clusterId);
            assert.deepStrictEqual([before.fresh, before.brief.withdrawn, before.brief.headline], [false, 1, null], 'held back');
            t.ai.setNext(null);   // OpenVibe.AI answers 503
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            const n = asked();
            t.ai.setNext(summary('TWO', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C802'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'written again from what is left');
            assert.strictEqual(asked(), n + 1);
            const sent = t.ai.requests[t.ai.requests.length - 1].input.sources.map((s) => s.provenance.outlet);
            assert.deepStrictEqual(sent.sort(), ['Paper B', 'Site C'], 'only the live reports went to AI');
            const got = await t.ctx.briefs.get(clusterId);
            assert.deepStrictEqual([got.fresh, got.brief.withdrawn, got.brief.held, got.brief.headline], [true, 0, 0, 'HEADLINE TWO']);
            const list = await t.get('/briefs');
            assert.ok(list.text.includes('LEAD TWO') && !list.text.includes('LEAD ONE'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 0, 'current again: not asked twice');
            assert.strictEqual(asked(), n + 1);
        });

        await check('a cited report corrected after the story went quiet: written again; a run with no cited text is not repeated', async () => {
            t.sources.updateItem(reports.b.id, { title: 'Europa Clipper lifts off as NASA begins long trip to Jupiter (corrected)' });
            await t.pull();
            assert.strictEqual((await itemOf(reports.b.id)).cluster_id, clusterId);
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.corrected, 1);
            t.ai.setNext(run({ headline: 'NOTHING CITED', summary: 'Uncited.', citations: [], key_points: [], timeline: [], gaps: [] }, 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C803'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            const n = asked();
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            assert.strictEqual(asked(), n, 'the same state is not asked again');
            t.sources.updateItem(reports.b.id, { title: 'Europa Clipper lifts off as NASA begins long trip to Jupiter (corrected twice)' });
            await t.pull();
            t.ai.setNext(summary('THREE', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C804'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'a new change is a new try');
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.headline, 'HEADLINE THREE');
        });

        await check('a brief stored before source_basis: a correction a minute later is noticed by the cluster clock', async () => {
            await t.db().prepare('UPDATE news_cluster_briefs SET source_basis = NULL WHERE cluster_id = ?').run(clusterId);
            t.clock.advance(60_000);
            t.sources.updateItem(reports.c.id, { title: 'Why NASA is sending Europa Clipper to Jupiter (corrected)' });
            await t.pull();
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.corrected, 1);
            t.ai.setNext(summary('BORN-BEFORE', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C806'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.headline, 'HEADLINE BORN-BEFORE');
        });

        await check('one outlet left: not asked, and the brief leaves the list', async () => {
            await remove(reports.c, 2);
            const n = asked();
            t.ai.setNext(summary('FOUR', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C805'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            assert.strictEqual(asked(), n);
            assert.ok(!(await t.get('/briefs')).text.includes(`/briefs/${clusterId}`));
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
