# In-app Refresh of Static Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With `rebuild: { inApp: true }` and `gluon start`, the running app re-renders its prerendered pages when published content changes, without a build or a restart.

**Architecture:** `gluon start` loads adapter-node's build and puts a request listener in front of it that serves refreshed copies from memory. The CMS bundled in the build and the `gluon start` process meet at a `globalThis` bridge. The existing `cms.rebuild` scheduler decides when to refresh; new code in `src/refresh/` renders, stores and serves.

**Tech Stack:** Node 22+, plain JavaScript with JSDoc types, SvelteKit 3, `@sveltejs/adapter-node` 6, Svelte 5, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-in-app-refresh-design.md`

## Global Constraints

- No new dependencies. Plain JS with JSDoc types; no TypeScript source. Only Node APIs that Bun also has.
- A site without `inApp` behaves exactly as today: existing tests pass unchanged.
- `inApp` defaults: `delay` 1000, `maxDelay` 10000. Retries after 10 s, 30 s, 60 s, then every 300 s.
- 4 pages rendered at a time; at most 10,000 followed links; first refresh holds requests for built pages at most 10 s; one page may take at most 30 s.
- Bridge: `globalThis[Symbol.for('gluon.refresh')]`, version `1`.
- Pages are rendered with no cookies. `Set-Cookie` is never stored. A response whose policy has a nonce is never stored.
- Nothing is written to disk.
- English UI copy has an Arabic counterpart. Use the copy in this plan verbatim.
- Comments and messages: plain, short sentences, as in the surrounding code.
- Tests: `node node_modules/vitest/vitest.mjs run <file>` from the repository root. Types: `npx -y pnpm@10 typecheck`. `pnpm` is not installed globally; `curl` is killed on this machine, so probe URLs with `node -e "fetch(...)"`.
- Port 4198 is in use by another process on this machine, and so is 4173. Do not stop processes you did not start. Do not touch `apps/example/.env` or databases in `apps/example/.data` other than `e2e.db*`.
- Never push.

## Review Focus

- A page whose `load` never settles: the refresh ends anyway, that page keeps its copy (Task 1).
- A link to an address with side effects (`/logout`): never rendered, because its route has no built page (Tasks 1 and 3).
- A prerendered endpoint such as `/sitemap.xml`: refreshed with its own content type, without a data file (Task 1).
- A malformed address (`/%E0%A4%A`) or a list of ETags: no crash, SvelteKit answers the first, `304` for the second (Task 2).
- A production script that is not the server (the seed) writes content: no refresh attempts, no repeated errors (Task 3).

## Decisions beyond the spec

- Any 4xx from a route the server has counts as "gone", not only 404: a page that now answers 403 must not keep its old public file.
- "A page that fails, then recovers by a retry" is tested in Task 4 against a small fake build in a child process, not in Playwright: the example site has no honest way to make one page fail.

---

### Task 1: Render pages into a store

**Files:**
- Create: `packages/gluon-cms/src/refresh/paths.js`, `packages/gluon-cms/src/refresh/store.js`, `packages/gluon-cms/src/refresh/render.js`
- Test: `packages/gluon-cms/test/refresh-render.test.js`

**Interfaces:**
- Produces:

```js
// paths.js: addresses are kept decoded, as adapter-node keys its files
decodePath(pathname: string): string   // split('%25').map(decodeURI).join('%25'); returned as is when malformed
encodePath(path: string): string       // the inverse: split('%').map(encodeURI).join('%')
dataPath(path: string): string         // '/' → '/__data.json'; '/a' and '/a/' → '/a/__data.json'; '/a.html' → '/a.html__data.json'

// store.js
/** @typedef {{ kind: 'page', headers: Record<string, string>, body: Buffer, gz: Buffer, br: Buffer, etag: string }} PageCopy
 *  @typedef {{ kind: 'redirect', status: number, location: string }} RedirectCopy
 *  @typedef {{ kind: 'gone' }} Gone
 *  @typedef {PageCopy | RedirectCopy | Gone} Copy */
