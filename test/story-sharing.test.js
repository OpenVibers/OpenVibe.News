'use strict';
/**
 * Sharing on News stories (design 2026-11-06, VISIBILITY-EVERYWHERE step 4; openvibe-sdk/share).
 * A draft is Only me; its editor can name someone ("look at this before I post it"). The story page
 * answers a stranger with the gate, never the headline or the text. Published stories are Everyone.
 */
const assert = require('assert');
const { boot, check, done, launchReports } = require('./helpers/boot');

(async () => {
    const t = await boot();
    const reader = t.network.addUser('rita');
    const mate = t.network.addUser('milo');
    const stranger = t.network.addUser('sam');
    const share = (id, o = {}) => t.get(`/api/v1/story/${id}/share`, { as: t.editor, headers: { 'x-requested-with': 'ov-share' }, ...o });
    const putShare = (id, body) => share(id, { method: 'PUT', json: body });

    const reports = launchReports(t.sources, { a: { fields: { body: 'Report A' } } });
    await t.pull();
    const clusterId = (await t.db().prepare('SELECT cluster_id FROM news_source_items WHERE sources_item_id = ?').get(reports.a.id)).cluster_id;
    const make = async () => {
        const r = await t.api('/stories', { json: { cluster: clusterId, headline: 'The LOOI bridge notes' } });
        assert.strictEqual(r.status, 201, r.text);
        const story = r.json().story;
        const rev = await t.api(`/stories/${story.id}/revisions`, { json: { paragraphs: [{ text: 'SECRET-LOOI text about a bridge and the words around it. [1]', sources: [1] }], expected_revision: 0 } });
        assert.strictEqual(rev.status, 201, rev.text);
        return story;
    };
    const row = async (id) => await t.db().prepare('SELECT * FROM shares WHERE service = ? AND kind = ? AND resource_id = ?').get('news', 'story', id);

    await check('a new story is a draft, registered Only me and owned by its editor', async () => {
        const story = await make();
        const s = await row(story.id);
        assert.strictEqual(s.audience, 'private');
        assert.deepStrictEqual(s.owner_subject, { type: 'user', id: t.editor.subject });
        assert.strictEqual((await t.get(`/stories/${story.slug}`, { as: t.editor })).status, 200);
        assert.strictEqual((await t.get(`/stories/${story.slug}`, { as: reader })).status, 404);
        assert.strictEqual((await t.get(`/stories/${story.slug}`)).status, 404);
    });

    await check('Specific people: the named person reads the draft; a stranger gets the gate and no headline', async () => {
        const story = await make();
        const put = await putShare(story.id, { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] });
        assert.strictEqual(put.status, 200, put.text);
        assert.strictEqual(put.json().audience, 'people');
        const member = await t.get(`/stories/${story.slug}`, { as: reader });
        assert.strictEqual(member.status, 200);
        assert.ok(member.text.includes('SECRET-LOOI'));
        const strangerPage = await t.get(`/stories/${story.slug}`, { as: stranger });
        assert.strictEqual(strangerPage.status, 404);
        assert.ok(strangerPage.text.includes('shared with specific people') && strangerPage.text.includes('data-ov-share-gate'));
        assert.ok(!strangerPage.text.includes('The LOOI bridge notes'), 'no headline');
        const anon = await t.get(`/stories/${story.slug}`);
        assert.strictEqual(anon.status, 404);
        assert.ok(anon.text.includes('/auth/login?next='));
        assert.strictEqual((await t.get(`/api/v1/story/${story.id}/share`, { as: stranger })).status, 404, 'the sheet is the editor’s');
    });

    await check('a narrowed published story has no public headline card', async () => {
        const story = await make();
        const pub = await t.api(`/stories/${story.id}/publish`, { json: {} });
        assert.strictEqual(pub.status, 200, pub.text);
        await putShare(story.id, { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] });
        const card = await t.get(`/social/stories/${story.slug}.svg`);
        assert.strictEqual(card.status, 404, 'the share gate applies to the card');
        assert.ok(!card.text.includes('The LOOI bridge notes'), 'no headline in the refusal');
    });

    await check('a failed share lookup is not "no row": a narrowed published story stays closed to strangers', async () => {
        const narrowed = await make();
        assert.strictEqual((await t.api(`/stories/${narrowed.id}/publish`, { json: {} })).status, 200);
        await putShare(narrowed.id, { audience: 'people', members: [{ subject: { type: 'user', id: reader.subject }, role: 'viewer' }] });
        const open = await make();
        assert.strictEqual((await t.api(`/stories/${open.id}/publish`, { json: {} })).status, 200);
        const slugOf = async (id) => (await t.db().prepare('SELECT slug FROM news_stories WHERE id = ?').get(id)).slug;
        const [narrowedSlug, openSlug] = [await slugOf(narrowed.id), await slugOf(open.id)];
        const shareOf = t.ctx.sharing.shareOf;
        t.ctx.sharing.shareOf = async () => { throw new Error('shares table unavailable'); };
        try {
            for (const as of [stranger, undefined]) {
                for (const path of [`/stories/${narrowedSlug}`, `/stories/${narrowedSlug}.json`]) {
                    const r = await t.get(path, as ? { as } : {});
                    assert.strictEqual(r.status, 404, `${path} for ${as ? 'a stranger' : 'a visitor'}`);
                    assert.ok(!r.text.includes('SECRET-LOOI') && !r.text.includes('The LOOI bridge notes'), 'nothing of the story');
                }
            }
            const member = await t.get(`/stories/${narrowedSlug}`, { as: reader });
            assert.strictEqual(member.status, 200, 'the access check still lets a named reader in');
            const everyone = await t.get(`/stories/${openSlug}`);
            assert.strictEqual(everyone.status, 200, 'a story shared with everyone still opens');
        } finally {
            t.ctx.sharing.shareOf = shareOf;
        }
    });

    await check('the sheet offers the four audiences; the editor keeps reading the draft either way', async () => {
        const story = await make();
        const sheet = await share(story.id);
        assert.strictEqual(sheet.status, 200);
        assert.deepStrictEqual(sheet.json().audiences, ['public', 'link', 'people', 'private']);
        await putShare(story.id, { audience: 'private' });
        assert.strictEqual((await row(story.id)).audience, 'private');
        assert.strictEqual((await t.get(`/stories/${story.slug}`, { as: t.editor })).status, 200);
        assert.strictEqual((await t.get(`/stories/${story.slug}`, { as: mate })).status, 404);
    });

    await done();
    await t.close();
})();
