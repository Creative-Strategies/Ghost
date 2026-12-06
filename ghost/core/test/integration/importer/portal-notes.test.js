const assert = require('node:assert/strict');
const importer = require('../../../core/server/data/importer');
const db = require('../../../core/server/data/db');
const models = require('../../../core/server/models');
const notes = require('../../../core/server/services/portal-notes');
const sinon = require('sinon');
const events = require('../../../core/server/lib/common/events');
const testUtils = require('../../utils');
const {exportedBodyV5} = require('../../utils/fixtures/export/body-generator');

const dataImporter = importer.importers.find((instance) => {
    return instance.type === 'data';
});

const importOptions = {
    returnImportedData: true
};

const LEGACY_HARDCODED_USER_ID = '1';

describe('Notes membership after import', function () {
    beforeEach(async function () {
        await testUtils.teardownDb();
        await testUtils.setup('roles', 'owner')();
    });

    async function importPosts(posts) {
        const exportData = exportedBodyV5().db[0];

        exportData.data.users[0] = testUtils.DataGenerator.forKnex.createUser({
            id: LEGACY_HARDCODED_USER_ID,
            email: 'import-test-user@ghost.org',
            slug: 'import-test-user'
        });
        exportData.data.roles = [
            testUtils.DataGenerator.forKnex.createRole({name: 'Owner'})
        ];
        exportData.data.roles_users = [
            testUtils.DataGenerator.forKnex.createUsersRoles(exportData.data.users[0].id, exportData.data.roles[0].id)
        ];

        exportData.data.posts = posts.map(overrides => testUtils.DataGenerator.forKnex.createPost(Object.assign({
            authors: [{id: LEGACY_HARDCODED_USER_ID}],
            published_by: LEGACY_HARDCODED_USER_ID
        }, overrides)));
        const tagged = exportData.data.posts.find(post => post.slug === 'restore-included');
        const tag = testUtils.DataGenerator.forKnex.createTag({name: '#notes', slug: 'hash-notes', visibility: 'internal'});
        exportData.data.tags = [tag];
        exportData.data.posts_tags = [{post_id: tagged.id, tag_id: tag.id, sort_order: 0}];
        await dataImporter.doImport(exportData, importOptions);
    }

    it('defaults new posts into Notes, respects opt-out and reconciles a post converted to a page', async function () {
        notes.listen();
        const enqueue = sinon.stub(notes, 'enqueue');
        try {
            const options = {...testUtils.context.owner, withRelated: ['tags']};
            const post = await models.Post.add({title: 'New note', status: 'published'}, options);
            assert.deepEqual(post.related('tags').pluck('slug'), ['hash-notes']);
            const edited = await models.Post.edit({tags: []}, {...options, id: post.id});
            assert.deepEqual(edited.related('tags').pluck('slug'), []);
            await models.Post.edit({tags: [{name: '#notes'}]}, {...options, id: post.id});
            enqueue.resetHistory();
            await models.Post.edit({type: 'page'}, {...options, id: post.id});
            assert(enqueue.called);
        } finally {
            enqueue.restore();
        }
    });

    it('preserves exclusions for restored posts, drafts and pages and signals one reconciliation', async function () {
        const completed = sinon.spy();
        events.on('posts.imported', completed);
        try {
            await importPosts([
                {type: 'post', slug: 'restore-included', status: 'published'},
                {type: 'post', slug: 'restore-article', status: 'published'},
                {type: 'post', slug: 'restore-draft', status: 'draft'},
                {type: 'page', slug: 'restore-page', status: 'published'}
            ]);
            const rows = await db.knex('posts')
                .leftJoin('posts_tags', 'posts_tags.post_id', 'posts.id')
                .whereIn('posts.slug', ['restore-article', 'restore-draft', 'restore-page'])
                .select('posts_tags.tag_id');
            assert.equal(rows.length, 3);
            assert(rows.every(row => row.tag_id === null));
            const included = await db.knex('posts')
                .join('posts_tags', 'posts_tags.post_id', 'posts.id')
                .join('tags', 'tags.id', 'posts_tags.tag_id')
                .where('posts.slug', 'restore-included')
                .pluck('tags.slug');
            assert.deepEqual(included, ['hash-notes']);
            sinon.assert.calledOnce(completed);
        } finally {
            events.removeListener('posts.imported', completed);
        }
    });
});
