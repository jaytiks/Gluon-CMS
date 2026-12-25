import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  integer,
  doublePrecision,
  boolean,
  serial,
  jsonb,
  index,
  uniqueIndex,
  alias,
  customType
} from 'drizzle-orm/pg-core';

/**
 * Timestamps are `timestamp(3) with time zone` columns that cross into JavaScript as ISO 8601
 * UTC strings (`2026-12-20T06:23:08.305Z`), the same shape the SQLite adapter stores, so the
 * core never sees a difference. Millisecond precision matches JavaScript dates.
 */
const timestamp = customType({
  dataType: () => 'timestamp(3) with time zone',
  /** @param {any} value */
  fromDriver: (value) => toISO(value),
  /** @param {any} value */
  toDriver: (value) => value
});

/** @param {any} value */
function toISO(value) {
  if (value === null || value === undefined) return value;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

/**
 * Postgres specifics: column types, JSON functions, error mapping.
 * Shared by the node-postgres and PGlite drivers (see @gluon-cms/db-postgres).
 */
export const postgresDialect = {
  name: 'postgres',
  table: pgTable,
  index,
  uniqueIndex,
  alias,
  /** Postgres cuts longer identifiers to 63 bytes, so longer ones are refused or shortened. */
  maxIdentifier: 63,
  columns: {
    id: (name) => text(name),
    serial: (name) => serial(name),
    text: (name) => text(name),
    integer: (name) => integer(name),
    real: (name) => doublePrecision(name),
    boolean: (name) => boolean(name),
    timestamp: (name) => timestamp(name),
    json: (name) => jsonb(name)
  },
  /** @param {any} builder */
  primaryKey: (builder) => builder.primaryKey(),

  /** Case-insensitive LIKE (Unicode-aware in Postgres). */
  ilike: (column, pattern) => sql`${column} ilike ${pattern} escape '\\'`,

  /**
   * EXISTS over the elements of a JSON array column. `scalar` arrays (hasMany selects) give each
   * element as text; arrays of objects (array and blocks rows) give each element as jsonb.
   */
  jsonArrayExists: (column, buildCondition, { scalar = false } = {}) => {
    const element = sql`je.value`;
    const fn = scalar ? sql`jsonb_array_elements_text` : sql`jsonb_array_elements`;
    return sql`exists (select 1 from ${fn}(coalesce(${column}, '[]'::jsonb)) as je(value) where ${buildCondition(element)})`;
  },
  /** A value inside a JSON element, as jsonb (JSON null reads as SQL null, like SQLite). */
  jsonExtract: (element, segments) => sql`nullif(${element} #> ${pathLiteral(segments)}, 'null'::jsonb)`,
  /** The same value as text, for LIKE. */
  jsonExtractText: (element, segments) => sql`(${element} #>> ${pathLiteral(segments)})`,
  /** JSON array length > 0. */
  jsonArrayNotEmpty: (column) => sql`(${column} is not null and jsonb_array_length(${column}) > 0)`,

  /** Bind a JS value for comparison against jsonb values extracted from a row. */
  jsonValue: (value) => sql`${JSON.stringify(value)}::jsonb`,

  normalizeTimestamp: toISO,

  /** The rows of a query built with `sql`. */
  all: async (db, query) => (await db.execute(query)).rows,

  /**
   * Lock the rows a select finds. NO KEY: rows that refer to them can still be written, as
   * publishing and saving do.
   */
  lockRows: (query) => query.for('no key update'),

  /** Hold a lock on a name until the transaction ends. */
  lockName: (db, name) => db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`),

  /** Raw SQL through a Drizzle database or transaction. */
  execute: (db, statement) => db.execute(sql.raw(statement)),

  /**
   * Turn driver errors into Gluon's neutral shapes. Returns null when not recognised.
   * @param {any} err
   */
  mapError(err) {
    const e = findCause(err, (x) => x?.code === '23505');
    if (e) {
      // detail: Key (slug, _locale)=(about, en) already exists.
      const m = /^Key \((.+?)\)=/.exec(e.detail ?? '');
      const columns = m ? m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')) : [];
      return Object.assign(new Error(`Unique constraint violated on ${e.table ?? 'unknown table'} (${columns.join(', ')})`), {
        gluonCode: 'unique',
        table: e.table,
        columns
      });
    }
    const fk = findCause(err, (x) => x?.code === '23503');
    if (fk) return Object.assign(new Error('A related document does not exist.'), { gluonCode: 'foreignKey' });
    return null;
  }
};

/** A `text[]` path for `#>`: `{cta,label}`. Segments are field names checked by the config. */
function pathLiteral(segments) {
  return sql`${'{' + segments.join(',') + '}'}::text[]`;
}

/** @param {any} err @param {(e: any) => boolean} test */
function findCause(err, test) {
  let e = err;
  for (let i = 0; e && i < 5; i++) {
    if (test(e)) return e;
    e = e.cause;
  }
  return null;
}
