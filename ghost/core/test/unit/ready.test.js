const sinon = require('sinon');
const request = require('supertest');
const rootApp = require('../../core/app');
const db = require('../../core/server/data/db');
const urlService = require('../../core/server/services/url');

describe('Readiness', function () {
    afterEach(function () {
        sinon.restore();
    });

    it('waits for startup, routing and the database on the internal host', async function () {
        const app = rootApp();
        const check = () => request(app).get('/health/ready')
            .set('Host', 'healthcheck.railway.app')
            .expect('Cache-Control', 'no-store');
        const ready = sinon.stub(urlService.facade, 'hasFinished').returns(false);
        const timeout = sinon.stub().rejects(new Error('database unavailable'));
        const query = sinon.stub(db.knex, 'raw').returns({timeout});

        await check().expect(503);
        app.disable('maintenance');
        await check().expect(503);
        sinon.assert.notCalled(query);
        ready.returns(true);
        await check().expect(503, 'Service Unavailable');
        timeout.resolves();
        await check().expect(200);
        sinon.assert.calledWith(timeout, 1500);
    });
});
