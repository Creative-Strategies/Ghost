# Deploying Ghost on Railway

Railway builds the root [Dockerfile](./Dockerfile) using [railway.json](./railway.json).
The image uses Node 26.14.0 LTS for build tools and Bun 1.4.5 for dependency
installation and the Ghost server. Supply service configuration at runtime.

## Build approach

Railway installs the monorepo with `bun install --frozen-lockfile`, runs
`bun run build:production`, and serves Ghost and the built admin from the same
workspace. Keep Bun's isolated linker so the admin and public widgets use their
respective React versions. The separate [release image](./Dockerfile.production)
uses the packed `ghost/core/package/` directory as its build context.

Run `bun run setup` to install dependencies and initialize the theme submodules
locally. The Railway Dockerfile fetches pinned Casper and Source releases when
the build context lacks those themes.

## Service networking — target port 2368

Ghost binds `server.host` / `server.port` from its config and **ignores Railway's injected
`$PORT`**. The image `EXPOSE`s `2368` and the default command is `bun --smol index.js`.
Configure the service so the public proxy targets **2368**, and
make Ghost listen on all interfaces:

```
server__host=0.0.0.0
server__port=2368
```

In Railway, set the HTTP service's target port to `2368` (Networking settings), or set
`PORT=2368` so the proxy routes to 2368. Either way Ghost itself is driven by
`server__port=2368`.

## Healthcheck

`railway.json` uses `healthcheckPath: /ghost/api/admin/site/` — the public, unauthenticated
Admin API endpoint that returns site metadata once Ghost has booted. `healthcheckTimeout`
is 300s to cover migrations on first boot; restart policy is `ON_FAILURE`.

## Runtime configuration (ENV)

All config is Ghost's standard double-underscore env mapping. Set these as Railway service
variables (the lead holds the full list / values):

- **URLs**: `url`, `admin__url`
- **Server**: `server__host=0.0.0.0`, `server__port=2368`
- **Database** (MySQL): `database__client=mysql`, `database__connection__host`,
  `database__connection__port`, `database__connection__user`,
  `database__connection__password`, `database__connection__database`
- **Mail**: `mail__transport`, `mail__options__*` (e.g. SMTP / Mailgun)
- **Storage**: `storage__active`, `storage__<adapter>__*` (e.g. S3-compatible)
- **Headless / staff auth (OIDC)**: `headless__*`, `staffAuth__oauth__*`
- **Logging**: `logging__transports__0=stdout` (so logs reach Railway)

Persist `content/` (uploads, themes, settings, SQLite if used) on a Railway volume mounted
at `/home/ghost/content` if you are not using external object storage.
