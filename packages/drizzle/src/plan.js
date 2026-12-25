/**
 * Schema change planning on drizzle-kit snapshots.
 *
 * drizzle-kit cannot tell a rename from "drop one column, add another", so when a change contains
 * both it stops to ask in an interactive terminal prompt, which fails (or hangs) in a dev server,
 * CI or a script. Gluon never lets it get that far: renames are applied first from what the
 * developer said explicitly, and the rest of the change is split into a "drops only" step and an
 * "adds and changes only" step. Neither step has anything ambiguous to ask about.
 */

/**
 * @typedef {{ table: string, from: string, to: string }} ColumnRename
 * @typedef {{ from: string, to: string }} TableRename
 * @typedef {{ tables: TableRename[], columns: ColumnRename[] }} Renames
 */

const clone = (v) => structuredClone(v);

/**
 * Snapshots differ by dialect: SQLite keys tables by name, Postgres by `schema.name`, and
 * Postgres index columns are objects (`{ expression, isExpression, … }`). These helpers let the
 * planner work on both.
 */
/** The snapshot key of a table, by its name. */
const keyOf = (snap, name) => Object.keys(snap.tables).find((k) => (snap.tables[k].name ?? k) === name);
/** A table's name, from its snapshot key. */
const nameOf = (snap, key) => snap.tables[key]?.name ?? key;
/** Column names of an index, unique constraint or key. */
const colNames = (cols = []) => cols.map((c) => (typeof c === 'string' ? c : c.isExpression ? null : c.expression));
/** Rename one column inside an index or constraint column list. */
const swapCols = (cols, from, to) =>
  cols.map((c) =>
    typeof c === 'string' ? (c === from ? to : c) : !c.isExpression && c.expression === from ? { ...c, expression: to } : c
  );

/**
 * Parse rename specs: `old_table:new_table` or `table.old_column:new_column`.
 * @param {string[]} specs
 * @returns {Renames}
 */
export function parseRenames(specs = []) {
  /** @type {Renames} */
  const out = { tables: [], columns: [] };
  for (const spec of specs) {
    const m = /^([a-z_][a-z0-9_]*)(?:\.([a-z_][a-z0-9_]*))?:([a-z_][a-z0-9_]*)$/i.exec(spec.trim());
    if (!m) throw new Error(`Invalid rename "${spec}". Use table.old_column:new_column or old_table:new_table.`);
    if (m[2]) out.columns.push({ table: m[1], from: m[2], to: m[3] });
    else out.tables.push({ from: m[1], to: m[3] });
  }
  return out;
}

/** @param {Renames} renames */
export function reverseRenames(renames) {
  return {
    tables: renames.tables.map((r) => ({ from: r.to, to: r.from })),
    columns: renames.columns.map((r) => {
      const t = renames.tables.find((x) => x.from === r.table);
      return { table: t ? t.to : r.table, from: r.to, to: r.from };
    })
  };
}

/**
 * Apply renames to a snapshot. Column renames name the table as it is *before* any table rename.
 * @param {any} snap
 * @param {Renames} renames
 * @returns {{ snapshot: any, statements: { kind: 'table' | 'column', table: string, from: string, to: string }[] }}
 */
export function applyRenames(snap, renames) {
  const s = clone(snap);
  /** @type {{ kind: 'table' | 'column', table: string, from: string, to: string }[]} */
  const statements = [];
  for (const r of renames.columns) {
    const t = s.tables[keyOf(s, r.table) ?? ''];
    if (!t) throw new Error(`Cannot rename ${r.table}.${r.from}: there is no table "${r.table}".`);
    if (!t.columns[r.from]) throw new Error(`Cannot rename ${r.table}.${r.from}: there is no such column.`);
    if (t.columns[r.to]) throw new Error(`Cannot rename ${r.table}.${r.from} to "${r.to}": that column already exists.`);
    t.columns = Object.fromEntries(
      Object.entries(t.columns).map(([k, c]) => (k === r.from ? [r.to, { ...c, name: r.to }] : [k, c]))
    );
    const swap = (cols) => swapCols(cols, r.from, r.to);
    for (const idx of Object.values(t.indexes ?? {})) idx.columns = swap(idx.columns);
    for (const u of Object.values(t.uniqueConstraints ?? {})) u.columns = swap(u.columns);
    for (const fk of Object.values(t.foreignKeys ?? {})) fk.columnsFrom = swap(fk.columnsFrom);
    for (const other of Object.values(s.tables)) {
      for (const fk of Object.values(other.foreignKeys ?? {})) {
        if (fk.tableTo === r.table) fk.columnsTo = swap(fk.columnsTo);
      }
    }
    statements.push({ kind: 'column', table: r.table, from: r.from, to: r.to });
  }
  for (const r of renames.tables) {
    const fromKey = keyOf(s, r.from);
    if (!fromKey) throw new Error(`Cannot rename table "${r.from}": it does not exist.`);
    if (keyOf(s, r.to)) throw new Error(`Cannot rename table "${r.from}" to "${r.to}": that table already exists.`);
    const toKey = fromKey.slice(0, fromKey.length - r.from.length) + r.to;
    s.tables = Object.fromEntries(
      Object.entries(s.tables).map(([k, t]) => (k === fromKey ? [toKey, { ...t, name: r.to }] : [k, t]))
    );
    for (const t of Object.values(s.tables)) {
      for (const fk of Object.values(t.foreignKeys ?? {})) {
        if (fk.tableFrom === r.from) fk.tableFrom = r.to;
        if (fk.tableTo === r.from) fk.tableTo = r.to;
      }
    }
    statements.push({ kind: 'table', table: r.from, from: r.from, to: r.to });
  }
  return { snapshot: s, statements };
}

