const config = require('../../../../../shared/config');
const sanitizeHtml = require('sanitize-html');
const api = require('../../../../api').endpoints;
const permissions = require('../../../../services/permissions');

const memberStatuses = new Set(['anonymous', 'free', 'paid']);
const resourceTypes = new Set(['posts', 'pages']);
const postIdPattern = /^[a-f0-9]{24}$/i;

function escapeText(value) {
    return String(value ?? '').replace(/[&<>]/g, (character) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[character]);
}

function previewImageUrl(raw, images) {
    if (!raw) {
        return undefined;
    }
    try {
        const url = new URL(raw, images);
        if (url.origin === images.origin && url.pathname.startsWith(images.pathname) &&
            !url.username && !url.password && !/%(?:2f|5c|2e|25)/i.test(url.pathname)) {
            return url.href;
        }
    } catch {
        // Invalid sources are omitted rather than loaded in the staff document.
    }
}

function renderPreview(title, body, images) {
    const html = sanitizeHtml(body, {
        allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'del', 'ins', 'mark'],
        allowedAttributes: {
            img: ['src', 'alt', 'width', 'height'],
            td: ['colspan', 'rowspan'],
            th: ['colspan', 'rowspan', 'scope']
        },
        transformTags: {
            img(_tag, attributes) {
                return {tagName: 'img', attribs: {...attributes, src: previewImageUrl(attributes.src, images) || ''}};
            }
        },
        exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src
    });
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
<style>body{margin:0;color:#191919;background:#fff;font:1.05rem/1.65 system-ui,sans-serif}
main{max-width:42rem;margin:0 auto;padding:2.5rem 1.25rem}
h1,h2,h3{line-height:1.2}h1{font-size:clamp(1.8rem,6vw,2.8rem)}
img{max-width:100%;height:auto}figure{margin:1rem 0}figcaption{color:#575757;font-size:.9rem}
table{display:block;overflow:auto;border-collapse:collapse}th,td{border:1px solid #ddd;padding:.4rem}
pre{white-space:pre-wrap}blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid #ddd}
.preview-note{font-size:.85rem;color:#595959;margin-bottom:1.8rem}</style>
<main><p class="preview-note">Staff preview · Draft layout · Interactive embeds are omitted</p>
<article><h1>${escapeText(title)}</h1>${html}</article></main></html>`;
}

module.exports = async function staffWebPreview(req, res, next) {
    // This is an authenticated admin document, not the public UUID preview.
    // Never accept an integration token, even if paired with a staff session.
    if (config.get('headless:enabled') !== true) {
        return res.sendStatus(404);
    }
    if (!req.user?.id || req.api_key) {
        return res.sendStatus(403);
    }

    const {resource, id} = req.params;
    const memberStatus = req.query.member_status ?? 'free';
    if (!resourceTypes.has(resource) || !postIdPattern.test(id) || !memberStatuses.has(memberStatus)) {
        return res.sendStatus(404);
    }

    try {
        // Match the editor's per-content permission boundary. A contributor
        // must not preview another staff member's draft by guessing an ID.
        const context = {user: req.user.id};
        // Ghost pages use the same post permission, as in the Pages edit API.
        await permissions.canThis(context).edit.post(id);

        // Resolve the preview UUID from the existing authorized read, never
        // from a URL parameter. Preview-only member simulation happens later.
        const result = await api[resource].read({id, context});
        const post = result[resource]?.[0];
        if (!post?.uuid || post.id !== id || !['draft', 'scheduled', 'published'].includes(post.status)) {
            return res.sendStatus(404);
        }

        // Ghost's existing Web preview serializer applies anonymous/free/paid
        // segmentation. The content can only be requested after the staff read.
        const resultAsMember = await api.previews.read({
            uuid: post.uuid,
            member_status: memberStatus
        });
        const preview = resultAsMember.previews?.[0];
        if (preview?.id !== post.id || preview.status !== post.status) {
            return res.sendStatus(404);
        }

        const admin = new URL(config.getAdminUrl() || config.getSiteUrl());
        const images = new URL(`${admin.pathname.replace(/\/ghost\/?$/, '').replace(/\/$/, '')}/content/images/`, admin.origin);
        // The preview is same-origin only, including when used as a document.
        res.removeHeader('Access-Control-Allow-Origin');
        res.removeHeader('Access-Control-Allow-Credentials');
        res.set({
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': `sandbox; default-src 'none'; img-src ${images.href}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'X-Robots-Tag': 'noindex, nofollow'
        });
        return res.type('html').send(renderPreview(post.title, preview.html || '', images));
    } catch (error) {
        return next(error);
    }
};
