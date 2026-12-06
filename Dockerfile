# syntax=docker/dockerfile:1

# Root-level Railway Dockerfile for Ghost (single self-hosting service).
#
# Runs Ghost directly from the built monorepo source (the same way `bun run dev`
# runs it), rather than the Ghost-CLI archive that Dockerfile.production produces.
# Keeping the workspace dependencies together avoids resolving unpublished
# workspace packages from npm when building the standalone archive.
#
# All runtime configuration is supplied as ENV at container start (see
# RAILWAY-DEPLOY.md): url/admin__url, server__*, database__*, mail__*, storage__*,
# headless__*, staffAuth__oauth__*, logging__transports=["stdout"]. Ghost binds
# server.port (2368) and ignores Railway's $PORT, so target port 2368 with
# server__host=0.0.0.0.

ARG NODE_VERSION=26.14.0
ARG BUN_VERSION=1.4.5

FROM oven/bun:${BUN_VERSION}-slim AS bun-runtime

FROM node:${NODE_VERSION}-bookworm-slim AS build
ENV BUN_INSTALL=/usr/local/bun
ENV PATH="${BUN_INSTALL}/bin:${PATH}"
COPY --from=bun-runtime /usr/local/bin/bun /usr/local/bun/bin/bun
RUN ln -s bun /usr/local/bun/bin/bunx && bun --version

# Toolchain: build-essential/python3 for native modules (sqlite3, etc.), git for
# the theme clone and Git dependencies, and the Ghost runtime libraries.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
        build-essential python3 git curl ca-certificates libjemalloc2 fontconfig && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /src

# Whole monorepo (the root .dockerignore strips node_modules, build/dist, .git).
COPY . .

# The casper/source themes are git submodules. Railway's Dockerfile build does
# not init submodules, so vendor the pinned theme versions when the checkout is
# empty (no-op when present) — Ghost needs a default theme to boot.
RUN if [ ! -f ghost/core/content/themes/casper/package.json ]; then \
        rm -rf ghost/core/content/themes/casper && \
        git clone --depth 1 --branch v5.12.1 https://github.com/TryGhost/Casper.git ghost/core/content/themes/casper && \
        rm -rf ghost/core/content/themes/casper/.git; \
    fi && \
    if [ ! -f ghost/core/content/themes/source/package.json ]; then \
        rm -rf ghost/core/content/themes/source && \
        git clone --depth 1 --branch v1.7.1 https://github.com/TryGhost/Source.git ghost/core/content/themes/source && \
        rm -rf ghost/core/content/themes/source/.git; \
    fi

# Install ALL deps (dev included — the admin build needs devDependencies such as
# postcss-import). Use bun's DEFAULT **isolated** linker — do NOT force
# --linker=hoisted. The monorepo's catalogs deliberately pin React 18 for the admin
# (apps/admin) and React 17 for the public widgets (portal/comments-ui/sodo-search/
# announcement-bar). Isolated linking keeps each version in its own per-package
# node_modules; hoisting flattens them and leaks React 17 into the React 18 admin
# bundle, which then crashes the admin with "Invalid hook call" (minified React
# error #321) the moment a hook runs. This matches Ghost's CI (`bun install
# --frozen-lockfile`, default linker). NODE_ENV=development guarantees devDeps
# install. Then build the server (tsc), public assets, and the admin SPA — the
# admin target emits ghost/core/core/built/admin, which Ghost serves in production.
RUN NODE_ENV=development bun install --frozen-lockfile && \
    bun run build:production && \
    sh scripts/prepare-railway-urls.sh && \
    rm -rf .nx .nxcache apps/admin/dist

# Keep workspace links intact. The compiler, Git, package download cache
# and intermediate layers stay in the build stage.
FROM node:${NODE_VERSION}-bookworm-slim
ENV BUN_INSTALL=/usr/local/bun
ENV PATH="${BUN_INSTALL}/bin:${PATH}"
COPY --from=build /usr/local/bun/bin /usr/local/bun/bin
RUN apt-get update && \
    apt-get install -y --no-install-recommends curl ca-certificates libjemalloc2 fontconfig && \
    rm -rf /var/lib/apt/lists/*
WORKDIR /src/ghost/core
COPY --from=build /src /src

# Runtime: Ghost boots from ghost/core (its index.js), resolving workspace and
# hoisted deps from the monorepo node_modules. Limit jemalloc arenas/decay on
# high-core Railway hosts and run Bun in --smol mode so RSS stays bounded.
ENV NODE_ENV=production
ENV LD_PRELOAD=libjemalloc.so.2
ENV MALLOC_CONF="narenas:2,dirty_decay_ms:1000,muzzy_decay_ms:1000"
EXPOSE 2368
CMD ["bun", "--smol", "index.js"]