/**
 * Split `prev → cur` into `prev → mid` (only drops) and `mid → cur` (only additions and changes).
 * @param {any} prev  snapshot, renames already applied
 * @param {any} cur
 */
export function splitChange(prev, cur) {
  const mid = clone(prev);
  /** @type {string[]} */
  const droppedTables = [];
  /** @type {{ table: string, column: string }[]} */
  const droppedColumns = [];
  /** @type {string[]} */
  const addedTables = [];
  /** @type {{ table: string, column: string }[]} */
  const addedColumns = [];

  for (const key of Object.keys(prev.tables)) {
    if (!cur.tables[key]) {
      droppedTables.push(nameOf(prev, key));
      delete mid.tables[key];
    }
  }
  for (const [key, table] of Object.entries(mid.tables)) {
    const want = cur.tables[key];
    const gone = Object.keys(table.columns).filter((c) => !want.columns[c]);
    if (!gone.length) continue;
    for (const c of gone) {
      droppedColumns.push({ table: nameOf(mid, key), column: c });
      delete table.columns[c];
    }
    const touches = (cols) => colNames(cols).some((c) => c !== null && gone.includes(c));
    for (const key of ['indexes', 'uniqueConstraints']) {
      for (const [k, v] of Object.entries(table[key] ?? {})) if (touches(v.columns)) delete table[key][k];
    }
    for (const [k, fk] of Object.entries(table.foreignKeys ?? {})) if (touches(fk.columnsFrom)) delete table.foreignKeys[k];
    for (const [k, pk] of Object.entries(table.compositePrimaryKeys ?? {})) if (touches(pk.columns ?? [])) delete table.compositePrimaryKeys[k];
  }
  // Foreign keys pointing at dropped tables go too.
  for (const table of Object.values(mid.tables)) {
    for (const [k, fk] of Object.entries(table.foreignKeys ?? {})) {
      if (droppedTables.includes(fk.tableTo)) delete table.foreignKeys[k];
    }
  }
  for (const [key, table] of Object.entries(cur.tables)) {
    const name = nameOf(cur, key);
    if (!prev.tables[key]) addedTables.push(name);
    else for (const c of Object.keys(table.columns)) if (!prev.tables[key].columns[c]) addedColumns.push({ table: name, column: c });
  }

  /** Places where a rename is possible: something dropped and something added at the same level. */
  const ambiguous = [];
  if (droppedTables.length && addedTables.length) ambiguous.push({ kind: 'tables', dropped: droppedTables, added: addedTables });
  for (const table of new Set(droppedColumns.map((d) => d.table))) {
    const added = addedColumns.filter((a) => a.table === table).map((a) => a.column);
    if (added.length) {
      ambiguous.push({ kind: 'columns', table, dropped: droppedColumns.filter((d) => d.table === table).map((d) => d.column), added });
    }
  }
  return { mid, droppedTables, droppedColumns, addedTables, addedColumns, ambiguous };
}

/** A readable explanation of ambiguous changes, with the flags that resolve them. */
export function describeAmbiguity(ambiguous) {
  const lines = ambiguous.map((a) =>
    a.kind === 'tables'
      ? `  - tables removed: ${a.dropped.join(', ')}; tables added: ${a.added.join(', ')}`
      : `  - in "${a.table}": columns removed: ${a.dropped.join(', ')}; columns added: ${a.added.join(', ')}`
  );
  const example = ambiguous[0].kind === 'tables'
    ? `--rename ${ambiguous[0].dropped[0]}:${ambiguous[0].added[0]}`
    : `--rename ${ambiguous[0].table}.${ambiguous[0].dropped[0]}:${ambiguous[0].added[0]}`;
  return (
    'This change removes and adds at the same time, which could be a rename:\n' +
    lines.join('\n') +
    `\nIf something was renamed, say so to keep its data, e.g. ${example}` +
    '\nIf the removals are real (their data will be deleted), pass --accept-drops.'
  );
}
