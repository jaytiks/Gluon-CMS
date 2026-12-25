# Gluon CLI and maintenance

Run `pnpm exec gluon --help` from the app directory (with npm, `npx gluon --help`, and so on for every
command here). `--config <file>` selects the config;
`--env-file <file>` selects the environment file in place of `.env`. Relative paths resolve
from the working directory. [`start`](#running-the-site) is different: it reads neither by itself.

## Running the site

```bash
pnpm exec vite build
pnpm exec gluon start
```

`gluon start` serves the built site as `node build` does, with the same variables (`PORT`, `HOST`,
`ORIGIN`, …). With [`rebuild.inApp`](deployment.md#updating-pages-inside-the-app) it also updates
the static pages when content changes. Without it, it behaves as `node build`.

| Flag | Effect |
| --- | --- |
| `--build <dir>` | The adapter-node output (default: `build`). |
| `--env-file <file>` | Load this environment file, if it exists. |

Unlike the other commands, `start` does not read `.env` by itself, so development settings do not
reach production. It does not read `cms.config.js` either (`--config` has no effect): the config is
in the build.

## Schema changes

```bash
pnpm exec gluon migrate:create add_reading_note
pnpm exec gluon migrate:status
pnpm exec gluon migrate
```

Review the generated JavaScript and JSON snapshot together. Use separate migrations for SQLite
and Postgres. Apply the initial migration to an empty database, not one already created by schema
push. See [Deployment](deployment.md#migrations).

| Command or flag | Effect |
| --- | --- |
| `migrate:create [name] --rename table.old:new` | Preserve data in a renamed column. Repeat for multiple changes. |
| `migrate:create [name] --accept-drops` | Confirm intentional removal of columns or tables. Applying the migration deletes their data. |
| `migrate:status` | List applied and pending migration names; does not detect schema drift. |
| `migrate:down` | Roll back the last batch. Recreating a column does not restore deleted values. |
| `migrate:fresh` | Drop all tables and start again. Disposable development databases only. |

**Before maintenance:** when `migrate: 'onStartup'` is configured, opening the CMS can apply
pending migrations even during commands such as `migrate:status` or `backup`. Back up using the
deployed release before introducing new migration files, or use a maintenance config without
startup migrations.

## Scheduled publishing

| Command | Effect |
| --- | --- |
| `schedule:run` | Carry out the [scheduled](drafts.md#scheduled-publishing) publishes and unpublishes that are due, once, and print how many were done, failed and will be retried. Exits 1 when one failed for good (not for one that will be retried). Like the server, it refuses to run while migrations are pending. |

It is for hosts whose server does not run all the time: run it from cron, with the site's own
variables. See [Deployment](deployment.md#scheduled-publishing). The other commands, and `gluon`
in general, never carry out schedules by themselves.

## Search

| Command | Effect |
| --- | --- |
| `search:reindex [collection…]` | Rebuild the [search](search.md) index of the named collections, or of every searchable one, and print how many documents each had. |

The app does this by itself for existing content after it starts, and keeps the index up to date on
every save. Run the command after changing content without going through Gluon, such as with SQL or an
import straight into the database. It needs the migration that added search to be applied.

## Types, accounts and mail

| Command | Effect |
| --- | --- |
| `generate:types [--out <file>] [--format <dts\|jsdoc>]` | Generate content types from config without opening the database. |
| `create-admin --email <email> [--name <name>]` | Create the first administrator. The password is prompted or read from stdin, never from a flag. |
| `create-admin --additional` | Permit creating an administrator even when accounts exist. Still requires `--email`. |
| `email:test --to <address>` | Check delivery through the configured provider. Provider acceptance does not guarantee inbox delivery. |

See [Types](types.md), [First user](auth.md#the-first-user) and [Email](deployment.md#email).

## Payments

The optional [`@gluon-cms/payments`](payments.md) package has a command of its own, `gluon-payments`. It
takes the same `--config` and `--env-file`.

On a server, and in every scheduled job, give it the site's own variables, for example with
`--env-file /etc/site.env`. Without them it can check an empty database, with the test gateway: `reconcile`
then exits 1, but `sync` exits 0. See
[Running the commands on a server](payments.md#running-the-commands-on-a-server).

| Command | Effect |
| --- | --- |
| `gluon-payments reconcile [--from <date>] [--to <date>]` | Compare payments with the gateways and repair what was missed. Default: the last 3 days. Says how many payments it checked with which gateway. Also names payments of other days that need review. Exits 1 when something needs a person, or when there is no gateway but the test gateway. [Schedule it daily](payments.md#reconciliation). |
| `gluon-payments sync` | Run the background check once, for sites whose server does not run all the time. |
| `gluon-payments receipt --payment <id>` | Queue the receipt of a paid payment again. |
| `gluon-payments resolve --payment <id> --reason <reason>` | Clear the review flag of a payment that a person has dealt with. |

## Uploaded files

| Command | Effect |
| --- | --- |
| `uploads:check` | For each storage, write a small test file, read it, check that a second write of it is refused and that listing finds it (where the storage can list), then delete it, also after a failure. Exits 1 on a problem and says what to do. |
| `uploads:import <folder>` | Copy `<folder>/<collection>/<file>` into the configured storage, such as from a local upload folder into a bucket. Skips files already there with the same size; reports the same name with another size as a conflict and exits 1. Changes no document and deletes nothing. Refuses when the storage is that same folder. |

Neither command opens the database. See
[S3-compatible storage](media.md#s3-compatible-storage) and
[Moving from disk to a bucket](deployment.md#moving-an-existing-site-from-disk-to-a-bucket).

## Backup and recovery

| Command | Effect |
| --- | --- |
| `backup:keygen` | Generate the distinct `GLUON_BACKUP_KEY`. Store it securely, away from archives. |
| `backup [--out <file-or-directory>] [--skip-remote-files]` | Save the database, uploaded files and manifest in an encrypted archive. Includes files in a bucket or other storage that can list them, unless `--skip-remote-files`. |
| `backup:verify <file>` | Verify the archive. For a full Postgres drill, pass `--scratch-url` pointing to an empty, disposable database. |
| `restore <file>` | Restore to configured storage. Stop the app first and confirm the database and upload targets. |

Practice restoring in staging. Keep backups and keys apart, and don't routinely override
the nonempty-target or migration-mismatch safeguards. See [Backups](deployment.md#backups).
