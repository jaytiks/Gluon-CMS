# Media folders: design

Date: 2026-12-23. Status: approved.

## Goal

Editors can sort the media library into folders, and find files by browsing as well as by searching.

**Success means:**

- an editor can create nested folders, upload into them, and move existing files between them;
- organizing files never changes a file's address, so no page or cached copy breaks;
- deleting a folder deletes everything in it, and never without a confirmation that says how much;
- a site that does not turn folders on behaves exactly as today, with no migration.

**Not in this version:** permissions per folder, folders for collections without uploads, drag and
drop, uploading several files at once, copying files, translated folder names.

## Decisions

| Question | Decision |
|---|---|
| What is a folder? | A record in the database. Each file points to its folder. Files stay where they are in storage. |
| What does deleting a folder do? | Deletes its files and subfolders too, after a confirmation (decided by the user). |
| Is it on by default? | No: `upload: { folders: true }`, because it adds a table and a column. |
| Who may do what? | Follows the access rules of the upload collection. No new access options. |

A path written on each file was rejected: a rename would update every file, and an empty folder could
not exist. Real folders in storage were rejected: a move would change the file's address.

## Using it

```js
{
  slug: 'media',
  upload: { folders: true, mimeTypes: ['image/*', 'application/pdf'] },
  fields: [/* … */]
}
```

Existing files start at the top level. The site then needs a migration (`gluon migrate:create`), or
push in development.

## Data

`folders: true` makes Gluon add two things while it checks the config.

**A collection `<slug>-folders`** (such as `media-folders`), marked `folderOf: '<slug>'` and hidden
from the navigation, dashboard and search:

| Field | |
|---|---|
| `name` | Text, required, trimmed, 1 to 100 characters. |
| `parent` | The folder it is in; empty at the top level. |

**A field `folder`** on the upload collection: a relationship to that collection, empty at the top
level, indexed. The database empties it if the folder's row disappears.

Being an ordinary collection, folders get migrations, backups, generated types, the audit log and the
Local and REST APIs from existing code.

Config errors: `folders` is not a boolean, another collection or global already uses the slug
`<slug>-folders`, or the upload collection has its own field called `folder`. That name is reserved
only when folders are on, so existing sites keep working.

### Rules for folders

Checked on every write, whichever way it arrives:

- Two folders in the same place cannot have the same name, ignoring upper and lower case.
- A folder cannot be moved into itself or into a folder inside it.
- Folders go at most 10 levels deep, counting the subfolders that move along.

Writes to one collection's folders take turns, using the adapter's `lockName`, so two simultaneous
requests cannot get past these checks together. A broken rule is a validation error on `name` or
`parent`.

## Access

| Action | Needs, on the upload collection |
|---|---|
| See folders | `read`, and also either use of the admin panel or `update` |
| Create, rename or move a folder | `update` |
| Move files | `update` on every selected file |
| Delete a folder | `update`, and `delete` on every file in it and its subfolders |

- Media is often public, but folder names may be internal. That is why `read` alone is not enough: a
  visitor or a signed-in customer cannot list folders. A file's `folder` is always just an id, never the folder's details, so a public file cannot reveal a name.
- An access rule that allows only some files (it returns a condition) counts as allowed for the
  folder itself, for people who can use the admin panel. The condition still applies to each file. For
  other accounts it does not count: "customers may change their own files" must not show them folders.
- Folders do not control who can see a file.

## Deleting a folder

**What happens.** The folder, its subfolders at every level and all their files are deleted. For the
files this is the collection's normal delete:

| Collection | Files |
|---|---|
| With `trash` (both apps in this repository) | Go to the trash and can be restored. |
| Without `trash` | Deleted permanently, with their stored files. Links to them are cleared. |

Folders themselves do not go to the trash. A file restored after its folder was deleted returns to
the **top level**. A file that was trashed on its own returns to its folder if that still exists.
Files that were already in the trash stay there and are not counted.

**The confirmation.** Always shown, also for an empty folder. It names the folder and gives the
current totals from the server:

> **Delete "Campaign 2026"?**
> This also deletes 2 subfolders and 34 files. Pages that use these files will no longer show them.
> The files go to the trash, where you can restore them. The folders cannot be restored.
>
> [Cancel] [Delete folder and 34 files]

Without trash, the last two sentences are: "This is permanent. It cannot be undone." An empty folder
gets a short version without totals. Cancel has the focus when the dialog opens.

**Nobody deletes more than they confirmed.** The request carries the totals from the dialog. If they
no longer match, nothing is deleted and the dialog returns with the new totals. The APIs have the same
safeguard: deleting a folder that is not empty without matching totals is refused with a 409 that gives
the current ones.

