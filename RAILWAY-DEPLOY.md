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

Keep the [migration ordering patch](./patches/knex-migrator@5.3.2.patch) when
updating dependencies. Ghost encodes migration order in filenames. Bun can
return directory entries in a different order, which can load fixtures before
their tables exist. When updating `knex-migrator`, check the migration order
test and boot against an empty MySQL database before retiring the patch.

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

## Checking a deployment

Railway checks `/health/ready` for up to 300 seconds. This route responds
directly to internal HTTP before public redirects. It returns 503 during
maintenance, while URL routing initializes or when the database check fails.
A 200 means Ghost can serve traffic. Also check the admin page, staff sign-in
and publishing in staging.

## Optional Notes integration

Set `portalNotes__revalidateUrl` and `portalNotes__revalidateSecret` together.
Use the HTTPS bridge URL directly. Ghost authenticates server-to-server with
a bearer token. The bridge must support POST for refresh and GET with a
`postId` parameter for read-only confirmation. Deploy the bridge first.

The editor uses the existing internal `#notes` tag. Imports preserve tags.
The posts menu can opt selected posts in after confirmation. Refresh requests
are coalesced in memory and retry temporary failures after 1, 5 and 30 seconds.
Periodic reconciliation on the receiving service remains the fallback after
a restart. If the status endpoint is unavailable, the editor cannot confirm
publication. Retry from post settings after restoring the connection.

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
- **Logging**: Set `logging__transports` to the JSON array `["stdout"]` for Railway
  logs. Setting only `logging__transports__0=stdout` creates an object and can
  prevent the logger from starting.

For local file storage, persist the configured Ghost content directory. If a
volume is mounted at `/home/ghost/content`, set `paths__contentPath` to that
directory and make sure it contains the required themes before starting Ghost.
Keep the existing content path when upgrading an installation.
