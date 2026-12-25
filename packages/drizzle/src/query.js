import {
  and,
  or,
  not,
  eq,
  ne,
  gt,
  gte,
  lt,
  lte,
  inArray,
  notInArray,
  isNull,
  isNotNull,
  exists,
  sql
} from 'drizzle-orm';
import { searchCond } from './search-store.js';

/**
 * Compiles Gluon's normalized `where` tree (built and checked by the core, see
 * gluon-cms/src/query/where.js) into a Drizzle SQL condition.
 *
 * @typedef {Object} QueryContext
 * @property {any} db           Drizzle database or transaction
 * @property {Record<string, any>} schema
 * @property {any} dialect
 * @property {any} model        Gluon table model
 * @property {any} entity       entity storage (from the model)
 * @property {any} main         main table (or an alias of it)
 * @property {any} loc          joined locales table alias for `locale`, or null
 * @property {string | null} locale
 * @property {{ n: number }} aliases  counter for unique subquery aliases
 */

const TRUE = sql`1 = 1`;
const FALSE = sql`1 = 0`;

/** @param {any} node @param {QueryContext} ctx @returns {any} */
export function compileWhere(node, ctx) {
  if (!node) return undefined;
  switch (node.type) {
    case 'true':
      return TRUE;
    case 'false':
      return FALSE;
    case 'and':
      return node.items.length ? and(...node.items.map((n) => compileWhere(n, ctx))) : TRUE;
    case 'or':
      return node.items.length ? or(...node.items.map((n) => compileWhere(n, ctx))) : FALSE;
    case 'join':
      return compileJoin(node, ctx);
    case 'search':
      return searchCond(node, ctx);
    case 'cond':
      return compileCond(node, ctx);
    default:
      throw new Error(`Unknown where node type "${node.type}"`);
  }
}

/** @param {QueryContext} ctx @param {'main' | 'locales'} table */
function columnOf(ctx, table, column) {
  const t = table === 'main' ? ctx.main : ctx.loc;
  if (!t) throw new Error(`No ${table} table joined for column ${column}`);
  const col = t[column];
  if (!col) throw new Error(`Unknown column ${column}`);
  return col;
}

export function escapeLike(value) {
  return `%${String(value).replace(/[\\%_]/g, '\\$&')}%`;
}

function compileCond(node, ctx) {
  const { target, op, value } = node;
  switch (target.kind) {
    case 'column':
      if (target.valueType === 'jsonArray') return jsonArrayCond(columnOf(ctx, target.table, target.column), op, value, ctx);
      if (target.valueType === 'json') {
        if (op !== 'exists') throw new Error(`Operator ${op} not supported on JSON fields`);
        const col = columnOf(ctx, target.table, target.column);
        return value ? isNotNull(col) : isNull(col);
      }
      return scalarCond(columnOf(ctx, target.table, target.column), op, value, ctx);
    case 'rels':
      return relsCond(target, op, value, ctx);
    case 'jsonPath':
      return jsonPathCond(columnOf(ctx, target.table, target.column), target.segments, op, value, ctx);
    default:
      throw new Error(`Unknown where target kind "${target.kind}"`);
  }
}

function scalarCond(col, op, value, ctx) {
  switch (op) {
    case 'equals':
      return value === null ? isNull(col) : eq(col, value);
    case 'not_equals':
      return value === null ? isNotNull(col) : or(ne(col, value), isNull(col));
    case 'in':
      return value.length ? inArray(col, value) : FALSE;
    case 'not_in':
      return value.length ? or(notInArray(col, value), isNull(col)) : TRUE;
    case 'like':
    case 'contains':
      return ctx.dialect.ilike(col, escapeLike(value));
    case 'greater_than':
      return gt(col, value);
    case 'greater_than_equal':
      return gte(col, value);
    case 'less_than':
      return lt(col, value);
    case 'less_than_equal':
      return lte(col, value);
    case 'exists':
      return value ? isNotNull(col) : isNull(col);
    default:
      throw new Error(`Operator ${op} not supported`);
  }
}

/** hasMany select: a JSON array of strings. */
function jsonArrayCond(col, op, value, ctx) {
  const { dialect } = ctx;
  const anyOf = (values) =>
    dialect.jsonArrayExists(col, (el) => sql`${el} in (${sql.join(values.map((v) => sql`${v}`), sql`, `)})`, { scalar: true });
  switch (op) {
    case 'equals':
    case 'contains':
      return anyOf([value]);
    case 'in':
      return value.length ? anyOf(value) : FALSE;
    case 'not_equals':
      return not(anyOf([value]));
    case 'not_in':
      return value.length ? not(anyOf(value)) : TRUE;
    case 'exists':
      return value ? dialect.jsonArrayNotEmpty(col) : not(dialect.jsonArrayNotEmpty(col));
    default:
      throw new Error(`Operator ${op} not supported on hasMany select fields`);
  }
}

