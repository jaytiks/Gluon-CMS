# Edit Conflict Protection: design and plan

**Goal:** when two people edit the same document or global, the second save never silently undoes the first.

**Approach:** a save may say which state it started from (`expectedUpdatedAt`). If the document has changed
since, the write is refused with a `Conflict` (409). The admin panel always sends it. On a conflict the panel
compares the latest document with the one it loaded, and lets the editor keep their own changes on top of the
latest version, or drop them.

## Global constraints

- Plain JavaScript with JSDoc types. No new dependencies, no database migration.
- Code and REST clients that do not send `expectedUpdatedAt` behave exactly as today. Existing tests pass unchanged.
- English and Arabic text for everything shown in the panel.
- `updatedAt` belongs to the whole document, all languages. An editor must not be interrupted because somebody
  saved **another language**: if nothing in the form's own language or shared fields changed, the panel retries by itself.
- Users only see conflict data they may read: the latest document is read through the Local API as that user.
- Run tests from the repo root with `node node_modules/vitest/vitest.mjs run <file>`; on Postgres's engine with
  `GLUON_TEST_DB=pglite` in front. `pnpm` is `npx -y pnpm@10`. `curl` is killed on this machine.

## Contract

### Core (part A)

- `Conflict` in `src/errors.js` (exists): `status` 409, `code` `'conflict'`, `updatedAt` the current stored value.
- `cms.update({ …, expectedUpdatedAt })` and `cms.updateGlobal({ …, expectedUpdatedAt })`:
  - `undefined`: no check.
  - An ISO date string: must be the same moment as the stored (main/draft row) `updatedAt`, else `Conflict`.
  - `null`: globals only, meaning "never saved when I opened it". `Conflict` if it now exists. For a collection
    `null` is a 400 `GluonError`, as is anything that is not a valid date string.
  - A date string for a global that is not saved: `Conflict` with `updatedAt: null`.
- The check is inside the write transaction, after the access check and not-found check, before hooks and validation.
  It is also safe when two transactions run at once on Postgres (READ COMMITTED): after comparing, claim the row with
  `cms.adapter.updateIf({ entity, id, expect: { updatedAt: original.updatedAt }, values: {}, tx: req.transaction })`;
  `false` means someone else got there first: read the current `updatedAt` and throw `Conflict`.
- Each update (with or without the check) stores an `updatedAt` strictly later than the previous one (at least 1 ms),
  also in `restoreVersion`.
- A file uploaded with a refused save is removed again (existing `onRollback`).
- REST: `PATCH /api/:collection/:id?expectedUpdatedAt=<ISO>` and the global update route take the same option from the
  query (`null` as the text `null`, globals only). A conflict answers 409 with
  `{ "errors": [{ "message", "code": "conflict", "updatedAt" }] }`.

### Admin action `?/save` (part B)

- Optional form field `_updatedAt`: absent = no check; `''` = `null`; else passed as `expectedUpdatedAt`. Used for the
  edit, global and account routes, for every `_intent`, and ignored when creating.
- On `Conflict`:
  `fail(409, { action: 'save', intent, message: <error message>, conflict: { updatedAt, by, doc, publication, related } })`
  - `updatedAt`: from the error (not from `doc`, which may be the published copy).
  - `doc`: the latest document read **exactly as `load.js` reads it** for that view (same draft rule, locale, `depth: 0`,
    `fallbackLocale: 'none'`, as the user).
  - `publication`: as `load.js` gives it, or null. `related`: `loadRelated(...)` for `doc`, as in `load.js`.
  - `by`: name of the latest version's author, or null (no versions, no `readVersions` permission, or name unreadable).

### Panel (part C)

- `DocumentForm` keeps `token` = `initial.updatedAt`, replaced by `doc.updatedAt` of each successful save **or autosave**, and
  sends it as `_updatedAt` (`''` when null) in update mode, if `initial` had an `updatedAt` key.
- Pure helpers in `src/ui/form-utils.js` (all three documents are normalized; system fields are skipped; groups are
  compared inside, by path such as `seo.title`; arrays, blocks and rich text are compared whole):
  - `changedPaths(fields, before, after)`: `string[]`
  - `mergeChanges(fields, base, mine, theirs)`: a new document: `theirs`, with every path I changed set to `mine`.
- On a conflict, with `theirs = normalize(conflict.doc)` and `changed = changedPaths(fields, base, theirs)`:
  - Nothing changed (another language was saved): take the new token and send the same save again, same button, at most
    3 times in a row; after that show the message. For an autosave: take the token and let it try again.
  - Something changed after a save: open `ConflictDialog`.
  - Something changed after an autosave: no dialog (it would take the focus while typing). Pause autosave and show an
    alert banner above the form with a **Review changes** button that opens the dialog.
- The dialog lists the changed fields; those the editor also changed are listed apart. Buttons:
  - **Save my changes**: `doc = mergeChanges(...)`, `baseline` = theirs, new token, publication and related; then submit
    again with the button first used (after an autosave: autosave again).
  - **Discard mine and load the latest**: `doc` and `baseline` = theirs, new token, publication, related; forget the chosen
    file, passwords and errors; tell `Edit.svelte` so that title and dates follow.
  - Closing it keeps the form as it was, with the banner; saving again brings the dialog back.
- Text (`src/ui/i18n.js`, plus Arabic):

| Key | English |
|---|---|
| `conflictTitle` | This was changed while you were editing |
| `conflictBy` | {name} saved a change at {time}. Your changes are not saved yet. |
| `conflictBySomeone` | Someone saved a change at {time}. Your changes are not saved yet. |
| `conflictTheirs` | Changed since you opened it: |
| `conflictBoth` | You changed these too. Saving replaces the other version with yours: |
| `conflictKeep` | Save my changes |
| `conflictDiscard` | Discard mine and load the latest |
| `conflictBanner` | Someone else changed this. Your latest changes are not saved until you choose what to keep. |
| `conflictReview` | Review changes |
| `conflictLoaded` | The latest version is loaded. |

## Parts (built in parallel; no file belongs to two parts)

- [x] **A. Core and REST:** `src/operations/**`, `src/http/rest.js`, `src/types.d.ts`, `test/conflicts.test.js`
- [x] **B. Admin server:** `src/admin/**`, `test/admin-conflicts.test.js`
- [x] **C. Panel:** `src/ui/**`, `test/conflict-merge.test.js`
- [x] **D. Browser tests and docs:** `apps/dev/e2e/conflicts.spec.js`, `docs/{admin,drafts,local-api,rest-api}.md`
- [x] **Integration:** review, all suites on SQLite and PGlite, both e2e suites, HTML docs

Not included: live "who is editing" indicators, locking, merging inside an array or rich text field, and conflict
checks on delete, publish-only, unpublish and restore.
