# In-app refresh of static pages: design

Date: 2026-12-22. Status: approved.

## Goal

When the feature is on and published content changes, the running app updates the site's static
pages itself: no deploy hook, no outside service, no `vite build`, no restart. Pages stay SSG: the
build still prerenders them and visitors still get ready-made HTML.

**Success means:**

- a published change is on every affected static page within a few seconds;
- a deleted or unpublished entry's page stops being served;
- a failure never takes a working page down, and is retried without anyone doing anything;
- a site that does not turn it on behaves exactly as today.

**Assumptions:** one server process, `@sveltejs/adapter-node` 6, and up to a few hundred static pages.

**Not in this version:** several server processes sharing refreshed pages, refreshing only the
affected pages, other adapters, an on/off switch in the admin panel. Code and design changes still
need a build and a deployment.

## What the prototype showed

On the example site (55 pages) a refresh took about half a second, and a change was live about
1.6 s after saving, including a 1 s delay. Drafts, globals, deletion, failure and a killed process
behaved correctly, and refreshed pages hydrated in a browser. The prototype is thrown away; it has
three faults that this design corrects:

- it would treat a `prerender = true` page as deleted;
- it compared undecoded addresses, so a page with a non-ASCII slug would never match;
- one broken page stopped every other page from updating.

## Using it

```js
// cms.config.js
rebuild: { inApp: true }
```

```bash
vite build
gluon start          # instead of `node build`
```

Public pages must use `export const prerender = 'auto'`. With `true`, SvelteKit leaves the route out
of the server, so nothing can render it again.

`inApp` is a third way to rebuild, beside `url` and `trigger`; giving more than one is a config
error. `collections`, `globals`, `access`, `onError`, `delay` and `maxDelay` work as they do now.
With `inApp`, `delay` defaults to 1 s and `maxDelay` to 10 s, because a refresh is cheap. The options
that describe an HTTP call (`method`, `headers`, `body`, `timeout`) are a config error with `inApp`.

`gluon start` takes `--build <dir>` (default `build`). It reads the same variables as `node build`
(`PORT`, `HOST`, `ORIGIN`, …). Unlike the other
`gluon` commands it does not load `.env` by itself (only with `--env-file`), so development settings do not
reach production, and it does not read `cms.config.js`: the config is already in the build.

| Situation | Behavior |
|---|---|
| `vite dev` | Off: pages are rendered on each visit anyway. |
| `vite build` | Off. |
| Production, started with `node build` | The site works, but does not refresh. Gluon warns at startup, and the dashboard says why. |
| `gluon start` without `inApp` | Same as `node build`. |

## How it works

SvelteKit's server answers a prerendered address from a file list fixed at startup, before any app
code runs. So Gluon has to stand in front of it.

```
request ──▶ gluon start ──▶ refreshed copy? ──yes──▶ send it
                               │ no
                               ▼
                         SvelteKit's handler (built files, then dynamic routes)

content change ──▶ cms.rebuild scheduler ──▶ refresh ──▶ page store
```

### Parts

All new code is in `packages/gluon-cms/src/refresh/`, apart from the CLI command.

| Part | Does | Depends on |
|---|---|---|
| `store.js` | Holds the refreshed copies in memory: look up an address, replace the set | nothing |
| `render.js` | Given a list of pages and a `respond` function, returns the new set and any errors | nothing from SvelteKit; `respond` is passed in |
| `serve.js` | Answers a request from the store, or passes it on | `store.js` |
| `bridge.js` | Connects the `gluon start` process to the CMS inside the built app | nothing |
| `start.js` | Loads the build, checks it, connects the parts | the build output |
| `cli/index.js` | `gluon start` | `start.js` |

`start.js` is the only part that knows adapter-node's build output.

**The bridge.** The build bundles its own copy of `gluon-cms`, so the two sides share no modules. They
meet at `globalThis[Symbol.for('gluon.refresh')]`, which holds a version number and the refresh
function. `gluon start` sets it before loading the build; `cms.rebuild` calls it. A different version
number counts as not connected, with a message to rebuild.

**Wrapping the server.** `start.js` imports `build/index.js`, which creates the HTTP server and exports
it as `server`, then puts Gluon's request listener in front of the existing one. Graceful shutdown,
sockets, timeouts and address headers stay adapter-node's own. It also reads `server`, `origin`, `base`
and `prerendered_assets` from `build/adapter-node.js`. These are not a documented interface, so
`start.js` checks their shape. If it does not match, the site starts normally without refreshing, and
an error names the supported adapter version.

### A refresh

1. List the pages: every built page, plus new pages found by following links (below).
2. Render each one, four at a time, through SvelteKit's `server.respond`, as a visitor with no
   cookies, using the site's own origin. Do the same for its `__data.json`, which client-side
   navigation uses.
3. Decide what each result means (next table).
4. Compress each copy (gzip and Brotli) and compute its ETag.
5. Swap the whole set at once.

| Result | Stored |
|---|---|
| 200 | the new copy, HTML and data together |
| Redirect | the redirect |
| 404 from a route the server has | "gone": the built file must no longer be served |
| 404 with no matching route | nothing; the built file stays. This is a `prerender = true` page, and Gluon warns once, naming it |
| 5xx, or an exception | the previous copy stays, and the refresh counts as failed |

**Telling the two 404s apart.** Gluon passes a marker in SvelteKit's `platform` argument, and
`cms.handle` writes `event.route.id` to it. No route id means the server has no such route. If the
marker is not written at all (the app does not use `cms.handle` for that request), the built file stays.