/** A field inside the rows of an array or blocks field (JSON column). Matches if any row matches. */
function jsonPathCond(col, segments, op, value, ctx) {
  const { dialect } = ctx;
  const any = (build) => dialect.jsonArrayExists(col, (el) => build(dialect.jsonExtract(el, segments)));
  const anyText = (build) => dialect.jsonArrayExists(col, (el) => build(dialect.jsonExtractText(el, segments)));
  const bind = (v) => dialect.jsonValue(v);
  const list = (values) => sql.join(values.map((v) => sql`${bind(v)}`), sql`, `);
  switch (op) {
    case 'equals':
      return value === null ? any((x) => sql`${x} is null`) : any((x) => sql`${x} = ${bind(value)}`);
    case 'not_equals':
      return value === null ? not(any((x) => sql`${x} is null`)) : not(any((x) => sql`${x} = ${bind(value)}`));
    case 'in':
      return value.length ? any((x) => sql`${x} in (${list(value)})`) : FALSE;
    case 'not_in':
      return value.length ? not(any((x) => sql`${x} in (${list(value)})`)) : TRUE;
    case 'like':
    case 'contains':
      return anyText((x) => dialect.ilike(x, escapeLike(value)));
    case 'greater_than':
      return any((x) => sql`${x} > ${bind(value)}`);
    case 'greater_than_equal':
      return any((x) => sql`${x} >= ${bind(value)}`);
    case 'less_than':
      return any((x) => sql`${x} < ${bind(value)}`);
    case 'less_than_equal':
      return any((x) => sql`${x} <= ${bind(value)}`);
    case 'exists':
      return value ? any((x) => sql`${x} is not null`) : not(any((x) => sql`${x} is not null`));
    default:
      throw new Error(`Operator ${op} not supported inside arrays and blocks`);
  }
}

/** hasMany / polymorphic relationships stored in the rels table. */
function relsCond(target, op, value, ctx) {
  const relsTable = ctx.schema[ctx.entity.rels];
  const r = ctx.dialect.alias(relsTable, `r${++ctx.aliases.n}`);
  const base = [
    eq(r.parent_id, ctx.main.id),
    eq(r.path, target.path),
    target.localized ? eq(r.locale, ctx.locale) : isNull(r.locale)
  ];
  const refCond = (refs) =>
    or(
      ...refs.map((ref) => {
        if (ref.relationTo) return eq(r[ctx.entity.relColumns.get(ref.relationTo)], ref.value);
        return or(...[...ctx.entity.relColumns.values()].map((c) => eq(r[c], ref.value)));
      })
    );
  const sub = (cond) => ctx.db.select({ one: sql`1` }).from(r).where(and(...base, ...(cond ? [cond] : [])));
  switch (op) {
    case 'equals':
    case 'contains':
    case 'in':
      return value.length ? exists(sub(refCond(value))) : FALSE;
    case 'not_equals':
    case 'not_in':
      return value.length ? not(exists(sub(refCond(value)))) : TRUE;
    case 'exists':
      return value ? exists(sub(null)) : not(exists(sub(null)));
    default:
      throw new Error(`Operator ${op} not supported on hasMany relationships`);
  }
}

/** `author.name`: the foreign key column must be in the set of target ids matching a nested where. */
function compileJoin(node, ctx) {
  const col = columnOf(ctx, node.table, node.column);
  const target = ctx.model.collections.get(node.targetSlug);
  const sub = buildIdQuery(ctx, node.published ? target.published : target, node.where, `j${++ctx.aliases.n}`, Boolean(node.requireLocale));
  return inArray(col, sub);
}

/**
 * `select id from <entity> [left join locales] where <node>` with fresh aliases, for subqueries.
 * With `requireLocale`, only documents published in the locale (see `withLocaleJoin`).
 * @param {QueryContext} ctx
 */
function buildIdQuery(ctx, entity, where, aliasName, requireLocale = false) {
  const main = ctx.dialect.alias(ctx.schema[entity.main], aliasName);
  const loc = entity.locales && ctx.locale ? ctx.dialect.alias(ctx.schema[entity.locales], `${aliasName}_l`) : null;
  const subCtx = { ...ctx, entity, main, loc };
  let q = ctx.db.select({ id: main.id }).from(main);
  if (loc) {
    const on = and(eq(loc._parent_id, main.id), eq(loc._locale, ctx.locale));
    q = requireLocale ? q.innerJoin(loc, on) : q.leftJoin(loc, on);
  }
  return q.where(and(compileWhere(where, subCtx), trashCond(ctx, entity, main, 'exclude')));
}

/**
 * The condition for a trash mode on an entity's main table (or an alias of it): 'exclude' hides
 * trashed documents, 'only' matches nothing but them, 'include' matches both. Undefined when the
 * entity has no trash. The row of a published copy says nothing (its column is never written):
 * there the main (draft) table decides, so a publish that commits just after a move to the trash
 * cannot put the document back on the site.
 *
 * @param {QueryContext} ctx
 * @param {any} entity
 * @param {any} main  the entity's main table as used in the query
 * @param {'exclude' | 'only' | 'include'} mode
 */
export function trashCond(ctx, entity, main, mode) {
  if (!entity.config.trash || mode === 'include') return undefined;
  const test = mode === 'only' ? isNotNull : isNull;
  if (!entity.draft) return test(main.deleted_at);
  const source = ctx.dialect.alias(ctx.schema[entity.draft.main], `d${++ctx.aliases.n}`);
  return inArray(main.id, ctx.db.select({ id: source.id }).from(source).where(test(source.deleted_at)));
}

/**
 * @param {Array<{ table: 'main' | 'locales', column: string, direction: 'asc' | 'desc' }>} sort
 * @param {QueryContext} ctx
 */
export function compileSort(sort, ctx) {
  const parts = sort.map((s) => {
    const col = columnOf(ctx, s.table, s.column);
    return sql`${col} ${sql.raw(s.direction === 'desc' ? 'desc' : 'asc')} nulls last`;
  });
  // Tie-breaker: ids are time-ordered (UUIDv7), so follow the direction of the first sort key.
  parts.push(sql`${ctx.main.id} ${sql.raw(sort[0]?.direction === 'desc' ? 'desc' : 'asc')}`);
  return parts;
}
