/**
 * Turn Gluon's table model into Drizzle table objects for one dialect.
 *
 * @param {{ tables: Map<string, any> }} model
 * @param {any} dialect
 * @returns {Record<string, any>} table name → Drizzle table
 */
export function buildDrizzleSchema(model, dialect) {
  /** @type {Record<string, any>} */
  const schema = {};
  const max = dialect.maxIdentifier ?? Infinity;
  const tooLong = (/** @type {string} */ name) => Buffer.byteLength(name) > max;
  for (const def of [...model.tables.values(), ...systemTables()]) {
    if (tooLong(def.name)) {
      throw new Error(`Gluon: the table name "${def.name}" is longer than ${dialect.name} allows (${max} bytes). Use a shorter collection slug.`);
    }
    /** @type {Record<string, any>} */
    const cols = {};
    for (const col of def.columns) {
      if (tooLong(col.name)) {
        throw new Error(
          `Gluon: the column name "${def.name}.${col.name}" is longer than ${dialect.name} allows (${max} bytes). ` +
            'Use shorter field names (a group\'s name is part of its fields\' column names).'
        );
      }
      const make = dialect.columns[col.type];
      if (!make) throw new Error(`Unknown column type "${col.type}" in ${def.name}.${col.name}`);
      let builder = make(col.name);
      if (col.primaryKey) builder = dialect.primaryKey(builder, col.type);
      if (col.notNull) builder = builder.notNull();
      if (col.references) {
        const ref = col.references;
        builder = builder.references(() => schema[ref.table][ref.column], { onDelete: ref.onDelete });
      }
      cols[col.name] = builder;
    }
    schema[def.name] = dialect.table(def.name, cols, (t) =>
      (def.indexes ?? []).map((ix) =>
        (ix.unique ? dialect.uniqueIndex(fitName(ix.name, max)) : dialect.index(fitName(ix.name, max))).on(...ix.columns.map((c) => t[c]))
      )
    );
  }
  return schema;
}

export const MIGRATIONS_TABLE = '_gluon_migrations';

/**
 * Index names are derived from table and column names, so they can grow past what a database
 * allows. A long one is cut and given a short hash of the full name, so it stays unique and
 * stays the same from one run to the next.
 * @param {string} name @param {number} max
 */
export function fitName(name, max) {
  if (Buffer.byteLength(name) <= max) return name;
  let h = 2166136261;
  for (const ch of name) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  const suffix = `_${h.toString(36)}`;
  return name.slice(0, max - suffix.length) + suffix;
}

/** Tables Gluon itself needs, independent of the config. */
function systemTables() {
  return [
    {
      name: MIGRATIONS_TABLE,
      columns: [
        { name: 'id', type: 'serial', primaryKey: true },
        { name: 'name', type: 'text', notNull: true },
        { name: 'batch', type: 'integer', notNull: true },
        { name: 'applied_at', type: 'timestamp', notNull: true }
      ],
      indexes: [{ name: `${MIGRATIONS_TABLE}_name_unique`, columns: ['name'], unique: true }]
    }
  ];
}
