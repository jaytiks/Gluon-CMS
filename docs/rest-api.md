# REST API reference

The REST API is generated for every collection and global. It calls the same operations as the
Local API, so validation, access control and hooks are identical.

## Mounting

```js
// src/hooks.server.js
import { cms } from '#lib/server/cms.js';
export const handle = cms.handle;   // or sequence(cms.handle, yourHandle)
```

```js
// src/routes/api/[...path]/+server.js
export { GET, POST, PATCH, DELETE, OPTIONS } from 'gluon-cms/sveltekit/rest';
```

The base path is `routes.api` (default `/api`). Your own routes under `/api` still work, because
SvelteKit prefers the more specific route, but a collection cannot share a slug with one of them.

## Who is calling

- **Browser:** the session cookie set by `POST /api/<auth>/login`.
- **Other programs:** an API key: `Authorization: users API-Key gk_…`.
- **Neither:** an anonymous visitor; only what access control allows for `user: null`.

## Endpoints

| Method & path | Does |
|---|---|
| `GET /api/:collection` | find (paginated) |
| `GET /api/:collection/count` | count |
| `GET /api/:collection/:id` | find by id |
| `POST /api/:collection` | create → `201 { doc, message }` |
| `PATCH /api/:collection/:id` | update → `{ doc, message }` |
| `DELETE /api/:collection/:id` | delete, or move to the trash → `{ doc, message }` |
| `DELETE /api/:collection-folders/:id?folders=…&files=…` | delete a [media folder](media.md#from-code) with everything in it |
| `POST /api/:collection/:id/restore` | take a document out of the [trash](#trash) → `{ doc, message }` |
| `GET /api/search?q=…` | [search](#search) the collections that have `search` |
| `GET /api/globals/:slug` | read a global |
| `POST /api/globals/:slug` | update a global → `{ result, message }` |
| `POST /api/:collection/:id/publish`, `…/unpublish` | publish or unpublish (`?locale=ar`, `?locale=all`) |
| `GET /api/:collection/:id/schedule` | what is [scheduled](#scheduled-publishing) → `{ docs }` |
| `POST /api/:collection/:id/schedule` | set or cancel dates → `{ entries, problems, message }` |
| `GET /api/:collection/:id/versions` | versions of a document |
| `GET /api/:collection/versions/:versionId` | one version |
| `POST /api/:collection/versions/:versionId/restore` | restore a version |
| `POST /api/globals/:slug/publish`, `/unpublish`, `GET /versions`, `GET`/`POST /schedule`, … | the same for globals |
| `POST /api/:auth/login` | `{ email, password }` → `{ user, expiresAt }` + session cookie, or a two-factor challenge |
| `POST /api/:auth/mfa/verify` | `{ token, code }` → completes a pending sign-in and sets the session cookie |
| `POST /api/:auth/logout` | ends the session, clears the cookie |
| `GET /api/:auth/me` | `{ user, expiresAt }`, or `{ user: null }` |
| `POST /api/:auth/forgot-password` | `{ email }` → always the same message |
| `POST /api/:auth/reset-password` | `{ token, password }` → `{ user, expiresAt }` + session cookie, or a two-factor challenge |
| `GET /api/:auth/first-register` | `{ needed: true/false, mode: 'open' \| 'token' \| 'locked' }` (admin user collection only; see [auth.md](auth.md#the-first-user)) |
| `POST /api/:auth/first-register` | create the first user → `201 { user, expiresAt }` + cookie. With `mode: 'token'`, send the setup token as `X-Gluon-Setup-Token` or `setupToken` in the body; with `mode: 'locked'` it is refused (403) |
| `GET /api/:auth/api-keys` | the signed-in user's keys (without the keys themselves) |
| `POST /api/:auth/api-keys` | `{ name }` → `201 { id, name, prefix, createdAt, key }`; the key is shown once |
| `DELETE /api/:auth/api-keys/:id` | revoke a key |

If `mfaRequired` is true, HTTP 200 means the first step succeeded, **not** that a session exists.
Pass the returned `mfaToken` as `token` to the verification endpoint. See
[two-factor authentication](auth.md#two-factor-authentication) for enrollment and recovery.

`:auth` is the slug of an auth collection, such as `users`. API keys can be managed only from a
signed-in browser session. Uploads are described in [media.md](media.md), drafts and versions in
[drafts.md](drafts.md#rest-api): add `?draft=true` to read drafts or to save without publishing.

## Query parameters

Bracket notation, or JSON in the parameter:

```
GET /api/insights?where[status][equals]=published&where[or][0][featured][equals]=true&sort=-publishedAt&limit=6&depth=1&locale=ar
GET /api/insights?where={"slug":{"equals":"water"}}
```

| Parameter | |
|---|---|
| `where` | See [Local API: where](local-api.md#where). Values are converted to each field's type. |
| `sort` | `sort=-publishedAt` or `sort=-publishedAt,title` |
| `limit` | Default 10, at most 100. `0` means 100. |
| `page` | Default 1. |
| `depth` | Relationship depth, capped at `maxDepth`. |
| `select` | `select[title]=true&select[seo][title]=true` |
| `trash` | `true`: the [trash](#trash) instead of the live documents. |
| `locale`, `fallback-locale` | As in the Local API (`fallback-locale=none` turns fallback off). |

Keys such as `__proto__` and `constructor`, nesting deeper than 8 levels and more than 500
parameters are refused.

## Search

Only when a collection has [`search`](search.md); otherwise this address is a `404`.

```
GET /api/search?q=mineral+water&collections=pages,posts&locale=ar&limit=10&page=1
```

| Parameter | |
|---|---|
| `q` | The words. Without any, the answer is an empty page. |
| `collections` | Comma-separated. Left out: every searchable collection the caller may read. |
| `locale`, `fallback-locale` | As elsewhere. `locale=all` is a `400`. |
| `limit`, `page` | `limit`: 1 to 100 (default 10; unlike lists, `0` is a `400`). `page`: default 1. |
| `depth` | Relationship depth of each `doc` (default 0). |
| `draft` | `true`: drafts where the caller may read them. |

The answer is `{ docs, totalDocs, limit, page, totalPages, hasPrevPage, hasNextPage, prevPage,
nextPage }`, each of `docs` being `{ collection, id, title, titleParts, excerpt, score, doc }` (see
[search.md](search.md#search-from-code)). `doc` is the whole document as the caller may read it.

An unknown or unsearchable collection is a `400`, one the caller may not read a `403`. Gluon does not
rate-limit searches: [do it in the proxy](deployment.md#search). To narrow an ordinary list instead,
use `where[_search][like]=words` on `GET /api/:collection` or `…/count`.

## Trash

For collections with [`trash`](config.md#trash).

| Request | Does |
|---|---|
| `DELETE /api/pages/:id` | move to the trash (`message: "Moved to trash."`) |
| `GET /api/pages?trash=true` | list the trash (also `/api/pages/count?trash=true` and `/api/pages/:id?trash=true`) |
| `POST /api/pages/:id/restore` | restore (`message: "Restored."`) |
| `DELETE /api/pages/:id?trash=true` | delete permanently (`message: "Deleted."`); only a document that is in the trash, else `404` |

All need `delete` access; reading the trash also needs `read` and, with drafts, `readVersions`.
`?trash=true` on a collection without `trash` is a `400`. `POST /api/:collection/versions/:versionId/restore`
is something else: it restores an old version.

## Scheduled publishing

For collections and globals with [`versions.drafts.schedule`](drafts.md#scheduled-publishing).

```
POST /api/pages/:id/schedule?locale=ar
{ "publishAt": "2027-03-01T09:00:00+03:00", "unpublishAt": null }
```

A date (ISO 8601 with `Z` or an offset) sets it, `null` cancels it, a key left out keeps it; give at
least one. `?locale=all` is every language. The answer is
`{ entries, problems, message: "Scheduled." }`; `problems` lists what would stop the draft being
published now, and the dates are saved even so.

`GET /api/pages/:id/schedule` answers `{ docs: [...] }`, every language by date, each
`{ locale, action, at, author, failedAt, errors }`. Globals use `/api/globals/:slug/schedule`.

`POST` needs `update` and `GET` needs `readVersions`. A wrong date is `400` with the path
`publishAt` or `unpublishAt`, as is a collection or global without scheduling. From a browser, the
[cross-site rules](#security) apply as to any write.

## Refusing to overwrite a newer change

Add `expectedUpdatedAt` to an update, with the `updatedAt` of the document as you read it:

```
PATCH /api/insights/:id?expectedUpdatedAt=2026-12-23T09%3A15%3A00.000Z
POST /api/globals/navigation?expectedUpdatedAt=2026-12-23T09%3A15%3A00.000Z
```

Encode the value for a URL (`encodeURIComponent` in JavaScript). This matters for a date with a
`+` offset, because a bare `+` is read as a space. For a global that had never been saved, send
`expectedUpdatedAt=null`. Without the parameter there is no check.

If the document changed, nothing is written and the answer is `409`:

```json
{ "errors": [{ "message": "This was changed by someone else after you opened it. Nothing was saved.", "code": "conflict", "updatedAt": "2026-12-23T09:20:41.512Z" }] }
```

`updatedAt` is the current value. It is `null` if the global does not exist. Read the document
again before you retry. With drafts, read with `?draft=true`. The rules are the same as in the
[Local API](local-api.md#refusing-to-overwrite-a-newer-change).

## Request bodies

JSON (`Content-Type: application/json`), at most 1 MiB, an object at the top level. Other content
types get `415`, except uploads: `POST` and `PATCH` on an upload collection also accept
`multipart/form-data` with the file in a `file` part and the fields as JSON in `_payload`, up to
the collection's `maxFileSize` (`413` beyond). Files are served from
`GET /api/<collection>/file/<filename>`, with the document's read access. See
[media.md](media.md).

## Errors

```json
{ "errors": [{ "message": "This field is required.", "path": "title" }] }
```

| Status | When |
|---|---|
| 400 | Validation failed (one entry per field, with `path`), bad query, bad JSON, invalid reset link |
| 401 | Login failed, invalid API key, API-key management without a session |
| 403 | Access refused, or a cross-site write (below) |
| 404 | No such collection, global or document, or not readable |
| 405 | Method not allowed (`Allow` header lists the allowed ones) |
| 409 | `expectedUpdatedAt` did not match (`code: "conflict"`), or a [media folder](media.md#from-code) is not empty (`code: "folder_not_empty"`) |
| 413 / 415 | Body too large / not JSON |
| 429 | Too many login or reset attempts from this address (`Retry-After` header) |
| 500 | A bug or outage: a generic message; details go to the server log |

## Security

- **Cross-site requests (CSRF).** The session cookie is `SameSite=Lax`, so browsers do not send it
  with cross-site writes. On top of that, any write that relies on the cookie must come from the
  same origin: a mismatching `Origin` header, or `Sec-Fetch-Site: cross-site`, gets `403`. Writes
  authenticated with an API key carry no ambient credentials and are not checked.
- **CORS** is off by default. `cors: ['https://app.example.com']` in the config allows those
  origins to call the API with API keys. Cookies are never shared across origins.
- Every response has `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.
  Responses for signed-in users are `Cache-Control: private, no-store`, so a shared cache never
  serves one user's data to another.
- `limit` and `depth` are capped, so one request cannot load the whole database.
- Changing your own password or email address needs `currentPassword` next to the fields:
  `PATCH /api/users/:id` with `{ "password": "…", "currentPassword": "…" }`.
- An API key cannot change the password or email address of its own user (`403`).

### Limits of a request

| | At most |
|---|---|
| JSON body | 1 MB, nested 500 levels deep |
| `where` | 200 conditions, 1000 values in all, `and`/`or` nested 10 levels deep |
| `sort` | 10 fields |

Beyond these the answer is `400` (`413` for a body that is too large). NUL characters are refused. An
upload by somebody whose access rule says no is refused without reading the file, unless the rule looks at
`data`.
