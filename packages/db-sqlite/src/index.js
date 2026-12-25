import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import {
  buildDrizzleSchema,
  createAuthStore,
  createRateLimitStore,
  createScheduleStore,
  createSearchStore,
  createDocumentStore,
  createMigrator,
  pushSchema,
  quietly,
  sqliteDialect
} from '@gluon-cms/drizzle';
import { WriteQueue, queueFor, queueWrites } from './write-queue.js';

/** @type {(() => void) | undefined} */
let collectGarbage;

/**
 * libSQL's close() leaves a connection open until the statements prepared on it are garbage
 * collected, and @libsql/client prepares one per query. On Linux and macOS that goes unnoticed, but
 * Windows will not delete or rename a file that is open: a restore could not move the database
 * aside, and a deleted site kept its files. So on Windows, after closing a database file, collect
 * those statements at once. It runs only when a database closes: at shutdown, in restores and tests.
 *
 * SQLite deletes the -wal file when the last connection to the database closes, so its absence
 * shows the file is free. Collect again until then, for at most half a second: another connection
 * to the same file (a second CMS, another process) keeps it, and closing should not wait for that.
 * @param {string} file
 */
async function releaseFile(file) {
  if (process.platform !== 'win32') return;
  const bun = /** @type {any} */ (globalThis).Bun;
  if (!bun && !collectGarbage) {
    // Without --expose-gc, the same function can be taken from a fresh context.
    setFlagsFromString('--expose-gc');
    collectGarbage = runInNewContext('gc');
    setFlagsFromString('--no-expose-gc');
  }
  const until = Date.now() + 500;
  for (let round = 0; ; round++) {
    if (bun) bun.gc(true);
    else /** @type {() => void} */ (collectGarbage)();
    // The statements' native finalizers run on the next turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    if (!existsSync(`${file}-wal`) || Date.now() > until) return;
    await new Promise((resolve) => setTimeout(resolve, 10 * (round + 1)));
  }
}

const ident = (name) => `\`${String(name).replace(/`/g, '``')}\``;
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

/**
 * The path of a `file:` url, or null when the database is in memory or on a server.
 * @param {string} url
 */