createStore(): { get(path: string): Copy | undefined, entries(): Map<string, Copy>, replace(next: Map<string, Copy>): void }

// render.js
/** `routeId` stays undefined until cms.handle writes it; null means no route matches.
 *  With `only`, cms.handle refuses routes outside the set instead of rendering them.
 *  @typedef {{ routeId?: string | null, only?: Set<string> }} RouteMarker */
renderPages({
  built: string[],                 // every built address, data files included
  respond: (path: string, marker: RouteMarker) => Promise<Response>,   // path is decoded
  origin: string, base: string,    // base is '' or '/base'
  previous: Map<string, Copy>,
  concurrency = 4, maxFollowed = 10_000, timeout = 30_000
}): Promise<{ copies: Map<string, Copy>, errors: { path: string, error: Error }[], gone: string[], unrenderable: string[], truncated: boolean }>
```

**Rules for `renderPages`:**
- Pages are the `built` addresses that are not some other built address's data file. Request a page's data file only when `built` has it; for a followed page, request it when the page is HTML and keep it if it answers 200.
- 200 → page copy. 3xx → redirect copy (built pages only; a followed page that redirects is ignored); its data file is still stored if it answers 200. 4xx with a string `routeId` → `gone` for the page and its data file. 4xx with `routeId` null → nothing stored, listed in `unrenderable`. `routeId` undefined and not 200 or 3xx → nothing stored. 5xx, exception, timeout, data file not 200 → listed in `errors`, and `previous`'s copies of the page and its data file are carried over.
- A page and its data file are stored together or not at all.
- Kept headers: `content-type`, `content-security-policy`, `content-security-policy-report-only`, `link`. A policy containing `'nonce-` is an error whose message is: `its Content Security Policy uses a nonce, which a stored page cannot. Set mode: 'hash' in SvelteKit's csp option.`
- All built pages are done before links are followed. Links come from `<a … href>` in HTML bodies (`&amp;` unescaped), resolved against the page's address; same origin and under `base` only; query and fragment dropped; built addresses skipped. Followed requests carry `only` = the route ids seen on built pages. Links on followed pages are followed too. `truncated` is true when `maxFollowed` stopped it. A followed page that is 4xx is ignored; one that fails is an error.
- `etag` is `"` + base64url SHA-256 of the body + `"`. `br` uses quality 5. Compress asynchronously (`promisify(zlib.brotliCompress)`), not with the `Sync` functions, which would block visitors.

- [ ] **Step 1: Write the failing tests.** Use a fake `respond` built from a table `{ [path]: { status, body, headers, routeId, hang, throws } }` that sets `marker.routeId`, records the requested paths, and answers 404 without a body when `marker.only` lacks the route. Tests and what they assert:
  - `a 200 stores the page and its data file`: both copies `kind: 'page'`; `gunzipSync(copy.gz)` and `brotliDecompressSync(copy.br)` equal `copy.body`; `set-cookie` is not among `headers`.
  - `a redirect stores the redirect`: `{ kind: 'redirect', status: 308, location: '/' }`.
  - `404 and 403 from a known route mean gone`: page and data file are `{ kind: 'gone' }`, and `gone` lists the page.
  - `404 without a route keeps the built file and is reported`: no copy; `unrenderable` equals `['/fixed']`.
  - `an app that does not mark the route keeps the built file`: `routeId` never set, 404 → no copy, no error.
  - `a failing page keeps its previous copies while others update`: for each of status 500, a throw, and a failing data file: `errors[0].path` is the page; `copies.get('/bad')` is the very object from `previous`; `/good` is new.
  - `a page that never answers times out`: `timeout: 50`; it is in `errors`; other pages are stored.
  - `a nonce in the policy is refused, a hash is kept`: error message matches `/mode: 'hash'/`; with a hash policy the header is on the copy.
  - `a prerendered endpoint keeps its type and needs no data file`: built `['/sitemap.xml']`, type `application/xml`; `/sitemap.xml/__data.json` never requested.
  - `new pages are found through links`: `/list` links to `/a/new?x=1#y`, `/logout`, `https://other.test/a/z` and `/a/جديد` (percent-encoded); `/a/old` is built with route `/a/[slug]`. Copies hold `/a/new` and `/a/جديد` with data files; nothing for `/logout`, and it never got past `only`; the other site is never requested.
  - `a new page that is no longer linked is dropped`: in `previous`, not in `copies`.
  - `stops at maxFollowed`: `maxFollowed: 1` with two links → one followed copy, `truncated: true`.
  - `at most four at a time`: the largest number of open `respond` calls is 4 with 12 pages.
  - `paths`: `decodePath('/%D8%A7')` is `/ا`; `decodePath('/a%2Fb')` is `/a%2Fb`; `decodePath('/%E0%A4%A')` is unchanged; `encodePath(decodePath(p))` equals `p` for `/%D8%A7`, `/a%2Fb`, `/100%25`; the four `dataPath` examples.
