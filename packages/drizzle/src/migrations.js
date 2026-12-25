import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MIGRATIONS_TABLE } from './schema.js';
import { applyRenames, describeAmbiguity, parseRenames, reverseRenames, splitChange } from './plan.js';

/**
 * Migration files: `<dir>/<timestamp>_<name>.js` (up/down) plus `<timestamp>_<name>.json`, the
 * schema snapshot after that migration. The next migration is the diff between the latest
 * snapshot and the schema built from the current config.
 *
 * @param {Object} options
 * @param {string} options.dir
 * @param {Record<string, any>} options.schema   Drizzle tables built from the config
 * @param {(schema: Record<string, any>, prevId?: string) => Promise<any>} options.snapshot
 * @param {(prev: any, cur: any) => Promise<string[]>} options.diff  SQL for a change with nothing ambiguous in it
 * @param {(op: { kind: 'table' | 'column', table: string, from: string, to: string }) => string} options.renameSql
 * @param {(statements: string[]) => Promise<void>} options.runStatements  atomic, FK checks deferred
 * @param {(statement: string) => Promise<any[]>} options.query  read rows
 * @param {() => Promise<string[]>} options.listTables
 * @param {any} options.db   Drizzle database, passed to migrations for data changes
 */
export function createMigrator({ dir, schema, snapshot, diff, renameSql, runStatements, query, listTables, db }) {
  const absDir = path.resolve(dir);

  async function files() {
    if (!existsSync(absDir)) return [];
    const names = (await readdir(absDir)).filter((f) => /^\d{8}T\d{6}_[\w-]+\.js$/.test(f)).sort();
    return names.map((f) => f.replace(/\.js$/, ''));
  }

  async function applied() {
    const tables = await listTables();
    if (!tables.includes(MIGRATIONS_TABLE)) return [];
    const rows = await query(`select name, batch from "${MIGRATIONS_TABLE}" order by id`);
    return rows.map((r) => ({ name: String(r.name), batch: Number(r.batch) }));
  }

  async function load(name) {
    return import(/* @vite-ignore */ pathToFileURL(path.join(absDir, `${name}.js`)).href);
  }

  /** Collect the SQL a migration's up/down queues with execute(). */
  async function collect(fn, extra) {
    /** @type {string[]} */
    const statements = [];
    await fn({ execute: async (s) => void statements.push(s), db, ...extra });
    return statements;
  }

  const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

  return {
    hasMigrations: async () => (await applied()).length > 0,

    async status() {
      const done = await applied();
      const doneNames = new Set(done.map((d) => d.name));
      const all = await files();
      return {
        applied: done.map((d) => d.name),
        pending: all.filter((n) => !doneNames.has(n))
      };
    },

    /** Apply pending migrations, each atomically. Returns the names applied. */
    async migrate(extra = {}) {
      const done = await applied();
      const doneNames = new Set(done.map((d) => d.name));
      const batch = Math.max(0, ...done.map((d) => d.batch)) + 1;
      const pending = (await files()).filter((n) => !doneNames.has(n));
      for (const name of pending) {
        const mod = await load(name);
        const statements = await collect(mod.up, extra);
        statements.push(
          `insert into "${MIGRATIONS_TABLE}" ("name", "batch", "applied_at") values (${quote(name)}, ${batch}, ${quote(new Date().toISOString())})`
        );
        await runStatements(statements);
      }
      return pending;
    },

    /** Roll back the last batch, newest first. Returns the names rolled back. */
    async down(extra = {}) {
      const done = await applied();
      if (!done.length) return [];
      const last = Math.max(...done.map((d) => d.batch));
      const names = done.filter((d) => d.batch === last).map((d) => d.name).reverse();
      for (const name of names) {
        const mod = await load(name);
        const statements = await collect(mod.down, extra);
        // Remove the record first: the initial migration's down drops the migrations table.
        statements.unshift(`delete from "${MIGRATIONS_TABLE}" where "name" = ${quote(name)}`);
        await runStatements(statements);
      }
      return names;
    },

    /**
     * Write a migration for the difference between the last snapshot and the current config.
     * Returns null when there is nothing to change. Throws (gluonCode 'ambiguous') when columns
     * or tables are removed and others added in the same place, unless `renames` explains them
     * or `acceptDrops` confirms the removals.
     * @param {string} [label]
     * @param {{ renames?: string[], acceptDrops?: boolean }} [options]
     */
    async create(label = 'migration', options = {}) {
      const all = await files();
      const prevName = all[all.length - 1];
      const prev = prevName
        ? JSON.parse(await readFile(path.join(absDir, `${prevName}.json`), 'utf8'))
        : await snapshot({});
      const cur = await snapshot(schema, prev.id);
      const renames = parseRenames(options.renames);

      const forward = applyRenames(prev, renames);
      const split = splitChange(forward.snapshot, cur);
      if (split.ambiguous.length && !options.acceptDrops) {
        throw Object.assign(new Error(describeAmbiguity(split.ambiguous)), { gluonCode: 'ambiguous', ambiguous: split.ambiguous });
      }
      const up = [
        ...forward.statements.map(renameSql),
        ...(await diff(forward.snapshot, split.mid)),
        ...(await diff(split.mid, cur))
      ];
      if (!up.length) return null;

      const backward = applyRenames(cur, reverseRenames(renames));
      const back = splitChange(backward.snapshot, prev);
      const down = [
        ...backward.statements.map(renameSql),
        ...(await diff(backward.snapshot, back.mid)),
        ...(await diff(back.mid, prev))
      ];

      const stamp = nextStamp(prevName);
      const safe = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'migration';
      const name = `${stamp}_${safe}`;
      await mkdir(absDir, { recursive: true });
      await writeFile(path.join(absDir, `${name}.js`), migrationSource(name, up, down));
      await writeFile(path.join(absDir, `${name}.json`), JSON.stringify(cur, null, 2) + '\n');
      return { name, up, down };
    }
  };
}

function migrationSource(name, up, down) {
  const body = (list) => list.map((s) => `  await execute(${JSON.stringify(s)});`).join('\n') || '  // nothing to do';
  return `// Migration ${name}, generated by Gluon CMS. Review it, edit it if needed, and commit it.
//
// execute(sql) queues a statement. All queued statements run in one transaction after this
// function returns, with foreign key checks deferred so tables can be rebuilt safely.
// \`db\` is the Drizzle database, for reading data while preparing a data migration.

/** @param {{ execute: (sql: string) => Promise<void>, db: any }} args */
export async function up({ execute }) {
${body(up)}
}

/** @param {{ execute: (sql: string) => Promise<void>, db: any }} args */
export async function down({ execute }) {
${body(down)}
}
`;
}

/** A `YYYYMMDDTHHMMSS` timestamp, strictly later than the previous migration's. */
function nextStamp(prevName) {
  const fmt = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  let now = new Date();
  if (prevName) {
    const p = prevName.slice(0, 15);
    const prev = new Date(`${p.slice(0, 4)}-${p.slice(4, 6)}-${p.slice(6, 8)}T${p.slice(9, 11)}:${p.slice(11, 13)}:${p.slice(13, 15)}Z`);
    if (fmt(now) <= p) now = new Date(prev.getTime() + 1000);
  }
  return fmt(now);
}
