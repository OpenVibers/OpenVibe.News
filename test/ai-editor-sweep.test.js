'use strict';
/**
 * News' AI editor (server/domain/briefs.js editorSweep, 12-09). Nothing ever reviewed the 152 briefs on production, so
 * every brief page stayed noindex and the briefs sitemap was empty. The editor asks OpenVibe.AI's news.review_brief to
 * check a brief against the reports it cites and records the verdict as an ai_editor review of that exact text:
 * an approval indexes the brief and lists it in /sitemaps/briefs.xml; a problem found rejects it (it waits for a
 * person); a stub provider's verdict and an AI outage record nothing. The briefs list, the wire and a topic page with
 * briefs or wire are indexed (the owner: hide no page from search).
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

const run = (output, { key = 'news.summarize_story', synthetic = false, id = 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E1' } = {}) => ({ status: 201, run: { id, status: 'succeeded', workflow: { key, version: 1 }, synthetic, provenance: { model: 'test-model' }, output } });
const verdict = (output, synthetic = false) => run({ citations: [], gaps: [], note: '', problems: [], ...output }, { key: 'news.review_brief', synthetic, id: 'run_01J8Z3V9Q6N1X2Y3Z4A5B6C7E2' });
const noindexMeta = (html) => /<meta name="robots" content="noindex/.test(html);

(async () => {
    const t = await boot({ ai: true });
    try {
        launchReports(t.sources);
        await t.pull();
        const clusterId = (await t.db().prepare("SELECT cluster_id, count(*) AS n FROM news_source_items WHERE status = 'active' GROUP BY cluster_id ORDER BY n DESC").get()).cluster_id;
        t.ai.setNext(run({ headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [1] }], timeline: [], citations: [0], gaps: [] }));
        assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'a brief to review');
        const reviews = () => t.db().prepare('SELECT reviewer, reviewer_kind, decision, note FROM news_brief_reviews WHERE cluster_id = ? ORDER BY id').all(clusterId);

        await check('a stub verdict and an AI outage record nothing; the brief stays out of search', async () => {
            t.ai.setNext(verdict({ decision: 'approved' }, true));
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 0);
            t.ai.setNext(null);
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'AI down: nothing recorded, no throw');
            assert.deepStrictEqual(await reviews(), []);
            assert.ok(noindexMeta((await t.get(`/briefs/${clusterId}`)).text));
        });

        await check('an approval is recorded as the AI editor for this exact text: the brief is indexed and in the sitemap', async () => {
            t.ai.setNext(verdict({ decision: 'approved', note: 'Every paragraph says what its reports say.' }));
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 1);
            const sent = t.ai.requests.pop();
            assert.strictEqual(sent.workflow, 'news.review_brief');
            assert.strictEqual(sent.input.headline, 'Europa Clipper is on its way');
            assert.deepStrictEqual(sent.input.paragraphs.map((p) => p.text), ['NASA launched Europa Clipper toward Jupiter.', 'It reaches Jupiter in 2030.']);
            for (const p of sent.input.paragraphs) {
                assert.ok(p.citations.length && p.citations.every((n) => Number.isInteger(n) && n >= 0 && n < sent.input.sources.length), 'citations index the sources sent');
            }
            const rows = await reviews();
            assert.deepStrictEqual(rows.map((r) => [r.reviewer, r.reviewer_kind, r.decision]), [['svc:news.ai-editor', 'ai_editor', 'approved']]);
            const page = await t.get(`/briefs/${clusterId}`);
            assert.ok(!noindexMeta(page.text), 'the reviewed brief is indexable');
            assert.ok(page.text.includes("Checked by OpenVibe's AI editor"), 'and says who checked it, never as a person');
            assert.ok((await t.get('/sitemaps/briefs.xml')).text.includes(`/briefs/${clusterId}</loc>`), 'listed in the briefs sitemap');
            assert.ok((await t.get('/sitemap.xml')).text.includes('/sitemaps/briefs.xml'), 'which the index names');
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'an approved brief is not checked again');
        });

        await check('a problem found rejects the remade brief whatever the decision says; it waits for a person', async () => {
            t.clock.advance(60_000);   // a remake is a new text: its own created_at
            await t.db().prepare('UPDATE news_story_clusters SET updated_at = updated_at + 1 WHERE id = ?').run(clusterId);
            t.ai.setNext(run({ headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2031.', citations: [1] }], timeline: [], citations: [0], gaps: [] }));
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'remade for the changed cluster');
            t.ai.setNext(verdict({ decision: 'approved', note: 'One date is wrong.', problems: [{ text: 'It reaches Jupiter in 2031: the reports say 2030.', citations: [1] }] }));
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 1);
            const last = (await reviews()).pop();
            assert.deepStrictEqual([last.reviewer_kind, last.decision], ['ai_editor', 'rejected']);
            assert.match(last.note, /One date is wrong\.\n- It reaches Jupiter in 2031/);
            assert.ok(noindexMeta((await t.get(`/briefs/${clusterId}`)).text), 'the old approval does not carry over to new text');
            assert.ok(!(await t.get('/sitemaps/briefs.xml')).text.includes(`/briefs/${clusterId}<`));
            const before = t.ai.requests.length;
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 0, 'the AI editor decided this text: a person decides next');
            assert.strictEqual(t.ai.requests.length, before);
        });

        await check('a rejected brief is written again on the next sweep, twice at most; then it waits for a person', async () => {
            const brief = async () => (await t.ctx.briefs.get(clusterId)).brief;
            const rewrite = run({ headline: 'Europa Clipper is on its way', summary: 'NASA launched Europa Clipper toward Jupiter.', key_points: [{ text: 'It reaches Jupiter in 2030.', citations: [1] }], timeline: [], citations: [0], gaps: [] });
            const reject = verdict({ decision: 'rejected', note: 'Still wrong.', problems: [{ text: 'A claim.', citations: [0] }] });
            // The rejection above (one so far for this story): the cluster has not changed, the sweep writes it again.
            t.clock.advance(60_000);
            t.ai.setNext(rewrite);
            const before = (await brief()).created_at;
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'rewritten after the first rejection');
            assert.notStrictEqual((await brief()).created_at, before, 'a new text');
            t.ai.setNext(reject);
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 1, 'and reviewed again');
            t.clock.advance(60_000);
            t.ai.setNext(rewrite);
            assert.strictEqual(await t.ctx.briefs.sweep(), 1, 'rewritten after the second');
            t.ai.setNext(reject);
            assert.strictEqual(await t.ctx.briefs.editorSweep(), 1);
            t.clock.advance(60_000);
            const requests = t.ai.requests.length;
            assert.strictEqual(await t.ctx.briefs.sweep(), 0, 'three rejections: it waits for a person');
            assert.strictEqual(t.ai.requests.length, requests, 'and AI is not asked');
        });

        await check('the briefs list, the wire and a topic with wire on it are indexed, the topic in its sitemap', async () => {
            assert.ok(!noindexMeta((await t.get('/briefs')).text), '/briefs');
            assert.ok(!noindexMeta((await t.get('/wire')).text), '/wire');
            let slug = null;
            for (const topic of await t.ctx.topics.list()) {
                if ((await t.ctx.clusters.topicWire(topic.slug, { limit: 1 })).length) { slug = topic.slug; break; }
            }
            assert.ok(slug, 'the launch reports place a cluster in a topic');
            const r = await t.get(`/topics/${slug}`);
            assert.strictEqual(r.status, 200);
            assert.ok(!noindexMeta(r.text), `/topics/${slug} has something to read and is indexed`);
            assert.ok((await t.get('/sitemaps/topics.xml')).text.includes(`/topics/${slug}</loc>`), 'and listed');
        });
    } finally { await t.close(); }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