export function databaseFile(url) {
  if (!url.startsWith('file:')) return null;
  const file = decodeURIComponent(url.slice(5).replace(/[?#].*$/, '')).replace(/^\/\/(localhost)?(?=\/)/, '');
  return file && !file.startsWith(':memory:') ? file : null;
}

/**
 * SQLite database adapter for Gluon CMS, using libSQL (`@libsql/client`).
 *
 * @param {Object} options
 * @param {string} options.url    `file:./data/cms.db`, or `:memory:` for tests
 * @param {string} [options.authToken]  for remote libSQL/Turso databases
 * @param {boolean | { acceptDataLoss?: boolean }} [options.push]
 *   Development only: sync the database to the config at startup without migrations.
 * @param {string} [options.migrationDir]  default `./migrations`
 * @param {'onStartup'} [options.migrate]  apply pending migrations when the app starts
 * @param {number} [options.busyTimeout]   ms a write waits for one other
 *   transaction to finish before it fails with SQLITE_BUSY, default 5000
 */
export function sqliteAdapter(options) {
  if (!options || typeof options.url !== 'string') {
    throw new Error('sqliteAdapter needs a url, e.g. sqliteAdapter({ url: "file:./data/cms.db" })');
  }
  return {
    name: 'sqlite',
    options,
    /**
     * The same adapter with some options changed, e.g. another database file (backup drills).
     * @param {Partial<typeof options>} overrides
     */
    withOptions: (overrides) => sqliteAdapter({ ...options, ...overrides }),
    /**
     * Called by createCMS with the table model built from the config.
     * @param {{ model: any, localeCodes: string[] }} args
     */
    async init({ model, localeCodes }) {
      // SQLite makes the file but not its folder, and its error does not say so.
      const file = databaseFile(options.url);
      if (file) mkdirSync(path.dirname(file), { recursive: true });
      const busyTimeout = options.busyTimeout ?? 5000;
      const client = createClient({ url: options.url, authToken: options.authToken, timeout: busyTimeout });
      // Remote databases queue writes on the server.
      if (client.protocol === 'file') queueWrites(client, file ? queueFor(realpathSync(file)) : new WriteQueue(), busyTimeout);
      const isFile = options.url.startsWith('file:');
      if (isFile) await client.execute('PRAGMA journal_mode=WAL');

      const db = drizzle(client);
      let closed = false;
      const schema = buildDrizzleSchema(model, sqliteDialect);
      const store = createDocumentStore({ db, dialect: sqliteDialect, model, schema, localeCodes });

      const listTables = async () =>
        (await client.execute(`select name from sqlite_master where type = 'table'`)).rows.map((r) => String(r.name));
      const runStatements = async (statements) => {
        if (statements.length) await client.migrate(statements);
      };
      const kit = () => import('drizzle-kit/api');
      const snapshot = async (s, prevId) => (await kit()).generateSQLiteDrizzleJson(s, prevId);
      /** SQL for a change with nothing ambiguous in it (see @gluon-cms/drizzle plan.js). */
      const diff = async (prev, cur) => {
        const statements = cleanStatements(await quietly(async () => (await kit()).generateSQLiteMigration(prev, cur)));
        const copied = fixRebuildCopies(statements, (table) => Object.keys(prev.tables?.[table]?.columns ?? {}));
        return fixAddedReferences(copied, cur);
      };

      const migrator = createMigrator({
        dir: options.migrationDir ?? './migrations',
        schema,
        db,
        snapshot,
        diff,
        renameSql: (op) =>
          op.kind === 'table'
            ? `ALTER TABLE ${ident(op.from)} RENAME TO ${ident(op.to)}`
            : `ALTER TABLE ${ident(op.table)} RENAME COLUMN ${ident(op.from)} TO ${ident(op.to)}`,
        runStatements,
        query: async (statement) => (await client.execute(statement)).rows,
        listTables
      });

      return {
        ...store,
        name: 'sqlite',
        dialect: 'sqlite',
        drizzle: db,
        schema,
        migrator,
        runStatements,
        listTables,
        /** Raw SQL that returns rows, for migrations, scripts and tests. */
        query: async (/** @type {string} */ statement) => (await client.execute(statement)).rows,
        /** Credentials, sessions and API keys (present when the config has an auth collection). */
        auth: schema._gluon_sessions ? createAuthStore({ db, schema, dialect: sqliteDialect }) : null,
        /** Shared rate limit counters (present when rateLimit.store is 'database'). */
        rateLimits: schema._gluon_rate_limits ? createRateLimitStore({ db, schema }) : null,
        /** Planned publishes (present when an entity has `versions.drafts.schedule`). */
        schedules: schema._gluon_schedules ? createScheduleStore({ db, schema }) : null,
        /** The search index (present when a collection has `search`). */
        search: schema._gluon_search ? createSearchStore({ db, schema, dialect: sqliteDialect, documents: store }) : null,

        /**
         * Development only: bring the database in line with the config without migrations.
         * See pushSchema in @gluon-cms/drizzle.
         * @param {{ acceptDataLoss?: boolean }} [opts]
         */
        push(opts = {}) {
          return pushSchema(
            {
              schema,
              snapshot,
              diff,
              runStatements,
              query: async (statement) => (await client.execute(statement)).rows,
              listTables: async () => (await listTables()).filter((t) => !t.startsWith('sqlite_')),
              ident,
              literal
            },
            opts
          );
        },

        /** Drop every table (development and tests only; the CLI refuses this in production). */
        async dropAll() {
          const tables = (await listTables()).filter((t) => !t.startsWith('sqlite_') && !t.startsWith('_litestream'));
          await runStatements(tables.map((t) => `DROP TABLE IF EXISTS "${t.replace(/"/g, '""')}"`));
          return tables;
        },

        async close() {
          if (closed) return;
          closed = true;
          client.close();
          if (file) await releaseFile(file);
        }
      };
    }
  };
}

/**
 * Tidy drizzle-kit's SQL: Gluon already runs schema changes with foreign key checks off (see
 * runStatements), so the PRAGMA lines are dropped, and drizzle-kit 0.31's push repeats
 * `CREATE INDEX` after rebuilding a table, so exact duplicates are dropped too.
 * @param {string[]} statements
 */
export function cleanStatements(statements) {
  const seen = new Set();
  const out = [];
  for (const raw of statements) {
    const s = raw.trim().replace(/;$/, '');
    if (/^PRAGMA foreign_keys\s*=\s*(ON|OFF)$/i.test(s)) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * drizzle-kit leaves `ON DELETE` out when it adds a column with a reference to a table that exists,
 * so deleting the document it points to would fail instead of emptying the column.
 * @param {string[]} statements
 * @param {any} cur  the snapshot the statements lead to
 */
export function fixAddedReferences(statements, cur) {
  return statements.map((statement) => {
    const m = /^ALTER TABLE `([^`]+)` ADD (?:COLUMN )?`([^`]+)` .*\bREFERENCES [^()]+\([^()]+\)(?=;?\s*$)/i.exec(statement);
    if (!m) return statement;
    const keys = /** @type {any[]} */ (Object.values(cur.tables?.[m[1]]?.foreignKeys ?? {}));
    const onDelete = keys.find((k) => k.columnsFrom.length === 1 && k.columnsFrom[0] === m[2])?.onDelete;
    return onDelete && onDelete !== 'no action' ? `${m[0]} ON DELETE ${onDelete}` : statement;
  });
}

/**
 * drizzle-kit 0.31 rebuilds SQLite tables with `INSERT INTO __new_t (cols) SELECT cols FROM t`,
 * but when columns are added in the same change it also selects the new columns from the old
 * table, which fails. Keep only the columns the old table really has.
 * @param {string[]} statements
 * @param {(table: string) => string[]} oldColumns
 */
export function fixRebuildCopies(statements, oldColumns) {
  const re = /^INSERT INTO `__new_([^`]+)`\((.*)\) SELECT (.*) FROM `([^`]+)`$/s;
  return statements.map((s) => {
    const m = re.exec(s);
    if (!m || m[1] !== m[4]) return s;
    const have = new Set(oldColumns(m[4]));
    if (!have.size) return s;
    const cols = m[2].split(',').map((c) => c.trim()).filter((c) => have.has(c.replace(/^"|"$/g, '')));
    return `INSERT INTO \`__new_${m[1]}\`(${cols.join(', ')}) SELECT ${cols.join(', ')} FROM \`${m[4]}\``;
  });
}
