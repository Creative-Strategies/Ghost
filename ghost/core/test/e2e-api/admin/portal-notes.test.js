const assert = require('node:assert/strict');
const sinon = require('sinon');
const {agentProvider, fixtureManager, configUtils} = require('../../utils/e2e-framework');
const notes = require('../../../core/server/services/portal-notes');
const {restore} = require('../../utils/e2e-framework-mock-manager');

describe('Portal Notes admin API', function () {
    let agent;

    beforeAll(async function () {
        agent = await agentProvider.getAdminAPIAgent();
        await fixtureManager.init('posts');
    });

    afterEach(function () {
        sinon.restore();
        restore();
    });

    it('requires staff access and exposes only status to the editor', async function () {
        const id = fixtureManager.get('posts', 0).id;
        const path = `posts/${id}/portal-notes/`;
        configUtils.set('portalNotes:revalidateUrl', 'https://example.org/refresh');
        configUtils.set('portalNotes:revalidateSecret', 'fixture');
        const status = sinon.stub(notes, 'status').resolves({state: 'pending', lastSuccessfulAt: null});
        const enqueue = sinon.stub(notes, 'enqueue');
        await agent.get(path).expectStatus(403);
        await agent.post(path).expectStatus(403);
        sinon.assert.notCalled(enqueue);
        await agent.loginAsOwner();
        const config = await agent.get('config/').expectStatus(200);
        assert.equal(config.body.config.portalNotes, true);
        const response = await agent.get(path).expectStatus(200);
        assert.deepEqual(response.body.portal_notes, {
            state: 'pending',
            lastSuccessfulAt: null,
            revision: new Date(status.firstCall.args[0].get('updated_at')).getTime()
        });
        assert.equal(status.firstCall.args[0].id, id);
        await agent.post(path).expectStatus(202);
        sinon.assert.calledOnce(enqueue);
        configUtils.set('portalNotes:revalidateSecret', null);
        await agent.get(path).expectStatus(404);
    });
});
