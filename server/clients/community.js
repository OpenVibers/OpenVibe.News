'use strict';

/**
 * Comments are OpenVibe.Community threads, referenced — never copied. A story's thread is the one
 * Community resolves for EntityRef { service: 'news', type: 'story', id } (openvibe-publishing/
 * discussion stores only the thread id, in news_story_discussion_refs). Pages read the thread from
 * Community on render, so moderation and deletion there are always what readers see; a failure is
 * shown as "comments are unavailable", never as an empty or invented thread.
 *
 * Which stories may have an open thread is domain/discussion.js' rule; this client only talks to
 * Community.
 *
 * Calls go through openvibe-sdk/community (12-13, plan 10r(b): every site's comment threads through the one shared
 * client), with News' service token (audience openvibe.community):
 *   community.comment.write     resolve a thread; comment as the signed-in member (X-OV-Subject)
 *   community.comment.moderate  hide the thread of a story that was retracted, unpublished or rests
 *                               on a removed source; show it again when the story is open again
 */
const { serviceAuth } = require('openvibe-contracts');
const { createClient } = require('openvibe-sdk/core');
const { createCommunityClient } = require('openvibe-sdk/community');
const { createDiscussionClient } = require('openvibe-publishing/discussion');

function createCommunity({ store, config, fetchImpl = globalThis.fetch, log = console }) {
    const base = config.community.internalUrl;
    const enabled = Boolean(config.oauth.clientSecret && base);
    const tokenClient = (scope) => serviceAuth.createTokenClient({
        tokenUrl: `${config.networkInternalUrl}/oauth/token`, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        audience: 'openvibe.community', scope, fetchImpl,
    });
    const writeTokens = enabled ? tokenClient('community.comment.write') : null;
    const modTokens = enabled ? tokenClient('community.comment.moderate') : null;
    const discussion = enabled ? createDiscussionClient({ communityUrl: base, tokenClient: writeTokens, fetchImpl }) : null;

    const refFor = (story, label) => ({ service: 'news', type: 'story', id: story.id, ...(label ? { label: String(label).slice(0, 200) } : {}) });

    // The SDK's Community client: anonymous (public reads), as Deals for its members (write), as a moderator.
    const sdk = (tokens) => createCommunityClient(createClient({
        baseUrls: { community: base }, autoDiscover: false, retries: 0, timeoutMs: 4000, fetch: fetchImpl,
        getToken: tokens ? async () => String((await tokens.authHeaders()).Authorization || '').replace(/^Bearer\s+/i, '') || null : async () => null,
        ...(tokens && tokens.invalidate ? { invalidateToken: () => tokens.invalidate() } : {}),
    }));
    const anon = enabled ? sdk(null) : null;
    const writer = writeTokens ? sdk(writeTokens) : null;
    const moderator = modTokens ? sdk(modTokens) : null;
    /** An SDK failure as Deals' callers read it: status, code and Community's own words. */
    async function call(fn) {
        try { return await fn(); }
        catch (e) {
            const err = new Error((e && (e.detail || e.message)) || 'Community did not answer');
            err.status = Number(e && e.status) || 503;
            const code = (e && e.problem && e.problem.code) || (e && e.code);
            err.code = code && !/^(http\.\d+|sdk\.|network)/.test(String(code)) ? code : undefined;
            throw err;
        }
    }

    return {
        enabled,
        publicUrl: config.community.publicUrl,

        /** The stored thread id, or resolve it once through Community (the caller checks the story may have one). */
        async threadFor(story, label, ctx) {
            const known = await store.discussion.get(story.id);
            if (known) return known.threadId;
            if (!discussion) return null;
            const out = await store.discussion.threadFor(story.id, refFor(story, label), { client: discussion, traceparent: ctx && ctx.traceparent, requestId: ctx && ctx.requestId });
            return out.threadId;
        },

        /** { thread, comments, next_cursor } read as an anonymous visitor (public data only). */
        async readThread(threadId, { after, ctx } = {}) {
            if (!anon) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            return await call(() => anon.comments.get(threadId, after ? { after } : {}));
        },

        /** Comment as the signed-in member. */
        async comment(threadId, subject, { message, parentId } = {}, ctx) {
            if (!writeTokens) { const e = new Error('comments are not configured'); e.status = 503; throw e; }
            return await call(() => writer.comments.create(threadId, { message, ...(parentId ? { parent_id: parentId } : {}) }, subject ? { actingSubject: subject } : {}));
        },

        /**
         * Best effort: set a story's thread to hidden or public. Nothing to do when the story never
         * had a thread. Never throws; a failure is logged.
         */
        async setThreadVisibility(storyId, visibility, ctx) {
            const known = await store.discussion.get(storyId);
            if (!known || !moderator) return false;
            try {
                await call(() => moderator.comments.visibility(known.threadId, visibility));
                return true;
            } catch (err) {
                log.warn(`[News] could not set the comment thread of ${storyId} to ${visibility}: ${err.message}`);
                return false;
            }
        },
    };
}

module.exports = { createCommunity };
