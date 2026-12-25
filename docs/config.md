# Config reference

`cms.config.js` exports either a config object or a function `({ env }) => config`. Wrap it in
`defineConfig` for editor hints; it returns its argument unchanged.

Options marked *(later)* are reserved names: using them today is reported as an error so nothing
is silently ignored.

## Top level

| Option | Type | Default | Description |
|---|---|---|---|
| `db` | adapter | **required** | Database adapter: `sqliteAdapter({...})` or [`postgresAdapter({...})`](postgres.md). |
| `secret` | string | — | Signs sessions and tokens. **Required in production**: a fresh random value of at least 32 characters; placeholders, published example values and repetitive values are refused (see [Production checks](#production-checks)). Read it from an env variable without the `PUBLIC_` prefix. |
| `collections` | array | `[]` | Collection configs (below). |
| `globals` | array | `[]` | Global configs (below). |
| `localization` | object | none | Locales (below). Without it, `localized` on fields is ignored. |
| `maxDepth` | integer | `3` | Highest `depth` any query may ask for. |
| `defaultDepth` | integer | `1` | `depth` when a query does not say. |
| `routes` | object | `{ admin: '/admin', api: '/api' }` | Where the admin panel and REST API are mounted. |
| `serverURL` | string | — | Public URL of the site, used in password reset links. Without it, the URL of the request is used. In production it (or the `ORIGIN` environment variable) must be set and start with `https://`. |
| `admin.user` | string | first auth collection | The auth collection whose users may sign in to the admin panel. |
| `admin.language` | `'en'` \| `'ar'` | `'en'` | The admin panel's interface language until an editor picks one. See [localization.md](localization.md#the-admin-panel-in-arabic). |
| `email` | object | none | `{ send, from }`: how Gluon sends email. See [auth.md](auth.md#sending-email). |
| `cors` | string[] | `[]` | Origins allowed to call the REST API with API keys, e.g. `['https://app.example.com']`. In production, `http://` and `localhost` origins are refused. |
| `rateLimit` | object | see [auth.md](auth.md#rate-limits) | Limits on login and password reset, per IP address, network and account: `{ login, forgotPassword, resetPassword, store, perNetwork, perAccount, unknownAddress }`. `store` is `'memory'` (default), `'database'` (shared by every server; adds the `_gluon_rate_limits` table) or your own `{ hit(key, windowSeconds) }`. |
| `trustedProxies` | string[] \| number | none | Proxies whose `X-Forwarded-For` Gluon believes when working out the visitor's address: addresses and CIDR ranges (`['10.0.0.0/8', '::1']`, or the names `loopback`, `private`, `linklocal`), or a number of proxy hops. Without it, SvelteKit's `getClientAddress()` is used. See [deployment.md](deployment.md#behind-a-reverse-proxy). |
| `audit` | boolean \| object | on in production (console), off otherwise | The audit log: `{ enabled, sinks: ['console', { type: 'database', retentionDays }, fn], permissionFields, onError }`. See [audit-log.md](audit-log.md). The database sink adds the system collection `gluon-audit-log`. |
| `rebuild` | object | off | For prerendered (static) sites: after content changes, update the static pages inside the app (`inApp`, with `gluon start`) or request a new build (`url` or `trigger`), `{ inApp, url, trigger, delay, maxDelay, collections, globals, access, … }`. Off without `inApp: true`, a `url` or a `trigger`. Adds an **Update site** or **Rebuild site** button to the admin dashboard. See [deployment.md](deployment.md#static-sites-rebuild-when-content-changes). |
| `scheduler` | boolean \| object | `true` | Who carries out [scheduled publishing](drafts.md#scheduled-publishing). `true`: this app looks every 30 seconds. `{ interval }`: another interval in milliseconds, a whole number of at least 1000. `false`: this process never does; run [`gluon schedule:run`](cli.md#scheduled-publishing) instead. No effect unless a collection or global has `versions.drafts.schedule`. |
| `upload` | object | local disk | Defaults for every upload collection: `{ storage, maxFileSize, maxPixels }`. `storage` is `localDiskStorage()`, [`s3Storage()`](media.md#s3-compatible-storage) from `@gluon-cms/storage-s3`, or [your own adapter](media.md#writing-a-storage-adapter). See [media.md](media.md#site-wide-options). |
| `typescript` | object | `{ outputFile: 'src/lib/cms-types.d.ts', format: 'dts' }` | Where `gluon generate:types` writes types, and in which format. See [types.md](types.md). |
| `plugins` | — | — | *(later; see the [roadmap](roadmap.md#planned))* |
| `custom` | any | — | Your own data. Gluon never reads it. |

## Production checks

When `NODE_ENV=production` (and the app is not being built), `createCMS` also refuses:

- a weak `secret`: under 32 characters, a value published in Gluon's examples or docs, a
  placeholder (`change-me`, `replace…`, `example`, `secret`…), repeated characters or patterns, runs
  like `abcdef`, or too little variety;
- the same value for two secrets (`secret` and `GLUON_SETUP_TOKEN`);
- a missing public address, or one that is not `https://` (`serverURL`, or `ORIGIN` in the
  environment). `GLUON_ALLOW_INSECURE_HTTP=true` allows `http://` for a local test of a production
  build, with a warning;
- `push` on the database adapter, and `http://` or `localhost` origins in `cors`.

Every problem is listed with how to fix it. The `gluon` CLI runs the same checks, without
requiring a public address. See [deployment.md](deployment.md#production-checks).

## `localization`

```js
localization: {
  locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }],
  defaultLocale: 'en',  // default: the first locale
  fallback: true        // default: empty values fall back to defaultLocale when reading
}
```

- `locales` items are a code string (`'en'`) or `{ code, label, dir }`.
- Codes are language tags such as `en`, `ar`, `en-GB`. `all` is reserved.
- `dir` defaults to `rtl` for Arabic, Hebrew, Persian, Urdu and other right-to-left languages,
  `ltr` otherwise.
- How URLs, `app.html` and the admin panel use locales: [localization.md](localization.md).

## Collections

```js
{
  slug: 'insights',                       // lowercase letters, digits, hyphens
  labels: { singular: 'Insight', plural: 'Insights' },
  fields: [ /* see fields.md */ ],
  access: { read, create, update, delete },
  hooks: { beforeValidate: [], beforeChange: [], afterChange: [], afterRead: [], beforeDelete: [], afterDelete: [], afterRestore: [] },
  admin: { useAsTitle: 'title' },
  defaultSort: '-createdAt',
  upload: true,                           // a media collection: see media.md
  trash: true,                            // delete can be undone: see Trash
  custom: {}
}
```

| Option | Default | Notes |
|---|---|---|
| `slug` | **required** | Unique across collections and globals. Reserved: `globals`, `preview`, `access`, `admin`, `api`, and `search` when any collection has [`search`](search.md). Becomes the table name (`site-settings` → `site_settings`). |
| `labels` | from the slug | Strings or `{ en, ar }` objects. |
| `fields` | **required** | At least one field. |
| `access` | logged-in users only | See [Access control](#access-control). |
| `hooks` | none | Each hook is a function or an array of functions. See [Hooks](#hooks). |
| `admin.useAsTitle` | `title` if there is one, else `id` | The field shown as the entry's name. |
| `admin.*` | — | List columns, search, navigation group and more: see [admin.md](admin.md#collection-options). |
| `defaultSort` | `-createdAt` | A field name; `-` for descending. |
| `search` | `false` | `true`, or `{ fields: [...] }`: visitors and editors can find its documents by their words. Needs a migration. See [search.md](search.md). |
| `trash` | `false` | `true`, or `{ retentionDays }`: delete moves documents to the trash, from where they can be restored. See [Trash](#trash). Not on auth collections. |
| `rebuild` | `true` | `false`: changes here do not update a static site (see `rebuild` under [Top level](#top-level)). |
| `upload` | `false` | `true` or an options object: accepted file types, resized versions, focal point, [folders](media.md#folders). See [media.md](media.md). Upload fields can only point at these collections. |
| `auth` | `false` | `true` or options: makes the collection's documents accounts. See [auth.md](auth.md). |
| `versions` | `false` | `true` (history), or `{ drafts: true \| { autosave, schedule }, maxPerDoc }`. See [drafts.md](drafts.md). `schedule: true` adds [scheduled publishing](drafts.md#scheduled-publishing) and needs a migration. Not on auth or upload collections. |
| `admin.livePreview` | — | `{ url: ({ data, locale }) => path, breakpoints }`: the live preview panel. See [drafts.md](drafts.md#live-preview). |

Every collection gets three system fields: `id` (a UUIDv7 string, sortable by creation time),
`createdAt` and `updatedAt` (ISO 8601 strings). You cannot define fields with those names.
Collections with `trash` also get `deletedAt`: when the document was moved to the trash, or `null`.

`rebuild: false` suits records that no public page shows, such as orders: each change would
otherwise update the whole site. It only affects the default list, so a collection named in
`rebuild.collections` still counts.

## Globals

```js
{ slug: 'site-settings', label: 'Site settings', fields: [...], access: { read, update }, hooks: {...} }
```

A global is a single document. Before it is first saved, `findGlobal` returns the fields'
default values with `id: null`.

## Trash

With `trash`, deleting a document can be undone. Delete moves it to the trash: it disappears from
the site and from the panel's lists, keeps its versions, links and files, and can be restored as it
was or deleted permanently.

```js
{ slug: 'pages', trash: true, fields: [...] }                        // kept until deleted permanently
{ slug: 'posts', trash: { retentionDays: 30 }, fields: [...] }       // purged after 30 days
```

`retentionDays` is a whole number, 0 or more. `trash: true` is the same as `retentionDays: 0`, which
keeps documents until somebody deletes them permanently. `trash: false` is the default. Without `trash`, nothing changes: delete is
permanent.

- **Migration.** Turning it on adds a `deleted_at` column and an index, so production needs a
  migration: `gluon migrate:create add_trash`, then `gluon migrate`.
- **Not for auth collections.** It is a config error there: deleting an account must end its access.
- **Field name.** A field of your own called `deletedAt` is a config error in such a collection.
- **Access.** Moving to the trash, restoring and permanent deletion all need `delete` access.
  Reading the trash needs `read` **and** `delete` (the filters of both apply) and, with drafts,
  `readVersions`.
- **Reads.** `find`, `findByID` and `count` never return documents in the trash, unless asked with
  `trash: true`, which returns only those. Every other operation (update, publish, unpublish,
  versions, file serving, loading relationships, filtering through them) treats such a document as
  not existing.
- **Links** to a document in the trash are kept and work again after a restore. Until then they read
  as a bare id, as links to documents the reader may not see do. Documents holding such a link can
  still be saved. Permanent deletion clears the links.
- **Unique values** stay reserved while a document is in the trash, so a restore cannot fail. Using
  one gives: *This value is used by a document in the trash. Restore that document or delete it
  permanently first.* This includes slugs.
- **Files** of upload collections are kept, but not served. Permanent deletion removes them.
- **Static sites.** Moving to the trash and restoring change what the site shows, so both start a
  [rebuild](deployment.md#static-sites-rebuild-when-content-changes), as deleting does.
- **Personal data** in a document stays in your database (and its files in storage) until the
  document is deleted permanently. Moving it to the trash does not answer a request to erase it.
- **Turning it off.** Removing `trash` drops the `deleted_at` column, so any document still in the
  trash would become visible again, published ones on the public site. **Empty the trash first**,
  and restore only what should come back.

### Retention

With `retentionDays` above 0, documents that have been in the trash longer than that are deleted
permanently. The running server does this by itself: shortly after it starts, then every hour, and
after something is moved to the trash (at most once an hour). It never delays or fails a request.
Where no server keeps running (serverless hosting, or a site that is only built), run it from a
scheduled job:

```js
const deleted = await cms.purgeTrash(); // how many documents were permanently deleted
```

The purge is Gluon's own work: it needs no user, runs the delete hooks with `permanent: true`, and
is recorded in the audit log as `content.delete` by `system`. A document that cannot be deleted (a
hook throws, say) is logged and tried again next time.

How to delete, restore and list from code is in the [Local API](local-api.md#trash) and the
[REST API](rest-api.md#trash); the panel is described in [admin.md](admin.md#trash).

## Access control

Access functions receive `{ req, user, id, data }` and return:

- `true` — allowed;
- `false` — refused (`Forbidden`, or `NotFound` when reading one document);
- a **where** object (collections only) — allowed for matching documents only. For `read` it
  filters what is returned; for `update` and `delete` a non-matching document reports
  `NotFound`.

```js
access: {
  read: ({ user }) => (user ? true : { status: { equals: 'published' } }),
  update: ({ user }) => (user?.roles?.includes('admin') ? true : { author: { equals: user?.id } }),
}
```

The default for every operation is "any logged-in user". Content is never public unless the
config says so.

Collections and globals with `versions` also take `readVersions`: who may read drafts and the
version history. Default: the same as `update`.
Scheduling a publish or unpublish needs `update`; see
[scheduled publishing](drafts.md#access).

Fields can have their own `access: { read, create, update }`, which return `true` or `false`:

- `read: false` removes the field from results and refuses filters and sorts on it.
- `create` / `update: false` keeps the stored value; whatever the caller sent is ignored.

Access is enforced in every Local API call. Pass `overrideAccess: true` to skip it, for trusted
server code only.

## Hooks

All hooks may be `async`. Each receives `req` (with `req.user`, `req.locale`, `req.context` and
`req.cms`) and `collection` (or `global`).

| Hook | Also receives | Return |
|---|---|---|
| `beforeValidate` | `data`, `originalDoc`, `operation` | new `data`, or nothing to keep it |
| `beforeChange` | `data` (validated), `originalDoc`, `operation` | new `data`, or nothing |
| `afterChange` | `doc`, `previousDoc`, `operation` | ignored |
| `afterRead` | `doc` | new `doc`, or nothing |
| `beforeDelete` | `id`, `doc`, `permanent` | ignored |
| `afterDelete` | `id`, `doc`, `permanent` | ignored |
| `afterRestore` | `id`, `doc` | ignored |

- The delete hooks run both when a document is moved to the trash (`permanent: false`) and when it
  is deleted for good (`permanent: true`, always so in collections without `trash`). A hook that
  cleans up something elsewhere should usually check it.
- `afterRestore` runs when a document is taken out of the [trash](#trash). (Restoring an old
  *version* is a different operation.)
- A [scheduled](drafts.md#scheduled-publishing) publish or unpublish runs the same hooks as one done
  by hand, with `req.user` empty and outside any web request. If a hook throws, it is tried again later.
- On update, `data` is the whole document with the changes merged in.
- Everything up to and including the database write runs in one transaction. If a hook throws,
  nothing is saved. Throw `ValidationError([{ path, message }])` to report field errors.
- To call the Local API from inside a hook, pass `req` so the call joins the same transaction
  and shares `req.context`:

```js
afterChange: [async ({ doc, req }) => {
  await req.cms.update({ collection: 'stats', id: 'x', data: { … }, req });
}]
```

`req.context` is a plain object shared by every hook in one operation, useful for flags such as
"skip the sync hook this time".

## Global access and hooks

Globals take `access: { read, update }` returning `true` or `false` (no where objects), and the
same hooks except the delete hooks and `afterRestore`.
