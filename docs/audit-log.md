# Audit log

Gluon records who signed in, who changed permissions and who changed content, as structured
events. Each event goes to one or more **sinks**: JSON lines on the server console, a table in
your database that admins can read in the admin panel, or your own function.

```js
// cms.config.js
audit: {
  sinks: [
    'console',                                        // JSON lines on stdout (the default)
    { type: 'database', retentionDays: 365 },         // the "Audit log" collection in the admin
    async (event) => { await shipToSiem(event); }     // anything else
  ]
}
```

Without `audit`, the log is **on in production** (`NODE_ENV=production`) with the console sink,
and off in development and tests. `audit: false` turns it off, `audit: true` turns it on with the
console sink.

## Options

| Option | Default | Description |
|---|---|---|
| `enabled` | `true` when `audit` is an object | Record events at all. |
| `sinks` | `['console']` | Where events go (below). |
| `permissionFields` | `['roles']` | Fields of auth collections whose changes are permission changes: they also give a `user.roles.changed` event, with the old and new values. |
| `onError` | — | `(error, { sink, event }) => void`, called when a sink fails. |

### Sinks

| Sink | What it does |
|---|---|
| `'console'` or `{ type: 'console', write }` | One JSON object per line, with `"log": "gluon.audit"` so a log collector can route it. `write(line)` replaces `console.log`. |
| `'database'` or `{ type: 'database', retentionDays, access }` | Stores events in the system collection `gluon-audit-log` (table `gluon_audit_log`). See below. |
| a function | Called with each event. May be `async`. |

A sink never slows down or breaks a request: sinks run in the background (`cms.settle()` waits for
them), and an error in one, thrown or rejected, is written to the server log (redacted), counted in
`cms.audit.failures` and passed to `onError`. The other sinks still get the event.

### The database sink

- The **Audit log** collection appears under **System** in the admin panel, read-only, for users
  whose `roles` include `admin`. Change who can read it with
  `{ type: 'database', access: { read: ({ user }) => … } }`.
- It is **append-only**: its `create`, `update` and `delete` access always refuse, in the admin
  panel, the REST API and the Local API (even for admins). Gluon writes events directly, without
  hooks. Attempts to write to it are themselves recorded as `denied`.
- **Retention:** events older than `retentionDays` (default 365; `0` keeps everything) are deleted,
  at most once an hour while events are written. For a quiet site, run `await cms.audit.purge()`
  from a scheduled job.
- It is an ordinary table, so **production needs a migration** after you add the sink:
  `npx gluon migrate:create audit_log`, then `npx gluon migrate`.
- Columns: `timestamp`, `type`, `outcome`, `origin`, `actor_type`, `actor_id`,
  `actor_collection`, `api_key_id`, `ip`, `user_agent`, `target_collection`, `target_global`,
  `target_id`, `target_locale`, `changes` (comma-separated field names), `details` (JSON text).

## Events

Every event has this shape:

```js
{
  id: '0193f1c2-…',                 // UUIDv7, sortable by time
  timestamp: '2026-12-21T09:30:00.000Z',
  type: 'content.update',
  outcome: 'success',               // 'success' | 'failure' | 'denied'
  origin: 'admin',                  // 'admin' | 'rest' | 'local'
  actor: { type: 'user', id: '…', collection: 'users' },
  ip: '203.0.113.7',
  userAgent: 'Mozilla/5.0 …',
  target: { collection: 'pages', id: '…', locale: 'en' },   // or { global: 'site-settings' }
  changes: ['title', 'layout'],     // names of changed fields, never their values
  details: {}                       // per type, below
}
```