- [ ] **Step 2: Run them.** `node node_modules/vitest/vitest.mjs run packages/gluon-cms/test/refresh-render.test.js`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement the three files** to the signatures and rules above.
- [ ] **Step 4: Run the tests again,** then the whole suite and the type check. Expected: PASS, no warnings.
- [ ] **Step 5: Commit** as `Refresh: render prerendered pages again into a store`.

---

### Task 2: Serve the copies

**Files:**
- Create: `packages/gluon-cms/src/refresh/serve.js`
- Test: `packages/gluon-cms/test/refresh-serve.test.js`

**Interfaces:**
- Consumes: `createStore`, `decodePath` (Task 1).
- Produces:

```js
createListener({
  store,                                   // from createStore()
  fallback: (req, res) => void,            // SvelteKit's own listener
  renderLive: (path: string, search: string, req) => Promise<Response>,  // decoded path
  holds: (path: string) => boolean,        // is this a built page or its data file?
  ready: Promise<void>                     // settles after the first refresh or 10 s; never rejects
}): (req, res) => Promise<void>
```

- [ ] **Step 1: Write the failing tests** against a real `http.createServer(listener)` on port 0, closed after each test:
  - `sends a stored page`: 200, body, `etag`, `vary: Accept-Encoding`, `content-type`, `content-length`, and the stored policy header.
  - `compresses`: `accept-encoding: br, gzip` → `content-encoding: br`; `gzip` → `gzip`; `br;q=0, gzip` → `gzip`; none → no header. Use `http.request`, since `fetch` hides the header. The compressed forms have their own ETag, `"<hash>.br"` and `"<hash>.gz"`, as adapter-node does.
  - `answers 304`: for the current ETag, for `W/` + it, for a list containing it, and for `*`; an old ETag gets 200.
  - `HEAD has headers and no body`.
  - `ignores the query and matches encoded addresses`: `/a?x=1`, and `/%D8%A7` for the stored `/ا`.
  - `redirects`: stored status and `location`, with the request's query appended when `location` has none.
  - `gone is rendered on each visit`: `renderLive` called with path and search; its status, type and body are sent; `set-cookie` is not. When it throws: 500, and the server goes on answering.
  - `everything else goes to the fallback`: `POST /a` for a stored page, an address not stored, `/%E0%A4%A`.
  - `requests for built pages wait for ready; others do not`: with `ready` pending, `/other` is answered at once and `/a` only after it settles, from the copy stored meanwhile.
- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement `serve.js`.** Skip waiting once `ready` has settled. An error after headers are sent destroys the response.
- [ ] **Step 4: Run the tests,** the suite and the type check. Expected: PASS.
- [ ] **Step 5: Commit** as `Refresh: serve refreshed pages ahead of the built files`.

---

### Task 3: Connect the scheduler

**Files:**
- Create: `packages/gluon-cms/src/refresh/bridge.js`
- Modify: `packages/gluon-cms/src/rebuild/index.js`, `packages/gluon-cms/src/local-api.js` (`close`, and where `cms.rebuild` is created), `packages/gluon-cms/src/http/handle.js`, `packages/gluon-cms/src/types.d.ts`
- Test: `packages/gluon-cms/test/refresh-rebuild.test.js`

