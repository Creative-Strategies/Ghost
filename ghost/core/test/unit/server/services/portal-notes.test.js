const assert = require('node:assert/strict');
const sinon = require('sinon');
const logging = require('@tryghost/logging');
const config = require('../../../../core/shared/config');
const events = require('../../../../core/server/lib/common/events');
const notes = require('../../../../core/server/services/portal-notes');

const url = 'https://example.org/refresh';
const success = {statusCode: 200, body: JSON.stringify({revalidated: true, convexRefreshScheduled: true})};
const post = {
    id: '123',
    get: key => ({status: 'published', slug: 'one', updated_at: 1000})[key],
    related: () => [{get: () => 'hash-notes'}]
};

describe('Portal Notes', function () {
    let clock;
    let send;
    let publisher;
    let get;
    let warn;

    beforeEach(function () {
        clock = sinon.useFakeTimers({now: 5000});
        get = sinon.stub(config, 'get').callThrough();
        get.withArgs('portalNotes:revalidateUrl').returns(url);
        get.withArgs('portalNotes:revalidateSecret').returns('fixture');
        warn = sinon.stub(logging, 'warn');
        send = sinon.stub().resolves(success);
        publisher = notes.createPublisher({send});
    });

    afterEach(function () {
        sinon.restore();
    });

    it('handles removal events with a page model and ignores per-row imports', function () {
        const enqueue = sinon.stub(notes, 'enqueue');
        const listeners = {};
        sinon.stub(events, 'hasRegisteredListener').returns(false);
        sinon.stub(events, 'on').callsFake((name, fn) => {
            listeners[name] = fn;
        });
        notes.listen();
        listeners['post.unpublished']({get: () => 'page'});
        listeners['post.published'](post, {importing: true});
        sinon.assert.calledOnce(enqueue);
        listeners['posts.imported']();
        listeners['posts.bulkChanged']();
        sinon.assert.calledThrice(enqueue);
    });

    it('combines bursts and performs one more refresh for edits during delivery', async function () {
        let resolve;
        send.onFirstCall().returns(new Promise((done) => {
            resolve = done;
        }));
        publisher.enqueue();
        publisher.enqueue();
        await clock.tickAsync(200);
        sinon.assert.calledOnce(send);
        const [target, options] = send.firstCall.args;
        assert.equal(target, url);
        assert.equal(options.headers.authorization, 'Bearer fixture');
        assert.equal(options.followRedirect, false);
        publisher.enqueue();
        publisher.enqueue();
        await clock.tickAsync(1000);
        sinon.assert.calledOnce(send);
        resolve(success);
        await clock.tickAsync(200);
        sinon.assert.calledTwice(send);
    });

    it('retries a partial acknowledgement, temporary failure and timeout without blocking publication', async function () {
        send.onFirstCall().resolves({statusCode: 200, body: '{"revalidated":true,"convexRefreshScheduled":false}'});
        send.onSecondCall().resolves({statusCode: 503});
        send.onThirdCall().rejects(new Error('timeout'));
        publisher.enqueue();
        await clock.tickAsync(36149);
        sinon.assert.calledThrice(send);
        await clock.tickAsync(1);
        assert.equal(send.callCount, 4);
        sinon.assert.notCalled(warn);
    });

    it('bounds retries, exposes failure and permits a manual retry', async function () {
        send.resolves({statusCode: 200, body: '{"revalidated":false,"convexRefreshScheduled":true}'});
        publisher.enqueue();
        await clock.runAllAsync();
        assert.equal(send.callCount, 4);
        sinon.assert.calledOnce(warn);
        send.resolves({statusCode: 200, body: '{"status":"idle","active":true}'});
        assert.equal((await publisher.status(post)).state, 'failed');
        send.resolves(success);
        publisher.enqueue();
        await clock.runAllAsync();
        assert.equal(send.lastCall.args[1].method, 'POST');
    });

    it('does not retry denied requests or send anything without configuration', async function () {
        send.resolves({statusCode: 401});
        publisher.enqueue();
        await clock.runAllAsync();
        get.withArgs('portalNotes:revalidateSecret').returns(null);
        publisher.enqueue();
        await clock.runAllAsync();
        sinon.assert.calledOnce(send);
    });

    it('confirms only the matching published revision with completed content', async function () {
        const live = {status: 'idle', ready: true, active: true, slug: 'one', sourceUpdatedAt: 1000, lastSuccessfulAt: 2000};
        for (const override of [{slug: 'old'}, {sourceUpdatedAt: 999}, {ready: false}, {status: 'running'}]) {
            send.resolves({statusCode: 200, body: JSON.stringify({...live, ...override})});
            assert.equal((await publisher.status(post)).state, 'pending');
        }
        send.resolves({statusCode: 200, body: JSON.stringify(live)});
        assert.deepEqual(await publisher.status(post), {state: 'live', lastSuccessfulAt: 2000});
        assert.equal(send.lastCall.args[0], url + '?postId=123');
        assert.equal((await publisher.status({...post, related: () => []})).state, 'pending');
        send.resolves({statusCode: 405});
        assert.equal((await publisher.status(post)).state, 'unavailable');
    });
});
