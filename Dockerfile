# syntax=docker/dockerfile:1
# Railway uses the upstream production build with pinned themes for checkouts
# without submodules. Keep the deployment closure in sync with Dockerfile.production.
ARG NODE_VERSION=26.15.0
FROM node:$NODE_VERSION-trixie-slim AS workspace
WORKDIR /build
ENV pnpm_config_enable_global_virtual_store=false pnpm_config_verify_deps_before_run=false NX_NO_CLOUD=true NX_CLOUD_WORKERS=false NX_DAEMON=false
RUN npm install -g pnpm@12.29.0
COPY . .
RUN HUSKY=0 pnpm install --frozen-lockfile --prefer-offline --no-runtime
RUN set -eu; for theme in casper source; do \
      case "$theme" in \
        casper) repo=Casper; ref=a3f491463f08d3be5315c516097831b6e9a4724d ;; \
        source) repo=Source; ref=3755d8b7f1d62d952f880867b8088cd7a4c584f7 ;; \
      esac; \
      dest="ghost/content/themes/$theme"; \
      if [ ! -f "$dest/package.json" ]; then \
        mkdir -p "$dest"; \
        node -e 'fetch(process.argv[1]).then(async r=>{if(!r.ok)throw Error(r.statusText);require("fs").writeFileSync("/tmp/theme.tgz",Buffer.from(await r.arrayBuffer()))})' "https://codeload.github.com/TryGhost/$repo/tar.gz/$ref"; \
        tar -xzf /tmp/theme.tgz --strip-components=1 -C "$dest"; \
      fi; \
    done
FROM workspace AS deploy

# Build ghost's server output and, via build:tsc's ^build, its production
# workspace dependencies (kg-*, adapters, ...). PR builds restore unchanged ones
# from the Nx Cloud remote cache; CI sets NX_NO_CLOUD on builds that can ship,
# so their server code is compiled here. Restores keep the uploader's file modes.
ARG NX_NO_CLOUD=true
RUN CI=true NX_NO_CLOUD="$NX_NO_CLOUD" pnpm nx run ghost:build:tsc && \
    find koenig packages contracts framework -name node_modules -prune -o \
        -type d -name build -prune -exec chmod -R u=rwX,go=rX {} + && \
    pnpm --filter ghost run build:assets

# Produce a self-contained deploy dir: ghost's `files` set + a fully resolved,
# production-only node_modules (--prod drops devDeps, keeps optional better-sqlite3).
# Admin is never built here, so core/built/admin and core/built/embed-renderer are
# absent — the core image stays admin-free and the full stage copies both from
# admin-build.
#
# inject-workspace-packages: hard-copy the workspace deps (kg-*/adapters/i18n) into
# node_modules instead of linking them back to the workspace. The deploy dir is
# COPYed into the runtime image away from the workspace, so links would dangle.
RUN pnpm --filter=ghost --config.inject-workspace-packages=true deploy --prod /home/ghost

# Strip type-time, doc and native-build-input files the runtime never loads — see
# ghost/scripts/prune.mts for the rules and the exclusions they carry. The COPY
# layer below is extracted single-threaded, once per CI E2E shard, and that cost
# scales with file count: this removes roughly half of them.
RUN node ghost/scripts/prune.mts /home/ghost --profile=image --report=/image-report.json

# Fail the build now if the native module didn't install correctly (missing/broken
# prebuilt binary) rather than at container runtime.
RUN cd /home/ghost && node -e "require('better-sqlite3'); console.log('better-sqlite3 OK')"

FROM workspace AS admin-build

# GHOST_BUILD_VERSION is a build input (About's Admin version). IS_SHIPPING
# injects Sentry debug IDs; they derive from chunk content, so they match the
# maps CI uploads from its own identical build. NX_BRANCH stands in for the git
# metadata .dockerignore strips.
ARG GHOST_BUILD_VERSION=6.84.0
ARG IS_SHIPPING=""
ARG NX_BRANCH=""
RUN CI=true NX_BRANCH="$NX_BRANCH" GHOST_BUILD_VERSION="$GHOST_BUILD_VERSION" IS_SHIPPING="$IS_SHIPPING" \
    pnpm nx run @tryghost/admin:build && find ghost/core/built -name "*.map" -delete

FROM node:$NODE_VERSION-trixie-slim AS core

ENV NODE_ENV=production
ENV NODE_OPTIONS=--disable-proto=delete

RUN apt-get update && \
    apt-get install -y --no-install-recommends libjemalloc2 fontconfig curl ca-certificates && \
    rm -rf /var/lib/apt/lists/* && \
    groupmod -g 1001 node && \
    usermod -u 1001 node && \
    adduser --disabled-password --gecos "" -u 1000 ghost

WORKDIR /home/ghost

# The deploy stage produced a self-contained app dir (server source + resolved
# node_modules, no admin). Copy it once with its final ownership — no separate
# `chown -R` layer, so node_modules isn't duplicated in the image.
COPY --chown=nobody:nogroup --from=deploy /home/ghost ./

# cp -a preserves the nobody:nogroup ownership set at COPY time, so base_content
# and default need no re-chown; only the writable content/log dirs flip to ghost.
RUN mkdir -p default log && \
    cp -a content base_content && \
    cp -a content/themes/casper default/casper && \
    ([ -d content/themes/source ] && cp -a content/themes/source default/source || true) && \
    chown ghost:ghost /home/ghost && \
    chown nobody:nogroup default && \
    chown -R ghost:ghost content log

ARG GHOST_BUILD_VERSION=6.84.0
ENV GHOST_BUILD_VERSION=${GHOST_BUILD_VERSION}

USER ghost
ENV LD_PRELOAD=libjemalloc.so.2

EXPOSE 2368

CMD ["node", "index.js"]

# ---- Full: core + admin + embed renderer ----
FROM core AS full

# COPY --chown sets ownership in the copy layer; a post-hoc `chown -R` would
# duplicate the ~80MB admin build into a second layer. Sourcemaps are not
# shipped in the image.
COPY --chown=nobody:nogroup --from=admin-build /build/ghost/core/built/admin core/built/admin
COPY --chown=nobody:nogroup --from=admin-build /build/ghost/core/built/embed-renderer core/built/embed-renderer
