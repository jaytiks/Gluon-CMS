# Local API reference

The Local API reads and writes content directly from server code, with no HTTP request. The REST
API and the admin panel call the same functions, so validation, access control and hooks behave
identically everywhere.

```js
import { cms } from '#lib/server/cms.js';
```

In a `load` function or form action, `locals.cms` (set by `cms.handle`) is the same API acting as
the signed-in user, so you do not pass `user` yourself:

```js
export async function load({ locals }) {
  return await locals.cms.find({ collection: 'insights' });
}
```

`locals.cms` also reads in the language of the URL (`/ar/…` reads Arabic, see
[localization.md](localization.md)) and, while an editor has the live preview open, reads their
drafts ([drafts.md](drafts.md#live-preview)). An explicit `locale` or `draft` argument wins.

Arguments and results are typed for your own collections after `gluon generate:types`: see
[types.md](types.md).

Sign-in functions (`login`, `logout`, `verifySession`, `forgotPassword`, `resetPassword`,
`registerFirstUser`, API keys) are described in [auth.md](auth.md).

## Options shared by every call

| Option | Description |
|---|---|
| `user` | The user to act as. Omitted or `null`: an anonymous visitor. |
| `overrideAccess` | `true` skips collection and field access checks. Default `false`. |
| `locale` | A locale code, or `'all'` for reads. Default: the default locale. |
| `fallbackLocale` | A locale to fall back to for empty values, or `'none'`. Default: the default locale when `localization.fallback` is on. |
| `depth` | How many levels of relationships to load. Default `defaultDepth` (1), capped at `maxDepth` (3). |
| `select` | Which fields to return, e.g. `{ title: true, seo: { title: true } }`. `id` is always included. |
| `req` | Pass the `req` a hook received, to join its transaction, user and context. |
| `context` | An object shared with every hook in this call. |
| `trash` | `find`, `findByID`, `count`: `true` reads only documents in the trash. `delete`: `true` deletes one permanently. Only on collections with `trash` (see [Trash](#trash)); elsewhere it is a `GluonError` with status 400. |
| `draft` | Reads: `true` returns the latest drafts (needs `readVersions`, see [drafts.md](drafts.md)). Writes: `true` saves without publishing. Only on collections and globals with `versions.drafts`. |

## Collections

### `find`
```js
const result = await cms.find({
  collection: 'insights',
  where: { status: { equals: 'published' } },
  sort: '-publishedAt',        // or ['-publishedAt', 'title']
  limit: 10,                   // default 10; 0 = no limit
  page: 1,
  pagination: true,            // false: return every match, skip counting
  depth: 1,
  locale: 'ar'
});
// { docs, totalDocs, limit, page, totalPages, hasPrevPage, hasNextPage, prevPage, nextPage }
```

### `findByID`
```js
const doc = await cms.findByID({ collection: 'insights', id });
```
Throws `NotFound` (status 404) if the document does not exist or the user may not read it.

### `count`
```js
const { totalDocs } = await cms.count({ collection: 'insights', where });
```

### `create`
```js
const doc = await cms.create({ collection: 'insights', data: { title: 'Water', slug: 'water' }, user });
```
Unknown keys and system fields (`id`, `createdAt`, `updatedAt`) in `data` are ignored. Returns
the saved document, read back with the caller's access and `depth`.

For an upload collection, pass the file too (required when creating):
`file: { data: Uint8Array | ArrayBuffer | Blob, name: 'bottle.jpg' }`, or a `File`/`Blob`. See
[media.md](media.md#uploading).

### `update`
```js
const doc = await cms.update({ collection: 'insights', id, data: { excerpt: '…' }, user, locale: 'ar' });
```
Only the fields you send change; groups are merged, arrays and blocks are replaced. Update by
`where` is not in v1. On an upload collection, `file` replaces the stored file. With drafts on,
an update without `draft: true` saves and publishes the language written.
To refuse the update when someone else saved first, pass
[`expectedUpdatedAt`](#refusing-to-overwrite-a-newer-change). To change the password or email address
of the `user` themselves, pass their [`currentPassword`](auth.md#passwords).

### `delete`
```js
const doc = await cms.delete({ collection: 'insights', id, user });
```
Returns the deleted document. References to it from other documents are cleared in the same
transaction. In a collection with `trash`, this moves the document to the [trash](#trash) instead,
and references to it are kept.

Deleting a [media folder](media.md#deleting-a-folder-deletes-its-files) deletes the files in it too, and
needs `contents`, the totals of what is in it.

### Trash

For collections with [`trash`](config.md#trash).

```js
await cms.delete({ collection: 'pages', id, user });               // move to the trash
const { docs } = await cms.find({ collection: 'pages', trash: true, sort: '-deletedAt', user });
await cms.findByID({ collection: 'pages', id, trash: true, user });
await cms.count({ collection: 'pages', trash: true, user });
await cms.restore({ collection: 'pages', id, user });              // back as it was
await cms.delete({ collection: 'pages', id, trash: true, user });  // gone for good
const deleted = await cms.purgeTrash();                            // for a scheduled job
```

- `restore` returns the document. What was published is live again, and `updatedAt` is as before:
  trashing and restoring do not change it.
- `delete` with `trash: true` deletes a document permanently **only if it is in the trash**.
  Otherwise it throws `NotFound`, so a stale request cannot erase a document that somebody has just
  restored. There is no one-step permanent delete in a trash collection.
- `restore`, a move to the trash and permanent deletion need `delete` access. Reads with
  `trash: true` need `read`, `delete` and, with drafts, `readVersions`; they always read the drafts.
- `purgeTrash()` permanently deletes what has been in the trash longer than each collection's
  `retentionDays`, and returns how many documents that was.
- Inside a hook, `req.cms.restore({ collection, id, req })` works like the other calls.

### `search`
For collections with [`search`](config.md#collections): documents with these words, best match first,
in one list over several collections.

```js
const { docs, totalDocs } = await cms.search({ query: 'mineral water', collections: ['pages'], user });
// each doc: { collection, id, title, titleParts, excerpt, score, doc }
await cms.reindexSearch();   // { collections: { pages: 214 } }
```

`collections`, `locale`, `fallbackLocale`, `draft`, `limit` (1 to 100), `page`, `depth` (default 0)
and the access options are described in [search.md](search.md#search-from-code). `reindexSearch`
takes `{ collections }` and is only needed after changes made
[outside Gluon](search.md#migration-and-existing-content).

## Globals

```js
const nav = await cms.findGlobal({ slug: 'navigation', locale: 'ar' });
const saved = await cms.updateGlobal({ slug: 'navigation', data: { items: [...] }, user });
```

## Refusing to overwrite a newer change

`update` and `updateGlobal` take `expectedUpdatedAt`: the `updatedAt` of the document as you read
it. If it was saved again since, nothing is written and the call throws `Conflict`.

```js
import { Conflict } from 'gluon-cms';

const doc = await cms.findByID({ collection: 'insights', id, user });
// …later
try {
  await cms.update({ collection: 'insights', id, data: { excerpt }, expectedUpdatedAt: doc.updatedAt, user });
} catch (e) {
  if (!(e instanceof Conflict)) throw e;
  // e.status is 409, e.code is 'conflict', e.updatedAt is the current value.
  // Read the document again and decide what to do.
}
```

A program that changes a value it has just read, such as adding to a list, can simply start again: read,
change and save in a loop until no `Conflict` is thrown, with a limit on the attempts. The example
site saves a customer's favorites this way, in `src/routes/favorites/+server.js`.

| `expectedUpdatedAt` | Meaning |
|---|---|
| left out | No check. The last save wins. |
| an ISO date string | The stored `updatedAt` must be the same moment, else `Conflict`. |
| `null` | Globals only: "it had never been saved when I read it". `Conflict` if it exists now. |

- `updatedAt` belongs to the whole document, so a save in another language also counts.
- With drafts, it is the `updatedAt` of the latest draft. Read with `draft: true` to get it. The
  published copy may carry an older one.
- A date for a global that has not been saved throws `Conflict` with `updatedAt: null`.
- The date needs a time and a zone (`Z` or an offset), as `updatedAt` has. Anything else, and `null` on
  a collection, is a `GluonError` with status 400.
- Every update stores a later `updatedAt` than the one before.

Use `expectedUpdatedAt` for content that people or programs edit: access control, hooks,
validation and versions all apply. Use [`cms.adapter.updateIf`](#transactions) for a small change
of state, such as marking an order paid, where only certain fields matter and you want to skip all
of those.

## Transactions

`cms.transaction` runs a function in one database transaction: if it throws, everything it wrote
is rolled back. Pass the `req` it receives to every call inside it, so the call joins the
transaction. Given `{ req }` from a hook or another transaction, it joins that one instead of
starting its own.

```js
await cms.transaction(async ({ req }) => {
  const order = await cms.create({ collection: 'orders', data, req });
  await cms.update({ collection: 'products', id, data: { stock: 0 }, req });
});
```

To change a row only if it is still as you last saw it, use `cms.adapter.updateIf`. It is one
`UPDATE` statement. Of several simultaneous callers only one succeeds, **if `values` changes a field
that `expect` checks**, as `state` does below. Otherwise the row still matches, and all of them succeed.

It skips access control, hooks, validation, version history and rebuilds, and writes no audit entry.
It also changes documents that are in the [trash](#trash).
On a collection with drafts it changes only the main row, which is the draft: the published copy, which
visitors see, stays as it was. It takes only unlocalized fields stored as columns (not `hasMany` or
polymorphic relationships).

```js
const changed = await cms.adapter.updateIf({
  entity: cms.model.collections.get('orders'),
  id,
  expect: { state: 'open' },   // null means empty
  values: { state: 'paid' },
  tx: req?.transaction
}); // true if the row was changed
```

## Drafts and versions

For collections and globals with `versions`. See [drafts.md](drafts.md) for the full story.

```js
await cms.publish({ collection: 'pages', id, locale: 'ar', user });   // locale: 'all' for every language
await cms.unpublish({ collection: 'pages', id, locale: 'ar', user });
await cms.publish({ global: 'announcement', user });

const { docs } = await cms.findVersions({ collection: 'pages', id, user, limit: 20, page: 1 });
const v = await cms.findVersionByID({ collection: 'pages', id: versionId, user });
await cms.restoreVersion({ collection: 'pages', id: versionId, user });
await cms.findVersions({ global: 'announcement', user });
```

## Scheduled publishing

For collections and globals with `versions.drafts.schedule`. See
[drafts.md](drafts.md#scheduled-publishing).

```js
const { entries, problems } = await cms.schedule({ collection: 'pages', id, locale: 'ar', publishAt, unpublishAt, user });
await cms.schedule({ global: 'announcement', locale: 'all', publishAt, user });
const planned = await cms.findSchedule({ collection: 'pages', id, user });
const { done, failed, retrying } = await cms.runSchedules();
```

- `publishAt` and `unpublishAt`: an ISO date with a time and a zone sets it, `null` cancels it,
  left out it stays as it is. Give at least one. `locale` is a code or `'all'`; without it, the
  default locale.
- `schedule` returns `entries` and `problems`: what would stop the draft being published now, as
  `{ path, message, locale? }`. It is only filled when a publish date was given, and is empty if
  there is nothing. The dates are saved either way.
- A wrong date throws `ValidationError` with the path `publishAt` or `unpublishAt` and one of
  `Enter a date and time.`, `Choose a time in the future.` or `Must be after the publish date.`
  A collection or global without `schedule` is a `GluonError` with status 400.
- `findSchedule` returns every language, by date (needs `readVersions`). Each entry is
  `{ locale, action, at, author, failedAt, errors }`: `action` is `'publish'` or `'unpublish'`,
  `locale` is `null` on a site without localization, `author` is `{ collection, id }` or `null`,
  and `failedAt` and `errors` are `null` unless it failed.
- `runSchedules()` carries out what is due and returns the counts. The app calls it by itself
  unless [`scheduler`](config.md#top-level) is `false`, and the CLI has
  [`gluon schedule:run`](cli.md#scheduled-publishing). It works as Gluon, not as a user.

## `where`

```js
where: {
  status: { equals: 'published' },
  'seo.title': { exists: true },
  'author.name': { like: 'sara' },         // through a single relationship
  'layout.blockType': { equals: 'hero' },  // inside blocks/arrays
  or: [
    { featured: { equals: true } },
    { 'minerals.calcium': { less_than: 10 } }
  ]
}
```

Keys at the same level are combined with AND. `and` and `or` take arrays of where objects.

`_search: { like: 'words' }` keeps the documents that contain every word, on collections with
[`search`](search.md#in-a-where). It does not rank.

| Operator | Works on | Notes |
|---|---|---|
| `equals`, `not_equals` | all scalars, relationships | `not_equals` also matches empty values |
| `in`, `not_in` | all scalars, relationships | an array, or a comma-separated string |
| `greater_than`, `greater_than_equal`, `less_than`, `less_than_equal` | number, date, text | |
| `like` | text, textarea, email, single select | case-insensitive, matches anywhere; `%` and `_` are literal |
| `contains` | text fields; `hasMany` select and relationships | on text, same as `like`; on a list, the list holds the value |
| `exists` | all | `true` or `false` |

- Values from query strings (`"5"`, `"true"`) are converted to the field's type.
- Localized fields are matched in the call's `locale`.
- A path through a relationship (`author.name`) also applies the read access of the related
  collection.
- Filtering on a field the user may not read, a `hidden` field, rich text, or a list nested
  inside an array or block is refused with a `QueryError` (status 400).

## `sort`

A field name, `-name` for descending, or an array of them. You can sort on fields stored as
columns: scalars at the top level or in groups, including localized fields (sorted in the call's
locale). Ties are broken by `id`, so results are stable across pages. Empty values sort last.

## `depth`

- `depth: 0` returns relationship ids.
- `depth: 1` replaces each id with the related document, whose own relationships are ids.
- `depth: 2` goes one level further, and so on, up to `maxDepth`.

Populated documents go through the related collection's read access (and field access) for the
same user. If the user may not read a related document, the id stays in its place.

## Errors

All errors extend `GluonError` and carry a `status`:

| Error | Status | When |
|---|---|---|
| `ValidationError` | 400 | `errors: [{ path, message }]`, one entry per invalid field |
| `QueryError` | 400 | invalid `where`, `sort` or locale |
| `Unauthorized` | 401 | sign-in failed, or an action needs a signed-in user |
| `Forbidden` | 403 | access refused |
| `NotFound` | 404 | no such document, or not readable |
| `Conflict` | 409 | `expectedUpdatedAt` did not match; `code` is `'conflict'`, `updatedAt` is the current value |
| `ConfigError` | — | invalid config at startup; `problems` lists every one |

```js
import { ValidationError } from 'gluon-cms';
try {
  await cms.create({ ... });
} catch (e) {
  if (e instanceof ValidationError) console.log(e.errors);
}
```

## Escape hatch

`cms.db` is the Drizzle database for queries the Local API cannot express. It bypasses
validation, access control and hooks, and its table layout may change between versions.
