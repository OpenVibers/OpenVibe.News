'use strict';
/**
 * Registry terms in story bodies, wired through openvibe-shared/ov-terms-linker (its own tests cover the
 * registry and link rules): the published, indexable story's body links a term once, the headline and a
 * draft preview stay as written.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done, launchReports } = require('./helpers/boot');

const BODY = [
    'The Europa Clipper left the pad on a Falcon Heavy rocket from Kennedy Space Center on Tuesday morning, beginning a six year cruise toward Jupiter and its icy moon. [1, 2]',
    'Mission control confirmed the Europa Clipper deployed its solar arrays and phoned home in good health after separation, NASA said in a statement later that day. [2, 3]',
].join('\n\n');

function startTerms() {
    const server = http.createServer((req, res) => {
        if (!req.url.startsWith('/api/v1/terms')) return res.writeHead(404).end();
        res.writeHead(200, { 'content-type': 'application/json', etag: '"t1"' });
        res.end(JSON.stringify({
            version: 't1', count: 1,
            terms: [{ id: 'europa-clipper', label: 'Europa Clipper', aliases: ['Europa Clipper'], url: 'https://openvibe.wiki/europa-clipper', kind: 'concept', site: 'wiki' }],
        }));
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}

(async () => {
    const stub = await startTerms();
    const t = await boot({ env: { NEWS_TERMS_URL: stub.url } });
    const reports = launchReports(t.sources);
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const LINK = /<a [^>]*href="https:\/\/openvibe\.wiki\/europa-clipper"[^>]*>Europa Clipper<\/a>/g;

    await check('the published story body links the registry term once; a preview and the headline do not', async () => {
        assert.ok(await t.ctx.terms.refresh(), 'the shared linker reads NEWS_TERMS_URL');
        let r = await t.api('/stories', { json: { cluster: clusterId, headline: 'Europa Clipper launches for Jupiter' } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        r = await t.api(`/stories/${story.id}/revisions`, { json: { body: BODY, expected_revision: 0 } });
        assert.strictEqual(r.status, 201, r.text);

        const preview = await t.get(`/stories/${story.slug}`, { as: t.editor });
        assert.strictEqual(preview.status, 200, preview.text.slice(0, 200));
        assert.ok(!preview.text.includes('openvibe.wiki/europa-clipper'), 'a preview reads exactly as written');

        r = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(r.status, 200, r.text);
        const page = await t.get(`/stories/${story.slug}`);
        assert.strictEqual(page.status, 200, page.text.slice(0, 200));
        assert.ok(!/noindex/.test(page.headers.get('x-robots-tag') || ''), 'the story is indexable');
        const body = page.text.slice(page.text.indexOf('<div class="story-body">'));
        assert.strictEqual((body.match(LINK) || []).length, 1, 'the body links the term once (density)');
        assert.strictEqual((page.text.match(LINK) || []).length, 1, 'nothing outside the body links it');
        assert.ok(page.text.includes('Europa Clipper deployed'), 'the later mention stays plain text');
    });

    await t.close();
    stub.close();
    done();
})();
