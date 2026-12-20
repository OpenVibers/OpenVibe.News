'use strict';
/**
 * Registry terms in story bodies (plan-link-graph-1218 piece 5, News consumer): a published story links
 * registry terms through the shared linker; a draft preview does not (editors read the text as written).
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done, launchReports } = require('./helpers/boot');

const BODY = [
    'The Europa Clipper left the pad on a Falcon Heavy rocket on Tuesday morning, beginning a six year cruise toward Jupiter. [1, 2]',
    'Mission control confirmed the Europa Clipper deployed its solar arrays and phoned home in good health after separation. [2, 3]',
].join('\n\n');

function startTerms() {
    const server = http.createServer((req, res) => {
        if (req.url.startsWith('/api/v1/terms')) {
            res.writeHead(200, { 'content-type': 'application/json', etag: '"t1"' });
            return res.end(JSON.stringify({
                version: 't1', count: 1,
                terms: [{ id: 'europa-clipper', label: 'Europa Clipper', aliases: ['Europa Clipper'], url: 'https://openvibe.wiki/europa-clipper', kind: 'concept', site: 'wiki', summary: 'A probe on its way to Jupiter.' }],
            }));
        }
        res.writeHead(404).end();
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

(async () => {
    const stub = await startTerms();
    const t = await boot({ env: { NEWS_TERMS_URL: stub.url } });
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    let slug;

    await check('published story body links the registry term once; draft preview stays verbatim', async () => {
        let r = await t.api('/stories', { json: { cluster: clusterId, headline: 'Europa Clipper launches for Jupiter' } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        slug = story.slug;
        r = await t.api(`/stories/${story.id}/revisions`, { json: { body: BODY, expected_revision: 0 } });
        assert.strictEqual(r.status, 201, r.text);

        const preview = await t.get(`/stories/${slug}`, { as: t.editor });
        assert.strictEqual(preview.status, 200, preview.text.slice(0, 200));
        assert.ok(!preview.text.includes('openvibe.wiki/europa-clipper'), 'a preview reads exactly as written');

        r = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(r.status, 200, r.text);

        const page = await t.get(`/stories/${slug}`);
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        const links = page.text.match(/<a [^>]*href="https:\/\/openvibe\.wiki\/europa-clipper"[^>]*>Europa Clipper<\/a>/g) || [];
        assert.strictEqual(links.length, 1, `the term links once (density), got ${links.length}`);
        assert.ok(page.text.includes('Europa Clipper deployed'), 'the later mention stays plain text');
    });

    await t.close();
    stub.close();
    done();
})();
