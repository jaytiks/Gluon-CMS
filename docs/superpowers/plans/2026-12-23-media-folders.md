# Media Folders Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editors can sort uploads into nested folders, and delete a folder with everything in it after a confirmation.

**Architecture:** `upload: { folders: true }` makes the config sanitizer add an ordinary, hidden collection `<slug>-folders` and a `folder` relationship on the upload collection. Built-in hooks on that collection enforce the folder rules; deleting goes through a new operation that deletes the contents in one transaction. The panel adds folders to the existing list, edit form and file pickers.

**Tech Stack:** Plain JavaScript with JSDoc, Svelte 5 runes, SvelteKit form actions, Drizzle (SQLite and Postgres), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-media-folders-design.md`

## Global Constraints

- Without `folders: true` nothing changes: same tables, same generated types, no migration.
- No new dependencies.
- Folder names: trimmed, 1 to 100 characters, unique within their parent ignoring case. At most 10 levels.
- Organizing never changes a file's stored name or address.
- A folder that is not empty is deleted only with matching totals, all or nothing.
- Folder names are never visible to visitors or signed-in customers.
- Every interface text in English (`ui/i18n.js`) and Arabic (`ui/i18n-ar.js`); server messages shown in the panel also in `ui/messages-ar.js`. Logical CSS properties only. No axe violations.
- Work on branch `media-folders`, one commit per task. Do not push or merge.
- Commands: `npx -y pnpm@10 …`. Unit tests: `npx -y pnpm@10 exec vitest run <file>`. Types: `npx -y pnpm@10 typecheck`. Redirect output to a file before `head`/`tail`, so that the exit code is the check's own.
- Postgres tests: a throwaway server from Postgres.app on port 54329, with `GLUON_TEST_DB=postgres GLUON_TEST_PG_URL=…`. Stop and delete it afterwards.

## Review Focus

1. **A public page that shows an image in a folder:** still 200. Reading fills in linked documents and fails with 403 when one is forbidden, so `folder` must stay a bare id (Task 1).
2. **A file is added to the folder while the confirmation is open:** nothing is deleted, the new totals are shown (Tasks 3 and 6).
3. **An old link or Back button to a deleted folder:** a message with a link to the top level, not an error page (Tasks 4 and 5).
4. **Names that differ only by spaces or case, and Arabic names:** `" Logos "` clashes with `"logos"`; Arabic names save and sort (Task 2).
5. **Moving an old file that no longer passes validation** (such as a missing alt text): nothing moves and the message names the file (Task 4).

## File Structure

| File (under `packages/gluon-cms/src/`) | Responsibility |
|---|---|
| `uploads/folders.js` (new) | Pure, browser-safe tree functions |
| `config/folders.js` (new) | Builds the folder collection's config and the `folder` field |
| `operations/folders.js` (new) | Folder rules, totals, deleting with contents |
| `admin/folders.js` (new) | Folder lists for the panel; the folder actions |
| `ui/FolderBar.svelte` (new) | Breadcrumbs and folder buttons |
| `ui/FolderDialog.svelte` (new) | Create, rename, move a folder, or move files |
| `ui/FolderDeleteDialog.svelte` (new) | The confirmation |
| `ui/FolderSelect.svelte` (new) | Menu of folders as paths |
| `ui/fields/FolderField.svelte` (new) | The `folder` field in the edit form |

---

### Task 1: Config, data and access

**Files:**
- Create: `uploads/folders.js`, `config/folders.js`
- Modify: `config/sanitize.js` (`UPLOAD_KEYS`, `sanitizeUpload`, `sanitizeCollection`, `sanitizeConfig`), `operations/read.js` (`populate`), `typegen/generate.js`, `types.d.ts`
- Test: `packages/gluon-cms/test/folders.test.js` (new)

**Interfaces:**
- Produces, in `uploads/folders.js` (`Folder` is `{ id: string, name: string, parent: string | null }`):
  - `MAX_DEPTH = 10`, `NAME_MAX = 100`
  - `folderPath(folders: Folder[], id: string | null): Folder[]` (top first, `[]` for null or unknown ids, stops on a cycle)
  - `descendantIds(folders: Folder[], id: string): string[]` (without `id`, deepest last)
  - `childrenOf(folders: Folder[], id: string | null): Folder[]` (sorted by name with `localeCompare`, numeric)
  - `folderOptions(folders: Folder[], exclude?: Set<string>): { id: string, label: string }[]` (labels like `Campaigns › 2026`, in tree order)
  - `sameName(a: string, b: string): boolean` (trimmed, NFC, lower case)
- Produces, in `config/folders.js`: `folderSlug(slug): string`, `folderCollectionInput(uploadCollectionInput): object`, `folderField(slug): object`
- Produces config: `collection.upload.folders: boolean`; on the generated collection `folderOf: string`; on the field `folderField: true`

- [ ] **Step 1: Write failing tests for the tree functions**

```js
const tree = [
  { id: 'a', name: 'Campaigns', parent: null },
  { id: 'b', name: '2026', parent: 'a' },
  { id: 'c', name: 'Spring', parent: 'b' },
  { id: 'd', name: 'Logos', parent: null }
];
expect(folderPath(tree, 'c').map((f) => f.id)).toEqual(['a', 'b', 'c']);
expect(folderPath(tree, 'gone')).toEqual([]);
expect(folderPath([{ id: 'x', name: 'X', parent: 'x' }], 'x')).toHaveLength(1);
expect(descendantIds(tree, 'a')).toEqual(['b', 'c']);
expect(childrenOf(tree, null).map((f) => f.name)).toEqual(['Campaigns', 'Logos']);
expect(folderOptions(tree, new Set(['b', 'c']))).toEqual([{ id: 'a', label: 'Campaigns' }, { id: 'd', label: 'Logos' }]);
expect(folderOptions(tree)[2]).toEqual({ id: 'c', label: 'Campaigns › 2026 › Spring' });
expect(sameName(' Logos ', 'logos')).toBe(true);
```

- [ ] **Step 2: Write failing tests for the config**

  - `upload: { folders: 'yes' }` → problem `upload.folders`: `must be true or false.`
  - A collection or global that already uses `media-folders` → problem on `upload.folders`: `needs the slug "media-folders", which is already used.`
  - An own field `folder` with folders on → problem: `"folder" is reserved in upload collections with folders.` With folders off it is accepted.
  - With folders off: `buildTableModel(config)` has no `media_folders` table and `media` no `folder_id` column; `generateTypes` output has no `MediaFolder`.
  - With folders on: both exist, `folder_id` references `media_folders` with `set null` and has an index; the generated collection has `folderOf: 'media'`, `admin.hidden: true`, `rebuild: false`, `defaultSort: 'name'`, no trash and no search; the generated type of `Media.folder` is `string | null`.

- [ ] **Step 3: Write failing tests for reading**

  Setup used by all of `folders.test.js`: `users` with auth (roles `admin`, `editor`, `viewer`), `customers` with auth, `media` with `folders: true`, `trash: true`, `read: anyone` and the other access `isEditor`, `files` the same without trash, and `pages` with an upload field to `media`. All `users` may use the panel.

  - A visitor's `cms.findByID({ collection: 'media', id, depth: 2 })` for a file in a folder succeeds and `doc.folder` is the id string. The same through a page's upload field, and with `overrideAccess: true`.
  - `cms.find({ collection: 'media-folders' })` throws `Forbidden` for a visitor and for a customer; it works for an editor and a viewer.
  - `where: { 'folder.name': { equals: 'Logos' } }` on `media` throws `QueryError` for a visitor.
  - `where: { folder: { equals: id } }` and `{ folder: { exists: false } }` return the right files.
  - Creating a folder throws `Forbidden` for a viewer and works for an editor. It also works for a user whose `update` rule returns a condition.

- [ ] **Step 4: Run** `npx -y pnpm@10 exec vitest run packages/gluon-cms/test/folders.test.js`. Expected: FAIL (module not found).

- [ ] **Step 5: Implement `uploads/folders.js`** with the signatures above. No imports from server code.

- [ ] **Step 6: Implement `config/folders.js` and use it in `sanitize.js`**

  - `sanitizeConfig` inserts each `folderCollectionInput(c)` into the list of collection inputs just before `c`, after the slug check, and registers it in `collectionInputs`. It passes through `sanitizeCollection`, which sets `folderOf` from an internal argument. `folderOf` must not become a key that users can set.
  - Fields: `name` (text, required, `maxLength: 100`) and `parent` (relationship to itself). `useAsTitle: 'name'`. Labels: "Folder"/"Folders", "مجلد"/"المجلدات".
  - `folderField(slug)` is added next to `uploadFields(upload)`: `{ name: 'folder', type: 'relationship', relationTo: folderSlug(slug), hasMany: false, polymorphic: false, localized: false, folderField: true, label: { en: 'Folder', ar: 'المجلد' }, admin: { position: 'sidebar' } }`.
  - Access, where `rule(name)` is the upload collection's own access function called with `{ req, user }`, and a returned condition counts as allowed:

    ```js
    read:   user && rule('read') && (rule('update') || canUseAdmin(req.cms, user))
    create, update, delete: rule('update')
    ```

    A missing user is refused only for `read`. `canUseAdmin` comes from `admin/permissions.js`.

- [ ] **Step 7: Never fill in the folder.** In `populate`, skip fields with `folderField`. In `generate.js`, write their type as `string | null`.

- [ ] **Step 8: Run** the new tests, then the whole suite and `typecheck`. Expected: PASS.

- [ ] **Step 9: Commit** `Media folders: the option, its collection and who may see it`

---

### Task 2: Folder rules

**Files:**
- Create: `operations/folders.js`
- Modify: `config/folders.js` (hooks)
- Test: `packages/gluon-cms/test/folders.test.js`

**Interfaces:**
- Consumes: Task 1's tree functions, `folderOf`
- Produces, in `operations/folders.js`:
  - `trimFolderName({ data })`, a `beforeValidate` hook
  - `checkFolder({ data, req, collection, id })`, a `beforeChange` hook
  - `lockFolders(cms, slug: string, tx)`, where `slug` is the folder collection's
  - `readFolders(cms, slug: string, tx?): Promise<Folder[]>`, all folders, without access checks

- [ ] **Step 1: Write failing tests.** Each expects a `ValidationError` with this exact path and message:

| Case | Path | Message |
|---|---|---|
| `" logos "` beside `"Logos"`, at the top and inside a folder | `name` | `A folder with this name already exists here.` |
| Only spaces | `name` | `This field is required.` |
| 101 characters | `name` | the existing `maxLength` message |
| Moving a folder into itself, or into a grandchild | `parent` | `A folder cannot be moved into itself.` |
| Creating an 11th level; moving a 2-level folder into the 9th level | `parent` | `Folders can be at most 10 levels deep.` |

  These must succeed: the same name under another parent; renaming `Logos` to `LOGOS`; saving a folder unchanged; an Arabic name; moving a 2-level folder into the 8th level. A stored `" Logos "` reads back as `"Logos"`.

- [ ] **Step 2: Write a failing test for simultaneous writes.** `Promise.allSettled` of five creates with the same name: exactly one succeeds. Two moves at once, A into B and B into A: exactly one succeeds.

- [ ] **Step 3: Run.** Expected: FAIL.

- [ ] **Step 4: Implement.** `checkFolder` takes the lock first (`cms.adapter.lockName({ name: 'gluon:folders:' + slug, tx })`), then reads the folders and checks names, cycle and depth, in that order. It runs inside the write's transaction, so use `req.transaction`.

- [ ] **Step 5: Run** the file on SQLite and on Postgres. Expected: PASS on both.

- [ ] **Step 6: Commit** `Media folders: names, nesting and simultaneous changes`

---

### Task 3: Deleting a folder with its contents

**Files:**
- Modify: `operations/folders.js`, `operations/collections.js` (`deleteDoc`), `errors.js`, `index.js`, `http/rest.js`, `types.d.ts`
- Test: `packages/gluon-cms/test/folders.test.js`, `packages/gluon-cms/test/rest.test.js`

**Interfaces:**
- Produces, in `errors.js` and exported from `index.js`: `class FolderNotEmpty extends GluonError`, status 409, `code: 'folder_not_empty'`, `contents: { folders: number, files: number }`, message `This folder is not empty, or its contents have changed. Nothing was deleted.`
- Produces, in `operations/folders.js`:
  - `folderContents(cms, { collection, id, user, req? }): Promise<{ folders: number, files: number }>`. Throws `Forbidden` with `This folder holds files you may not delete.`, or `NotFound`.
  - `deleteFolder(cms, args)`, where `args` are those of `cms.delete` plus `contents?: { folders: number, files: number }`
- `deleteDoc` begins with: `folderOf` collections go to `deleteFolder`. Its present body moves to an exported `deleteOne(cms, args)`, which `deleteFolder` uses for the folder rows.

- [ ] **Step 1: Write failing tests for the safeguard.** Folder A holds subfolder B; A has 2 files, B has 1.

  - Without `contents`, with `{ folders: 1, files: 2 }`, and with `{ folders: 0, files: 3 }`: rejects with `FolderNotEmpty` and `err.contents` equal to `{ folders: 1, files: 3 }`. Everything still exists. The same with `overrideAccess: true`.
  - With `{ folders: 1, files: 3 }`: resolves with A's document; A, B and the 3 files are gone from `find`.
  - An empty folder is deleted without `contents`.
  - `contents: 'all'` or `{ folders: -1, files: 0 }` → `GluonError` 400, `contents must be { folders, files }, both whole numbers.`

- [ ] **Step 2: Write failing tests for the results**

  - `media` (trash): the 3 files are in the trash with their stored files; `cms.restore` on one gives `folder: null`. A file trashed by itself before returns to its folder while that exists. Files already in the trash are not counted.
  - `files` (no trash): the documents are gone and storage is empty, sizes included; a page's upload field to one of them is `null`.
  - One file the user may not delete, in B (a `delete` rule returning a condition): `Forbidden` with the message above, nothing deleted.
  - A user who may update but not delete: `Forbidden` for a folder with files, success for an empty one.
  - `beforeDelete` throws on the third file: everything still exists, and so does every stored file.
  - Hooks run once per file. Audit events: 3 × `content.trash` (or `content.delete`) and 2 × `content.delete` for `media-folders`.

- [ ] **Step 3: Write failing REST tests**

  - `DELETE /api/media-folders/:id` → 409 with `errors[0]` equal to `{ message, code: 'folder_not_empty', contents: { folders: 1, files: 3 } }`.
  - `DELETE /api/media-folders/:id?folders=1&files=3` → 200, `message: 'Deleted.'`
  - A visitor → 403, without totals.

- [ ] **Step 4: Run.** Expected: FAIL.

- [ ] **Step 5: Implement `deleteFolder`**, in this order, all in `withTransaction`:

  1. Folder access, with the same rule as `update`.
  2. `lockFolders`, then `readFolders`; an unknown id → `NotFound`.
  3. Ids of the files (not in the trash) in the folder and its descendants. When there are any, count them again with the user's `delete` condition; fewer → `Forbidden`.
  4. Compare with `contents` → `FolderNotEmpty`.
  5. `cms.delete({ collection: folderOf, id, req, user, session, overrideAccess })` for each file, in id order. Turn `Forbidden` and `NotFound` from it into the `Forbidden` above; let every other error through.
  6. `deleteOne` for the folder rows, deepest first, with `overrideAccess: true` and the same `req`.

  The database's `set null` takes care of files in the trash and of files that arrive after step 3. `folderContents` shares steps 1 to 3.

- [ ] **Step 6: Implement** the REST parameters (`toInt`; both or neither, else 400) and `contents` in `errorResponse`, and the types.

- [ ] **Step 7: Run** on SQLite and Postgres. Expected: PASS on both.

- [ ] **Step 8: Measure a large folder.** With a scratch script on a SQLite **file**, delete a folder of 1,000 files, for `media` and for `files`, while another write is sent halfway. Record both times in the commit message. SQLite's default wait is 5,000 ms (`busyTimeout`). **If a delete takes longer than 4 seconds or the other write fails, stop and report the numbers to the user** before continuing; the spec requires it.

- [ ] **Step 9: Commit** `Media folders: deleting a folder deletes what is in it, once confirmed`

---

### Task 4: Admin server

**Files:**
- Create: `admin/folders.js`
- Modify: `admin/load.js`, `admin/list-query.js`, `admin/actions.js`, `admin/context.js` (`toFailure`), `admin/client-config.js`
- Test: `packages/gluon-cms/test/admin-folders.test.js` (new, set up like `admin-trash.test.js`)

**Interfaces:**
- Consumes: `folderContents`, `FolderNotEmpty`, tree functions
- Produces client config: `collection.upload.folders: boolean`, `collection.folderOf: string | null`, `field.folderField: true`
- Produces load data:
  - `gluon.folders: Record<string, Folder[]>`, keyed by upload collection, for the views `list`, `edit`, `global` and `account`. Only collections whose folders the user may read.
  - View `list`: `folder: null | { id: string | null, missing: boolean, searching: boolean, canManage: boolean }`; null for collections without folders.
- Produces actions, posted from the list route (404 elsewhere):

| Action | Form fields | Result |
|---|---|---|
| `saveFolder` | `id` (empty: create), `name?`, `parent?` (empty: top level) | `{ action, folder: Folder, created: boolean }` |
| `folderContents` | `id` | `{ action, contents }` |
| `deleteFolder` | `id`, `folders`, `files` | `{ action, deleted: true, trashed: boolean, parent: string \| null, contents }`, or 409 with `{ action, message, contents }` |
| `moveFiles` | `id` (repeated, 1 to 100), `folder` (empty: top level) | `{ action, moved: number }` |

- [ ] **Step 1: Write failing tests for `load`**

  - No `?folder`: only files without a folder. `?folder=<id>`: only files directly in it. `totalDocs` counts files only.
  - `?folder=<id>&q=…`, and the same with a filter: files from every folder, `searching: true`, `folder.id` kept.
  - `?folder=gone`: `folder.missing` is true, `result` is null and there is no error.
  - `canManage` is false for a viewer.
  - `/collections/media/create?folder=<id>`: `doc.folder` is that id; an unknown id is ignored.
  - `/collections/media-folders` and `/collections/media-folders/<id>`: view `notFound`.

- [ ] **Step 2: Write failing tests for the actions**

  - Create, rename and move a folder; a name clash is a 400 with the error on `name`.
  - `deleteFolder` with old totals: 409 with the current `contents`, nothing deleted. With the right totals: `trashed: true` and the parent's id.
  - `moveFiles` moves two files, runs their hooks and keeps `filename`. With one file the user may not update, neither moves.
  - `moveFiles` with a file whose required `alt` is empty in the database (written with `cms.adapter`): 400, neither moves, and the message is `"old.png" could not be moved: This field is required.`
  - 101 ids: 400 `Move at most 100 files at a time.` No ids: 400 `Choose at least one file.`
  - Without a session: 401.

- [ ] **Step 3: Write failing tests for the picker.** The `search` action takes `folder`: missing means all folders, an id means the files directly in it. It is combined with the field's `filterOptions`, and ignored for collections without folders.

- [ ] **Step 4: Run.** Expected: FAIL.

- [ ] **Step 5: Implement.** `readListQuery` keeps its result; the folder condition is added in `load.js`, and only when neither `q` nor filters are set. `moveFiles` updates in id order inside `cms.transaction`. `toFailure` adds `contents` for `FolderNotEmpty`.

- [ ] **Step 6: Run** the new file and all `admin*.test.js`. Expected: PASS.

- [ ] **Step 7: Commit** `Media folders: loading and actions for the admin panel`

---

### Task 5: Browsing and organizing in the list

**Files:**
- Create: `ui/FolderBar.svelte`, `ui/FolderDialog.svelte`, `ui/FolderSelect.svelte`
- Modify: `ui/views/List.svelte`, `ui/context.js`, `ui/Admin.svelte`, `ui/Icon.svelte` (`folder`), `ui/admin.css`, `ui/i18n.js`, `ui/i18n-ar.js`, `ui/messages-ar.js`, `apps/dev/cms.config.js` (`folders: true` on `media`)
- Test: `apps/dev/e2e/folders.spec.js` (new)

**Interfaces:**
- Consumes: Task 4's load data and actions
- Produces:
  - `getAdmin().folders: Record<string, Folder[]>`, reactive
  - `<FolderSelect id slug bind:value exclude? allLabel? disabled? />`. Value: a folder id, `''` for the top level, or `null` for `allLabel` when that is given.
  - `<FolderDialog mode="create" | "rename" | "move" | "moveFiles" slug folder? ids? onclose ondone />`

- [ ] **Step 1: Write failing browser tests**

  - **Create and browse:** "New folder" → dialog → "Campaigns" → its card appears. Open it, create "2026" inside. Breadcrumbs read `Media › Campaigns › 2026`, the current one with `aria-current="page"`. Back returns to Campaigns.
  - **Name clash:** creating "campaigns" again shows `A folder with this name already exists here.` in the open dialog, tied to the field.
  - **Upload here:** "Create Media" inside a folder → after saving, the file is in that folder.
  - **Move files:** select two checkboxes → "2 selected" → "Move to…" → choose → they are gone here and present there. Their image addresses are the same as before.
  - **Search:** from inside a folder, a search finds a file in another folder and shows its path; "Clear search" returns to the folder.
  - **Table view:** folders are the first rows and the checkboxes work.
  - **Missing folder:** `?folder=gone` shows `This folder no longer exists.` and a link to the top level.
  - **Viewer** (a dev app user without roles, made in the test): sees folders, but no buttons and no checkboxes.
  - `expectAccessible(page)` for the grid, the table, the selection bar and each dialog; everything above with the keyboard once.

- [ ] **Step 2: Run** `npx -y pnpm@10 --filter gluon-dev test:e2e folders.spec.js`. Expected: FAIL.

- [ ] **Step 3: Implement**, with these decisions:

  - Folders are links (`?folder=<id>`, other parameters except `page` and `q` kept), shown above the files on every page of results, and hidden while searching.
  - A file's checkbox lies beside its link, never inside it, labelled `Select {title}`. The selection is cleared when the results change.
  - "Move" for a folder leaves the folder and its descendants out of the menu.
  - Buttons depend on `folder.canManage`. Checkboxes need `update` on the collection.
  - After an action: `notify`, `refreshAll`, focus on the page heading if the opener is gone.
  - Texts: "New folder", "Rename", "Move", "Delete folder", "Move to…", "Clear selection", "{n} selected", "Top level", "This folder is empty.", "This folder no longer exists." and their Arabic.

- [ ] **Step 4: Run** the spec file, `media.spec.js`, `a11y.spec.js`, `arabic-admin.spec.js` and `typecheck`. Expected: PASS.

- [ ] **Step 5: Look at it** in the browser: grid and table, light and dark, Arabic, and 375 px wide.

- [ ] **Step 6: Commit** `Media folders: browse, create, rename and move in the media list`

---

### Task 6: The delete confirmation

**Files:**
- Create: `ui/FolderDeleteDialog.svelte`
- Modify: `ui/FolderBar.svelte`, `ui/i18n.js`, `ui/i18n-ar.js`, `ui/messages-ar.js`, `apps/dev/cms.config.js` (`delete` access of `media`)
- Test: `apps/dev/e2e/folders.spec.js`

**Interfaces:**
- Consumes: actions `folderContents` and `deleteFolder`; `Modal` (its `data-initial-focus`)
- Produces: `<FolderDeleteDialog slug folder={Folder} trash={boolean} onclose ondone />`

**Exact copy** (singular and plural forms through `t`; a part with a zero is left out):

| Part | Text |
|---|---|
| Title | `Delete "{name}"?` |
| Contents | `This also deletes {n} subfolders and {m} files. Pages that use these files will no longer show them.` |
| With trash | `The files go to the trash, where you can restore them. The folders cannot be restored.` |
| Without trash | `This is permanent. It cannot be undone.` |
| Empty folder | `This folder is empty.` |
| Changed | `The contents of this folder have changed. Check the new numbers and confirm again.` |
| Buttons | `Cancel`, `Delete folder and {m} files`; without files `Delete folder` |

- [ ] **Step 1: Write failing browser tests**

  - "Delete folder" on a folder with 1 subfolder and 3 files shows those numbers, with Cancel focused. Enter closes it and nothing is deleted; focus is back on the button.
  - Confirming shows the parent folder and a message; the files are in the media trash. Restoring one puts it at the top level.
  - **Changed contents:** open the dialog, add a file to the folder through the REST API, confirm: the dialog stays open with the "Changed" text and 4 files, focus on Cancel, nothing deleted. Confirming again deletes.
  - An empty folder also asks first.
  - A folder with a file the user may not delete: the dialog shows the server's message and no delete button. For this, `delete` on the dev app's `media` becomes: admins everything, editors `{ credit: { not_equals: 'Protected' } }` or an empty credit, others nothing.
  - Axe, and the dialog in Arabic.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.** The dialog asks for the totals when it opens and shows "Loading…" (no delete button) until they arrive. The delete button is disabled while a request runs.

- [ ] **Step 4: Run.** Expected: PASS.

- [ ] **Step 5: Commit** `Media folders: confirm before deleting a folder and its files`

---

### Task 7: Edit form and file pickers

**Files:**
- Create: `ui/fields/FolderField.svelte`
- Modify: `ui/fields/Field.svelte`, `ui/fields/RelationshipField.svelte`, `ui/fields/RichTextField.svelte`, `ui/InlineCreate.svelte`, `ui/DocumentForm.svelte` (`search` sends `folder`), `ui/form-context.js`, `ui/views/Edit.svelte`, `ui/i18n.js`, `ui/i18n-ar.js`
- Test: `apps/dev/e2e/folders.spec.js`

**Interfaces:**
- Consumes: `FolderSelect`, `getAdmin().folders`, the `search` action's `folder`
- Produces: `SearchArgs.folder?: string`; `<InlineCreate folder?: string | null />`

- [ ] **Step 1: Write failing browser tests**

  - A file's edit page has a "Folder" menu with `Top level`, `Campaigns`, `Campaigns › 2026`. Changing it and saving moves the file; the breadcrumb link opens the new folder.
  - In a post's hero image, choosing "Campaigns" in the folder menu leaves only its files in the results; "All folders" shows all again. The same in the rich text image dialog.
  - "Upload new" with a folder chosen: the new file is in that folder.
  - A collection without folders shows no folder menu.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.** `Field.svelte` uses `FolderField` for `field.folderField`. Changing the folder in a picker restarts the search (include it in the `{#key}` around `Combobox`). After deleting a file, the list opens at the folder it was in.

- [ ] **Step 4: Run** the spec file, `media.spec.js` and `collections.spec.js`. Expected: PASS.

- [ ] **Step 5: Commit** `Media folders: choose a folder when editing and picking files`

---

### Task 8: Example site, migrations and documentation

**Files:**
- Modify: `apps/example/cms.config.js` (`folders: true` on `media`), `apps/example/src/lib/cms-types.d.ts` (generated), `apps/example/README.md`
- Create: `apps/example/migrations/{sqlite,postgres}/<time>_media_folders.{js,json}` (generated)
- Modify: `docs/media.md` (new section "Folders"), `docs/config.md`, `docs/admin.md`, `docs/local-api.md`, `docs/rest-api.md`, `docs/architecture.md`, `docs/roadmap.md` ("Recently added"), `docs/html/*`
- Test: `packages/gluon-cms/test/migrations.test.js`

- [ ] **Step 1: Write a failing test.** A SQLite database with a `media` row, made without folders, is migrated to `folders: true`: the row is still there with `folder: null`, and a folder can be created and the file moved into it.

- [ ] **Step 2: Run, and fix the planner if it fails.** Expected at the end: PASS on SQLite and Postgres.

- [ ] **Step 3: Generate** the types (`pnpm --filter gluon-example types`) and both migrations (`gluon migrate:create media_folders`, once with a SQLite and once with a Postgres `DATABASE_URL`). Read them: one new table, one new nullable column, their indexes, and nothing dropped.

- [ ] **Step 4: Check the upgrade** on copies of a seeded example database (SQLite and Postgres) made at `main`: migrate, start, all files are at the top level and the public pages show their images.

- [ ] **Step 5: Write the docs.** `media.md` states plainly: deleting a folder deletes its files; what trash changes; restored files return to the top level; folder names are not public; folders do not control access; the totals in the APIs. Rebuild the HTML with `docs/build_html.py` (`mistune==3.2.0`).

- [ ] **Step 6: Run everything:** unit tests on SQLite and Postgres, `typecheck`, and both browser suites (`pnpm test:e2e`). Then the unit tests in a clean copy (`git ls-files -co --exclude-standard`), which shows files that `.gitignore` keeps out. Expected: PASS.

- [ ] **Step 7: Commit** `Media folders on the example site, with migrations and documentation`
