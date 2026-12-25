import { splitChange } from './plan.js';

/** Holds the schema snapshot of a database managed by push (development only). */
export const PUSH_TABLE = '_gluon_schema';

/**
 * Development only: bring the database in line with the config without migrations. The schema
 * last pushed is stored in the database, and the change is planned from it the same way as a
 * migration, so nothing ever stops to ask a question. A change that would delete stored values
 * is refused unless `acceptDataLoss` is set. Renames cannot be expressed here: a renamed field
 * is a removed field plus a new one.
 *
 * Shared by the database adapters; each passes its own SQL plumbing.
 *
 * @param {Object} io
 * @param {Record<string, any>} io.schema  Drizzle tables built from the config
 * @param {(schema: Record<string, any>, prevId?: string) => Promise<any>} io.snapshot
 * @param {(prev: any, cur: any) => Promise<string[]>} io.diff
 * @param {(statements: string[]) => Promise<void>} io.runStatements  atomic
 * @param {(statement: string) => Promise<any[]>} io.query
 * @param {() => Promise<string[]>} io.listTables  the database's own tables (no system tables)
 * @param {(name: string) => string} io.ident   quote an identifier
 * @param {(value: string) => string} io.literal  quote a string
 * @param {{ acceptDataLoss?: boolean }} [opts]
 * @returns {Promise<{ statements: string[], lost: string[] }>}
 */
export async function pushSchema(io, opts = {}) {
  const { schema, snapshot, diff, runStatements, query, listTables, ident, literal } = io;
  const tables = await listTables();
  let prev;
  if (tables.includes(PUSH_TABLE)) {
    const [row] = await query(`select snapshot from ${ident(PUSH_TABLE)} where id = 1`);
    prev = row ? (typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot) : null;
  }
  if (!prev) {
    const own = tables.filter((t) => t !== PUSH_TABLE);
    if (own.length) {
      throw Object.assign(
        new Error(
          `Gluon: push manages only databases it created, and this one already has tables (${own.slice(0, 5).join(', ')}${own.length > 5 ? ', …' : ''}). ` +
            'Use a new database, or use migrations.'
        ),
        { gluonCode: 'notPushManaged' }
      );
    }
    prev = await snapshot({});
  }
  const cur = await snapshot(schema, prev.id);
  const { mid, droppedTables, droppedColumns } = splitChange(prev, cur);

  /** @type {string[]} */
  const lost = [];
  for (const t of droppedTables) {
    const n = Number((await query(`select count(*) as n from ${ident(t)}`))[0].n);
    if (n) lost.push(`table "${t}" (${n} row${n === 1 ? '' : 's'})`);
  }
  for (const { table, column } of droppedColumns) {
    if (droppedTables.includes(table)) continue;
    const n = Number((await query(`select count(*) as n from ${ident(table)} where ${ident(column)} is not null`))[0].n);
    if (n) lost.push(`column "${table}.${column}" (${n} value${n === 1 ? '' : 's'})`);
  }
  if (lost.length && !opts.acceptDataLoss) {
    throw Object.assign(
      new Error(
        'Gluon: the config change would delete data, so the database was not changed:\n' +
          lost.map((l) => `  - ${l}`).join('\n') +
          '\nIf you renamed a field or collection, push sees a removal plus an addition; to keep the data, ' +
          'rename it back, or move to migrations (`gluon migrate:create --rename ...`).' +
          '\nTo apply the change and lose the data, use push: { acceptDataLoss: true } once.'
      ),
      { gluonCode: 'dataLoss', lost }
    );
  }

  const statements = [...(await diff(prev, mid)), ...(await diff(mid, cur))];
  if (!statements.length && tables.includes(PUSH_TABLE)) return { statements, lost };
  await runStatements([
    ...statements,
    `CREATE TABLE IF NOT EXISTS ${ident(PUSH_TABLE)} (id integer PRIMARY KEY, snapshot text NOT NULL)`,
    `INSERT INTO ${ident(PUSH_TABLE)} (id, snapshot) VALUES (1, ${literal(JSON.stringify(cur))}) ` +
      'ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot'
  ]);
  return { statements, lost };
}

/** drizzle-kit draws a progress spinner on stdout while it reads the schema; keep it quiet. */
export async function quietly(fn) {
  const write = process.stdout.write;
  process.stdout.write = /** @type {any} */ (() => true);
  try {
    return await fn();
  } finally {
    process.stdout.write = write;
  }
}
