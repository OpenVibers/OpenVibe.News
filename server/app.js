'use strict';

/**
 * OpenVibe.News — Express app factory. server/index.js listens and starts the worker; tests build
 * their own instance with a temp database, an injectable clock and mock neighbours.
 *
 *   Pages (server-rendered, http/public.js)   Editor desk (forms, http/editor.js)   API (http/api.js)
 *   Discovery (robots, llms, sitemaps)         /auth/* (Network SSO)                 /internal/events (Events webhook)
 *   /api/health, /api/ready, /release.json, /metrics
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const contracts = require('openvibe-contracts');

const { createSsoClient } = require('openvibe-sdk/sso');
const { createServiceOutbox } = require('openvibe-sdk/events');
const { createSourcesClient } = require('openvibe-publishing/ingest');
const { createIndexNow } = require('openvibe-shared/indexnow');
const cache = require('openvibe-shared/cache-policy');
const { createLinker } = require('openvibe-shared/ov-terms-linker');

const configLib = require('./config');
const { openStore } = require('./db');
const { createViewerResolver } = require('./auth/viewer');
const { createPeople } = require('./clients/network');
const { createAi } = require('./clients/ai');
const { createBriefs } = require('./domain/briefs');
const { createCommunity } = require('./clients/community');
const { createPublication } = require('./domain/publication');
const { createDiscussion } = require('./domain/discussion');
const { createClusters } = require('./domain/clusters');
const { createIngest } = require('./domain/source-items');
const { createStories } = require('./domain/stories');
const { createSharing, describeRef } = require('./sharing');
const { createTopics } = require('./domain/topics');
const { createReading } = require('./domain/reading');
const { createPublicRoutes } = require('./http/public');
const { createMenuCard } = require('./menu-card');
const { createHome } = require('./domain/home');
const { createEditorRoutes } = require('./http/editor');
const { createApi } = require('./http/api');
const { createDiscoveryRoutes } = require('./http/discovery');
const { createEvents } = require('./http/events');
const accountDataLib = require('./account-data');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { createActorLimits } = require('./http/actor-limits');
const { createNewsReadiness } = require('./observability');
const { createWorker } = require('./worker');
const { assetVersion } = require('./render/layout');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = require('../package.json').version;
const { createHttpTelemetry } = require('openvibe-sdk/service');
const { createPgTelemetrySink } = require('openvibe-sdk/telemetry');

/** opts: config, store, now (clock), fetchImpl, auth (an openvibe-sdk/sso client), log,
 *  limitsNow (the per-actor limiter's clock, tests; default the wall clock) */
