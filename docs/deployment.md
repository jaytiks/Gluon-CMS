# Deployment

Gluon is part of your SvelteKit app, so you deploy one thing: the app. This page covers a
long-running Node server with `@sveltejs/adapter-node`, the setup Gluon v1 is built for.
`apps/example` in this repository is configured as described here. Use the
[`gluon` command](cli.md) from the app directory. Check its startup migration setting before
running maintenance commands, including backups.

## What a server needs

1. **The app:** the `build/` folder, `package.json`, installed production dependencies
   and the `migrations/` folder. Include `cms.config.js` and its imports for CLI commands.
   `apps/example` uses the packages of its checkout instead of npm's: keep those available too.
2. **A database:** a SQLite file on a persistent disk, or a Postgres server.
3. **A persistent folder for uploads**, if you use the local disk storage, or a
   [bucket](media.md#s3-compatible-storage).
4. **Environment variables** (below).

Hosts whose disk is emptied at each deploy or restart, and serverless hosts, lose SQLite files and
local uploads. They need Postgres and [S3-compatible storage](media.md#s3-compatible-storage):
see [Several servers and serverless hosts](#several-servers-and-serverless-hosts).

## Environment variables

| Variable | Needed | What it does |
|---|---|---|
| `NODE_ENV=production` | yes | Turns development conveniences off and the [production checks](#production-checks) on. |
| `GLUON_SECRET` | yes | Signs sessions and tokens; a fresh random value of at least 32 characters. Changing it signs everyone out. |
| `DATABASE_URL` | by your config | `file:/srv/site/data/site.db` or `postgres://…` |
| `ORIGIN` | yes | The site's public address, `https://example.com`. Without it SvelteKit refuses the admin's forms (403), and Gluon refuses to start unless `serverURL` is set in the config. Must be `https://`. |
| `GLUON_SETUP_TOKEN` | no | A one-time token that lets `/admin` create the [first administrator](#the-first-administrator). Random, and different from `GLUON_SECRET`. Remove it once the account exists. |
| `GLUON_ALLOW_OPEN_FIRST_USER` | no | `true` lets anyone create the first administrator from `/admin`, as in development. Only for a server nobody else can reach yet. |
| `GLUON_ALLOW_INSECURE_HTTP` | no | `true` accepts an `http://` `ORIGIN`/`serverURL` (and CORS origins) in production, with a warning at each start. Only for testing a production build on your own machine; never on a real server. |
| `BODY_SIZE_LIMIT` | with uploads | adapter-node refuses requests over 512 KB by default. Set it a little above your largest file: `25M`. |
| `ADDRESS_HEADER`, `XFF_DEPTH` | behind a proxy, unless you set `trustedProxies` | Where adapter-node reads the visitor's address. Without them (or Gluon's [`trustedProxies`](#behind-a-reverse-proxy)) every visitor seems to come from the proxy, and they share one login [rate limit](auth.md#rate-limits). |
| `PORT`, `HOST` | no | Where the server listens (default `0.0.0.0:3000`). |

`GLUON_SECRET` and `DATABASE_URL` are names used by the examples: your `cms.config.js` reads them
from `env`. **Never give a secret a name starting with `PUBLIC_`**: SvelteKit sends those to the
browser. Make a secret with:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The built server does not read `.env` by itself: `node --env-file=.env build`, or
`gluon start --env-file .env`.

## Production checks

With `NODE_ENV=production`, Gluon refuses to start (one error lists every problem and how to fix
it) when:

- **`secret` is weak**: shorter than 32 characters, a value published in Gluon's examples, docs or
  `.env.example`, a placeholder (`change-me`, `replace…`, `example`, `secret`…), the same character
  or a short pattern repeated, a run like `abcdef`/`123456`, or too little variety. Generate it with
  the command above.
- **two secrets share a value**: `secret` and `GLUON_SETUP_TOKEN` must be generated separately.
- **the public address is missing or not HTTPS**: set `ORIGIN` (or `serverURL` in the config) to the
  `https://` address visitors use. Behind a proxy that terminates TLS the public address is still
  `https://`, so this needs no exception. Only a local test of a production build may use
  `GLUON_ALLOW_INSECURE_HTTP=true`.
- **a development convenience is on**: schema `push`, or a `cors` origin that is `http://` or
  `localhost`.

These checks are skipped while SvelteKit builds (`building`), so `npm run build` needs no secrets.
The `gluon` CLI runs them too, except that it does not need a public address.

## Development and production stay apart

| | Development (`NODE_ENV` unset) | Production (`NODE_ENV=production`) |
|---|---|---|
| Schema | `push` keeps the database in step with the config | migrations only; `push` refused |
| Secret | any value; the examples fall back to a development secret | a fresh random value, checked at start |
| Address | `http://localhost` | `https://` only |
| First administrator | created by whoever opens `/admin` first | `gluon create-admin`, or `/admin` with `GLUON_SETUP_TOKEN` |
| Seed data | `pnpm seed` creates a development account with a known password | the seed refuses unless `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are set |
| Email | reset links printed to the console | sent with `config.email`, never printed |
| `migrate:fresh` | allowed | refused |

Keep the two sets of values in different places: a `.env` for development (never committed) and the
server's own environment file for production (`/etc/site.env` below), with values generated on and
for that server. `apps/example/.env.example` lists the example's main settings with placeholders that the
production checks refuse, so a copied file cannot go live unchanged.

## Migrations

In production the database changes only through migrations (see
[getting started](getting-started.md#5-the-database-push-in-development-migrations-in-production)).
Create and commit them during development:

```bash
pnpm exec gluon migrate:create add_products
```

Then apply them in one of two ways:

- **As a deploy step**, before the new version starts: `pnpm exec gluon migrate`. Use this when several
  servers share a database, so that only one process changes it.
- **When the server starts**: `migrate: 'onStartup'` on the adapter. Simple, and fine for one server.

Gluon refuses to start while migrations are pending, so a forgotten step shows up at once instead
of as broken pages. Back the database up first: a migration that removes a field deletes its data.

Turning on [scheduled publishing](#scheduled-publishing) adds a table, so it needs a migration too.

Turning on [`trash`](config.md#trash) for a collection adds a column, so it needs a migration.
Before turning it off, empty the trash: dropping the column would make the documents in it visible
again. With `retentionDays`, the running server empties what is past it, at start and every hour.
Where no server keeps running, call `await cms.purgeTrash()` from a scheduled job (cron or your
host's scheduler). After restoring an old backup, documents past the limit are deleted soon after the
start: to look at them first, remove `retentionDays` before you start the site.

Turning on [`search`](search.md) for the first collection adds a table, so it needs a migration too.
See [Search](#search).

Migrations are SQL for one kind of database. If a project runs on both, keep a folder for each
(`migrationDir`), as `apps/example` does.

## Steps for each deploy

Install and build in the app's folder, with development dependencies available:

```bash
pnpm install --frozen-lockfile     # npm: npm ci
pnpm build                         # npm: npm run build
```

For `apps/example`, install from the root of the repository, then build in `apps/example`.

After backing up the previous release, run from the new release with production settings
already exported, including `NODE_ENV=production`:

```bash
pnpm exec gluon migrate
node build
```

With [`rebuild.inApp`](#updating-pages-inside-the-app), start the site with
`pnpm exec gluon start` instead of `node build`.

The build needs neither the database nor the secret, unless you prerender pages that read content.
That relies on passing `building` to `createCMS`, as in
[getting started](getting-started.md).

Keep the process running with your usual tool. For systemd:

```ini
[Service]
WorkingDirectory=/srv/site
EnvironmentFile=/etc/site.env
ExecStart=/usr/bin/node build
Restart=on-failure
User=site
```

With `rebuild.inApp`, use `ExecStart=/srv/site/node_modules/.bin/gluon start`.

Relative paths (`migrations/`, `file:./data/site.db`, the uploads folder) start from the working
directory.

## Static sites: rebuild when content changes

A prerendered page shows the content it was built with, so publishing in the admin panel changes
nothing until the page is rendered again. Set `rebuild` and Gluon does that whenever an editor
changes what visitors can see. There are two ways:

| Your site | Use |
|---|---|
| One server process, with `@sveltejs/adapter-node` 6 | [`inApp`](#updating-pages-inside-the-app): the running app renders its static pages again. No build, no restart, no outside service. |
| Anything else: a static or serverless host, several servers, another adapter | [a deploy hook](#rebuilding-with-a-deploy-hook) (`url` or `trigger`): the site is built again. |

Give only one of `inApp`, `url` and `trigger`. Code and design changes still need a build and a
deployment.

### Updating pages inside the app

```js
// cms.config.js
export default ({ env }) => ({
  // …
  rebuild: { inApp: true }
});
```

```js
// src/routes/(site)/+layout.server.js
export const prerender = 'auto';
```

```bash
pnpm exec vite build
pnpm exec gluon start   # instead of `node build`
```

`gluon start` runs the same server as `node build` and reads the same variables (`PORT`, `HOST`,
`ORIGIN`, …). It needs `ORIGIN`, even when `serverURL` is set; a `paths.origin` set for the build
counts too. Without either, the site is served without updates, the log says so, and **Update site**
is disabled. See [cli.md](cli.md#running-the-site) for its flags.

A published change is normally on the static pages within a few seconds. Every change renders
every page again, as a visitor with no cookies. As during a build, `event.platform` has no `req`
while a page is updated.

**Prerendered endpoints.** Give each a `Content-Type`; it is stored with the copy. A `load` may
`event.fetch` a prerendered endpoint, such as `/nav.json`: SvelteKit does that over HTTP, so Gluon
updates the endpoints first and serves their new copies before it renders any page. That request
goes to `ORIGIN`, so a cache in front of the site may answer it with an old copy. Two cases can also
stay one update behind: an endpoint that fetches another prerendered endpoint (at a start it may
wait up to the 10 seconds below, too), and an endpoint that answers `text/html` or whose address
ends in `.html`, which Gluon takes for a page. Read through `cms` there instead.

**Three things your app needs:**

- **`prerender = 'auto'`** on public pages and prerendered endpoints such as `/sitemap.xml`.
- **`cms.handle` in your hooks**, [as usual](getting-started.md#3b-add-the-hook-and-the-rest-api-route).
  Without it Gluon cannot tell a deleted page from a `prerender = true` page, so a deleted page's
  built file stays, and new pages do not become static.
- **The CMS created while the server loads**, in a module your hooks import, as in
  [getting started](getting-started.md#3-create-the-cms-in-a-server-only-module). An app that
  creates it later, for example on the first request, gets no updates: Gluon warns when the CMS is
  created, and **Update site** is disabled.

| | `prerender = 'auto'` | `prerender = true` |
|---|---|---|
| Built into a static page | yes | yes |
| The server can render it again | yes | no: SvelteKit leaves the route out |
| Updated by `gluon start` | yes | no: the built file stays, and Gluon warns, naming the page |
| An address the build did not make | rendered on request | not found |

**New entries.** Gluon follows the links on the pages it renders. A linked page that the build did
not make becomes static too, if its route already has at least one built page. So a new article
becomes a static page, and `/search`, which the build never prerendered, does not. Queries and
fragments are dropped. A page that nothing links to is rendered on each visit. So is a page the
build did not make whose response has `Cache-Control: private` or `no-store`. At most 10,000 such
pages are followed; beyond that Gluon warns.

**Deleted and unpublished pages.** A page that now refuses visitors (any 4xx answer: 404, 403 and
so on) is no longer served from its old copy or its built file. It is rendered on each visit, so
visitors see your own error page. Publish the entry again and it comes back. A page that now
redirects is stored as a redirect.

Until the next build, a built page that became members-only after the last one is rendered as for
an anonymous visitor, for signed-in visitors too, and it sees the proxy's address, not the
visitor's.

**Failures.** A page fails when it answers 5xx, throws, or takes more than 30 seconds. It keeps the
copy it had, or its built file if it had none, and the other pages update. The error Gluon logs
names the first five failed pages and gives the total. Gluon calls `onError` and tries again after
10 seconds, 30 seconds, 1 minute, and then every 5 minutes until it works. A new change or the
**Update site** button tries sooner. If the database is down, every page keeps what it had.

**Restarts.** The copies are kept in memory only; nothing is written to disk. The app updates every
page each time it starts, which covers changes made while it was down. Requests for built pages
wait for this first update, for at most 10 seconds, then get the built files until it is done.

**Where it is off.** In `vite dev` (pages are rendered on each visit anyway), during `vite build`
and in `gluon` commands. In production, a site started with `node build` works but does not update:
Gluon warns at startup, and the dashboard says why. A script that writes content in production,
such as a seed, logs the same warning once:

```
Gluon: config.rebuild.inApp is on, but the site was not started with "gluon start", so content changes made here do not update the static pages.
```

This is expected. The site picks the changes up at its next start, or when someone presses
**Update site**.

**Content Security Policy.** If you use SvelteKit's `csp` option, set `mode: 'hash'`. A stored page
cannot carry a nonce, so a page whose policy has one is not stored: the update fails and the log
says to use `'hash'`.

**What is stored.** A stored page keeps its body and its `Content-Type`, `Content-Security-Policy`,
`Content-Security-Policy-Report-Only`, `Link`, `X-Robots-Tag` and `X-Frame-Options` headers.
`Set-Cookie` and other headers are not kept. As with built files, your hooks do
not run when a stored page is sent. They do run when Gluon renders it, with no cookies and the
client address `127.0.0.1`; let `cms.handle` see these requests.

**Limits:**

- **Several servers:** only the one that handled the change updates. The others stay out of date
  until they restart or handle a change. Use one process, or `url` with a real build.
- **Memory:** every updated page is held in memory, with its compressed forms.
- **Every change renders every page.** Fine for hundreds of pages; for thousands, use a longer
  `delay` or a real build.
- **Content that visitors write:** `rebuild.collections` includes every non-auth collection by
  default. When visitors can write to one (contact messages, say), set `rebuild: false` on it, or
  list only the collections the pages show. Otherwise their posts keep updating the site.
- **CDNs:** a cache in front of the site keeps its copy until it expires or is purged. Gluon does
  not purge it.
- **Mixed `prerender` settings:** if a `prerender = true` page's address also matches a dynamic
  `'auto'` route (`/about` and `/[slug]`), Gluon takes it for a deleted page. Use `'auto'` for all
  public pages. Gluon logs every page it marks as gone.
- **Socket activation:** with systemd and `IDLE_TIMEOUT`, requests answered from updated copies do
  not count as activity, so the server may stop while visitors are reading them.
- **Tested with** `@sveltejs/adapter-node` 6.0.7 on Node. If `gluon start` does not recognize the
  build, the site runs without updates and an error says so. `gluon start` has not been tested on
  Bun.

### Rebuilding with a deploy hook

```js
// cms.config.js
export default ({ env }) => ({
  // …
  rebuild: { url: env.DEPLOY_HOOK_URL }
});
```

`url` is your host's deploy (build) hook: Vercel, Netlify and Cloudflare Pages all give you one in
the project settings, and Gluon sends it an empty `POST`. Treat it as a secret: keep it in the
environment, never in the repository. Gluon keeps it out of its logs. Without a `url` (the variable
unset in development) rebuilds are off; in production Gluon warns at startup.

**GitHub Actions** builds through a `repository_dispatch` event:

```js
rebuild: {
  url: env.GITHUB_TOKEN && 'https://api.github.com/repos/acme/site/dispatches',
  headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${env.GITHUB_TOKEN}` },
  body: { event_type: 'cms-content-changed' }
}
```

with `on: repository_dispatch: { types: [cms-content-changed] }` in the workflow. Use a
fine-grained token limited to that repository with *Contents: write*.

**Building on the same server** works with `trigger`:

```js
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

rebuild: { trigger: () => promisify(execFile)('pnpm', ['run', 'build:static'], { cwd: '/srv/site' }) }
```

### When the site rebuilds

This is the same for both ways. A "rebuild" with `inApp` is an update of the static pages.

**What triggers a rebuild**, once the change is saved to the database:

- publishing or unpublishing, deleting, and moving to or restoring from the
  [trash](config.md#trash);
- saving a collection or global **without drafts** (every save is live at once);
- restoring a version, on something without drafts.

Saving or autosaving a draft does not, because the site does not change. Auth collections (your
users) are left out unless you list them.

**Changes close together make one build.** The build is requested `delay` after the last change (10
seconds), and no later than `maxDelay` after the first (5 minutes), so an editor publishing ten
pages, or a script importing a thousand, starts one build. With `inApp` these are 1 second and 10
seconds, because an update is cheap. Changes made while a request is in flight wait for the next
one. With a deploy hook (`url` or `trigger`), `cms.close()` sends what is waiting at once. With
`inApp` it only waits for an update already running; the next start updates every page.

| Option | Default | Description |
|---|---|---|
| `inApp` | `false` | Update the static pages inside the app. Needs `gluon start`. |
| `url` | — | Deploy hook to call. Off when empty. |
| `method` | `'POST'` | HTTP method for `url`. Not with `inApp`. |
| `headers` | `{}` | Extra headers, e.g. `{ authorization: 'Bearer …' }`. Not with `inApp`. |
| `body` | none | Object (sent as JSON), string, or `({ reason, count, changes }) => body`. Not with `inApp`. |
| `trigger` | — | Instead of `url`: `async ({ reason, count, changes }) => {}`. Throw to report a failure. |
| `delay` | `10000`; `1000` with `inApp` | Milliseconds to wait after the last change. |
| `maxDelay` | `300000`; `10000` with `inApp` | Longest wait after the first change while changes keep coming. |
| `timeout` | `15000` | Milliseconds before a call to `url` is abandoned. Not with `inApp`. |
| `collections` | every collection except auth ones and those with `rebuild: false` | Slugs whose changes trigger a rebuild. |
| `globals` | every global | Slugs whose changes trigger a rebuild. |
| `onError` | — | `(error, { reason, count, changes }) => {}` when a rebuild fails (it is also logged). |
| `access` | can update a tracked collection or global | `({ req, user }) => boolean`: who may use the dashboard button. |

`changes` lists up to 100 changes as `{ collection | global, id, operation, locale }`; `count` is
always the total. `reason` is `'content'`, or `'manual'` for `cms.rebuild.now()`. With `inApp` it
can also be `'start'` or `'retry'`.

### The dashboard button

With `rebuild` configured, the admin dashboard has a *Website* section with a button: **Rebuild
site** with a deploy hook, **Update site** with `inApp`. It is for publishing at once or retrying
after a failure. **Rebuild site** only requests a build; **Update site** reports when the pages
have been updated. **Update site** is disabled on a server not started with `gluon start`, without
`ORIGIN`, or with a build Gluon does not support; the section and the server log say what to do.

The section shows the changes waiting for the next automatic build and when the last request was
made and whether it succeeded (as seen by this server process; that resets on restart and is per
instance). It appears for users that `rebuild.access` allows; by default, anyone who may update at
least one collection or global in `collections` / `globals`. To keep it for administrators:

```js
rebuild: { url: env.DEPLOY_HOOK_URL, access: ({ user }) => user?.roles?.includes('admin') }
```

Each press is recorded in the audit log as `site.rebuild` (with `outcome: 'failure'` when the
hook refused it or the update failed). Presses while one is in flight share it.

`cms.rebuild.now({ user })` does the same from code (a script, your own endpoint; with `inApp`, only
code running in the server) and resolves to whether it succeeded; it does not check `access`, so
check it yourself if a user triggers it. `cms.rebuild.pending` is the number of changes waiting, and
`cms.rebuild.last` is the last request (`{ at, reason, count, ok }`).

### Things to know

- **The admin panel still needs a server.** Only the public pages are static: keep the CMS routes
  (`/admin`, `/api`) dynamic on a server or serverless host, and prerender the rest.
- **The build reads the database.** Prerendering runs your `+page.server.js` loads, so the build
  machine needs `DATABASE_URL` (or the SQLite file) and the uploads (or the bucket's variables),
  not only the server.
- **Serverless hosts** may freeze a function as soon as it answers, before the `delay` passes. Use
  `delay: 0` there, or a long-running server.
- Changes made outside Gluon's API (raw SQL through `cms.db`, `gluon restore`) do not
  trigger a rebuild: call `cms.rebuild.now()` or rebuild by hand. With `inApp`, press **Update
  site** or restart the server.

## Scheduled publishing

With [`versions.drafts.schedule`](drafts.md#scheduled-publishing) a running app carries out what is
due, every 30 seconds by default. There is nothing to set up beyond the migration. Several servers
on one database may all do it: each entry is still carried out once.

**A server that does not run all the time** (serverless hosts, or a process that is stopped when
idle) may not be there at the time. Turn the background run off and call the command from cron or
your host's scheduler:

```js
scheduler: false,   // in cms.config.js
```

```cron
* * * * *  cd /srv/site && NODE_ENV=production pnpm exec gluon --env-file /etc/site.env schedule:run
```

The command needs the site's config, database and variables, as other
[`gluon` commands](cli.md#scheduled-publishing) do. It exits with 1 when an entry has failed for
good, so let your scheduler tell somebody. Times are then as precise as the schedule: every minute here.

**Static sites.** A scheduled publish or unpublish changes what visitors see, so it starts a
[rebuild](#static-sites-rebuild-when-content-changes) like one done by hand. With a deploy hook,
`gluon schedule:run` calls it before it exits. With `rebuild.inApp` the command **cannot** update
the static pages, which live in the running server: leave `scheduler` on there.

**After downtime** everything overdue runs at once. The same is true **after restoring a backup**,
which brings back the entries as they were when it was made, including ones carried out or
cancelled since. To look first, set `scheduler: false` (and stop the cron job), start the app,
check the lists and the entries, cancel what should not happen, then turn it back on.

## Search

[Search](search.md) needs the migration that adds its table, and nothing else to run.

- **Existing content** is indexed in the background when the app first starts with it, and again after
  a change to which fields are searched. Until that has finished a search can miss documents. To do
  it as a deploy step instead, run `gluon search:reindex` after `gluon migrate`. This is also the way
  on a serverless host, which may stop the background work.
- **After importing data straight into the database** (SQL, a dump, a script that bypasses Gluon), run
  `pnpm exec gluon search:reindex`.
- **Static sites** need a running server for search: a prerendered page cannot answer a query. Keep the
  search page and `/api/search` on the server (`export const prerender = false`).
- **Limit the public endpoint.** Each search reads the whole index, and Gluon does not rate-limit it.
  Do it in the proxy. With nginx, using your own search addresses:

  ```nginx
  # in the http block
  limit_req_zone $binary_remote_addr zone=search:10m rate=2r/s;

  # in the server block, with the same proxy_set_header lines as `location /` below
  location = /api/search { limit_req zone=search burst=10 nodelay; proxy_pass http://127.0.0.1:3000; }
  location = /search     { limit_req zone=search burst=10 nodelay; proxy_pass http://127.0.0.1:3000; }
  ```

  Add `/ar/search` and other language addresses too. `where[_search]` on the list endpoints costs the
  same, so consider a general limit on `/api/`. A page under another path, or SvelteKit's data request
  for it (`/search/__data.json`), needs its own line.

## Behind a reverse proxy

Serve the site over HTTPS. For nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  client_max_body_size 25m;
}
```

Then tell the app which proxies to believe, so it learns the visitor's real address. Rate limits
are counted per address, so this matters: get it wrong and either everyone shares the proxy's
limit, or an attacker picks a new address for every attempt by sending their own
`X-Forwarded-For`. Choose **one** of these two ways:

**1. Gluon's `trustedProxies`** (recommended). Leave adapter-node's `ADDRESS_HEADER` unset and
list your proxies in `cms.config.js`:

```js
trustedProxies: ['127.0.0.1', '10.0.0.0/8'],   // addresses and CIDR ranges, IPv4 or IPv6
// or: ['loopback', 'private']  (loopback, private and linklocal are named ranges)
// or: 1                        (a number: that many proxies in front, like XFF_DEPTH)
```

Gluon takes the address that opened the connection (adapter-node's socket address) and reads
`X-Forwarded-For` from right to left, skipping each hop that is a trusted proxy. The first address
that is not a trusted proxy is the visitor. Anything further left was written by the visitor and
is ignored, so a made-up header cannot choose the address. If that hop is not a valid IP address,
or a numeric `trustedProxies` asks for more hops than the request has, the address is unknown and
the request is [rate limited in a shared bucket](auth.md#rate-limits). Your own code can use the
same address with `cms.clientAddress(event)`.

**2. adapter-node's `ADDRESS_HEADER=X-Forwarded-For` and `XFF_DEPTH=1`** (the number of proxies
in front of the app). Gluon then uses `event.getClientAddress()` as it is. Only set these when a
proxy really is in front, or visitors can make up their own address.

Do not combine them: with both set, `trustedProxies` still reads the socket address and the
header itself (on adapter-node), so `ADDRESS_HEADER` has no effect on Gluon, but other code in
your app would see a different address. On other adapters, where Gluon cannot see the socket,
`trustedProxies` treats `getClientAddress()` as the nearest hop.

Without either, every visitor seems to come from the proxy's address.

**Several app servers** behind a load balancer each count rate limits in their own memory unless
you share the counts: set `rateLimit: { store: 'database' }` (a table in your Postgres database,
created by your next migration) or pass a Redis-backed store. See [auth.md](auth.md#stores). In
production on Postgres, Gluon warns at startup while the memory store is in use.

Do not let a cache in front of the app store pages that set or depend on cookies. Responses for
signed-in users and previews are sent as `private, no-store`.

## Several servers and serverless hosts

Nothing that one instance writes may stay only on its own disk:

| What | Use |
|---|---|
| Database | [Postgres](postgres.md) |
| Uploaded files | [`s3Storage`](media.md#s3-compatible-storage), or one disk that every server shares |
| Login rate limits | `rateLimit: { store: 'database' }` (see [Behind a reverse proxy](#behind-a-reverse-proxy)) |
| Migrations | `gluon migrate` as a deploy step, not `migrate: 'onStartup'` |
| Static pages | [a deploy hook](#rebuilding-with-a-deploy-hook), not `rebuild.inApp` |
| Scheduled publishing | on servers that always run, nothing to do; else [`schedule:run` from cron](#scheduled-publishing) |

Every instance needs the same `GLUON_SECRET`, `ORIGIN` and storage settings. Give each site its own
bucket, or its own `prefix`; never let a staging copy write to production's.

Serverless hosts also limit the size of a request, often below the largest file you allow; uploads
pass through the app. Gluon v1 is built and tested for a long-running Node server: no serverless
host has been tried.

## Content Security Policy with `publicURL`

With [`publicURL`](media.md#private-or-public) images come from another origin, on the site and in
the admin panel. If you set a Content Security Policy, add that origin to `img-src`, for example
with SvelteKit's `kit.csp`:

```js
csp: {
  mode: 'auto',
  directives: { 'img-src': ['self', 'data:', 'blob:', 'https://files.example.com'] }
}
```

(`data:` is for blurred placeholders, `blob:` for the admin panel's preview before saving.) Without
`publicURL` files come from your own address and need no change.

## SQLite or Postgres?

| | SQLite | Postgres |
|---|---|---|
| One server, a corporate or editorial site | a good fit | works |
| Several app servers | no | yes |
| Nothing else to run and back up | yes | no |

You can start with SQLite, but Gluon does not copy content between databases.
See [postgres.md](postgres.md).

**Simultaneous writes on SQLite.** SQLite allows one writer at a time. Within one process, Gluon
makes writes wait their turn, so two editors saving together both succeed; reads do not wait. Know
these limits:

- **One transaction holds up every other write until it ends.** Hooks up to and including
  `beforeChange` run inside it, so do slow work, such as calling another service, in `afterChange`,
  which runs after the commit. A write fails with `SQLITE_BUSY` if one other transaction stays open
  for more than 5 seconds while it waits; change that with
  `sqliteAdapter({ busyTimeout: 10_000 })` (in ms). A long queue of short writes does not count.
- **A write made inside such a hook must pass `req`**, so that it joins the open transaction. Without
  `req` it waits for the transaction it was called from, and fails after `busyTimeout`.
- **Processes do not share the queue.** Several processes on one file (a clustered server, or a
  script or `gluon` command that writes while the site runs) can still collide. SQLite then makes
  one wait for the other, and while it waits, for up to `busyTimeout`, that whole process stops
  answering; after that the write fails with `SQLITE_BUSY`. Run one server process per SQLite file,
  or use Postgres.

With several servers, also note that login rate limits are counted per server unless you set
`rateLimit: { store: 'database' }` (see [Behind a reverse proxy](#behind-a-reverse-proxy)), and
that uploads must be [in a bucket](media.md#s3-compatible-storage) or on a disk they all share.

## Backups

Back up the **database and the uploaded files together**: entries refer to files by name.
`gluon backup` does both in one encrypted file:

```bash
pnpm exec gluon backup:keygen   # once: store the result securely
# Supply GLUON_BACKUP_KEY in the environment for both commands below.
pnpm exec gluon backup --out /var/backups/site/
pnpm exec gluon backup:verify /var/backups/site/gluon-sqlite-20261221T020000Z.gluonbak
```

A backup holds:

- **The database.** SQLite is copied through SQLite itself (`VACUUM INTO`), so the copy is
  consistent while the site runs; the live `.db` file, which has a WAL beside it, is never copied.
  Postgres is dumped with `pg_dump` (Gluon's tables only, in its schema). `pg_dump` and
  `pg_restore` must be on `PATH`, or in the folder named by `GLUON_PG_BIN`, and be the server's
  major version or newer. The adapter needs `url` (not `pool` or `pglite`).
- **The uploaded files**: those of the local upload folders (`localDiskStorage`), and those in a
  bucket or in any other storage that can list its files. The files of a storage without `list` are
  not included; back them up where they live. The command says which collections it left out.
- **A manifest**: Gluon version, dialect, the migrations applied, and a SHA-256 of every file.

The file is encrypted with AES-256-GCM under `GLUON_BACKUP_KEY` (base64 of 32 random bytes), which
also detects any change to it. Without a key `gluon backup` refuses to run; `--no-encrypt` writes a
plain `.tar` instead, for a destination that encrypts by itself.

| Command | |
|---|---|
| `gluon backup [--out <file or dir/>] [--skip-remote-files]` | Default: `backups/gluon-<dialect>-<time>.gluonbak`. Never overwrites a file. `--skip-remote-files` leaves out the files in buckets and other remote storage. |
| `gluon backup:verify <file>` | A restore drill into a temporary folder: checks the key, the GCM tag and every checksum, then opens the database copy (SQLite: `PRAGMA integrity_check`, migrations, document counts, every uploaded file a document refers to). Postgres: checks the dump with `pg_restore --list`; add `--scratch-url <empty database>` to restore into it, check it and empty it again. Exits 1 on any problem. |
| `gluon restore <file>` | Into the configured database and storage. Refuses a target that is not empty unless `--force`, and a backup whose database has migrations this project lacks (made by a newer version of the site) unless `--allow-migration-mismatch`. Migrations newer than the backup are reported: run `gluon migrate` afterwards. |

**Restoring.** Stop the app first. On SQLite, `--force` keeps the replaced database and upload
folder beside the new ones as `*.pre-restore-<time>`; delete them once the site checks out. On
Postgres, `pg_restore` replaces Gluon's tables in one transaction; take a fresh backup before
restoring over data you may still want.

### Files in a bucket

A backup downloads every file of the collections that use the bucket, into the archive. It is
therefore as large as those files plus the database (images do not compress much), and takes as
long as downloading them; your provider may charge for the traffic. The database is copied first,
then the files. A file deleted in between is left out, and the command says so.

`--skip-remote-files` leaves the bucket's files out. The backup then restores the database only, so
use it only when the files are protected in another way.

**Bucket versioning** (where your provider has it) is a useful addition: it keeps deleted and
replaced files for a while, and costs no transfer. It does not replace the backup, which keeps the
database and the files together and away from the account that holds them.

### Restoring into a bucket

`gluon restore` puts each file into the storage that now serves its collection. That may be another
kind than it came from: a backup made from disk can be restored into a bucket, and the reverse.

- A restore **never deletes anything in a bucket**. Files the backup does not have stay there, and
  the command says how many.
- If there are already files for those collections, it refuses without `--force`.
- Missing files are written before the database is replaced; files with the same name but other
  content are replaced after it.
- There is no `.pre-restore` copy of a bucket, so a replaced file is gone unless the bucket has
  versioning.

A restore with the site's own settings writes to the site's own bucket. For a restore drill,
configure another bucket or `prefix` first.

### Moving an existing site from disk to a bucket

The database does not change: documents refer to files by name, whatever keeps them.

1. Back up: `gluon backup`, then `gluon backup:verify` on the result.
2. Create a private bucket and a key with [these permissions](media.md#what-the-key-needs). Add
   [`s3Storage`](media.md#s3-compatible-storage) to the config that the new release will use. The
   site keeps running on the old release.
3. With that config and its variables, check the bucket: `pnpm exec gluon uploads:check`.
4. Copy the files, while the site runs:

   ```bash
   pnpm exec gluon uploads:import /srv/site/uploads
   ```

   It copies `<folder>/<collection>/<file>` into the configured storage. Files already there with
   the same size are skipped, so it can be run again. A file with the same name and another size is
   reported as a conflict, and the command then exits with 1. It changes no document and deletes
   nothing.
5. Deploy the new release, and stop every process of the old one.
6. **Run `uploads:import` again**, to copy what was uploaded on the old release in the meantime.
   Until then those files are missing from the new one, so keep the gap short, or ask editors not
   to upload during the move. A file deleted during the move stays in the bucket, unused.
7. Check the site and the media library, then run `gluon backup` and `gluon backup:verify`: the
   verify step reports files that a document refers to and the backup does not have.
8. Keep the old folder until all of that is fine. To go back, copy the files uploaded since
   from the bucket into the folder with your provider's tools, and deploy the old config.

### A backup plan

- **Schedule.** At least daily, and before every deploy that runs migrations. For example, with cron:

  ```cron
  15 2 * * *  cd /srv/site && . /etc/site-backup.env && pnpm exec gluon backup --out /var/backups/site/ && pnpm exec gluon backup:verify "$(ls -t /var/backups/site/*.gluonbak | head -1)"
  ```

- **Off-site copies.** Copy each backup off the server (object storage in another account or
  region, ideally with versioning or object lock), so one compromised or lost machine does not take
  the backups with it. The file is already encrypted; any transfer tool will do.
- **Keys apart from backups.** Keep `GLUON_BACKUP_KEY` in a secrets manager or password manager,
  never next to the backups or in the repository. Without the key a backup cannot be read, so store
  it in two places. Use a different key from `GLUON_SECRET`. When you change the key, keep the old
  one for as long as you keep backups made with it: `backup:verify` names a backup's key id.
- **Restore drills.** Run `backup:verify` on every new backup (as above), and at least once a
  quarter restore a real backup into a staging copy of the site with `gluon restore`, then sign in
  and look at a few pages. Time it: that is how long an outage would last.
- **Retention.** For example 7 daily, 4 weekly and 12 monthly backups, deleted by your storage's
  lifecycle rules or a dated `find /var/backups/site -name '*.gluonbak' -mtime +7 -delete` for the
  local copies. Backups contain personal data (user accounts, password hashes): keep them no longer
  than your privacy policy allows.

## Email

Password resets need `config.email` (see [auth.md](auth.md#sending-email)). In production Gluon
warns loudly at startup when an auth collection exists but `email` is not set: resets would
silently never arrive. After each change of provider, key or sender address, and once on every
new server, run:

```bash
pnpm exec gluon email:test --to you@example.com
```

It exits with code 1 and the provider's (redacted) error if the message was not accepted, so it
can also run as a post-deploy check.

## Logs and the audit log

- Gluon's own server log is **redacted**: passwords, reset links, session tokens, API keys,
  `Authorization` and `Cookie` headers never appear in it. SvelteKit logs unexpected errors
  itself; add a `handleError` that redacts them too ([auth.md](auth.md#logs-and-redaction)).
- In production the [audit log](audit-log.md) is on: one JSON line per sign-in, permission change
  and content change on stdout, marked `"log": "gluon.audit"`. Send stdout to your log collector
  and keep those lines as long as your policy requires.
- To browse events in the admin panel, add the database sink
  (`audit: { sinks: ['console', 'database'] }`), then create and apply a migration for its table.
- The audit log records the visitor's address from `getClientAddress()`: set `ADDRESS_HEADER`
  behind a proxy (above), or every event shows the proxy's address.

## Running on Bun

Bun can run the same build: `bun build/index.js`. Gluon's unit tests pass on Bun, and the example
site's end-to-end tests pass with its built server running on Bun (1.4.5, SQLite). Node is still
the platform we recommend, as it is where the admin panel is tested most.

That run was before [`gluon start`](#updating-pages-inside-the-app) existed. `gluon start` has not
been tested on Bun.

## The first administrator

In development, `/admin` on an empty database offers to create the first account to whoever opens
it. In production that screen is **locked**, so a stranger who finds a new deployment first cannot
claim it. Create the account in one of these ways, before the address is public:

1. **On the server, with the CLI** (recommended). It asks for the password without showing it, and
   never takes it as an argument:

   ```bash
   pnpm exec gluon create-admin --email you@example.com --name "Your Name"
   # or, from a secret store, on stdin:
   printf '%s' "$ADMIN_PASSWORD" | pnpm exec gluon create-admin --email you@example.com --name "Your Name"
   ```

   Other required fields of the users collection go in `--data '{"team":"web"}'`. The account gets
   every option of the `roles` field. Once accounts exist it refuses, unless you pass
   `--additional` (for example to recover from a lost admin account).
2. **With a setup token.** Set `GLUON_SETUP_TOKEN` to a fresh random value (not the secret),
   restart, and open `/admin`: the form asks for the token. It is compared in constant time, works
   only while there are no accounts, and should be removed from the environment afterwards. Over
   the REST API send it as `X-Gluon-Setup-Token` or `setupToken` in the body.
3. **From a script** with the Local API (`overrideAccess: true`), as `apps/example/scripts/seed.js`
   does.

`GLUON_ALLOW_OPEN_FIRST_USER=true` brings back the open screen in production, for a server that
nobody else can reach yet.

## Checklist

- [ ] `NODE_ENV=production`, a fresh `GLUON_SECRET` generated for this server, `ORIGIN` with `https://`
- [ ] No development values: nothing copied from `.env.example` or a development `.env`; `push` off;
      `GLUON_ALLOW_INSECURE_HTTP` and `GLUON_ALLOW_OPEN_FIRST_USER` not set
- [ ] The server starts without a "production checks" error
- [ ] The site's own pages send security headers (Gluon sets them on the admin panel and the API only):
      see `apps/example/src/hooks.server.js`
- [ ] `ADDRESS_HEADER` if there is a proxy; `BODY_SIZE_LIMIT` if there are uploads
- [ ] Migrations committed and applied
- [ ] With scheduled publishing on a host that does not run all the time: `scheduler: false` and
      `gluon schedule:run` from cron
- [ ] With `rebuild.inApp`: the server started with `gluon start`, one process, public pages with
      `prerender = 'auto'`
- [ ] The first administrator created with `gluon create-admin` (or a setup token) before the site
      is public; `GLUON_SETUP_TOKEN` removed afterwards
- [ ] Database and uploads on persistent disks (or uploads in a bucket, and `gluon uploads:check`
      passes), backed up with `gluon backup` to another place, and a restore tried
- [ ] `GLUON_BACKUP_KEY` stored apart from the backups
- [ ] `config.email` set, or password resets cannot be sent ([auth.md](auth.md#sending-email)),
      and `pnpm exec gluon email:test --to …` succeeds on the server
- [ ] stdout (with the `gluon.audit` JSON lines) goes to a log collector; `handleError` redacts
      what SvelteKit logs
- [ ] Access rules checked while signed out: try `/api/<collection>` in a private window
