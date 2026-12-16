# Deploying Ghost on Railway

This fork is based on TryGhost/Ghost v6.84.0 (cf52834a). Railway builds the
root Dockerfile using railway.json. Use Node 26.15.0 and pnpm 12.29.0.
The deploy stage compiles Ghost and assembles the production dependencies.
The admin stage builds React Admin and the embed renderer. The runtime starts
as the ghost user with Node. Keep the start command in railway.json aligned
with the Dockerfile. Railway settings from the previous Bun image are obsolete.

Run pnpm bootstrap before development. Keep both custom 6.50 migrations under
their original names. They preserve identity mappings and pending staff
sign-ins. The custom OIDC adapter uses the legacy session engine. Do not
switch engines without migrating the adapter. Take a MySQL backup before
changing versions. An image rollback alone does not undo schema changes.

## Service networking — target port 2368

Ghost binds `server.host` / `server.port` from its config and **ignores Railway's injected
`$PORT`**. The image `EXPOSE`s `2368` and the default command is `node index.js`.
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
