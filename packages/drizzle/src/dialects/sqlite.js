import { sql } from 'drizzle-orm';
import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  alias
} from 'drizzle-orm/sqlite-core';

/**
 * SQLite specifics: column types, JSON functions, error mapping.
 * Timestamps are ISO-8601 UTC strings in TEXT columns, so string comparison orders them correctly.
 */
export const sqliteDialect = {
  name: 'sqlite',
  table: sqliteTable,
  index,
  uniqueIndex,
  alias,
  columns: {
    id: (name) => text(name),
    serial: (name) => integer(name),
    text: (name) => text(name),
    integer: (name) => integer(name),
    real: (name) => real(name),
    boolean: (name) => integer(name, { mode: 'boolean' }),
    timestamp: (name) => text(name),
    json: (name) => text(name, { mode: 'json' })
  },
  /** @param {any} builder */
  primaryKey: (builder, type) =>
    type === 'serial' ? builder.primaryKey({ autoIncrement: true }) : builder.primaryKey(),

  /** Case-insensitive LIKE. SQLite's LIKE ignores case for ASCII only. */
  ilike: (column, pattern) => sql`${column} like ${pattern} escape '\\'`,

  /** EXISTS over the elements of a JSON array column, with `element` = the element value. */
  jsonArrayExists: (column, buildCondition) => {
    const element = sql`je.value`;
    return sql`exists (select 1 from json_each(${column}) as je where ${buildCondition(element)})`;
  },
  /** A value inside a JSON element: `$.cta.label`. Segments are field names checked by config. */
  jsonExtract: (element, segments) => sql`json_extract(${element}, ${'$.' + segments.join('.')})`,
  /** The same value, for LIKE (SQLite compares it as text already). */
  jsonExtractText: (element, segments) => sql`json_extract(${element}, ${'$.' + segments.join('.')})`,
  /** JSON array length > 0. */
  jsonArrayNotEmpty: (column) => sql`(${column} is not null and json_array_length(${column}) > 0)`,

  /** Bind a JS value for comparison against raw JSON-extracted values. */
  jsonValue: (value) => (typeof value === 'boolean' ? (value ? 1 : 0) : value),

  normalizeTimestamp: (value) => value,

  /** The rows of a query built with `sql`. */
  all: (db, query) => db.all(query),

  /** Raw SQL through a Drizzle database or transaction. */
  execute: (db, statement) => db.run(sql.raw(statement)),

  /**
   * Turn driver errors into Gluon's neutral shapes. Returns null when not recognised.
   * @param {any} err
   */
  mapError(err) {
    const e = findCause(err, (x) => /UNIQUE constraint failed/i.test(x?.message ?? ''));
    if (e) {
      const m = /UNIQUE constraint failed: (.+)$/im.exec(e.message);
      const parts = (m?.[1] ?? '').split(',').map((s) => s.trim());
      const table = parts[0]?.split('.')[0];
      const columns = parts.map((p) => p.split('.')[1]).filter(Boolean);
      return Object.assign(new Error(`Unique constraint violated on ${m?.[1] ?? 'unknown column'}`), {
        gluonCode: 'unique',
        table,
        columns
      });
    }
    const fk = findCause(err, (x) => /FOREIGN KEY constraint failed/i.test(x?.message ?? ''));
    if (fk) return Object.assign(new Error('A related document does not exist.'), { gluonCode: 'foreignKey' });
    return null;
  }
};

/** @param {any} err @param {(e: any) => boolean} test */
function findCause(err, test) {
  let e = err;
  for (let i = 0; e && i < 5; i++) {
    if (test(e)) return e;
    e = e.cause;
  }
  return null;
}
