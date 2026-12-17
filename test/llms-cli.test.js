'use strict';
// Task BB: News MCP discovery, command-line recipes executed on fixtures, and llms agent links.
const assert = require('assert');
const { execFileSync } = require('child_process');
const { boot, check, done } = require('./helpers/boot');

const jq = (selector, body) => JSON.parse(execFileSync('jq', ['-c', selector], { input: body, encoding: 'utf8' }).trim());

const PARA = 'Officials confirmed on Tuesday that the regional water authority will open two new treatment plants next spring, adding capacity for roughly 400,000 residents across the valley and ending the seasonal restrictions of recent summers. The authority said construction is on schedule and within the approved budget.';

async function storyOn(t, headline, items) {
    let r = await t.api('/stories', { json: { headline } });
    assert.strictEqual(r.status, 201, r.text);
    const story = r.json().story;
    for (const it of items) {
        r = await t.api(`/stories/${story.id}/sources`, { json: { item: it.id } });
        assert.ok(r.status === 200 || r.status === 201, r.text);
    }
    r = await t.api(`/stories/${story.id}/revisions`, { json: { body: `${PARA} [${items.map((_, i) => i + 1).join(', ')}]`, expected_revision: 0 } });
    assert.strictEqual(r.status, 201, r.text);
    r = await t.api(`/stories/${story.id}/publish`, { json: {} });
    assert.strictEqual(r.status, 200, r.text);
    return story;
}

(async () => {
    const t = await boot();
    try {
        t.sources.addSource('cli-wire', { name: 'CLI Wire' });
        t.sources.addSource('cli-daily', { name: 'CLI Daily' });
        const a = t.sources.addItem({ source_key: 'cli-wire', title: 'Water agency says two new treatment plants will open next spring', url: 'https://cli-wire.example/plants' });
        const b = t.sources.addItem({ source_key: 'cli-daily', title: 'Budget vote clears way for valley water projects', url: 'https://cli-daily.example/budget' });
        await t.pull();
        const story = await storyOn(t, 'CLI story fixture about water plants', [a, b]);
        assert.strictEqual((await t.get(`/stories/${story.slug}.json`)).json().indexability.indexable, true, 'fixture story is indexable');

        await check('MCP card and agent descriptor advertise the network MCP server', async () => {
            const agent = await t.get('/.well-known/agent.json');
            assert.strictEqual(agent.status, 200);
            const manifest = agent.json();
            assert.strictEqual(manifest.id, 'news');
            assert.deepStrictEqual(manifest.mcp, { transport: 'streamable-http', url: 'https://openvibe.services/mcp' });

            for (const path of ['/.well-known/mcp.json', '/.well-known/mcp']) {
                const mcp = await t.get(path);
                assert.strictEqual(mcp.status, 200, path);
                assert.match(mcp.headers.get('content-type') || '', /^application\/json/);
                assert.strictEqual(mcp.headers.get('cache-control'), 'public, max-age=3600');
                const card = mcp.json();
                assert.strictEqual(card.site, 'openvibe.news');
                assert.ok(card.servers.some((s) => s.url === 'https://openvibe.services/mcp' && s.transport === 'streamable-http'), path);
                assert.strictEqual(card.agentCard, 'https://openvibe.news/.well-known/agent.json');
                assert.strictEqual(card.llms, 'https://openvibe.news/llms.txt');
                assert.strictEqual(card.network_map, 'https://openvibe.network/llms.txt');
            }
        });

        await check('documented CLI recipes run on topics, stories, JSON feed fixtures and home Markdown', async () => {
            const topicsRes = await t.get('/api/v1/topics');
            assert.strictEqual(topicsRes.status, 200);
            const topics = topicsRes.json();
            const topicOut = jq('.topics | map(.slug)', topicsRes.text);
            assert.deepStrictEqual(topicOut, topics.topics.map((x) => x.slug), 'topics selector matches fixture');
            assert.ok(topicOut.includes('space'));

            const storiesRes = await t.get('/api/v1/stories?limit=5');
            assert.strictEqual(storiesRes.status, 200);
            const stories = storiesRes.json();
            const storyOut = jq('.stories | map({headline, state})', storiesRes.text);
            assert.deepStrictEqual(storyOut, stories.stories.map(({ headline, state }) => ({ headline, state })), 'stories selector matches fixture');
            assert.ok(storyOut.some((s) => s.headline === 'CLI story fixture about water plants' && s.state === 'published'));

            const feedRes = await t.get('/feed.json');
            assert.strictEqual(feedRes.status, 200);
            const feed = feedRes.json();
            const feedOut = jq('.items | map(.title)', feedRes.text);
            assert.deepStrictEqual(feedOut, feed.items.map((i) => i.title), 'feed selector matches fixture');
            assert.ok(feedOut.includes('CLI story fixture about water plants'));

            const md = await t.get('/', { headers: { accept: 'text/markdown' } });
            assert.strictEqual(md.status, 200);
            assert.match(md.headers.get('content-type') || '', /^text\/markdown/);
            assert.ok(md.text.includes('canonical: "https://openvibe.news/"'), 'home Markdown twin names its canonical');
            assert.ok(md.text.includes('# Read news briefs and live reports'), 'home Markdown twin answers with the public page');
        });

        await check('llms.txt has one Command line block, agent links and Optional last; llms-full keeps recipes first', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200);
            const text = r.text;
            assert.strictEqual((text.match(/## Command line/g) || []).length, 1, 'one Command line section');
            assert.ok(text.includes('curl -fsS "https://openvibe.news/api/v1/topics" | jq \'.topics | map(.slug)\''), 'topics recipe');
            assert.ok(text.includes('curl -fsS "https://openvibe.news/api/v1/stories?limit=5" | jq \'.stories | map({headline, state})\''), 'stories recipe');
            assert.ok(text.includes('curl -fsS "https://openvibe.news/feed.json" | jq \'.items | map(.title)\''), 'feed recipe');
            assert.ok(text.includes('curl -fsS -H "Accept: text/markdown" "https://openvibe.news/" | head -20'), 'Markdown recipe');
            assert.ok(text.includes('https://openvibe.news/.well-known/agent.json'), 'agent descriptor linked');
            assert.ok(text.includes('https://openvibe.news/.well-known/mcp.json'), 'MCP card linked');
            assert.ok(text.includes('https://openvibe.news/openapi.json'), 'OpenAPI linked');
            assert.ok(text.includes('https://openvibe.network/agents'), 'network front door linked');
            assert.ok(text.includes('```\n\n## Optional\n'), 'Command line ends before Optional');
            assert.ok(text.includes('\n## Optional\n') && text.lastIndexOf('\n## ') === text.indexOf('\n## Optional\n'), 'Optional remains last');
            assert.ok(!text.includes('https://openvibe.news/edit') && !text.includes('https://openvibe.news/auth/'), 'private editor/auth paths absent');

            const full = await t.get('/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(Buffer.byteLength(full.text, 'utf8') <= 512 * 1024, 'within maxBytes');
            assert.strictEqual((full.text.match(/## Command line/g) || []).length, 1, 'one Command line section in full text');
            assert.ok(full.text.indexOf('## Command line') < full.text.indexOf('## How OpenVibe.News works'), 'recipes come before page content');
            assert.ok(full.text.indexOf('## Command line') < full.text.indexOf('## Stories'), 'recipes come before stories');
            assert.ok(full.text.includes('curl -fsS "https://openvibe.news/api/v1/stories?limit=5" | jq \'.stories | map({headline, state})\''), 'full text carries recipes');
            assert.ok(full.text.includes('CLI story fixture about water plants'), 'indexable story appears in full text');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