**All or nothing.** Everything happens in one transaction. If the user may not delete one of the
files, or a hook refuses, nothing is deleted. The message then says that the folder holds files they
may not delete, without saying which. Stored files are removed only after the transaction commits.

**A file added at the last moment** (after the totals were checked) is not deleted: it ends up at the
top level, or its upload is refused because the folder is gone.

Each file runs its `beforeDelete` and `afterDelete` hooks and gets its own audit event
(`content.trash` or `content.delete`). Each folder gets a `content.delete` event.

## Admin panel

### Media list

- **Address:** `?folder=<id>` opens a folder; without it the list shows the top level. Folders can be
  linked, bookmarked and reached with the Back button.
- **Breadcrumbs:** Media › Campaigns › 2026.
- **Folders come first,** by name, above the files in both the grid and the table. They are on every
  page of results and are not part of the file count.
- **Buttons:** "New folder", and inside a folder "Rename", "Move" and "Delete folder". Each opens a
  dialog. Buttons the user has no access for are not shown.
- **Create Media** opens the upload form with the current folder chosen.
- **Search and filters cover the whole library,** from any folder. Subfolders are then hidden, and each
  file shows the path of its folder. Clearing the search returns to the folder.
- **Moving files:** each file has a checkbox. With files selected, a bar shows how many, with "Move
  to…" and "Clear selection". The selection covers the current page of results.
- **Empty folder:** "This folder is empty", with the upload button.
- **Folder that no longer exists:** a message with a link to the top level.

### Elsewhere

- **File edit page:** a "Folder" menu in the sidebar with every folder as a path (`Campaigns › 2026`)
  and "Top level". It saves with the rest of the form. The link back to the list opens the file's folder.
- **Choosing a file** in upload fields and in rich text: a folder menu beside the search box, "All
  folders" by default. One folder means the files directly in it. A file uploaded from here goes into
  the chosen folder.
- **Trash:** unchanged.

English and Arabic, right to left, by keyboard, without axe violations. Results are announced, and
focus moves to a sensible place after a dialog or a move.

### Moving files

A move is an ordinary update of each file's `folder`: hooks, validation and the audit log apply, and
`updatedAt` changes. All selected files move or none do; an error names the file that could not be
saved. A stored file is never touched.

## APIs

```js
const folder = await cms.create({ collection: 'media-folders', data: { name: '2026', parent: campaigns.id } });
await cms.create({ collection: 'media', data: { alt: 'A bottle', folder: folder.id }, file });
await cms.find({ collection: 'media', where: { folder: { equals: folder.id } } });

// Not empty: the totals must match, or nothing is deleted.
await cms.delete({ collection: 'media-folders', id: folder.id, contents: { folders: 2, files: 34 } });
```

REST uses the same collection: `/api/media-folders`, and
`DELETE /api/media-folders/:id?folders=2&files=34`. A refusal is a 409 with
`contents: { folders, files }` in the error. Code with `overrideAccess` skips access checks, not the
totals.

## Parts

| Part | Does |
|---|---|
| `config/sanitize.js`, `config/folders.js` (new) | Checks the option; adds the folder collection, its access and the `folder` field |
| `uploads/folders.js` (new) | Tree logic without a database: paths, descendants, cycles, depth, name clashes |
| `operations/folders.js` (new) | Rules on write, access, totals, deleting with contents |
| `operations/collections.js` | Hands creating, updating and deleting in a `folderOf` collection to the above |
| `http/rest.js`, `local-api.js`, `types.d.ts`, type generation | `contents` on delete |
| `admin/load.js`, `list-query.js`, `actions.js` | The open folder and its breadcrumbs; actions for folders and moves; folder in picker search |
| `ui/` | Folder cards and rows, breadcrumbs, dialogs, selection bar, folder menu, translations |

Outside the package: `folders: true` in `apps/dev` and `apps/example`, SQLite and Postgres migrations
for the example, and docs (`media`, `config`, `admin`, `local-api`, `rest-api`, `roadmap`) with their
HTML.

## Testing

- **Unit:** tree logic; config errors; no change to the tables when folders are off.
- **Operations** (SQLite and Postgres): the folder rules, also with simultaneous writes; each row of
  the access table; that visitors and customers cannot read folder names, directly or by filtering
  files on them.
- **Deleting:** with and without trash; nested; wrong or missing totals; one file the user may not
  delete; a hook that refuses; stored files kept after a rollback; restoring afterwards.
- **Large folder:** delete 1,000 files in one go and measure it. On SQLite other writes wait
  meanwhile. If they reach their timeout, stop and revisit "all or nothing" with the user.
- **Browser:** create, upload into, move, search, choose an image by folder, delete with
  confirmation, cancel; keyboard, Arabic and axe.
- **Migrations:** the example's existing database upgrades with its files at the top level.
