# Scheduled publishing

**Goal:** an editor sets a date and time at which a language is published and/or taken off the
site, and Gluon does it, once, also with several servers or after a restart.

**Branch:** `scheduled-publishing`. No commits by subagents: the coordinator reviews, tests, commits.

## Behaviour

- **Opt-in** per collection or global: `versions: { drafts: { schedule: true } }` (combines with
  `autosave`). Without it nothing changes and no table is added. With it on at least one entity the
  schema gets one internal table, so production needs a migration.
- Per document and language there is at most one planned **publish** and one planned **unpublish**.
  `locale: 'all'` writes one entry per language, each carried out on its own. Sites without
  localization use the locale `'*'` internally and `null` in the API.
- **What gets published is the latest saved draft at that moment**, not a copy from when it was
  scheduled. The panel says so.
- A date must be in the future. If a language has both, unpublish must be after publish (compared
  with the entry already stored when only one is given).
- **Publishing by hand** (`publish`, or a save that publishes) removes the planned publish of those
  languages: it has happened. **Unpublishing by hand** removes their planned unpublish. The other
  kind stays. Do this in `writePublished` / `removePublished` (also when nothing was live).
- **Access:** scheduling and cancelling need `update`, as publishing does; reading needs
  `readVersions`. The right is checked when scheduling. The job itself runs as Gluon
  (`overrideAccess`, no user), also if the person has left since.
- **Trash:** entries of a trashed document wait. After a restore the overdue ones are carried out
  at the next run. Permanent delete removes them.
- Scheduling does not change the document, its `updatedAt` or its versions.
- **Failures:** a draft that does not pass validation is not published: the entry is kept, marked
  failed with its errors, and not tried again until it is rescheduled. Any other error is retried at
  the following runs, 1, 5, 15 and 60 minutes later, and then marked failed. Failures are logged,
  recorded in the audit log, and shown in the panel.
- If both entries of a language are overdue (the server was down) they run in the order of their
  dates. When an entry runs, an **earlier** entry of the other kind for that language is removed in the
  same transaction, so that a late retry cannot undo it.

## Contract

### Config and storage (A)
- `versions.drafts.schedule`: boolean. Sanitized `drafts: { autosave, schedule: boolean }`.
- Top-level `scheduler`: `true` (default), `false` (this process never runs jobs), or `{ interval }` in
  milliseconds, whole number ≥ 1000, default 30000. Sanitized `false | { interval: number }`.
- Table `_gluon_schedules` (`SCHEDULES_TABLE`, only when used): `id`, `entity_kind`
  ('collection'|'global'), `entity_slug`, `document_id`, `locale`, `action` ('publish'|'unpublish'),
  `run_at`, `created_at`, `author_collection`, `author_id`, `attempts`, `retry_at`, `failed_at`,
  `error` (json). Unique on (entity_kind, entity_slug, document_id, locale, action); index on `run_at`.
- Store `packages/drizzle/src/schedule-store.js`, reached as `cms.adapter.schedules` (null when
  unused), wired like the rate limit store, every method taking `tx`.
- **Exactly once:** each entry runs in one transaction that first deletes its row on condition that
  `run_at` is still the one read and it has not failed (`DELETE … RETURNING`), then publishes with that
  transaction. No row: another server has it, or it was changed. Any error rolls both back; the
  failure is then recorded in a statement that has the same condition.

### Local API (A)
```js
await cms.schedule({ collection, id, locale, publishAt, unpublishAt, user }); // or { global }
//  ISO date with time and zone: set · null: cancel · undefined: leave. At least one is needed.
//  → { entries: ScheduleEntry[], problems: { path, message, locale? }[] }
await cms.findSchedule({ collection, id, user });  // → ScheduleEntry[], every language, by date
await cms.runSchedules();                          // → { done: number, failed: number, retrying: number }
```
`ScheduleEntry = { locale: string | null, action: 'publish' | 'unpublish', at: string, author: { collection, id } | null, failedAt: string | null, errors: { path: string, message: string, locale?: string }[] | null }`

- `problems`: what would stop the draft from being published now (only when a publish date was
  given; empty if fine). Scheduling still succeeds: the draft may be finished later.
- Wrong dates: `ValidationError` with path `publishAt` or `unpublishAt` and exactly one of:
  `Enter a date and time.` · `Choose a time in the future.` · `Must be after the publish date.`
