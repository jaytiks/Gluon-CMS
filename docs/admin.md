# Admin panel

The admin panel is generated from `cms.config.js`. It lives inside your SvelteKit app at
`/admin` (change it with `routes.admin`), uses the same Local API as your own code, and so
applies the same validation, access control and hooks.

It has sign-in with optional two-factor authentication, password reset, a dashboard, list views,
edit forms for every field type (including rich text, uploads, relationships and blocks), globals, a
media library with [folders](#media-folders), an account page (sessions, API keys) and an Arabic
(right-to-left) interface. Collections can also have [search](search.md), a [trash](config.md#trash),
and [drafts](drafts.md) with publishing per language, scheduled publishing, version history and live
preview. For content languages, see [Localization](localization.md).

## Mounting it

Gluon needs SvelteKit 3 and Svelte 5. Three files, after the hook from
[getting started](getting-started.md#3b-add-the-hook-and-the-rest-api-route):

```js
// src/routes/(cms)/admin/[...path]/+page.server.js
export { load, actions } from 'gluon-cms/sveltekit/admin';
```

```svelte
<!-- src/routes/(cms)/admin/[...path]/+page.svelte -->
<script>
  import { Admin } from 'gluon-cms/admin';
  let { data, form } = $props();
</script>

<Admin {data} {form} />
```

The `(cms)` folder is a SvelteKit route group: it does not appear in the URL. Put your site's
pages and their layout in a sibling group, `src/routes/(site)/`, so the site's header, footer and
styles do not wrap the admin panel. The panel's styles are scoped to `.g-admin` and do not leak
into your site.

**Running behind adapter-node:** set the `ORIGIN` environment variable to the site's public URL
(`ORIGIN=https://example.com node build`), or configure `PROTOCOL_HEADER` and `HOST_HEADER` if a
proxy sets them. Without it, SvelteKit cannot tell that a form was posted from your own site and
refuses every admin form with "Cross-site POST form submissions are forbidden" (403).

**Uploads:** adapter-node refuses request bodies over 512 KB by default, which stops file uploads
from the panel. Set `BODY_SIZE_LIMIT` a little above your largest `maxFileSize`
(`BODY_SIZE_LIMIT=25M`). See [media.md](media.md#deploying).

## Editing linked documents, files, rich text and blocks

- **Relationship and upload fields** list the chosen documents (each opens its own edit page in a
  new tab) with a search box below: type to search, <kbd>↓</kbd>/<kbd>↑</kbd> to move through the
  results, <kbd>Enter</kbd> to choose. Only documents the editor may read, and that the field's
  `filterOptions` allow, are offered. Upload fields show thumbnails and an **Upload new** button
  that uploads a file in a dialog without leaving the page.
- **Upload collections** have a file chooser (with drag and drop), a preview, and the focal point:
  click the image or use the two sliders. Their list is a grid of thumbnails, or a table. They can have
  [folders](#media-folders).
- **Rich text** has a toolbar with only what the field's `features` allow. The editor loads when
  the field is shown, so pages without rich text never download it. Links open a dialog: a web
  address (checked: `javascript:` and similar are refused) or a document chosen with a search
  box. **Insert image or file** picks from, or uploads to, the allowed upload collections.
- **Blocks** work like array rows; **Add block** asks which kind (with each block's description).

## Collection options

| Option | Default | Notes |
|---|---|---|
| `admin.useAsTitle` | `title` if there is one, else `id` | Names an entry in lists, headings and breadcrumbs. |
| `admin.defaultColumns` | the title, up to 3 more simple fields, `updatedAt` | List columns, by field name. |
| `admin.listSearchableFields` | `[useAsTitle]` | Fields the list's search box looks in (`like`, any of them). With [`search`](search.md) it also finds words in the indexed text. |
| `admin.group` | "Collections" | Navigation heading. String or `{ en, ar }`. |
| `admin.description` | — | Shown under the list heading. |
| `admin.hidden` | `false` | Leave the collection out of the navigation and dashboard. |
| `admin.pagination` | `{ defaultLimit: 25, limits: [10, 25, 50, 100] }` | Page sizes offered in the list. |
| `defaultSort` | `-createdAt` | The list's initial sort. |

Globals take `admin.group`, `admin.description` and `admin.hidden`.

## Field options

| Option | Notes |
|---|---|
| `admin.description` | Help text under the label, linked to the input with `aria-describedby`. |
| `admin.placeholder` | Placeholder text. Do not use it instead of a label or description. |
| `admin.position` | `'sidebar'` puts the field in the edit form's side column. |
| `admin.readOnly` | Shown, not editable. The server still accepts writes from code; use field `access` to refuse them. |
| `admin.hidden` | Not shown, and not sent to the browser. |
| `admin.width` | Inside a `row`: a CSS width such as `'50%'`. Fields share the line on wide screens and stack on narrow ones. |
| `admin.condition` | Show the field only when sibling data matches (below). Hidden fields keep their values. |
| `admin.step` | Number fields: the step for the keyboard arrows. |
| `admin.rows` | Textarea: visible lines. |
| `admin.date.pickerAppearance` | `dayOnly` (default), `dayAndTime` or `timeOnly`. Stored as ISO 8601 UTC; `dayAndTime` is shown and entered in the editor's local time. |
| `admin.initCollapsed` | Arrays and collapsibles: start closed. |

### Conditions

Conditions are data, not functions, so the browser and the server read them the same way. They
refer to sibling fields (fields in the same group, array row or block):

```js
{ name: 'url', type: 'text', admin: { condition: { field: 'kind', equals: 'external' } } }
{ name: 'note', type: 'text', admin: { condition: { or: [
  { field: 'status', in: ['draft', 'review'] },
  { field: 'featured', equals: true }
] } } }
```

Operators: `equals`, `notEquals`, `in`, `exists` (`true` or `false`), combined with `and` / `or`.
The config check refuses conditions that name a field that is not a sibling.

## Access in the panel

- **Who may use it:** `access.admin` on the admin user collection (`admin.user`). Default: any
  signed-in user of that collection. Others see "No access".
- **Collections and globals:** the panel hides what the user cannot do (no "Create" button
  without `create` access, no Delete without `delete` access, no trash without it, read-only forms without `update`).
  An access function that returns a filter is checked against the open document.
- **Fields:** a field whose `access.read` refuses is not shown; one whose `access.update` (or
  `create`) refuses is shown read-only. Inside arrays and blocks, a field's rule is evaluated
  once with the whole document, not once per row.
- Hiding a control is a convenience. Every save goes through the Local API as the signed-in user,
  which checks access again.

## Search

When a collection has [`search`](search.md), every page of the panel has a search box in its header.
<kbd>/</kbd> moves to it, unless you are typing in a field. It works without JavaScript.

The results page (`/admin/search`) lists what was found, best match first, 20 a page: the title and a
piece of the text with the words marked, the collection, and the status where there are drafts. You can
narrow it to one collection. It searches in the content language you are using, the latest drafts where
you may read them, and only collections you may read and the panel does not hide. Each result opens its
edit page.

In these collections the search box of the list, the trash and the relationship pickers also finds
words anywhere in the indexed text, in addition to `admin.listSearchableFields`.

## Media folders

In upload collections with [`folders`](media.md#folders):

- The list shows the folders first, then the files in the open folder. The path at the top leads back.
  Each folder has its own address, so it can be bookmarked.
- **New folder** makes one in the open folder. Inside a folder there are also **Rename**, **Move** and
  **Delete folder**.
- **Delete folder** deletes everything in it too. It says how many folders and files that is, and whether
  the files can be restored, before anything happens. If someone changes the folder meanwhile, it asks
  again with the new numbers.
- **To move files,** tick them and choose **Move to…**. You can also change **Folder** on a file's own page.
- **Create** opens the form with the open folder chosen.
- **Searching and filtering** look in every folder and show where each file is. **Clear search** goes back
  to the folder you were in.
- Upload fields and **Insert image or file** have a folder menu beside the search box. **Upload new** puts
  the file in the folder chosen there.

People without `update` access see the folders without the buttons.

## Trash

In collections with [`trash`](config.md#trash), deleting can be undone.

- The edit view's button is **Move to trash**. The entry disappears from the site and the lists.
- The list has a link **Trash (n)**, shown to people who may read the trash (`read` and `delete`
  access and, with drafts, `readVersions`).
- The trash page (`/admin/collections/<collection>/trash`) lists entries with the date they were
  deleted, newest first, with search and pages. It says after how many days they are removed, if
  `retentionDays` is set.
- **Restore** brings an entry back as it was: what was published is live again.
- **Delete permanently** asks first and cannot be undone. It removes the entry, its versions and its
  files, and clears links to it.
- If someone else restored or deleted the entry in the meantime, you are told and nothing else
  happens.
- If someone moves an entry to the trash while you are editing it, your save is refused and says so.
  Your changes stay on the page, so you can save again once the entry is restored.
- Fields that link to an entry in the trash show **In the trash**, without its content. The link is
  kept, and the form can be saved.

## Rebuilding a static site

When the config has [`rebuild`](deployment.md#static-sites-rebuild-when-content-changes), the
dashboard shows a *Website* section. The site follows content changes by itself; the button acts at
once, for example to retry after a failure.

- With a deploy hook (`url` or `trigger`) the button is **Rebuild site**. It requests a build.
- With `inApp` the button is **Update site**. It renders the static pages again and reports when that
  has finished. If it fails, visitors still see the previous version and Gluon tries again. The
  button is disabled on a server not started with `gluon start`, without `ORIGIN`, or with a build
  Gluon does not support; the section and the server log say what to do.

The section shows how many changes are waiting and the time and result of the last attempt. It is
shown to users allowed by `rebuild.access` (default: anyone who may update content that triggers
rebuilds), and each press is recorded in the audit log as `site.rebuild`.

## Drafts, history and preview

On collections and globals with `versions.drafts` the edit view has **Save draft** and **Publish
‹language›** buttons, a status per language, "More publishing options" (publish all, unpublish),
a **Version history** link, with `versions.drafts.schedule` a [**Schedule**](#scheduled-publishing)
section and, with `admin.livePreview`, a **Live preview** button that opens
the page beside the form. Lists get a Status column and filter. Users without `readVersions` see
only what is published, without these controls. Details: [drafts.md](drafts.md).

## Scheduled publishing

With [`versions.drafts.schedule`](drafts.md#scheduled-publishing), the edit view of an existing
document or global has a **Schedule** section beside the publish buttons.

- **Publish on** and **Take off the site on** take a date and time in your own time zone, which the
  panel names. On a site with several languages choose the language you are editing or **All
  languages**. **Save and schedule** saves the draft and then sets the dates. A date left empty is
  cancelled for that choice if the form showed one; otherwise nothing changes for it.
- What is planned is listed above, per language, with a **Cancel** button for each. The latest
  saved draft is what gets published, so later saves are included.
- If the draft could not be published as it is now, a warning lists why. The dates are still saved.
- A failed entry is shown as an error with its reasons. Fix the draft and schedule it again, or
  cancel it.
- Publishing or unpublishing by hand removes the matching planned entry.
- Lists show **Scheduled ‹date›**, **Until ‹date›** or **Scheduling failed** beside the status, for
  the language listed.

A new document has to be saved once before it can be scheduled. The section and the **Cancel**
buttons are part of the edit form, so they need `update`; users without `readVersions` see neither
them nor the marks in lists.

## When two people edit the same entry

The second save never silently undoes the first. If someone else saved the document or global
after you opened it, your save is refused and nothing is written. The panel then shows **This was
changed while you were editing**:

- who saved and when (the name is shown only for entries with versions, and only if you may read
  them and the user; otherwise it says *Someone*);
- the fields that changed since you opened it;
- apart from those, the fields you changed too.

| Button | Does |
|---|---|
| **Save my changes** | Takes the latest version, puts your changed fields on top of it, and saves. Fields you did not change keep the other person's values. |
| **Discard mine and load the latest** | Shows the latest version and drops your changes, including a chosen file and a typed password. |

If you close the dialog, your text stays in the form. A banner with a **Review changes** button
stays above it, and saving again opens the dialog again.

- **Other languages.** If the other person changed only another language, you are not asked. The
  panel saves again by itself. If this keeps happening, it shows an error message.
- **Autosave.** No dialog opens while you type. Autosave pauses and the banner appears. Choose
  **Review changes** to go on.
- **Arrays, blocks and rich text** are kept whole. They are not merged inside: if you both changed
  one, yours replaces theirs. Fields in a group are compared one by one.
- **No locking.** Nobody is stopped from opening an entry, and the panel does not show who else is
  editing it. You find out when you save.
- **Editors who may not see drafts** (`update` without `readVersions`) see the published version, so a
  newer draft by someone else is not shown to them, and their save replaces it.
- The check is made when a form is saved. Delete, unpublish and restore are not checked.

Code and API clients can ask for the same check: see
[Local API](local-api.md#refusing-to-overwrite-a-newer-change) and
[REST API](rest-api.md#refusing-to-overwrite-a-newer-change).

## Interface language

The button in the header (and on the sign-in pages) switches the panel between English and
Arabic; Arabic is laid out right to left. Your own labels are shown as written, so give them as
`{ en, ar }`. Details: [localization.md](localization.md#the-admin-panel-in-arabic).

## Appearance

The appearance selector in the header and on sign-in pages lets you choose **Light**, **Dark**,
or **System** (the default, which follows your device settings). The choice stays in your browser
across visits and only changes the admin panel, not the public site or its live preview.

## Accounts

- **First account:** on an empty database every admin URL leads to "Create the first account".
  The server creates it with `overrideAccess` and, when the collection has a `roles` select
  field, gives it every role (or the first, if the field takes one value). The form hides
  `roles` for this reason.
- **Account page** (`/admin/account`): sign out your other sessions, and create or revoke API
  keys when the collection has `auth.apiKeys`. A new key is shown once. API keys can only be
  managed from a signed-in browser session, never with another API key.
- **Two-factor authentication** (details in [auth.md](auth.md#two-factor-authentication)):
  - *Signing in:* after a correct password, accounts with two-factor authentication get a second
    page (`/admin/login/verify`) asking for the 6-digit code from the authenticator app, or a
    recovery code. The pending sign-in is kept in a short-lived `HttpOnly`, `SameSite=Strict`
    cookie (`__Host-gluon_mfa` over HTTPS), which is not a session. A password reset leads to the
    same page.
  - *Setting it up* (`/admin/account/two-factor`, linked from the account page): **Start setup**
    shows a link that opens the authenticator app on a phone and the setup key to type in
    otherwise (there is no QR code: Gluon adds no dependency to draw one); a valid code turns it
    on; the ten recovery codes are then shown once, with a copy button.
  - *Account page:* how many recovery codes are left, **Generate new recovery codes** (needs an
    app code) and **Turn off two-factor authentication** (needs the password and a code).
  - *Required* (`auth.mfa.required`): a covered user who has not set it up is sent to the setup
    page from every admin URL, and every other admin action is refused, until they do.
- **Another user's page** (for users allowed to update it): unlock an account locked after too
  many failed sign-ins, and sign out all its sessions. Admins (`auth.mfa.isAdmin`) can also
  **Reset two-factor authentication** for someone who lost their phone and recovery codes; it
  also signs them out everywhere.
- Changing your own password or email address asks for your current password. A new password keeps your
  current session and ends the others.

## Keyboard

The panel works without a mouse:

| Keys | Where | Does |
|---|---|---|
| <kbd>Tab</kbd> first | any page | "Skip to main content" link |
| <kbd>/</kbd> | any page with search | Move to the search box (not while typing) |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>S</kbd> | edit forms | Save (with drafts: save a draft; publishing is always a click) |
| <kbd>Enter</kbd> | date inputs under **Schedule** | Save and schedule |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | tabs | Move between tabs (reversed in right-to-left) |
| <kbd>Enter</kbd> / <kbd>Space</kbd> | array and block row buttons | Move up/down, duplicate, remove; focus follows the row |
| <kbd>↓</kbd> <kbd>↑</kbd> <kbd>Enter</kbd> <kbd>Esc</kbd> | search boxes in relationship and upload fields | Move through results, choose, close the list |
| <kbd>Tab</kbd>, then <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | rich text toolbar | The toolbar is one Tab stop; arrows move between its buttons |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>B</kbd>, <kbd>I</kbd>, <kbd>U</kbd>, <kbd>Z</kbd> | rich text | Bold, italic, underline, undo (Tiptap's standard shortcuts) |
| <kbd>←</kbd> <kbd>→</kbd> <kbd>Home</kbd> <kbd>End</kbd> | focal point sliders | Move the focal point |
| <kbd>Esc</kbd> | dialogs | Close; focus returns to the button that opened it (to the editor after inserting a link) |

After a failed save, focus moves to a summary of the errors; each links to its field, opening the
tab, collapsible or array row that holds it.

Leaving a form with unsaved changes asks first.

## JavaScript

Sign-in (including the two-factor code step and setup), password reset and sign-out work without
JavaScript. Edit forms need it: they send the
whole document as JSON so arrays, groups and conditions round-trip exactly.

## What it is tested with

The browser tests of `apps/example` edit, preview, publish, search and restore entries in the panel, in
Chrome at desktop size against a production build. They do not cover every view or a tablet size, and
their axe-core checks are of the public site, not the panel. Screen reader testing (VoiceOver, NVDA) is
still to do.
