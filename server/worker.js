'use strict';
/**
 * Background work in the News process (one timer):
 *
 *   Sources cursor pull   every NEWS_PULL_INTERVAL_MS (default 5 min): read news items from
 *                         OpenVibe.Sources in change order from the stored cursor and apply them
 *                         (idempotent), the backstop for webhook deliveries that never arrived.
 *                         A failed pull is recorded and relayed once per outage; it creates nothing.
 */
function createWorker({ automaticChecks = null, config, ingest, outbox, briefs = null, log = console }) {
    let automaticTimer = null;
    let timer = null;
    let briefTimer = null;
    let briefBusy = false;   // a tick that follows slow runs may outlast the interval: the next one waits its turn

    /** AI briefs for the busiest recent clusters (server/domain/briefs.js); a failure waits for the next tick. */
    async function briefTick() {
        if (!briefs || briefBusy) return 0;
        briefBusy = true;
        try { return await briefWork(); } finally { briefBusy = false; }
    }
    async function briefWork() {
        let made = 0;
        if (config.briefs.enabled) {
            try { made = await briefs.sweep(); } catch (err) { log.error('[News] brief tick failed:', err.message); }
        }
        // Then the AI editor reviews what is waiting (domain/briefs.js editorSweep): an approval indexes a brief.
        if (briefs.editorSweep) {
            try { await briefs.editorSweep(); } catch (err) { log.error('[News] AI editor tick failed:', err.message); }
        }
        return made;
    }

    async function pullTick() {
        if (!ingest) return null;
        try {
            const r = await ingest.pull();
            await outbox.kick();
            return r;
        } catch (err) {
            log.error('[News] pull tick failed:', err.message);
            return null;
        }
    }

    return {
        pullTick,
        briefTick,
        start() {
            if (config.worker.enabled && automaticChecks) {
                const check = () => automaticChecks.sweep().catch(() => log.warn('Automatic checks deferred'));
                automaticTimer = setInterval(check, 60000); automaticTimer.unref(); check();
            }
            if (!config.worker.enabled) return;
            if (briefs) {
                briefTimer = setInterval(briefTick, config.briefs.intervalMs);
                briefTimer.unref();
                setTimeout(briefTick, 30_000).unref();
            }
            if (!config.sources.pullIntervalMs) return;
            timer = setInterval(pullTick, config.sources.pullIntervalMs);
            timer.unref();
            setTimeout(pullTick, 2000).unref();
        },
        stop() { clearInterval(automaticTimer); clearInterval(timer); clearInterval(briefTimer); },
    };
}

module.exports = { createWorker };
