'use strict';
// Keep terminal run codes and idempotency keys intact without changing the installed library.
function createAutomaticAi({ baseUrl, tokenClient, fetch: fetchImpl = globalThis.fetch, pollMs = 1000, timeoutMs = 180000 }) {
    const enabled = Boolean(baseUrl && tokenClient);
    const error = (code, detail, extra = {}) => Object.assign(new Error(detail || code), { code, ...extra });
    async function run(workflow, input, { idempotencyKey, beforeSend } = {}) {
        if (!enabled) throw error('ai.not_configured');
        const deadline = Date.now() + timeoutMs;
        async function request(path, body, retried = false) {
            const headers = await tokenClient.authHeaders();
            if (body && beforeSend && !await beforeSend()) throw error('run.cancelled_before_send');
            const left = deadline - Date.now();
            if (left <= 0) throw error('ai.timeout');
            let response;
            try {
                response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}${path}`, { method: body ? 'POST' : 'GET',
                    headers: { ...headers, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
                    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.min(65000, left)) });
            } catch { throw error('ai.unreachable'); }
            if (response.status === 401 && !retried && tokenClient.invalidate) { tokenClient.invalidate(); return request(path, body, true); }
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw error(data.code || `ai.http_${response.status}`, data.detail);
            return data.run || data;
        }
        let result = await request('/api/v1/runs?wait=55000', { workflow, input, ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}) });
        if (!result.id) throw error('ai.bad_answer');
        while (['queued', 'running'].includes(result.status)) {
            if (Date.now() >= deadline) throw error('ai.timeout');
            await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, deadline - Date.now())));
            result = await request(`/api/v1/runs/${encodeURIComponent(result.id)}`);
        }
        if (!['succeeded', 'cached'].includes(result.status)) throw error(result.error?.code || 'ai.run_failed', result.error?.detail, { runFinished: true });
        if (!result.output || typeof result.output !== 'object') throw error('output.invalid', 'The completed run returned no object', { runFinished: true });
        return { runId: result.id, synthetic: Boolean(result.synthetic), output: result.output,
            workflow: { id: workflow, runId: result.id, model: result.provenance?.model } };
    }
    return { enabled, run };
}
module.exports = { createAutomaticAi };
