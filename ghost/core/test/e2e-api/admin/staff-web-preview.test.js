const assert = require('node:assert/strict');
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