- Entity without `schedule`: GluonError 400.
- The background run: every `interval`, and once shortly after start, timer `unref`ed; not while
  building, not in the CLI, not with `scheduler: false`, not when no entity uses it. Runs never overlap;
  `cms.close()` stops it and waits (before the rebuild closes). Runs outside any request context.
- Audit: `content.schedule` for scheduling and cancelling (details: `publishAt`, `unpublishAt`), refused ones as
  denied. The job's own `content.publish` / `content.unpublish` gets details `{ scheduled: true }`; a failure is
  recorded with outcome `failure`.
- REST: `GET /:c/:id/schedule` → `{ docs: ScheduleEntry[] }`; `POST /:c/:id/schedule?locale=ar` with JSON
  `{ publishAt?, unpublishAt? }` → `{ entries, problems, message: 'Scheduled.' }`; same under `/globals/:slug/schedule`.
- CLI `gluon schedule:run`: one run for cron; prints the counts; exit code 1 when `failed` > 0.
- `types.d.ts`; `schedule` where the other write methods are wrapped (LAZY, audit).

### Admin server (B)
- Client config `versions.drafts.schedule: boolean` (next to autosave).
- `load` for `edit` and `global`: `schedule: ScheduleEntry[] | null`, each entry with an extra
  `authorName: string | null`; null when the entity has no scheduling or the user may not read versions.
- `?/save` with `_intent=schedule` and fields `_publishAt`, `_unpublishAt` (ISO; empty string = cancel that one,
  field missing = leave) and `_scope` ('one' | 'all'): saves the draft as `_intent=draft` does (conflict
  check included), then `cms.schedule`. Result as for the other intents, `intent: 'schedule'`, plus `schedule` and `problems`.
  A `ValidationError` from scheduling → `fail(400, { action: 'save', saved: true, intent, …, errors })` like a refused publish.
- `?/unschedule` with `_scope` ('one' | 'all'), `_locale` and `_kind` ('publish' | 'unpublish' | 'both') → `{ action: 'unschedule', schedule }`.
- Every action result that has `publication` also has `schedule` (publishing by hand changes it).
- `load` view `list`: `schedules: Record<docId, { publishAt: string | null, unpublishAt: string | null, failed: boolean }>`
  for the documents on the page in the listed language; `{}` when unused or not allowed. One query for the page.

### Panel (C)
- In `PublishControls`, for existing documents with scheduling: a disclosure "Schedule" with two
  date-and-time inputs, "Publish on" and "Take off the site on", in the editor's local time with the
  time zone named, a choice "This language" / "All languages" on multilingual sites, and a button "Save and schedule".
- Above it, always visible, what is planned per language, e.g. "English: publishes Dec 30, 2026, 9:00 AM", with a "Cancel"
  button whose accessible name says what is cancelled; the sentence "The latest saved draft is published at that time."
  A failed entry is shown as an error with its reasons and when it failed. `problems` are shown as a warning after scheduling.
- List: next to the status badge "Scheduled Dec 30, 2026, 9:00 AM" (publish), "Until …" (unpublish) or "Scheduling failed".
- English and Arabic, RTL (logical CSS), keyboard, status messages announced, no axe violations. The three server messages above in Arabic.

### Dev app, e2e, docs (D)
- `apps/dev/cms.config.js`: `schedule: true` on `pages` (keep its other options) and on the `announcement` global;
  `scheduler: { interval: 1000 }` only when `GLUON_SCHEDULER_FAST` is set, which the Playwright web server sets.
- `apps/dev/e2e/schedule.spec.js`; docs (`drafts`, `config`, `local-api`, `rest-api`, `admin`, `audit-log`, `cli`, `deployment`,
  `architecture`). `apps/example` is not changed. The coordinator rebuilds the HTML.

## Work split
| Agent | Owns |
|---|---|
| A | `packages/drizzle/**`, `packages/db-*/**`, `packages/gluon-cms/src/**` except `admin/` and `ui/`; `test/schedule*.test.js` |
| B | `packages/gluon-cms/src/admin/**`; `test/admin-schedule.test.js` |
| C | `packages/gluon-cms/src/ui/**` (including translations) |
| D | `apps/dev/cms.config.js`, `apps/dev/playwright.config.js`, `apps/dev/e2e/schedule.spec.js`, `docs/*.md` |

## Checklist
- [x] A core
- [x] B admin server
- [x] C panel
- [x] D e2e and docs
- [x] Review, all suites (SQLite, PGlite, Postgres, both e2e, typecheck), commit
