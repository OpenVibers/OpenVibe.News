'use strict';
/**
 * Searched titles and discovery copy (M6-1): the layout fallback description leads with the searched
 * news words; a long story headline keeps its full text in the title fields instead of losing the site
 * suffix to the 60-char clip; the llms summary leads with "latest news, source-backed" and the Start
 * here links carry searched notes. Per-story titles live in the held http/public.js and render/pages.js
 * (News #513/#515) and are unchanged here — the suffix-fit in layout.js covers their long headlines.
 */
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { renderPage } = require('../server/render/layout');
const { SITE_SUMMARY } = require('../server/http/discovery');

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const metaOf = (html, name) => decode((html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '');

const config = { baseUrl: 'https://openvibe.news' };
const decision = { indexable: true, index: true };
const page = (o) => String(renderPage({ decision, config, viewer: { kind: 'anonymous' }, path: '/topics', body: '<p>x</p>', ...o }));

(async () => {
    await check('the fallback description leads with the searched news words', () => {
        const html = page({ title: 'Topics' });
        const desc = metaOf(html, 'description');
        assert.ok(desc.startsWith('Latest news with sources: every story cites its reports'), desc);
        assert.ok(desc.length <= 160, `fallback description too long (${desc.length})`);
    });

    await check('a short title still carries the site suffix in HTML, OG and Twitter', () => {
        const html = page({ title: 'Topics' });
        assert.strictEqual(titleOf(html), 'Topics · OpenVibe.News');
        assert.strictEqual(metaOf(html, 'og:title'), titleOf(html));
        assert.strictEqual(metaOf(html, 'twitter:title'), titleOf(html));
    });

    const LONG_HEADLINE = 'City Council Approves New Light Rail Line After Hearing';
    assert.ok(LONG_HEADLINE.length > 42 && LONG_HEADLINE.length <= 60, `fixture headline ${LONG_HEADLINE.length} chars: suffix cannot fit but the headline itself can`);
    await check('a long headline keeps its full text instead of a clipped suffix', () => {
        const html = page({ title: LONG_HEADLINE });
        assert.strictEqual(titleOf(html), LONG_HEADLINE);
        assert.strictEqual(metaOf(html, 'og:title'), LONG_HEADLINE);
        assert.strictEqual(metaOf(html, 'twitter:title'), LONG_HEADLINE);
        assert.ok(titleOf(html).length <= 60, 'long headline within 60 chars');
    });

    const t = await boot();
    try {
        await check('served llms.txt summary and Start here notes carry the searched words', async () => {
            const llms = await t.get('/llms.txt');
            assert.strictEqual(llms.status, 200);
            assert.ok(llms.text.includes(`> ${SITE_SUMMARY}`), 'served summary is the discovery summary verbatim');
            assert.ok(SITE_SUMMARY.startsWith('Latest news, source-backed'), SITE_SUMMARY);
            assert.ok(llms.text.includes('- [Latest stories](https://openvibe.news/index.md): the newest source-backed stories, every claim cited'), 'Start here Latest stories note is searched');
            assert.ok(llms.text.includes('- [Topics](https://openvibe.news/topics.md): every topic News follows, with its stories, wire and AI briefs'), 'Start here Topics note is searched');
            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(full.text.startsWith('# OpenVibe.News'), 'llms-full starts with the site name');
            assert.ok(full.text.includes(SITE_SUMMARY), 'llms-full carries the new summary verbatim');
            assert.ok(!full.text.includes('> Source-backed news: AI briefs'), 'llms-full no longer serves the old summary');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
