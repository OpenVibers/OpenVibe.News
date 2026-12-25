'use strict';
/**
 * Plan 201, the quiet pass of the brief sweep (domain/briefs.js sweepQuiet) under load and failure:
 *   - a run that failed for a passing reason (the provider down, AI restarted mid-run) is not a try: the next tick asks again;
 *   - the pass asks AI at most its share of a tick, also when the runs make nothing;
 *   - quiet briefs it skips (one outlet left; a brief stored before source_basis whose cluster moved but whose reports did
 *     not change) never keep a held-back brief from being read, however many there are.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const DAY = 24 * 3_600_000;
const run = (output, id) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key: 'news.summarize_story', version: 3 }, synthetic: false, provenance: { model: 'test-model' }, output } });
const summary = (word, id) => run({
    headline: `HEADLINE ${word}`, summary: `LEAD ${word} on the first two.`, citations: [0, 1],
    key_points: [{ text: `FIRST-ONLY ${word}.`, citations: [0] }, { text: `SECOND-ONLY ${word}.`, citations: [1] }], timeline: [], gaps: [],
}, id);
const nothingCited = (id) => run({ headline: 'NOTHING CITED', summary: 'Uncited.', citations: [], key_points: [], timeline: [], gaps: [] }, id);
const failed = (code, id) => ({ status: 201, run: { id, status: 'failed', error: { code, detail: 'passing trouble' } } });

/** One story from three outlets with a brief, then four quiet days; `withdraw()` removes its first report upstream. */
async function fixture(t) {
    const reports = launchReports(t.sources);
    await t.pull();
    const db = t.db();
    const itemOf = async (sid) => await db.prepare('SELECT * FROM news_source_items WHERE sources_item_id = ?').get(sid);
    const clusterId = (await itemOf(reports.a.id)).cluster_id;
    t.ai.setNext(summary('ONE', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C901'));
    assert.strictEqual(await t.ctx.briefs.sweep(), 1);
    t.clock.advance(4 * DAY);
    const asked = () => t.ai.requests.filter((r) => r.workflow === 'news.summarize_story').length;
    const withdraw = async () => {
        t.sources.removeItem(reports.a.id, 'licence withdrawn by the publisher');
        const d = await t.deliver({ event_type: 'sources.item.removed', subject: { type: 'item', id: reports.a.id, revision: 2 }, payload: { item_id: reports.a.id, source_key: reports.a.source_key, category: 'news', revision: 2, reason: 'licence withdrawn by the publisher' } });
        assert.strictEqual(d.status, 204, d.text);
        assert.strictEqual((await t.ctx.briefs.get(clusterId)).brief.withdrawn, 1, 'held back');
    };
    return { db, clusterId, asked, withdraw, b: await itemOf(reports.b.id), c: await itemOf(reports.c.id) };
}

/** Copies one row of `table` (every column it may write, `set` replaced). */
async function copyRow(db, table, where, whereArgs, set) {
    const cols = await db.prepare("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = ? AND is_identity = 'NO' AND is_generated = 'NEVER' ORDER BY ordinal_position").all(table);
    const args = [];
    const sel = cols.map(({ column_name: k, data_type: type }) => {
        if (!(k in set)) return k;
        args.push(set[k]);
        return `CAST(? AS ${type})`;
    });
    await db.prepare(`INSERT INTO ${table} (${cols.map((c) => c.column_name).join(', ')}) SELECT ${sel.join(', ')} FROM ${table} WHERE ${where}`).run(...args, ...whereArgs);
}

/**
 * Another quiet story like the fixture's: copies of `items` and a brief of them. held: the brief also cites a report
 * that is gone (rewritten when at least two independent outlets are left). legacy: a brief stored before source_basis
 * whose reports are unchanged though the cluster's clock moved (nothing held: never rewritten by the quiet pass).
 */
async function story(f, n, items, { updatedAt, held = false, legacy = false }) {
    const id = `ncl_quiet_${String(n).padStart(4, '0')}`;
    await copyRow(f.db, 'news_story_clusters', 'id = ?', [f.clusterId], { id, updated_at: updatedAt });
    const ids = [];
    for (const it of items) {
        const copy = `${it.id}_${String(n).padStart(4, '0')}`;
        await copyRow(f.db, 'news_source_items', 'id = ?', [it.id], { id: copy, sources_item_id: `${it.sources_item_id}_${n}`, cluster_id: id });
        ids.push({ id: copy, rev: it.sources_revision });
    }
    const gone = `nsi_gone_${String(n).padStart(4, '0')}`;
    const cited = held ? [gone, ...ids.map((x) => x.id)] : ids.map((x) => x.id);
    const basis = held ? [`${gone}@1`, ...ids.map((x) => `${x.id}@${x.rev}`)].sort().join(',') : null;
    const paragraphs = [{ text: 'Rests on the copies.', sources: [ids[0].id] }, ...(held ? [{ text: 'Rests on the gone one.', sources: [gone] }] : [])];
    await copyRow(f.db, 'news_cluster_briefs', "cluster_id = ? AND kind = 'summary' AND tone = 'neutral'", [f.clusterId], {
        cluster_id: id, source_ids: JSON.stringify(cited), paragraphs: JSON.stringify(paragraphs), item_count: cited.length,
        source_basis: legacy ? null : basis, cluster_updated_at: updatedAt - 1, created_at: updatedAt,
    });
    return id;
}

(async () => {
    await check('a run that failed for a passing reason is not a try: the next tick writes the brief again', async () => {
        const t = await boot({ ai: true });
        try {
            const f = await fixture(t);
            await f.withdraw();
            let n = 2;
            for (const code of ['provider.unavailable', 'run.interrupted']) {
                t.ai.setNext(failed(code, `run_01J8Z3V9Q6N1X2Y3Z4A5B6C9${String(n++).padStart(2, '0')}`));
                const before = f.asked();
                assert.strictEqual(await t.ctx.briefs.sweep(), 0, code);
                assert.strictEqual(f.asked(), before + 1, `${code}: asked once`);
            }
            t.ai.setNext(summary('TWO', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C910'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'AI is back: written again');
            assert.strictEqual((await t.ctx.briefs.get(f.clusterId)).brief.headline, 'HEADLINE TWO');
        } finally { await t.close(); }
    });

    await check('a policy refusal is final for that state: not asked again', async () => {
        const t = await boot({ ai: true });
        try {
            const f = await fixture(t);
            await f.withdraw();
            t.ai.setNext(failed('policy.floor_refused', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C911'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            const before = f.asked();
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            assert.strictEqual(f.asked(), before, 'refused: not asked again until its reports change');
        } finally { await t.close(); }
    });

    await check('the quiet pass asks AI at most half a tick, also when its runs make nothing', async () => {
        const t = await boot({ ai: true });
        try {
            const f = await fixture(t);
            for (let n = 0; n < 5; n++) await story(f, n, [f.b, f.c], { updatedAt: t.clock.now() + n, held: true });
            t.ai.setNext(nothingCited('run_01J8Z3V9Q6N1X2Y3Z4A5B6C912'));
            const before = f.asked();
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            assert.strictEqual(f.asked(), before + 3, 'three of the six a tick may ask');
            assert.strictEqual(await t.ctx.briefs.sweep(), 0);
            assert.strictEqual(f.asked(), before + 5, 'the next tick asks about the other two');
        } finally { await t.close(); }
    });

    await check('200 newer quiet briefs left with one outlet do not keep a held-back brief from being written again', async () => {
        const t = await boot({ ai: true });
        try {
            const f = await fixture(t);
            await f.withdraw();
            t.clock.advance(60_000);
            for (let n = 0; n < 200; n++) await story(f, n, [f.b], { updatedAt: t.clock.now() + n, held: true });
            t.ai.setNext(summary('TWO', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C913'));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.strictEqual((await t.ctx.briefs.get(f.clusterId)).brief.headline, 'HEADLINE TWO');
        } finally { await t.close(); }
    });

    await check('200 newer briefs stored before source_basis with nothing held do not keep a held-back brief waiting', async () => {
        const t = await boot({ ai: true });
        try {
            const f = await fixture(t);
            await f.withdraw();
            t.clock.advance(60_000);
            for (let n = 0; n < 200; n++) await story(f, n, [f.b, f.c], { updatedAt: t.clock.now() + n, legacy: true });
            t.ai.setNext(summary('TWO', 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C914'));
            const before = f.asked();
            assert.strictEqual(await t.ctx.briefs.sweep(), 1);
            assert.strictEqual(f.asked(), before + 1, 'only the held-back one was asked about');
            assert.strictEqual((await t.ctx.briefs.get(f.clusterId)).brief.headline, 'HEADLINE TWO');
        } finally { await t.close(); }
    });
    done();
})().catch((e) => { console.error(e); process.exit(1); });
