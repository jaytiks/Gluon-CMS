import pg from 'pg';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import {
  buildDrizzleSchema,
  createAuthStore,
  createRateLimitStore,
  createScheduleStore,
  createSearchStore,
  createDocumentStore,
  createMigrator,
  postgresDialect,
  pushSchema,
  quietly
} from '@gluon-cms/drizzle';

const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;

/**
 * Postgres database adapter for Gluon CMS.
 *
 * In production it connects with node-postgres (`pg`) and a connection pool. For development
 * and tests it can instead run PGlite, a full Postgres compiled to WebAssembly that runs inside
 * the Node process (install `@electric-sql/pglite` yourself to use it).
 *
 * @param {Object} options
 * @param {string} [options.url]    `postgres://user:password@host:5432/db` (read it from an env
 *   variable without the PUBLIC_ prefix)
 * @param {pg.Pool} [options.pool]  an existing node-postgres pool, instead of `url`
 * @param {true | string | any} [options.pglite]  run PGlite instead: `true` (in memory), a data
 *   directory, or a PGlite instance
 * @param {string} [options.schema]  the Postgres schema to keep Gluon's tables in (default:
 *   the connection's `search_path`, normally `public`). Created if missing.
 * @param {number} [options.max]     pool size, default 10
 * @param {boolean | { acceptDataLoss?: boolean }} [options.push]
 *   Development only: sync the database to the config at startup without migrations.
 * @param {string} [options.migrationDir]  default `./migrations`
 * @param {'onStartup'} [options.migrate]  apply pending migrations when the app starts
 */
export function postgresAdapter(options) {
  const given = [options?.url, options?.pool, options?.pglite].filter((v) => v !== undefined && v !== null && v !== false);
  if (given.length !== 1) {
    throw new Error(
      'postgresAdapter needs exactly one of: url (e.g. postgresAdapter({ url: process.env.DATABASE_URL })), pool, or pglite.'
    );
  }
  if (options.schema !== undefined && !/^[a-z_][a-z0-9_]{0,62}$/.test(options.schema)) {
    throw new Error('postgresAdapter: schema must be a lowercase name such as "cms" (letters, digits and _).');
  }
  return {
    name: 'postgres',
    options,
    /**
     * The same adapter with some options changed, e.g. another database (backup drills). Giving
     * one of url, pool or pglite replaces the others.
     * @param {Partial<typeof options>} overrides
     */
    withOptions: (overrides) => {
      const conn = ['url', 'pool', 'pglite'].some((k) => overrides[k] !== undefined) ? { url: undefined, pool: undefined, pglite: undefined } : {};
      return postgresAdapter({ ...options, ...conn, ...overrides });
    },
    /**
     * Called by createCMS with the table model built from the config.
     * @param {{ model: any, localeCodes: string[] }} args
     */
    async init({ model, localeCodes }) {
      const conn = options.pglite !== undefined ? await openPGlite(options) : openPool(options);
      const db = conn.db;
      let closed = false;
      const schema = buildDrizzleSchema(model, postgresDialect);
      const store = createDocumentStore({ db, dialect: postgresDialect, model, schema, localeCodes });

      const listTables = async () =>
        (await conn.query(`select tablename from pg_tables where schemaname = current_schema()`)).map((r) => String(r.tablename));
      const kit = () => import('drizzle-kit/api');
      const snapshot = async (s, prevId) => (await kit()).generateDrizzleJson(s, prevId);
      /** SQL for a change with nothing ambiguous in it (see @gluon-cms/drizzle plan.js). */
      const diff = async (prev, cur) => cleanStatements(await quietly(async () => (await kit()).generateMigration(prev, cur)));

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
        runStatements: conn.runStatements,
        query: conn.query,
        listTables
      });

      return {
        ...store,
        name: 'postgres',
        dialect: 'postgres',
        drizzle: db,
        schema,
        migrator,
        runStatements: conn.runStatements,
        listTables,
        /** Raw SQL that returns rows, for migrations, scripts and tests. */
        query: conn.query,
        /** Credentials, sessions and API keys (present when the config has an auth collection). */
        auth: schema._gluon_sessions ? createAuthStore({ db, schema, dialect: postgresDialect }) : null,
        /** Shared rate limit counters (present when rateLimit.store is 'database'). */
        rateLimits: schema._gluon_rate_limits ? createRateLimitStore({ db, schema }) : null,
        /** Planned publishes (present when an entity has `versions.drafts.schedule`). */
        schedules: schema._gluon_schedules ? createScheduleStore({ db, schema }) : null,
        /** The search index (present when a collection has `search`). */
        search: schema._gluon_search ? createSearchStore({ db, schema, dialect: postgresDialect, documents: store }) : null,

        /**
         * Development only: bring the database in line with the config without migrations.
         * See pushSchema in @gluon-cms/drizzle.
         * @param {{ acceptDataLoss?: boolean }} [opts]
         */
        push(opts = {}) {
          return pushSchema(
            { schema, snapshot, diff, runStatements: conn.runStatements, query: conn.query, listTables, ident, literal },
            opts
          );
        },

        /** Drop every table in Gluon's schema (development and tests only; the CLI refuses this in production). */
        async dropAll() {
          const tables = await listTables();
          if (tables.length) await conn.runStatements([`DROP TABLE IF EXISTS ${tables.map(ident).join(', ')} CASCADE`]);
          return tables;
        },

        async close() {
          if (closed) return;
          closed = true;
          await conn.close();
        }
      };
    }
  };
}