**New entries.** Rendered pages are searched for links to the same site. A linked address that is not
in the list is rendered if it belongs to a route that already has a built page, and stored like the
rest. So a new article becomes static, while `/search` never does, because the build never prerendered
it. Queries and fragments are dropped. A page that nothing links to is rendered on each visit, as now.
At most 10,000 pages are followed; beyond that Gluon warns and stops looking.

New pages are found from scratch each time, so one that is removed again is dropped from the store.

**One at a time.** The existing scheduler already groups changes and holds back those that arrive
during a refresh for the next one. That does not change.

### Answering requests

- Only `GET` and `HEAD` for stored addresses are handled. Everything else goes to SvelteKit untouched.
- Addresses are decoded the way adapter-node does it, so Arabic slugs match. Queries are ignored for
  stored pages, as for built files.
- Copies are sent with `ETag`, `Vary: Accept-Encoding` and the content type, and answer `304` when the
  visitor's copy is current.
- An address marked "gone" is rendered on each visit, so visitors get the site's own "not found" page,
  and the entry works at once if it is published again.

### Starting and restarting

Copies are kept in memory only, and **the app refreshes once at every start**. That covers a restart,
a crash with changes waiting, content changed between the build and the start, and changes made
outside Gluon's API. Nothing is written to disk, so read-only hosts work and copies from an older
build cannot be served by mistake.

Requests for built pages wait for this first refresh, for at most 10 seconds, so a deleted page does
not reappear after a restart. If it fails or takes longer, the built files are served until a refresh
succeeds. Other requests do not wait.

This replaces the prototype's file on disk, which could not recover changes lost in a crash.

### Failures

A failed refresh is retried after 10 s, 30 s, 1 min and then every 5 min until one succeeds. A new
change or the dashboard button tries at once. Each failure is logged with the page's address and
passed to `onError`. If the database is down, every page fails, so every page keeps its last good copy.

The logs, `cms.rebuild.last` and the dashboard describe the last attempt, as now.

## Dashboard

The *Website* section stays, with wording for a refresh rather than a requested build, in English and
Arabic:

- the button reads **Update site**, and reports when the update has finished, not only been requested;
- a failure says that visitors still see the previous version and that Gluon will try again;
- when the site was not started with `gluon start`, it says so, and the button is disabled.

The audit event is still `site.rebuild`.

## Security

- Pages are rendered with no cookies, so one visitor's details cannot end up in a stored page.
  `Set-Cookie` headers are never stored.
- Drafts are not included: an anonymous visitor cannot read them. Saving one does not start a refresh.
- **Content Security Policy.** Outside a build, SvelteKit's `mode: 'auto'` uses a nonce, and a stored
  nonce would be the same for every visitor, which defeats it. A response whose policy contains a
  nonce is therefore not stored: the refresh fails with a message to set `mode: 'hash'`. With hashes,
  the policy header is stored and sent with the copy.
- The refresh has no address of its own. It starts from a content change, a start or retry, or the
  existing button with its `access` check.

## Limits to document

- **Several servers:** only the one that handled the change refreshes. The others stay out of date
  until they restart or handle a change. Use one process, or `url` with a real build.
- **Memory:** every refreshed page is held in memory, with its compressed forms.
- **Every change renders every page.** Fine for hundreds of pages; use a longer `delay`, or a real
  build, for thousands.
- **CDNs:** a cache in front of the site keeps its copy until it expires or is purged.
  Gluon does not purge it.
- **Mixed `prerender` settings:** if a `prerender = true` page's address also matches a dynamic
  `'auto'` route (`/about` and `/[slug]`), its 404 looks like a deleted entry. Use `'auto'` for all
  public pages. Gluon logs every page it marks as gone.

## Changes to existing code

| File | Change |
|---|---|
| `src/rebuild/index.js` | `inApp`: checks, defaults, delivery through the bridge, retries |
| `src/local-api.js` | startup warnings; fill in the route marker in `cms.handle` |
| `src/admin/load.js`, `actions.js`, `ui/views/Dashboard.svelte`, `ui/i18n*.js`, `ui/messages-ar.js` | the dashboard wording and states |
| `src/types.d.ts` | the option and the status |
| `src/cli/index.js` | `gluon start` |
| `apps/example` | `rebuild: { inApp: true }`, `start` script, README; `DEPLOY_HOOK_URL` is no longer used |
| `docs/` | `deployment.md`, `config.md`, `cli.md`, and the generated HTML |
| `apps/example/prototype/` | deleted, with its switch in `cms.config.js` |

## Tests

**Unit** (`packages/gluon-cms/test`):

- config: `inApp` with `url` or `trigger`, with HTTP options, and its defaults;
- `render.js` with a fake `respond`: every row of the results table, links to new pages, routes that
  must not be stored, a nonce in the policy, the page limit;
- `serve.js`: decoding, `HEAD`, `304`, compression, queries, "gone", other methods;
- retries with fake timers, and a change arriving during a refresh;
- bridge: missing, and a different version.

**End to end** (the example site, built and started with `gluon start`):

- publish, unpublish, delete and a global change, each checked on the page and in its data file;
- a new article becomes a static page, in English and with an Arabic slug;
- a draft changes nothing;
- a page that fails keeps its previous copy while the others update, then recovers by a retry;
- after a restart, changes are still there and a deleted page is still gone;
- a browser loads a refreshed page and moves to another without console errors;
- `node build` still serves the site.

The end-to-end suite now rebuilds through a stand-in deploy hook (`e2e/rebuild.js`). It moves to the
in-app refresh; the `url` way keeps its unit tests.
