const logging = require('@tryghost/logging');
const request = require('@tryghost/request');
const config = require('../../../shared/config');
const events = require('../../lib/common/events');

function settings() {
    return {
        url: config.get('portalNotes:revalidateUrl'),
        secret: config.get('portalNotes:revalidateSecret')
    };
}

function enabled() {
    const {url, secret} = settings();
    return Boolean(url && secret);
}

function options(secret) {
    return {
        headers: {authorization: `Bearer ${secret}`},
        followRedirect: false,
        throwHttpErrors: false,
        timeout: {request: 5000},
        retry: {limit: 0}
    };
}

// The shared feed cache tag covers every detail page too. Only one request
// needs to run at a time. An edit during delivery always gets another pass.
function createPublisher({send = request, delays = [1000, 5000, 30000]} = {}) {
    let timer;
    let running = false;
    let pending = false;
    let failedAt = 0;
    let attempt = 0;

    function schedule(delay) {
        clearTimeout(timer);
        timer = setTimeout(deliver, delay);
        timer.unref?.();
    }

    function enqueue() {
        if (!enabled()) {
            return;
        }
        pending = true;
        failedAt = 0;
        if (!running && !timer) {
            schedule(150);
        }
    }

    async function deliver() {
        timer = null;
        pending = false;
        running = true;
        let success = false;
        let retryable = true;
        let reason = 'network';
        try {
            const {url, secret} = settings();
            const response = await send(url, {...options(secret), method: 'POST', json: {}});
            const code = response.statusCode;
            reason = `HTTP ${code}`;
            retryable = code === 408 || code === 429 || code >= 500;
            if (code >= 200 && code < 300) {
                reason = 'incomplete acknowledgement';
                retryable = true;
                const body = JSON.parse(response.body);
                success = body.revalidated === true && body.convexRefreshScheduled === true;
            }
        } catch {
            // Avoid logging request headers or remote response bodies.
        } finally {
            running = false;
        }

        if (!success && retryable && attempt < delays.length) {
            schedule(delays[attempt]);
            attempt += 1;
            return;
        }
        attempt = 0;
        failedAt = success ? 0 : Date.now();
        if (!success) {
            logging.warn(`[portal-notes] Refresh failed (${reason}). Retry from post settings.`);
        }
        if (pending) {
            schedule(150);
        }
    }

    async function status(post) {
        const {url, secret} = settings();
        const published = post.get('status') === 'published' && post.related('tags').some(tag => tag.get('slug') === 'hash-notes');
        const revision = new Date(post.get('updated_at')).getTime();
        let remote;
        try {
            const target = new URL(url);
            target.searchParams.set('postId', post.id);
            const response = await send(target.href, options(secret));
            if (response.statusCode === 200) {
                remote = JSON.parse(response.body);
            }
        } catch {
            // A missing or older bridge must never look like a confirmed publication.
        }
        if (typeof remote?.active !== 'boolean') {
            return {state: 'unavailable', lastSuccessfulAt: null};
        }

        let state = 'pending';
        if (remote.status === 'failed' || failedAt > (remote.lastSuccessfulAt || 0)) {
            state = 'failed';
        } else if (!running && !timer && remote.status === 'idle') {
            if (published && remote.active && remote.ready && remote.slug === post.get('slug') && remote.sourceUpdatedAt === revision) {
                state = 'live';
            } else if (!published && !remote.active) {
                state = 'absent';
            }
        }
        return {state, lastSuccessfulAt: remote.lastSuccessfulAt || null};
    }

    return {enqueue, status};
}

const publisher = createPublisher();

function portalNotesRevalidateListener(model, opts) {
    // On conversion the post removal events carry a model that is already a page.
    // The event name identifies the old resource. Imports send one completion event.
    if (!opts?.importing) {
        module.exports.enqueue();
    }
}

function listen() {
    for (const event of ['post.published', 'post.published.edited', 'post.unpublished', 'post.deleted', 'posts.imported', 'posts.bulkChanged']) {
        if (!events.hasRegisteredListener(event, 'portalNotesRevalidateListener')) {
            events.on(event, portalNotesRevalidateListener);
        }
    }
}

module.exports = {listen, enabled, createPublisher, enqueue: publisher.enqueue, status: publisher.status};
