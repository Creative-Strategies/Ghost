const config = require('../../../../../shared/config');
const sanitizeHtml = require('sanitize-html');
const api = require('../../../../api').endpoints;
const permissions = require('../../../../services/permissions');
const storage = require('../../../../adapters/storage');
const urlUtils = require('../../../../../shared/url-utils');

const memberStatuses = new Set(['anonymous', 'free', 'paid']);
const resourceTypes = new Set(['posts', 'pages']);
const postIdPattern = /^[a-f0-9]{24}$/i;

function escapeText(value) {
    return String(value ?? '').replace(/[&<>]/g, (character) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;'})[character]);
}

const previewImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);
const maxImageCount = 20;
const maxImageCandidates = 40;
const maxImageBytes = 6 * 1024 * 1024;
const maxTotalImageBytes = 12 * 1024 * 1024;

function storagePathForImage(raw, siteImages, imageBases, adapter) {
    if (!raw || !/^(?:https?:\/\/|\/)/i.test(raw)) {
        return;
    }
    try {
        const url = new URL(raw, siteImages);
        if (url.username || url.password || /%(?:2f|5c|2e|25)/i.test(url.pathname)) {
            return;
        }
        let adapterPath;
        if (typeof adapter.previewPathForUrl === 'function') {
            // The storage adapter knows its CDN, tenant and storage namespace.
            adapterPath = adapter.previewPathForUrl(url.origin + url.pathname);
        }
        const base = imageBases.find(candidate => url.origin === candidate.origin &&
            url.pathname.startsWith(candidate.pathname));
        if (!adapterPath && !base) {
            return;
        }
        const relativePath = decodeURIComponent(adapterPath ?? url.pathname.slice(base.pathname.length));
        if (relativePath.length <= 1024 && !/[\\\p{Cc}]/u.test(relativePath) &&
            relativePath.split('/').every(part => part && part !== '.' && part !== '..')) {
            return relativePath;
        }
    } catch {
        // Invalid sources are omitted.
    }
}

function sanitizePreview(body, resolveImage) {
    return sanitizeHtml(body, {
        allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img', 'del', 'ins', 'mark'],
        allowedAttributes: {
            img: ['src', 'alt', 'width', 'height'],
            td: ['colspan', 'rowspan'],
            th: ['colspan', 'rowspan', 'scope']
        },
        allowedSchemesByTag: {img: ['data']},
        transformTags: {
            img(_tag, attributes) {
                return {tagName: 'img', attribs: {...attributes, src: resolveImage(attributes.src) || ''}};
            }
        },
        exclusiveFilter: frame => frame.tag === 'img' && !frame.attribs.src
    });
}

async function renderImages(body) {
    const siteImages = new URL(urlUtils.urlJoin(config.getSiteUrl(), urlUtils.STATIC_IMAGE_URL_PREFIX, '/'));
    const imageBases = [siteImages];
    const cdn = config.get('urls:image');
    if (cdn) {
        const base = new URL(urlUtils.urlJoin(cdn, '/'), siteImages);
        if (['http:', 'https:'].includes(base.protocol) && !base.username && !base.password) {
            imageBases.push(base);
        }
    }

    // Only paths under Ghost's configured upload prefixes are recognized.
    // The adapter reads those keys; neither the server nor browser follows draft URLs.
    const keys = new Set();
    let adapter;
    const keyFor = (raw) => {
        adapter ??= storage.getStorage('images');
        return storagePathForImage(raw, siteImages, imageBases, adapter);
    };
    sanitizePreview(body, (raw) => {
        const key = keyFor(raw);
        if (key && keys.size < maxImageCandidates) {
            keys.add(key);
        }
    });
    const images = new Map();
    if (keys.size) {
        if (typeof adapter.readLimited === 'function') {
            const {fileTypeFromBuffer} = await import('file-type');
            let budget = maxTotalImageBytes;
            for (const key of keys) {
                const limit = Math.min(budget, maxImageBytes);
                if (!limit || images.size >= maxImageCount) {
                    break;
                }
                try {
                    const bytes = await adapter.readLimited({path: key, maxBytes: limit});
                    if (!bytes?.length || bytes.length > limit) {
                        continue;
                    }
                    budget -= bytes.length;
                    const type = await fileTypeFromBuffer(bytes);
                    if (previewImageTypes.has(type?.mime)) {
                        images.set(key, `data:${type.mime};base64,${bytes.toString('base64')}`);
                    }
                } catch {
                    // A missing/unreadable attachment must not prevent previewing the text.
                }
            }
        }
    }
    // Bound output even if a single large image is repeated in the draft.
    let remaining = Math.ceil(maxTotalImageBytes * 4 / 3) + maxImageCount * 30;
    return sanitizePreview(body, (raw) => {
        const image = images.get(keyFor(raw));
        if (image && image.length <= remaining) {
            remaining -= image.length;
            return image;
        }
    });
}

function renderPreview(title, html) {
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

        const html = await renderImages(preview.html || '');
        // Images are embedded from Ghost storage, never loaded from another origin.
        res.removeHeader('Access-Control-Allow-Origin');
        res.removeHeader('Access-Control-Allow-Credentials');
        res.set({
            'Cache-Control': 'private, no-store',
            'Content-Security-Policy': `sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'X-Robots-Tag': 'noindex, nofollow'
        });
        return res.type('html').send(renderPreview(post.title, html));
    } catch (error) {
        return next(error);
    }
};
