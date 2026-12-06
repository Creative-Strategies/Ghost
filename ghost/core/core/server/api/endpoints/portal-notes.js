const errors = require('@tryghost/errors');
const models = require('../../models');
const permissions = require('../../services/permissions');
const notes = require('../../services/portal-notes');

const common = {
    headers: {cacheInvalidate: false},
    options: ['id'],
    validation: {options: {id: {required: true}}},
    permissions(frame) {
        return permissions.canThis(frame.options.context).edit.post(frame.options.id);
    }
};

async function getPost(frame) {
    if (notes.enabled()) {
        const post = await models.Post.findOne({id: frame.options.id, status: 'all'}, {
            withRelated: ['tags'],
            context: frame.options.context
        });
        if (post && post.get('type') === 'post') {
            return post;
        }
    }
    throw new errors.NotFoundError({message: 'Notes are unavailable for this post.'});
}

module.exports = {
    docName: 'portal_notes',
    read: {
        ...common,
        async query(frame) {
            const post = await getPost(frame);
            return {...await notes.status(post), revision: new Date(post.get('updated_at')).getTime()};
        }
    },
    retry: {
        ...common,
        statusCode: 202,
        async query(frame) {
            await getPost(frame);
            notes.enqueue();
            return {state: 'pending'};
        }
    }
};
