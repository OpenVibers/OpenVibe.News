'use strict';
// The rows News publishes for the one feed (openvibe-shared/feed-source; GET /api/v1/feed/public), kept in one place
// so the site's own test can read what the route hands the shared module.
//
// The list is the public one (published stories under the same rules as GET /stories) minus retracted ones: a
// retraction stays listed on News itself with its notice, but the network feed does not amplify a withdrawn headline.
// Every row names the story's own view ref, news:story:<id> — the ref its page and cards already carry
// (server/render/pages.js) — so a site that shows a News story from this list counts and shows its views under the
// same ref. The ref is built through openvibe-sdk/views, which checks it against what the view store accepts; a story
// whose id is not one is still listed, without a ref.
const { refOf } = require('openvibe-sdk/views');

/** The story's view ref as the view store names it (news:story:<id>), or null when the id is not one it accepts. */
function storyViewRef(story) {
    try {
        const ref = refOf({ service: 'news', kind: 'story', id: story && story.id });
        return `${ref.service}:${ref.kind}:${ref.id}`;
    } catch {
        return null;
    }
}

/** list({ limit }) for createFeedSource: the newest published, unretracted stories, newest first. */
function createFeedList({ stories, reading, publication }) {
    return async ({ limit }) => {
        const { stories: rows } = await stories.listPublished({ limit: limit * 2 });
        const items = await reading.listItems(rows);
        return items.filter((i) => !i.retracted).slice(0, limit).map((i) => {
            const ref = storyViewRef(i.story);
            return {
                id: String(i.story.id), type: 'story', kind: 'news',
                title: i.headline, text: i.lede, url: publication.abs(i.url),
                at: i.published_at == null ? null : new Date(i.published_at).toISOString(),
                ...(ref ? { view_ref: ref } : {}),
            };
        });
    };
}

module.exports = { createFeedList, storyViewRef };