/**
 * node-postgres pool. With `schema`, every connection starts with that `search_path`.
 * @param {any} options
 */
function openPool(options) {
  const pool =
    options.pool ??
    new pg.Pool({
      connectionString: options.url,
      max: options.max ?? 10,
      ...(options.schema ? { options: `-c search_path=${options.schema}` } : {})
    });
  const ready = options.schema ? pool.query(`CREATE SCHEMA IF NOT EXISTS ${ident(options.schema)}`) : Promise.resolve();
  const wait = async () => {
    await ready;
  };
  return {
    db: drizzleNodePg(pool),
    /** @param {string} statement */
    async query(statement) {
      await wait();
      return (await pool.query(statement)).rows;
    },
    /** All statements in one transaction (Postgres runs schema changes transactionally). */
    async runStatements(/** @type {string[]} */ statements) {
      await wait();
      if (!statements.length) return;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const s of statements) await client.query(s);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      // A pool passed in belongs to the caller.
      if (!options.pool) await pool.end();
    }
  };
}

/** @param {any} options */
async function openPGlite(options) {
  let client = options.pglite;
  let own = false;
  if (client === true || typeof client === 'string') {
    let mod;
    try {
      mod = await import('@electric-sql/pglite');
    } catch {
      throw new Error('postgresAdapter({ pglite }) needs the @electric-sql/pglite package: npm install -D @electric-sql/pglite');
    }
    client = new mod.PGlite(client === true ? undefined : client);
    own = true;
  }
  if (options.schema) await client.exec(`CREATE SCHEMA IF NOT EXISTS ${ident(options.schema)}; SET search_path TO ${ident(options.schema)};`);
  const { drizzle } = await import('drizzle-orm/pglite');
  return {
    db: drizzle(client),
    /** @param {string} statement */
    async query(statement) {
      return (await client.query(statement)).rows;
    },
    async runStatements(/** @type {string[]} */ statements) {
      if (!statements.length) return;
      await client.transaction(async (/** @type {any} */ tx) => {
        for (const s of statements) await tx.query(s);
      });
    },
    async close() {
      if (own) await client.close();
    }
  };
}

/**
 * Tidy drizzle-kit's SQL:
 * - drizzle-kit names the `public` schema in foreign keys (`REFERENCES "public"."pages"`);
 *   Gluon keeps every table in one schema chosen by `search_path`, so names are left
 *   unqualified and the `schema` option works.
 * - A changed column type (`SET DATA TYPE integer`) needs `USING` to convert existing values,
 *   or Postgres refuses it. Values that cannot be converted still stop the migration.
 * @param {string[]} statements
 */
export function cleanStatements(statements) {
  return statements
    .map((raw) =>
      raw
        .trim()
        .replace(/;$/, '')
        .replaceAll('"public".', '')
        .replace(/^(ALTER TABLE "[^"]+" ALTER COLUMN ("[^"]+") SET DATA TYPE ([^;]+?))$/s, (_, all, col, type) =>
          /\sUSING\s/i.test(all) ? all : `${all} USING ${col}::${type}`
        )
    )
    .filter(Boolean);
}
