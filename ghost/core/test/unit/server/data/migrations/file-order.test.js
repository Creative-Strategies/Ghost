const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sinon = require('sinon');
const migrator = require('knex-migrator/lib/utils');

describe('Migration execution order', function () {
    it('creates tables before loading fixtures even when the filesystem returns them in reverse order', function () {
        const init = path.resolve(__dirname, '../../../../../core/server/data/migrations/init');
        const readdir = sinon.stub(fs, 'readdirSync').callThrough();
        try {
            readdir.withArgs(init).returns(['2-create-fixtures.js', '1-create-tables.js']);
            const tasks = migrator.readTasks(init);
            assert.deepEqual(tasks.map(task => task.name), ['1-create-tables.js', '2-create-fixtures.js']);
        } finally {
            readdir.restore();
        }
    });
});
