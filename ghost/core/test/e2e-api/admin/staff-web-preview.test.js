const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const ghostConfig = require('../../../core/shared/config');
const urlUtils = require('../../../core/shared/url-utils');
const storage = require('../../../core/server/adapters/storage');
const sinon = require('sinon');
const {agentProvider, fixtureManager, configUtils, mockManager} = require('../../utils/e2e-framework');

describe('Staff-only headless Web previews', function () {
    let agent;
    let post;
    let page;
    let contributorDraft;
    let contributor;
    let outsider;

    beforeAll(async function () {
        agent = await agentProvider.getAdminAPIAgent();
        contributor = await agentProvider.getAdminAPIAgent();
        outsider = await agentProvider.getAdminAPIAgent();
        await fixtureManager.init('users', 'posts');
        await agent.loginAsOwner();
        const makeDraft = async (resource, title, fields = {}) => {
            const response = await agent.post(`${resource}/?source=html`).body({
                [resource]: [{
                    title,
                    status: 'draft',
                    html: '<p>Private preview fixture body.</p><script>window.previewSecret=1</script><a href="https://example.org">External link</a>',
                    ...fields
                }]
            }).expectStatus(201);
            return response.body[resource][0];
        };
        post = await makeDraft('posts', 'Staff draft fixture');
        page = await makeDraft('pages', 'Staff page fixture');
        contributorDraft = await makeDraft('posts', 'Contributor draft', {authors: [{id: require('../../utils/fixtures/context').contributor.context.user}]});
        await contributor.loginAsContributor();
    });

    afterEach(function () {
        mockManager.restore();
    });

    it('renders the saved post and page only inside a private sandbox, without changing draft status', async function () {
        configUtils.set('headless:enabled', true);
        const config = await agent.get('config/').expectStatus(200);
        assert.equal(config.body.config.staffWebPreview, true);
        for (const [resource, draft] of [['posts', post], ['pages', page]]) {
            const result = await agent.get(`${resource}/${draft.id}/web-preview/?member_status=free`).expectStatus(200);
            assert.match(result.headers['content-type'], /^text\/html/);
            assert.match(result.headers['cache-control'], /no-store/);
            assert.match(result.headers['content-security-policy'], /^sandbox;/);
            assert.match(result.headers['content-security-policy'], /frame-ancestors 'self'/);
            assert.equal(result.headers['x-frame-options'], 'SAMEORIGIN');
            assert.match(result.text, new RegExp(draft.title));
            assert.match(result.text, /Private preview fixture body/);
            assert.doesNotMatch(result.text, /<script|href="https:\/\/example\.org/);
            const saved = await agent.get(`${resource}/${draft.id}/`).expectStatus(200);
            assert.equal(saved.body[resource][0].status, 'draft');
        }
    });

    it('embeds uploads from the site and configured CDN without loading external images', async function () {
        configUtils.set('headless:enabled', true);
        const cdn = 'https://uploads.example.invalid/tenant/content/images';
        configUtils.set('urls:image', cdn);
        const site = urlUtils.urlJoin(ghostConfig.getSiteUrl(), urlUtils.STATIC_IMAGE_URL_PREFIX, '/');
        const pixels = await readFile(path.resolve(__dirname, '../../utils/fixtures/images/ghost-logo.png'));
        const adapter = storage.getStorage('images');
        await adapter.saveRaw(pixels, 'preview-fixtures/site.png');
        await adapter.saveRaw(pixels, 'preview-fixtures/cdn.png');
        await adapter.saveRaw(Buffer.from('<html>Not an image</html>'), 'preview-fixtures/pretender.png');
        await adapter.saveRaw(Buffer.alloc(6 * 1024 * 1024 + 1), 'preview-fixtures/oversize.png');
        const {body} = await agent.post('posts/?source=html').body({
            posts: [{
                title: 'Images in staff preview', status: 'draft',
                html: [
                    `<img src="${site}preview-fixtures/site.png" alt="Site upload">`,
                    `<img src="${cdn}/preview-fixtures/cdn.png" alt="CDN upload">`,
                    `<img src="${cdn}-elsewhere/preview-fixtures/cdn.png" alt="Wrong path">`,
                    '<img src="https://untrusted.example.invalid/content/images/preview-fixtures/site.png" alt="External image">',
                    `<img src="${site}preview-fixtures/pretender.png" alt="Wrong bytes">`,
                    `<img src="${site}preview-fixtures/oversize.png" alt="Too large">`,
                    `<img src="data:image/png;base64,${pixels.toString('base64')}" alt="Author supplied data">`
                ].join('')
            }]
        }).expectStatus(201);
        const result = await agent.get(`posts/${body.posts[0].id}/web-preview/`).expectStatus(200);
        assert.match(result.headers['content-security-policy'], /img-src data:;/);
        assert.doesNotMatch(result.headers['content-security-policy'], /https?:/);
        assert.match(result.text, /alt="Site upload"/);
        assert.match(result.text, /alt="CDN upload"/);
        assert.equal((result.text.match(/src="data:image\/png;base64,/g) || []).length, 2);
        assert.doesNotMatch(result.text, /Wrong path|External image|Wrong bytes|Too large|Author supplied data|\.invalid/);
    });

    it('renders adapter CDN keys without a global image URL and keeps looking after missing files', async function () {
        configUtils.set('headless:enabled', true);
        const uploads = 'https://s3-cdn.example.invalid/tenant-a/content/images/';
        const pixels = await readFile(path.resolve(__dirname, '../../utils/fixtures/images/ghost-logo.png'));
        const {body} = await agent.post('posts/?source=html').body({
            posts: [{
                title: 'Storage adapter preview', status: 'draft',
                html: [
                    ...Array.from({length: 22}, (_, i) => `<img src="${uploads}missing-${i}.png">`),
                    `<img src="${uploads}2026/12/good.png" alt="Adapter upload">`,
                    '<img src="https://s3-cdn.example.invalid/tenant-b/content/images/2026/12/good.png" alt="Different tenant">'
                ].join('')
            }]
        }).expectStatus(201);
        const readLimited = sinon.stub().resolves(null);
        readLimited.withArgs(sinon.match({path: '2026/12/good.png'})).resolves(pixels);
        const stub = sinon.stub(storage, 'getStorage');
        stub.withArgs('images').returns({
            readLimited,
            previewPathForUrl: url => url.startsWith(uploads) ? url.slice(uploads.length) : undefined
        });
        try {
            const result = await agent.get(`posts/${body.posts[0].id}/web-preview/`).expectStatus(200);
            assert.match(result.text, /alt="Adapter upload"/);
            assert.doesNotMatch(result.text, /Different tenant|\.invalid/);
            assert.equal(readLimited.callCount, 23);
        } finally {
            stub.restore();
        }
    });

    it('denies logged-out, token-only, and unrelated contributor requests', async function () {
        configUtils.set('headless:enabled', true);
        const route = `posts/${post.id}/web-preview/`;
        const signedOut = await outsider.get(route).expectStatus(403);
        assert.doesNotMatch(signedOut.text, /Private preview fixture body/);
        await outsider.useStaffTokenForOwner();
        const token = await outsider.get(route).expectStatus(403);
        assert.doesNotMatch(token.text, /Private preview fixture body/);
        const denied = await contributor.get(route).expectStatus(403);
        assert.doesNotMatch(denied.text, /Private preview fixture body/);
    });

    it('honors member segmentation and lets a contributor preview their own draft', async function () {
        configUtils.set('headless:enabled', true);
        const paid = await agent.post('posts/?source=html').body({
            posts: [{title: 'Paid draft', status: 'draft', visibility: 'paid', html: '<p>Subscriber-only preview fixture.</p>'}]
        }).expectStatus(201);
        const paidRoute = `posts/${paid.body.posts[0].id}/web-preview/`;
        const free = await agent.get(`${paidRoute}?member_status=free`).expectStatus(200);
        const paidView = await agent.get(`${paidRoute}?member_status=paid`).expectStatus(200);
        assert.doesNotMatch(free.text, /Subscriber-only preview fixture/);
        assert.match(paidView.text, /Subscriber-only preview fixture/);

        const ownPreview = await contributor.get(`posts/${contributorDraft.id}/web-preview/`).expectStatus(200);
        assert.match(ownPreview.text, /Contributor draft/);
    });

    it('leaves non-headless sites alone and rejects malformed preview segments', async function () {
        configUtils.set('headless:enabled', false);
        const config = await agent.get('config/').expectStatus(200);
        assert.equal(config.body.config.staffWebPreview, undefined);
        await agent.get(`posts/${post.id}/web-preview/`).expectStatus(404);
        configUtils.set('headless:enabled', true);
        await agent.get(`posts/${post.id}/web-preview/?member_status=unrecognized`).expectStatus(404);
    });
});