**Interfaces:**
- Consumes: `RouteMarker` (Task 1).
- Produces:

```js
// bridge.js
BRIDGE_VERSION = 1
/** @typedef {{ version: number, refresh: () => Promise<void>, problem: string | null, run: (() => Promise<boolean>) | null }} Bridge */
installBridge({ refresh }): Bridge      // sets it on globalThis; problem and run start as null
removeBridge(): void
bridgeState(): { bridge: Bridge | null, problem: string | null }   // bridge is null when missing, another version, or it has a problem
```

- `platform.gluonRefresh` is the `RouteMarker` in `cms.handle`'s `event.platform`.
- `cms.rebuild.inApp: boolean`, `cms.rebuild.connected: boolean` (a getter; true for `url`/`trigger`).
- The CMS sets `bridge.run` at creation: it runs a refresh with reason `'start'` through the scheduler and resolves to whether it succeeded.
- `RebuildBatch.reason` and `last.reason` become `'content' | 'manual' | 'start' | 'retry'`.

**Problem texts:** missing: `the site was not started with "gluon start"`. Another version: `the site was built with a different version of gluon-cms: build it again`.

**Behavior:**
- Config: `inApp` must be a boolean; `false` or unset is off. With `url` or `trigger`: `give only one of url, trigger and inApp.` (keep today's message for `url` with `trigger`). `method`, `headers`, `body` and `timeout` with `inApp: true` are each a problem at `rebuild.<key>`: `has no effect with inApp.` The sanitized config gains `inApp: boolean`.
- `createCMS` sets `config.rebuild` to null for an `inApp` config when `options.building` or `options.cli`, or when the bridge is missing and `env.NODE_ENV !== 'production'`. In production without a usable bridge it stays on, and one warning says: `Gluon: config.rebuild.inApp is on, but <problem>, so content changes made here do not update the static pages.`
- While not connected, `schedule()` does nothing and `now()` resolves to false after recording the audit event, without calling `onError` or logging per call.
- Delivery calls `bridge.refresh()`. Success logs `Gluon: static pages updated (<n> change(s)|manually|at start|retry).`; failure logs `Gluon: updating the static pages failed:` and goes to `onError`.
- After a failed in-app refresh, a retry with reason `'retry'` is due after 10 s, 30 s, 60 s, then every 300 s. Any refresh that starts cancels the waiting retry; success resets the sequence. Timers are unref'ed.
- `close()` for `inApp` waits for a running refresh and cancels timers; it does not start one. `flush()` keeps its meaning.
- `cms.handle`: with a marker, write `event.route?.id ?? null` to `routeId` before anything else; when `only` is set and lacks the route, return `new Response(null, { status: 404 })` without authenticating or resolving.

- [ ] **Step 1: Write the failing tests** (remove the bridge after each; fake timers for the retries):
  - `config`: each error above; defaults 1000 and 10000; `inApp: false` alone is off.
  - `a change refreshes once, after the delay`: two writes → one `refresh` call; a draft save → none; `last` is `{ reason: 'content', count: 2, ok: true }` plus `at`.
  - `a change during a refresh starts another afterwards`: never two at once.
  - `retries after 10 s, 30 s, 60 s, then every 5 min, until one succeeds`: assert call counts just before and at each time; after a success no more; a later failure starts at 10 s again.
  - `a change or the button does not wait for the retry`, and the old retry timer does not fire as well.
  - `bridge.run refreshes with reason start`.
  - `not connected in production`: missing and version 2 → exactly one warning with the right problem; writes log no error and leave `pending` 0; `now()` is false; `connected` is false.
  - `off in development, builds and the CLI`: `cms.rebuild.enabled` is false.
  - `close() starts no refresh`.
  - `cms.handle marks the route`: `routeId` is the event's id, then null for `route: { id: null }`; with `only` lacking it, 404 and `resolve` not called; without a platform nothing changes.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Existing tests in `rebuild.test.js` and `admin.test.js` must pass unedited.
- [ ] **Step 4: Run the tests,** the suite and the type check. Expected: PASS.
- [ ] **Step 5: Commit** as `Rebuild: update static pages inside the app with inApp`.

---

### Task 4: `gluon start`

**Files:**
- Create: `packages/gluon-cms/src/refresh/start.js`
- Modify: `packages/gluon-cms/src/cli/index.js`
- Test: `packages/gluon-cms/test/refresh-start.test.js`, `packages/gluon-cms/test/fixtures/fake-build/{index.js,adapter-node.js}`

**Interfaces:**
- Consumes: `installBridge` (Task 3), `renderPages`, `createStore`, `encodePath` (Task 1), `createListener` (Task 2).
- Produces: `startSite({ buildDir: string, env?: object }): Promise<void>`; CLI command `start` with `--build <dir>`.

**Behavior of `startSite`:**
1. Install the bridge.
2. Import `<buildDir>/adapter-node.js`, then `<buildDir>/index.js` (it listens on import and exports the HTTP server as `server`). A missing build is a plain message, `No build found in <dir>. Run "vite build" first.`, and exit code 1.
3. When `bridge.run` is null, `inApp` is off: leave the server as it is.
4. Check the shape: `server.respond` is a function, `prerendered_assets.entries` is an array of `[string, …]`, `base` is a string, the HTTP server has `listeners`. If not, set `bridge.problem` to `this build's adapter is not supported (use @sveltejs/adapter-node 6)`, log it as an error and leave the server as it is. Likewise when neither the build's `origin` nor `ORIGIN` is set: `ORIGIN is not set`.
5. Replace the server's `request` listeners with one `createListener` whose `fallback` calls the originals. Do this in the same tick as the import resolves.
6. Run `bridge.run()`; `ready` settles when it does, or after 10 s.

The refresh function calls `renderPages` with `store.entries()` as `previous`, replaces the store, and logs once per page it newly marks as gone (`Gluon: <path> no longer exists, so its built file is not served.`) and once per process per unrenderable page (`Gluon: <path> cannot be updated. Use "export const prerender = 'auto'" instead of true.`), and when `truncated`. With `errors` it then throws `<n> page(s) could not be updated: ` followed by the first five as `<path> (<message>)`.

`respond` builds `new Request(origin + encodePath(path))` with no headers and passes `{ platform: { gluonRefresh: marker }, getClientAddress: () => '127.0.0.1' }`. `renderLive` adds the search, passes no marker, and uses the visitor's socket address.

**CLI:** `start` is handled before the `.env` file and the config are read; `--env-file` is loaded only when given explicitly. Add it to the help text. The file's last lines call `process.exit` when `run()` resolves, so `startSite` resolves only once the HTTP server has closed (its `close` event), and `start` then returns 0. adapter-node handles SIGTERM and SIGINT itself.

- [ ] **Step 1: Write the fake build.** `adapter-node.js` exports `server.respond`, `origin`, `base`, `prerendered_assets`; `index.js` creates the HTTP server (built files answer `built <path>`), sets `bridge.run` as the bundled CMS would, listens on `PORT`, exports `server`. Content and failures are read from the JSON file named by `FAKE_STATE`, so a test can change them while it runs. An environment variable selects an unsupported shape.
- [ ] **Step 2: Write the failing tests.** Each spawns `node packages/gluon-cms/src/cli/index.js start --build <fake build>` on a free port and stops it afterwards:
  - `refreshes at start, then serves the copies`.
  - `a page that fails keeps its copy while others update, then recovers`: one page fails, trigger a refresh, the other page is new and this one is the previous; clear the failure, refresh, it is new.
  - `a deleted page is gone, also after a restart`.
  - `without inApp the build answers as it is` (fake build leaves `run` null).
  - `an unsupported adapter still serves the site` and logs the error naming version 6.
  - `no build`: exit code 1 and the message.
  - `does not load .env`: with a `.env` in the working directory setting `FAKE_ENV`, the site does not see it; with `--env-file .env` it does.
- [ ] **Step 3: Run them.** Expected: FAIL, unknown command.
- [ ] **Step 4: Implement `start.js` and the command.**
- [ ] **Step 5: Run the tests,** the suite and the type check. Expected: PASS; no process left behind.
- [ ] **Step 6: Commit** as `CLI: gluon start serves the site and updates its static pages`.

---

### Task 5: Dashboard

**Files:**
- Modify: `packages/gluon-cms/src/admin/load.js` (`rebuildStatus`), `packages/gluon-cms/src/admin/actions.js` (`rebuild`), `packages/gluon-cms/src/ui/views/Dashboard.svelte`, `packages/gluon-cms/src/ui/i18n.js`, `packages/gluon-cms/src/ui/i18n-ar.js`, `packages/gluon-cms/src/ui/messages-ar.js`
- Test: `packages/gluon-cms/test/admin.test.js`

**Interfaces:**
- Consumes: `cms.rebuild.inApp`, `cms.rebuild.connected`, `installBridge` (Task 3).
- Produces: the dashboard's `rebuild` data gains `inApp: true, connected: boolean` in this mode only; for `url`/`trigger` it stays exactly `{ pending, busy, last }`.

| Key | English | Arabic |
|---|---|---|
| `updateSite` | Update site | تحديث الموقع |
| `updateIntro` | The website's pages update by themselves shortly after published content changes. Update them now to see changes at once or to retry an update that failed. | تُحدَّث صفحات الموقع تلقائيًا بعد تغيّر المحتوى المنشور بوقت قصير. حدّثها الآن لتظهر التغييرات فورًا أو لإعادة محاولة تحديث فشل. |
| `updatingSite` | Updating… | جارٍ التحديث… |
| `updateDone` | The site is up to date. | تم تحديث الموقع. |
| `updatePending` | Changes waiting for the next update: {n} | التغييرات التي تنتظر التحديث التالي: {n} |
| `updateLast` | Last updated {time}. | آخر تحديث: {time}. |
| `updateLastFailed` | The last update failed ({time}). Visitors still see the previous version. It will be tried again automatically. | فشل آخر تحديث ({time}). ما زال الزوار يرون النسخة السابقة، وستُعاد المحاولة تلقائيًا. |
| `updateUnavailable` | This server cannot update the site's pages. Start the site with "gluon start" and check the server log. | لا يستطيع هذا الخادم تحديث صفحات الموقع. شغّل الموقع بالأمر gluon start وراجع سجل الخادم. |

Failure message from the action in this mode (English in `actions.js`, Arabic in `messages-ar.js`): `The site could not be updated. Visitors still see the previous version, and it will be tried again automatically.` / `تعذر تحديث الموقع. ما زال الزوار يرون النسخة السابقة، وستُعاد المحاولة تلقائيًا.` When not connected the action fails with status 409 and the English text of `updateUnavailable`; add its Arabic to `messages-ar.js`.

- [ ] **Step 1: Write the failing tests** beside "admin: rebuild site button": the data in this mode, connected and not; success returns `{ action: 'rebuild', requested: true }` and is audited; a failing refresh gives 502 with the message above; not connected gives 409; every new key exists in both languages (follow an existing parity test if there is one).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** In `Dashboard.svelte` choose the set of keys once from `rebuild.inApp` instead of repeating the markup. Not connected: show `updateUnavailable` in place of the intro and disable the button.
- [ ] **Step 4: Run the tests,** the suite and the type check (it includes `svelte-check`). Expected: PASS.
- [ ] **Step 5: Commit** as `Admin: update the site's static pages from the dashboard`.

---

### Task 6: Example site and end-to-end tests

**Files:**
- Modify: `apps/example/cms.config.js` (the `rebuild` option and its comment), `apps/example/package.json` (`"start": "gluon start"`), `apps/example/.env.example`, `apps/example/README.md`, `apps/example/e2e/serve.js`, `apps/example/e2e/z-editor.spec.js`
- Create: `apps/example/e2e/server.js`, `apps/example/e2e/zy-refresh.spec.js`
- Delete: `apps/example/e2e/rebuild.js`

**Interfaces:**
- Consumes: `gluon start`, `rebuild.inApp`.
- Produces: `restart(info)` from `e2e/server.js`: kills the site with `SIGKILL` and starts the same build again through the control server on port + 100, without building.

- [ ] **Step 1: Config.** `rebuild: { inApp: true, collections: ['pages', 'insights', 'products', 'authors', 'media'] }`. Remove `DEPLOY_HOOK_URL` from the example. README: the "Rebuild site button" row becomes "Update site button | Built pages are updated | Dashboard, in production"; "Building and testing" says to start with `pnpm start` and that changes to built pages, menus and lists appear within seconds.
- [ ] **Step 2: `serve.js`** starts `gluon start` (`node_modules/gluon-cms/src/cli/index.js start`, with `E2E_RUNTIME` still choosing the runtime). The control server only restarts. Replace the three `rebuild(info)` uses in `z-editor.spec.js` with waiting for the page itself, using `await expect(async () => { … }).toPass({ timeout: 15_000 })`; keep every assertion.
- [ ] **Step 3: Write `zy-refresh.spec.js`** (runs after `z-editor`, before `zz-limits`), signing in through `POST /api/users/login` with an `Origin` header:
  - `publishing updates the page, its data file and the list; a draft changes nothing`.
  - `unpublishing and deleting stop the page`: 404 at its address, in the data file (not a 200 with the article), and gone from the list. Use an article the test creates and publishes, linked from the list, so other tests keep their content.
  - `a new article becomes static, also with an Arabic slug`: once it is in the list, its response has an `etag` header (only stored and built pages have one). If the slug field refuses Arabic letters, assert that and test the encoded address with the unit tests of Task 1 only; say so in the report.
  - `a changed global is on every page`: read the footer or site settings first and put them back at the end.
  - `after a crash and restart, changes are there and a deleted page is gone`: uses `restart`; the first request after the restart is already right.
  - `a refreshed page works in the browser`: no console errors; following a link keeps `window.__same`.
  - `the dashboard updates the site`: press "Update site", see "The site is up to date."
  - `node build still serves the site`: start `node build/index.js` on port + 200 with the same environment, `GET /products` is 200, stop it.
- [ ] **Step 4: Run** `cd apps/example && E2E_PORT=4199 npx -y pnpm@10 test:e2e`. Expected: all pass, including the accessibility and limits suites. Then the unit suite and the type check.
- [ ] **Step 5: Commit** as `Example site: update static pages inside the app`.

---

### Task 7: Documentation

**Files:**
- Modify: `docs/deployment.md` (section "Static sites: rebuild when content changes", and the checklist if it names the start command), `docs/config.md` (`rebuild` row), `docs/cli.md`, `docs/admin.md` (the Website section), `docs/audit-log.md` (`site.rebuild` row), and the generated `docs/html`

- [ ] **Step 1: `deployment.md`.** Start the section with the choice: `inApp` for one server, a deploy hook otherwise. Add "Updating pages inside the app" with the config and commands from the spec, `prerender = 'auto'` and the table comparing it with `true`, what happens on deletion, failure (with the retry times) and restart, new pages found through links, and every item under the spec's "Limits to document" plus the `mode: 'hash'` rule. Add `inApp` to the options table, with its two defaults. Keep the deploy hook documentation.
- [ ] **Step 2: The other files,** each in its existing style. `cli.md`: `gluon start`, `--build`, and that it does not read `.env` by itself.
- [ ] **Step 3: Regenerate** with `python3 docs/build_html.py`. Expected: only pages whose source changed differ. If it needs a package that is not installed, report it instead of installing it.
- [ ] **Step 4: Check** every option, default, command and message in the docs against the code.
- [ ] **Step 5: Commit** as `Docs: updating static pages inside the app`.
