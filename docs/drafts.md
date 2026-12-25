# Drafts, versions and live preview

Editors can save work without publishing it, publish one language at a time, look back through
every saved version, restore an old one, and watch the real page change in a side panel while
they edit. They can also [schedule](#scheduled-publishing) when a language goes live and when it
comes off the site.

## Turning it on

```js
// cms.config.js, a collection or a global
{
  slug: 'pages',
  versions: { drafts: true },
  // …
}
```

| Option | Default | Meaning |
|---|---|---|
| `versions: true` | — | Keep a history of every save. Saves go live at once (no drafts). |
| `versions.drafts` | `false` | `true`: saving and publishing are separate. |
| `versions.drafts.autosave` | `false` | `true` or `{ interval }` (milliseconds, at least 200, default 800): the admin saves a draft while the editor types. |
| `versions.drafts.schedule` | `false` | `true`: editors can set a date and time to publish or unpublish. Needs a migration. See [Scheduled publishing](#scheduled-publishing). |
| `versions.maxPerDoc` | `100` | How many versions to keep per document. The newest publish of each language is always kept. |

Versions are not available on auth or upload collections.

## Who sees what

- **Visitors, and any read without `draft: true`, see what is published.** A document that has
  never been published does not exist for them (`findByID` throws `NotFound`, lists leave it out).
- **On a site with several languages, each language is published on its own.** Until the Arabic
  version is published, a read in Arabic does not find the document, even when the English one is
  live: `/ar/pages/about` is a 404 while `/pages/about` works.
- **Drafts are read with `draft: true`**, which needs the `readVersions` access permission. By
  default `readVersions` is the same as `update`: whoever may edit a document may see its draft.
  Asking for drafts without permission is refused with `Forbidden`.

```js
await cms.find({ collection: 'pages' });                             // published only
await cms.find({ collection: 'pages', draft: true, user });          // latest drafts, if allowed
await cms.findByID({ collection: 'pages', id, draft: true, user, locale: 'all' });
```

Nested reads (relationships loaded with `depth`) follow the same rule: a published page shows
the published versions of what it links to. So do filters across a relationship, such as
`where: { 'page.title': { like: 'x' } }`: without `draft: true` they do not see drafts.

### `_status` and `_changed`

Documents read from a collection with drafts carry `_status`: `'published'` or `'draft'` in the
language read (with `locale: 'all'`, one per language: `{ en: 'published', ar: 'draft' }`). Draft
reads also carry `_changed`: `true` when the draft differs from what is published.

`_status` works in `where`, in the language of the query:

```js
await cms.find({ collection: 'pages', draft: true, user, locale: 'ar', where: { _status: { equals: 'draft' } } });
```

## Saving and publishing

```js
// Save a draft: `required` is not checked yet, so unfinished work can be saved. Types, lengths,
// min/max and custom validate functions still run. What is published does not change.
await cms.update({ collection: 'pages', id, data, draft: true, user });

// Save and publish the language written to (the default locale here).
await cms.update({ collection: 'pages', id, data, user });

// Publish what is saved, in one language or all of them.
await cms.publish({ collection: 'pages', id, locale: 'ar', user });
await cms.publish({ collection: 'pages', id, locale: 'all', user });
await cms.publish({ global: 'announcement', user });

// Take a language (or all of them) off the site. The content is kept as a draft.
await cms.unpublish({ collection: 'pages', id, locale: 'ar', user });
```

- **Publishing checks everything**, including `required`, for the language being published. A
  required localized field means "required in that language". With `locale: 'all'`, each error
  says which language it is in (`{ path: 'title', locale: 'ar', message }`), and nothing is
  published unless every language passes.
- **Shared fields are shared.** Fields that are not localized (a slug, a hero image) have one
  value for every language, so publishing any language publishes their current draft too, and
  the live pages in other languages change with it. The admin panel asks before doing that.
- Writing without `draft` (the REST API and the Local API's default) saves **and** publishes the
  language written, so code that does not know about drafts keeps working.
- Unique values are checked against every other document's latest draft, and again when
  publishing against what is live: if another document still has the value published (even
  though its draft has moved on), publishing is refused with an error on that field.
- `afterChange` hooks get `draft: true | false` and, for publish and unpublish, `publish: { action:
  'publish' | 'unpublish', locale }` (locale `null` means every language).

## Scheduled publishing

Set a date and time at which a language is published, taken off the site, or both.

```js
{ slug: 'pages', versions: { drafts: { schedule: true } } }            // may be combined with autosave
```

It is off unless you ask for it, per collection or global. Turning it on for the first time adds
one internal table, `_gluon_schedules`, so production needs a migration:
`npx gluon migrate:create add_schedules`, then `npx gluon migrate`.

```js
// ISO 8601 with a time and a zone. `null` cancels, leaving a date out keeps what is planned.
const { entries, problems } = await cms.schedule({
  collection: 'pages', id, locale: 'ar',
  publishAt: '2027-03-01T09:00:00+03:00',
  unpublishAt: '2027-04-01T00:00:00+03:00',
  user
});
await cms.schedule({ collection: 'pages', id, locale: 'ar', unpublishAt: null, user });  // cancel one
await cms.findSchedule({ collection: 'pages', id, user });  // every language, by date
```

### What happens at the time

- **The latest saved draft is published.** Nothing is copied when you schedule: an edit saved
  afterwards is what goes live. Autosaved drafts count. To keep unfinished work off the site,
  publish or cancel before you go on editing.
- **One language or all.** Each document and language has at most one planned publish and one
  planned unpublish; scheduling again replaces it. `locale: 'all'` writes one entry for each
  language, and each is carried out on its own, so one can fail while another goes live. Sites
  without localization have one, with `locale: null`.
- **Shared fields go live with any language.** Fields that are not localized have one value, so a
  scheduled publish of Arabic also changes them on the live English page. Unlike publishing by hand,
  there is no question at that moment.
- **The dates must be in the future.** For one language, the unpublish date must be after the
  publish date, also when you give only one and the other is already planned.
- **Publishing by hand replaces the plan.** Publishing a language, or saving in a way that
  publishes, removes its planned publish. Unpublishing it by hand removes its planned unpublish.
  The other one stays.
- A global has to have been saved once before it can be scheduled.
- Scheduling does not change the document, its `updatedAt` or its version history. The publish
  that happens later is recorded as a version, like any publish.

### Time zones

Times are stored in UTC. In the admin panel you choose a time in your own time zone, which the
panel names, and each person sees it in theirs. In code and in the REST API give a zone: `Z` or an
offset such as `+03:00`.

### Access

Scheduling and cancelling need `update`, as publishing does; reading the plan needs
`readVersions`. The right is checked when the date is set. At the time, Gluon does the work itself,
with no user and without access checks, even if the person who scheduled it has since lost access
or been deleted. [Hooks](config.md#hooks) run as for any publish, with `req.user` empty.

### Precision, servers and downtime

- The app looks for due entries every 30 seconds, and once shortly after it starts, so a change
  happens up to that much after its time. Set [`scheduler`](config.md#top-level) for another
  interval. A server that does not run all the time needs
  [`gluon schedule:run`](deployment.md#scheduled-publishing).
- With several servers, or after a restart, each entry is carried out **once**.
- Your own long-running scripts that call `createCMS` with the site's config look for due entries
  too. Pass a config with `scheduler: false` where you do not want that.
- **After downtime**, everything overdue is carried out at the next run. If both entries of a
  language are overdue, they run in the order of their dates.
- **After restoring a backup**, entries in it that are now in the past run at once. To check them
  first, see [deployment.md](deployment.md#scheduled-publishing).

### When it fails

- A draft that does not pass the publishing checks (an empty required field, say) is **not**
  published. The entry is kept, marked as failed with its errors, and is not tried again until you
  schedule it again. `cms.schedule` returns these as `problems` straight away, so you can finish
  the draft before the time comes. Scheduling an unfinished draft is allowed.
- Any other error, such as a database that is busy or a hook that throws, is tried again 1, 5, 15
  and 60 minutes later, and then marked as failed.
- Failures are written to the server log and the [audit log](audit-log.md), and shown in the admin
  panel, on the entry and in the list. Nobody is sent an email.
- An entry that runs removes an earlier one of the other kind for that language, so a late retry
  cannot undo it.

**Turning it off.** Removing `schedule` from one collection or global leaves its entries in the
table, where they are ignored; turn it on again and the overdue ones run. Removing it from all of
them removes the table, and every plan with it, at the next migration (which needs
`--accept-drops`).

## Versions

Every save adds a version: a full copy of the document in every language, with who saved it,
when, and its status (`draft`, or `published` with the language published). An autosave replaces
the previous autosave instead of adding one each time.

```js
const { docs } = await cms.findVersions({ collection: 'pages', id, user, page: 1, limit: 20 });
// docs: [{ id, parent, createdAt, updatedAt, status, publishedLocale, autosave, author }]

const v = await cms.findVersionByID({ collection: 'pages', id: versionId, user, locale: 'ar' });
// v.version is the document as it was, read like any document (access rules apply).

await cms.restoreVersion({ collection: 'pages', id: versionId, user });
```

- Reading versions needs `readVersions`; restoring needs `update`.
- **Restoring** makes the old version the current draft (with drafts on) or the live content
  (without). Links to documents deleted since are dropped. Restoring does not publish: publish
  afterwards. Note that a version holds every language, so restoring one from before Arabic was
  written also brings back an empty Arabic draft (the published Arabic page is not affected).

## In the admin panel

- **Save draft** and **Publish ‹language›** buttons, with **Publish all languages** and
  **Unpublish** under "More publishing options". `Ctrl`/`⌘`+`S` saves a draft; publishing is
  always a click.
- A status label per language: *Published*, *Changed since publishing* or *Not published*.
- When publishing one language would also change shared fields on another live language, the
  panel lists those fields and asks first.
- Lists get a **Status** column and a status filter.
- With `schedule`, a **Schedule** section on existing entries, what is planned for each language
  with a button to cancel it, and the dates beside the status in lists. See
  [admin.md](admin.md#scheduled-publishing).
- **Version history** (from the edit view): every version with its date, status and author; a
  version's page compares it with the current draft, field by field, and can restore it.

If someone else saves the same entry while you edit it, autosave pauses and a banner asks you to
review the changes, so that neither person's work is lost without notice. See
[When two people edit the same entry](admin.md#when-two-people-edit-the-same-entry).

## Drafts and the trash

With [`trash`](config.md#trash), moving a document to the trash takes it off the site in every
language. Its draft, what is published and its version history are kept, and a restore brings them
back as they were, so published languages are live again at once. To keep it off the site after
restoring, unpublish it afterwards. A document in the trash cannot be published, unpublished or
edited, and its versions cannot be read until it is restored. Reading the trash needs
`readVersions` as well as `read` and `delete`, and always shows the drafts.

[Scheduled](#scheduled-publishing) entries of a document in the trash wait. After a restore, the
overdue ones are carried out at the next run, which can put a language on the site soon after:
check what is planned. Permanent deletion removes them.

## Live preview

Editors see the real page beside the form, updating as they type.

```js
{
  slug: 'pages',
  versions: { drafts: true },
  admin: {
    livePreview: {
      // A path on your site, worked out on the server from the document and the language.
      url: ({ data, locale }) => `${locale === 'ar' ? '/ar' : ''}/pages/${data.slug}`,
      // Optional sizes to try, besides "fit the panel".
      breakpoints: [
        { label: 'Mobile', width: 375, height: 667 },
        { label: 'Tablet', width: 768, height: 1024 }
      ]
    }
  }
}
```

On the site, read with `locals.cms` (not the server's own `cms`) and add the `<LivePreview />`
component once, for example in the site's root layout:

```svelte
<!-- src/routes/(site)/+layout.svelte -->
<script>
  import { LivePreview } from 'gluon-cms/components';
  let { children } = $props();
</script>

<LivePreview />
{@render children()}
```

How it works:

1. Opening the panel sets a **preview cookie** for this browser: `HttpOnly`, `SameSite=Strict`,
   valid for an hour, and only valid together with the editor's own session (it is an HMAC of the
   session id, keyed with `secret`). Closing the panel or signing out removes it.
2. While the cookie is there, `locals.cms` reads **drafts the editor may see** (`locals.preview`
   is `true`). Anyone else, or the same browser after the session ends, gets the published page.
   Preview responses are sent with `Cache-Control: private, no-store` and
   `Content-Security-Policy: frame-ancestors 'self'`.
3. While the panel is open, the form saves a draft shortly after each change (as an autosave,
   even on collections without autosave), then tells the page to reload its data. With
   `<LivePreview />` the page calls `invalidateAll()` and keeps its scroll position; without it,
   the panel reloads the frame.

The preview URL must be a path on the same site (starting with `/`): the admin and the page share
the origin, so no cross-origin trust is involved.

## REST API

| Request | Does |
|---|---|
| `GET /api/pages?draft=true` | latest drafts (needs `readVersions`) |
| `POST /api/pages?draft=true`, `PATCH /api/pages/:id?draft=true` | save without publishing |
| `PATCH …?draft=true&autosave=true` | the same, replacing the last autosave version |
| `POST /api/pages/:id/publish?locale=ar` | publish (`locale=all` for every language) |
| `POST /api/pages/:id/unpublish?locale=ar` | unpublish |
| `GET /api/pages/:id/schedule` | what is [scheduled](rest-api.md#scheduled-publishing), every language (needs `readVersions`) |
| `POST /api/pages/:id/schedule?locale=ar` | set or cancel dates |
| `GET /api/pages/:id/versions?page=1&limit=20` | versions, newest first |
| `GET /api/pages/versions/:versionId?locale=ar` | one version |
| `POST /api/pages/versions/:versionId/restore` | restore |
| `GET/POST /api/globals/:slug/…` | the same for globals (`/publish`, `/unpublish`, `/schedule`, `/versions`, `/versions/:id`, `/versions/:id/restore`) |

## Storage

Drafts live in the collection's normal tables, which always hold each document's latest state.
A collection with drafts also gets a **published copy** (`<table>_published`,
`<table>_published_locales`, `<table>_published_rels`), which holds what visitors see, one row per
published language. Versions are kept in `_<table>_versions` as JSON snapshots. Migrations create
all of these from the config like any other table.

## Limits in this version

- Filtering on `_status` while reading drafts loads the ids of published documents first; fine for
  thousands of documents, slower for very large collections.
- Unpublishing is not recorded as a version.
- Restoring does not run `beforeValidate`/`beforeChange` hooks (the version was valid when saved).
- The history compares a version with the current draft, not two arbitrary versions.