- **`actor.type`**: `user` (signed in), `apiKey` (a user's API key; `actor.apiKeyId` names the key),
  `system` (server code with `overrideAccess` and no user), `anonymous` (nobody signed in).
- **`origin`**: `admin` for requests to the admin panel, `rest` for the REST API, `local` for
  Local API calls from your own code (site pages, hooks, scripts). Requests passing through
  `cms.handle` also carry the visitor's `ip` and `userAgent`; calls from scripts have neither.

| Type | When | `target` / `details` |
|---|---|---|
| `auth.login.success` | A password login succeeded. | the account |
| `auth.login.failure` | A login failed. | the account if it exists; `details.reason`: `invalid_credentials`, `locked` or `unknown_account` (the email typed is then **not** recorded: it may be a password typed in the wrong box) |
| `auth.lockout` | Too many failures locked the account. | the account; `details.lockTime` (seconds) |
| `auth.logout` | A session was ended. | the account |
| `auth.password.reset.requested` | Someone asked for a reset link. | the account (`outcome: failure`, `reason: unknown_account` when there is none) |
| `auth.password.reset.completed` | A reset link was used. | the account |
| `auth.password.reset.failed` | A reset link was invalid or expired. | `details.reason`: `invalid_token` or `expired` |
| `auth.first_user.registered` | The first account was created from the setup screen. | the account |
| `auth.apikey.created` / `auth.apikey.revoked` | A user created or revoked an API key. | the owner; `details.apiKeyId`, `details.apiKeyName` |
| `auth.apikey.invalid` | A REST request sent an API key that does not match. | `details.path` |
| `auth.unlock` | Someone unlocked a locked account. | the account |
| `auth.mfa.challenge` | A correct password for an account with two-factor authentication; a code is asked for next. `auth.login.success` follows only after the code (`details.secondFactor`: `totp` or `recovery_code`); a wrong code is `auth.login.failure` with `reason: 'invalid_code'`. | the account |
| `auth.mfa.enabled` | A user turned two-factor authentication on. | the account |
| `auth.mfa.disabled` | A user turned their own two-factor authentication off. | the account |
| `auth.mfa.reset` | An administrator turned off another user's two-factor authentication. | the account |
| `auth.mfa.recovery_codes.regenerated` | A user replaced their recovery codes. | the account |
| `auth.sessions.revoked` | Someone signed a user out everywhere. | the account; `details.ended` |
| `user.created` / `user.updated` / `user.deleted` | A document of an auth collection was written. | the account; `changes` |
| `user.roles.changed` | A permission field (`permissionFields`) changed, on create or update. | the account; `details.changes: [{ field, from, to }]` (values are recorded for these fields only) |
| `user.password.changed` | A password was set through an update. | the account; `changes: ['password']` |
| `content.create` / `content.update` / `content.delete` | A document of any other collection, or a global, was written. `content.delete` means deleted for good. | the document; `changes`; `details.draft` for draft saves |
| `content.trash` / `content.untrash` | A document was moved to the [trash](config.md#trash), or restored from it. A refused restore is recorded as a `denied` `content.untrash`. | the document |
| `content.publish` / `content.unpublish` | A draft was published, or taken off the site. | the document; `target.locale` (`all` for every language) |
| `content.schedule` | A [scheduled](drafts.md#scheduled-publishing) publish or unpublish was set or cancelled. A refused attempt is `denied`. | the document; `target.locale`; `details.publishAt` and `details.unpublishAt`, whichever were given, in UTC (`null`: cancelled) |
| `content.restore` | An old version was restored. | the document; `changes`; `details.versionId` |
| `site.rebuild` | A site rebuild was requested with the admin panel's **Rebuild site** or **Update site** button or `cms.rebuild.now()`. `outcome: 'failure'` when the deploy hook or `trigger` failed, or a page could not be updated. | `details.pending`: changes that were waiting (rebuilds that content changes, starts and retries do by themselves are not recorded) |

Notes:

- **Refused writes** (access control said no) are recorded with `outcome: 'denied'` and
  `details.reason` `forbidden` or `unauthenticated`, under the type the write would have had.
- A write is recorded **after its transaction commits**. If a hook throws and the write is rolled
  back, nothing is recorded.
- **Autosaves** of drafts are not recorded (there would be one every few seconds while someone
  types); saving a draft deliberately, publishing and unpublishing are.
- What a **schedule** carries out is recorded as `content.publish` or `content.unpublish` with
  `details.scheduled: true` and the actor `system`. Each attempt that fails is recorded with the
  outcome `failure`, `details.attempts` and `details.error`. Who set the date is in the earlier
  `content.schedule` event.
- Writes through every entry point are recorded: the admin panel, the REST API and Local API calls
  (`cms.create(…)`, `locals.cms.update(…)`, hooks, seed scripts).

## What is never recorded

Field **values** are not stored (only field names), except the values of `permissionFields`. On
top of that, every event goes through the same redaction as Gluon's server log before it reaches
any sink: passwords, reset tokens and links, session tokens, API keys, `Authorization` and
`Cookie` values, TOTP secrets and long token-like strings are replaced by `[REDACTED]`. See
[auth.md](auth.md#logs-and-redaction).

## Recording your own events

```js
cms.audit.record({ type: 'export.downloaded', user: locals.user, target: { collection: 'orders' }, details: { rows: 120 } });
```

`record` fills in the id, time, origin, address, user agent and actor (from `user`), and redacts
the event. The constants for Gluon's own types are exported as `AUDIT_EVENTS` from `gluon-cms`.