async function createApp(opts = {}) {
    const config = opts.config || configLib.load();
    const log = opts.log || console;
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    // PostgreSQL (ADR-035): opened and migrated here unless the caller (a test, a script) hands in a store.
    const store = opts.store || await openStore(config, { now: opts.now, log });
    const accountData = opts.accountData || accountDataLib.create({ db: store.db, log });
    const accountSend = opts.accountSend || (config.oauth.clientSecret ? createNetworkSender({
        networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl,
    }) : null);

    const outbox = createServiceOutbox({
        db: store.db, source: 'news',
        eventsUrl: config.events.url,
        networkInternalUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret,
        intervalMs: config.events.intervalMs, log, now: store.now,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    // IndexNow (openvibe-shared/indexnow): created once at boot from INDEXNOW_KEY; unset → off
    // (nothing mounted, nothing sent). The key file is served at /<key>.txt and publication.js
    // pings the engines when an indexable page appears, changes or goes away.
    const indexnow = opts.indexnow || createIndexNow({ host: config.baseUrl, key: config.indexnow.key, ...(fetchImpl ? { fetch: fetchImpl } : {}), log });
    const publication = createPublication({ store, config, outbox, indexnow });
    const clusters = createClusters({ store, config, outbox });
    const sources = createSourcesClient({ config, fetchImpl });
    const ai = createAi({ config, fetchImpl });
    const community = createCommunity({ store, config, fetchImpl, log });
    const discussion = createDiscussion({ store, publication, community, log });
    const ingest = createIngest({ store, config, clusters, outbox, sources, discussion, log });
    // Sharing (openvibe-sdk/share): a story's share row, its people and the one access check for the story page.
    const sharing = opts.sharing || createSharing({ db: store.db, config, outbox, publication, now: store.now, fetchImpl: opts.fetchImpl, log });
    const stories = createStories({ store, config, publication, clusters, outbox, ai, discussion, log, sharing });
    ingest.setStories(stories);
    const topics = createTopics({ store });
    // Topics are the only seed (idempotent: missing slugs are added, existing ones never changed).
    if (opts.seedTopics !== false) await topics.seed();
    const people = createPeople({ store, config, fetchImpl });
    const reading = createReading({ store, config, stories, publication, people, topics });
    const auth = opts.auth || createSsoClient({
        site: 'news',
        baseUrl: config.baseUrl,
        clientId: config.oauth.clientId,
        clientSecret: config.oauth.clientSecret,
        redirectUri: config.oauth.redirectUri,
        scope: config.oauth.scope,
        networkUrl: config.networkUrl,
        networkInternalUrl: config.networkInternalUrl,
        issuer: config.issuer || config.networkUrl,
        secureCookies: config.cookies.secure,
    });
    const viewers = createViewerResolver({ auth, config, people });
    const briefs = createBriefs({ store, ai: config.briefs.enabled ? ai : null, log, minOutlets: config.indexing && config.indexing.minIndependentSources });
    const automaticChecks = require('./domain/automatic-revisions').createAutomaticRevisions({ store, config, publication, fetchImpl, log, site: 'news' });
    const worker = createWorker({ automaticChecks, config, ingest, outbox, briefs, log });

    // Registry terms for published story bodies: the shared linker reads Network's /api/v1/terms in the
    // background and keeps its last good copy; a render never waits on it.
    const terms = createLinker({ url: config.termsUrl || config.networkInternalUrl, site: 'news', log });
    const ctx = { automaticChecks, config, store, accountData, accountSend, outbox, publication, clusters, sources, ai, community, discussion, ingest, stories, topics, people, reading, auth, viewers, worker, indexnow, briefs, sharing, terms };

    const app = express();
    // GET /openapi.json (SEO-3): this service's public API as OpenAPI 3.1, generated from the contracts
    // (openvibe-contracts); the operations they mark internal-only are left out.
    app.get('/openapi.json', (_req, res) => {
        const doc = require('openvibe-contracts').openapi.document('news');
        if (!doc) return res.status(404).type('text/plain').send('No API document.');
        const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);
        const paths = {};
        for (const [p, item] of Object.entries(doc.paths || {})) {
            const kept = {};
            for (const [k, op] of Object.entries(item || {})) {
                if (!METHODS.has(k)) { kept[k] = op; continue; }
                const vis = [].concat((op && op['x-openvibe-visibility']) || []);
                if (vis.length && vis.every((v) => v === 'internal')) continue;
                kept[k] = op;
            }
            if (Object.keys(kept).some((k) => METHODS.has(k))) paths[p] = kept;
        }
        res.set('Cache-Control', 'public, max-age=3600').set('Access-Control-Allow-Origin', '*').json({ ...doc, paths });
    });
    app.disable('x-powered-by');
    app.set('trust proxy', config.trustProxy);
    const release = require('openvibe-shared/release').createRelease({ service: 'news', root: path.join(__dirname, '..') });
    require('./render/layout').setRelease(release.release);
    const metrics = require('openvibe-shared/metrics').instrument(app, { service: 'news', release: release.release });
    app.locals.metrics = metrics.registry;
    // Request telemetry (openvibe-sdk/service, plan T1): one aggregated sample per route template, method and status
    // class each flush, stored in this service's telemetry_samples table; /shared, health, readiness and /metrics make
    // none. server/index.js flushes it every minute and on stop, and keeps the table to 14 days.
    ctx.telemetry = createHttpTelemetry({ service: 'news', sink: opts.telemetrySink || createPgTelemetrySink({ db: store.db, log }), skipPrefixes: ['/shared'], intervalMs: 60_000 });
    app.use(ctx.telemetry.middleware());
    app.locals.ctx = ctx;
    // Per-actor limits (http/actor-limits.js) on /api/v1, the desk and the comment form, counted once
    // each router resolved req.viewer; the per-address limits below stay.
    // Valkey (ADR-035): shared, never-authoritative state (per-actor limit counters). Optional.
    const valkey = opts.valkey !== undefined ? opts.valkey : (config.valkey.url ? require('openvibe-sdk/valkey').createValkey({ url: config.valkey.url, prefix: config.valkey.prefix, log }) : null);
    ctx.valkey = valkey;
    ctx.limits = createActorLimits({ config, now: opts.limitsNow || (() => Date.now()), registry: metrics.registry, log, valkey });

    app.use(contracts.http.middleware());
    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                // The OpenVibe Frame (theme-loader, navbar, footer) comes from the Network; the inline init is ours.
                // Cloudflare Web Analytics: the edge injects its beacon into every page (as on Wiki and Live).
                scriptSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://static.cloudflareinsights.com'],
                styleSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
                fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'],
                imgSrc: ["'self'", 'data:', 'https:'],
                // The feed's preview videos (ov-home.js watchPreview, the menu's Feed): without media-src, default-src 'self' refused them (2026-11-20).
                mediaSrc: ["'self'", 'blob:', 'https:'],
                // openvibe.events: release notifications (release-watch's EventSource, openvibe-shared 1.17).
                // The navbar's Messages count asks Chat (openvibe-shared 4.130.0).
                connectSrc: ["'self'", 'https://openvibe.chat', 'https://openvibe.network', 'https://openvibe.media', 'https://openvibe.events', 'https://cloudflareinsights.com'],
                frameSrc: ["'self'", 'https://openvibe.network', 'https://openvibe.chat'],
                frameAncestors: ["'self'"],
                objectSrc: ["'none'"],
                baseUri: ["'self'"],
                formAction: ["'self'", 'https://openvibe.network'],
            },
        },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: 'same-site' },
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }));

    // ── Machine endpoints ───────────────────────────────────
    app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'openvibe-news', version: VERSION }));
    // GET /release.json (ADR-016) and POST /release-metrics: open tabs' update reports into /metrics.
    release.mount(app, { registry: metrics.registry });
    const readiness = createNewsReadiness({ store, outbox, ingest, config, release: release.release, valkey: ctx.valkey });
    app.get('/api/ready', readiness.handler);
    // GET /<key>.txt — the IndexNow key file (only when a key is configured; it serves itself).
    if (indexnow.enabled) app.use(indexnow.keyFile);

    // ── Events webhook (raw body; before any other body parser) ─
    app.use(createEvents({ config, store, ingest, sources, log , accountData, accountSend }));

    app.use(cookieParser());

    // ── Sign-in (OAuth2 client of OpenVibe.Network) ─────────
    // /auth/me is the navbar's who-is-signed-in read on every page, so it is not counted with sign-ins: 60 page views in 15 minutes made a signed-in visitor look signed out.
    app.use('/auth/', rateLimit({ windowMs: 15 * 60_000, max: 60, skip: (req) => req.path === '/me', standardHeaders: true, legacyHeaders: false }));
    app.use('/auth', auth.router(express));
    { const legal = require('openvibe-shared/legal'); app.get(legal.PATHS, legal.handler({ id: 'news', service: 'news', host: 'openvibe.news', name: 'OpenVibe.News' })); }

    // ── Static assets (content-hashed ?v= → immutable) ──────
    // This site's own pinned copy of the OpenVibe Frame's browser files (openvibe-shared/serve).
    app.use('/shared', require('openvibe-shared/serve').handler());
    app.use(express.static(PUBLIC_DIR, {
        index: false, redirect: false,
        setHeaders(res, filePath) {
            const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
            const v = res.req && res.req.query && res.req.query.v;
            res.setHeader('Cache-Control', cache.assetHeaders(rel, { hashed: !!v && v === assetVersion(rel) }));
        },
    }));

    // The menu's network card (frame.menu-cards@1): today's published stories, else the newest of any age, read
    // anonymously. It is the same public listing the home page uses, so a draft, private or retracted story never
    // reaches the card. Twenty rows leave room for retracted ones while the card still fills its five.
    {
        const menuHome = createHome({ store });
        const menuCard = createMenuCard({
            load: async () => {
                const { stories: rows } = await stories.listPublished({ limit: 20 });
                return await reading.listItems(rows);
            },
            // No published story yet: the newest AI briefs, as the home shows them (11-07).
            loadBriefs: async () => (briefs ? await briefs.latest(12) : []),
            // Built again as soon as anything it shows changes, a report withdrawn or moved included (plan 201).
            version: () => menuHome.version(),
        });
        app.get('/.well-known/openvibe-menu.json', menuCard.handler);
    }

    // ── API ─────────────────────────────────────────────────
    // ── /api/v1/<kind>/<id>/share — the uniform share API (openvibe-sdk/share) ────
    {
        const shareApi = express.Router();
        shareApi.use(viewers.middleware());
        shareApi.use(sharing.shares.router({
            service: 'news',
            authenticate: (req) => sharing.shareViewer(req.viewer),
            describe: describeRef(store.db, config),
        }));
        const SHARE_PATH = /^\/api\/v1\/(?:shared-with-me$|share\/people$|[^/]+\/[^/]+\/share(?:\/|$))/;
        app.use((req, res, next) => (SHARE_PATH.test(req.path) ? shareApi(req, res, next) : next()));
    }
    // The site's own feed list (openvibe-shared/feed-source; plan §10c feed coverage v2): Network's one
    // reader polls GET /api/v1/feed/public on every open site. The list is the public one (published
    // stories under the same rules as GET /stories) minus retracted ones: a retraction stays listed on
    // News itself with its notice, but the network feed does not amplify a withdrawn headline. Mounted
    // before the /api/v1 router, which answers its own 404 for paths it does not know.
    {
        const { createFeedSource, FEED_PATH } = require('openvibe-shared/feed-source');
        app.get(FEED_PATH, createFeedSource({
            site: 'news', siteName: 'News', origin: 'https://openvibe.news',
            list: async ({ limit }) => {
                const { stories: rows } = await stories.listPublished({ limit: limit * 2 });
                const items = await reading.listItems(rows);
                return items.filter((i) => !i.retracted).slice(0, limit).map((i) => ({
                    id: String(i.story.id), type: 'story', kind: 'news',
                    title: i.headline, text: i.lede, url: publication.abs(i.url),
                    at: i.published_at == null ? null : new Date(i.published_at).toISOString(),
                }));
            },
        }));
    }
    app.use('/api/v1', rateLimit({ windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false }), createApi(ctx));

    // ── Discovery, editor desk, public pages ────────────────
    app.use(createDiscoveryRoutes(ctx));
    const publicRoutes = createPublicRoutes(ctx);
    ctx.publicRoutes = publicRoutes;
    // The agent layer (openvibe-shared/agent-layer): /.well-known/agent.json, and the Markdown twins of the
    // public pages. Gated to the manifest and twin requests only, so a browser (signed in or not) keeps the
    // page its own route renders; the twins are rendered signed out through the same public router.
    {
        const agentRouter = express.Router();
        require('openvibe-shared/agent-layer').mount(agentRouter, {
            descriptor: require('./agent-descriptor'),
            render: require('./agent-pages').createAgentPages({ router: publicRoutes.router, host: new URL(config.baseUrl).hostname }).renderPublicPage,
        });
        app.use((req, res, next) => {
            // The manifest and MCP card exactly: the rest of /.well-known/ (security.txt) belongs to the app.
            if (['/.well-known/agent.json', '/.well-known/mcp.json', '/.well-known/mcp'].includes(req.path)) return agentRouter(req, res, next);
            if (String(req.path || '').endsWith('.md') || (req.query && req.query.format === 'markdown')
                || req.accepts(['html', 'text/markdown']) === 'text/markdown') return agentRouter(req, res, next);
            return next();
        });
    }
    app.use(['/edit', '/clusters'], rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }));
    app.use(createEditorRoutes({ ...ctx, publicRoutes }));
    app.use(publicRoutes.router);
    app.use((req, res) => publicRoutes.notFound(req, res));

    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, _next) => {
        log.error('[News]', err && err.stack ? err.stack : err);
        if (res.headersSent) return;
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        if (req.path.startsWith('/api/') || req.path.startsWith('/internal/')) return contracts.http.sendProblem(res, 500, 'internal.error', { detail: 'Internal error', ctx: req.ov });
        res.status(500).type('text/plain').send('Something went wrong on our side. Try again in a moment.');
    });

    return { app, ctx };
}

module.exports = { createApp };
