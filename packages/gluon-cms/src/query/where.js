import { QueryError } from '../errors.js';
import { dataFields, isRelationshipField } from '../fields/index.js';
import { isPlainObject } from '../utils/index.js';
import { normalizeRef } from '../database/model.js';
import { searchWords } from '../search/text.js';
import { readMode, statusResolver } from '../operations/drafts.js';

export const OPERATORS = [
  'equals',
  'not_equals',
  'in',
  'not_in',
  'like',
  'contains',
  'greater_than',
  'greater_than_equal',
  'less_than',
  'less_than_equal',
  'exists'
];
const COMPARE = ['greater_than', 'greater_than_equal', 'less_than', 'less_than_equal'];
const BASIC = ['equals', 'not_equals', 'in', 'not_in', 'exists'];

/** Operators allowed per kind of value. */
const ALLOWED = {
  text: [...BASIC, 'like', 'contains', ...COMPARE],
  number: [...BASIC, ...COMPARE],
  date: [...BASIC, ...COMPARE],
  checkbox: ['equals', 'not_equals', 'exists'],
  manyValues: [...BASIC, 'contains'],
  relationship: [...BASIC],
  json: ['exists']
};

/**
 * Check a user-supplied `where` and turn it into the normalized tree the database adapter
 * compiles. Unknown fields, unknown operators and fields the user may not read are refused.
 *
 * @param {unknown} where
 * @param {Object} ctx
 * @param {any} ctx.cms
 * @param {any} ctx.entity          entity storage
 * @param {any} ctx.req
 * @param {boolean} ctx.checkAccess  check field read access along each path
 * @param {(op: string, value: any) => Promise<any>} [ctx.status]  resolves `_status` (drafts)
 * @param {boolean} [ctx.reads]  part of a read: a relationship's target is then looked at as the
 *   user may read it (what is published, unless drafts are asked for and allowed). Access rules of
 *   writes leave it out: they look at the latest saved state.
 * @param {boolean} [ctx.joined]  this is the constraint of a relationship's target
 * @returns {Promise<any>}  normalized node, or null for "no condition"
 */
export async function normalizeWhere(where, ctx) {
  if (where === undefined || where === null) return null;
  if (!isPlainObject(where)) throw new QueryError('where must be an object.');
  /** @type {any[]} */
  const items = [];
  for (const [key, value] of Object.entries(where)) {
    if (key === 'and' || key === 'or') {
      if (!Array.isArray(value)) throw new QueryError(`where.${key} must be an array.`);
      const nested = [];
      for (const w of value) {
        const n = await normalizeWhere(w, ctx);
        if (n) nested.push(n);
      }
      items.push({ type: key, items: nested });
      continue;
    }
    if (!isPlainObject(value)) {
      throw new QueryError(`where.${key} must be an object of operators, e.g. { equals: "x" }.`);
    }
    for (const [op, raw] of Object.entries(value)) {
      if (!OPERATORS.includes(op)) throw new QueryError(`Unknown operator "${op}" on "${key}".`);
      // `_status` on entities with drafts: resolved by the drafts module (published or not).
      if (key === '_status' && ctx.status) items.push(await ctx.status(op, raw));
      else if (key === '_search') items.push(searchCondition(op, raw, ctx));
      else items.push(await condition(key, op, raw, ctx));
    }
  }
  if (items.length === 0) return null;
  return items.length === 1 ? items[0] : { type: 'and', items };
}

/** Combine normalized nodes with AND, skipping nulls. */
export function andNodes(...nodes) {
  const items = nodes.filter(Boolean);
  if (!items.length) return null;
  return items.length === 1 ? items[0] : { type: 'and', items };
}

/**
 * The chain of field configs along a path through the config (groups, arrays, blocks).
 * Returns null if any segment is unknown.
 */
export function fieldChain(fields, segments) {
  const chain = [];
  let level = fields;
  for (const seg of segments) {
    if (!level) return null;
    const candidates = Array.isArray(level[0]) ? level.flatMap((l) => dataFields(l)) : dataFields(level);
    const f = candidates.find((x) => x.name === seg);
    if (!f) return null;
    chain.push(f);
    if (f.type === 'group' || f.type === 'array') level = f.fields;
    else if (f.type === 'blocks') level = f.blocks.map((b) => b.fields);
    else level = null;
  }
  return chain;
}

async function checkReadAccess(chain, path, ctx) {
  if (!ctx.checkAccess) return;
  for (const f of chain) {
    if (f.hidden) throw new QueryError(`You cannot query "${path}".`);
    if (f.access?.read) {
      const ok = await f.access.read({ req: ctx.req, user: ctx.req.user ?? null });
      if (!ok) throw new QueryError(`You cannot query "${path}".`);
    }
  }
}

async function condition(path, op, raw, ctx) {
  const { entity, cms } = ctx;
  const segments = path.split('.');

  const exact = entity.locations.get(path);
  if (exact) {
    const chain = fieldChain(entity.config.fields, segments) ?? [exact.field];
    await checkReadAccess(chain, path, ctx);
    const f = exact.field;
    if (exact.kind === 'rels') {
      check(op, ALLOWED.relationship.concat('contains'), path);
      return { type: 'cond', target: { kind: 'rels', path, localized: exact.localized }, op, value: refsValue(f, op, raw, path) };
    }
    if (isRelationshipField(f)) {
      check(op, ALLOWED.relationship, path);
      return { type: 'cond', target: { kind: 'column', table: exact.table, column: exact.column, valueType: 'scalar' }, op, value: idValue(op, raw, path) };
    }
    if (f.type === 'select' && f.hasMany) {
      check(op, ALLOWED.manyValues, path);
      return { type: 'cond', target: { kind: 'column', table: exact.table, column: exact.column, valueType: 'jsonArray' }, op, value: coerce(op, raw, 'text', path) };
    }
    if (['richText', 'array', 'blocks', 'json'].includes(f.type)) {
      check(op, ALLOWED.json, path);
      return { type: 'cond', target: { kind: 'column', table: exact.table, column: exact.column, valueType: 'json' }, op, value: coerce(op, raw, 'checkbox', path) };
    }
    const kind = valueKind(f);
    check(op, ALLOWED[kind], path);
    return { type: 'cond', target: { kind: 'column', table: exact.table, column: exact.column, valueType: 'scalar' }, op, value: coerce(op, raw, kind, path) };
  }

  // A longer path: into an array/blocks field (JSON), or across a single relationship.
  for (let i = segments.length - 1; i >= 1; i--) {
    const prefix = segments.slice(0, i).join('.');
    const loc = entity.locations.get(prefix);
    if (!loc) continue;
    const rest = segments.slice(i);
    const f = loc.field;

    if (loc.kind === 'column' && (f.type === 'array' || f.type === 'blocks')) {
      const special = rest.length === 1 && (rest[0] === 'id' || (f.type === 'blocks' && rest[0] === 'blockType'));
      if (special) {
        await checkReadAccess(fieldChain(entity.config.fields, segments.slice(0, i)) ?? [f], path, ctx);
        check(op, ALLOWED.text, path);
        return { type: 'cond', target: { kind: 'jsonPath', table: loc.table, column: loc.column, segments: rest }, op, value: coerce(op, raw, 'text', path) };
      }
      const chain = fieldChain(entity.config.fields, segments);
      if (!chain) throw new QueryError(`Unknown field "${path}".`);
      await checkReadAccess(chain, path, ctx);
      const leaf = chain[chain.length - 1];
      const inner = chain.slice(chain.indexOf(f) + 1);
      if (inner.slice(0, -1).some((x) => x.type !== 'group') || ['array', 'blocks', 'group'].includes(leaf.type)) {
        throw new QueryError(`"${path}": only fields directly inside an array or block (or inside groups there) can be queried.`);
      }
      if (leaf.hasMany || leaf.polymorphic || leaf.type === 'richText') {
        throw new QueryError(`"${path}": this kind of field cannot be queried inside an array or block.`);
      }
      const kind = isRelationshipField(leaf) ? 'relationship' : valueKind(leaf);
      check(op, kind === 'relationship' ? ALLOWED.relationship : ALLOWED[kind], path);
      const value = kind === 'relationship' ? idValue(op, raw, path) : coerce(op, raw, kind, path);
      return { type: 'cond', target: { kind: 'jsonPath', table: loc.table, column: loc.column, segments: rest }, op, value };
    }

    if (loc.kind === 'column' && isRelationshipField(f)) {
      const chain = fieldChain(entity.config.fields, segments.slice(0, i)) ?? [f];
      await checkReadAccess(chain, path, ctx);
      const target = cms.model.collections.get(f.relationTo);
      const mode = ctx.reads ? await readMode(cms, target, ctx.req, {}, !ctx.checkAccess && !ctx.joined) : null;
      const inner = { ...ctx, entity: target, joined: true, status: statusResolver(cms, target, ctx.req, mode ? mode.draft : true) };
      let accessWhere = null;
      if (ctx.checkAccess) {
        const access = await target.config.access.read({ req: ctx.req, user: ctx.req.user ?? null });
        if (!access) throw new QueryError(`You cannot query "${path}".`);
        if (isPlainObject(access)) accessWhere = await normalizeWhere(access, { ...inner, checkAccess: false });
      }
      const nested = await condition(rest.join('.'), op, raw, { ...ctx, entity: target });
      const published = mode && mode.storage !== target ? { published: true, requireLocale: mode.requireLocale } : {};
      return { type: 'join', table: loc.table, column: loc.column, targetSlug: target.slug, ...published, where: andNodes(nested, accessWhere, mode?.constraint) };
    }
    break;
  }
  throw new QueryError(`Unknown field "${path}".`);
}

/**
 * `_search: { like: 'words' }`: the search index holds every word, in the locale of the query and
 * in the stage of the tables it reads. Only on the collection the query is about.
 */
function searchCondition(op, raw, ctx) {
  if (!ctx.entity.config.search) throw new QueryError(`"${ctx.entity.slug}" cannot be searched: add search: true to the collection.`);
  if (ctx.joined) throw new QueryError('_search cannot be used across a relationship.');
  if (op !== 'like') throw new QueryError('_search takes "like" only.');
  if (typeof raw !== 'string' && typeof raw !== 'number') throw new QueryError('"_search": like needs text.');
  const localization = ctx.cms.config.localization;
  const locale = !localization ? '*' : ctx.req.locale === 'all' ? localization.defaultLocale : ctx.req.locale;
  return { type: 'search', words: searchWords(String(raw)), locale };
}

function valueKind(field) {
  switch (field.type) {
    case 'number':
      return 'number';
    case 'date':
      return 'date';
    case 'checkbox':
      return 'checkbox';
    default:
      return 'text';
  }
}

function check(op, allowed, path) {
  if (!allowed.includes(op)) throw new QueryError(`Operator "${op}" cannot be used on "${path}".`);
}

/** Lists for in/not_in: arrays, or comma-separated strings (from query strings). */
function asList(raw, path) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') return raw === '' ? [] : raw.split(',');
  throw new QueryError(`"${path}": in/not_in need a list.`);
}

function coerce(op, raw, kind, path) {
  if (op === 'exists') {
    if (raw === true || raw === 'true') return true;
    if (raw === false || raw === 'false') return false;
    throw new QueryError(`"${path}": exists needs true or false.`);
  }
  if (op === 'in' || op === 'not_in') return asList(raw, path).map((v) => coerceOne(v, kind, path));
  if ((op === 'equals' || op === 'not_equals') && raw === null) return null;
  if (op === 'like' || op === 'contains') {
    if (typeof raw !== 'string' && typeof raw !== 'number') throw new QueryError(`"${path}": ${op} needs text.`);
    return String(raw);
  }
  return coerceOne(raw, kind, path);
}

function coerceOne(v, kind, path) {
  switch (kind) {
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
      if (!Number.isFinite(n)) throw new QueryError(`"${path}": "${v}" is not a number.`);
      return n;
    }
    case 'checkbox':
      if (v === true || v === 'true') return true;
      if (v === false || v === 'false') return false;
      throw new QueryError(`"${path}": needs true or false.`);
    case 'date': {
      const d = v instanceof Date ? v : new Date(/** @type {any} */ (v));
      if (typeof v !== 'string' && !(v instanceof Date)) throw new QueryError(`"${path}": needs a date.`);
      if (Number.isNaN(d.getTime())) throw new QueryError(`"${path}": "${v}" is not a valid date.`);
      return d.toISOString();
    }
    default:
      if (typeof v !== 'string' && typeof v !== 'number') throw new QueryError(`"${path}": needs text.`);
      return String(v);
  }
}

function idValue(op, raw, path) {
  const one = (v) => {
    const id = v && typeof v === 'object' ? v.id : v;
    if (typeof id !== 'string') throw new QueryError(`"${path}": needs a document id.`);
    return id;
  };
  if (op === 'exists') return coerce(op, raw, 'checkbox', path);
  if (op === 'in' || op === 'not_in') return asList(raw, path).map(one);
  if (raw === null) return null;
  return one(raw);
}

/** Values for hasMany/polymorphic relationships: a list of { relationTo | null, value }. */
function refsValue(field, op, raw, path) {
  if (op === 'exists') return coerce(op, raw, 'checkbox', path);
  const list = op === 'in' || op === 'not_in' ? asList(raw, path) : [raw];
  return list.map((v) => {
    if (field.polymorphic && v && typeof v === 'object' && 'relationTo' in v) {
      const ref = normalizeRef(field, v);
      if (!ref) throw new QueryError(`"${path}": needs { relationTo, value }.`);
      return ref;
    }
    const id = v && typeof v === 'object' ? v.id : v;
    if (typeof id !== 'string') throw new QueryError(`"${path}": needs a document id.`);
    return { relationTo: field.polymorphic ? null : field.relationTo, value: id };
  });
}

/**
 * `'-publishedAt'` or `['-publishedAt', 'title']` → [{ table, column, direction }].
 * Only fields stored in a column can be sorted on.
 */
export async function normalizeSort(sort, ctx) {
  if (sort === undefined || sort === null || sort === '') return [];
  const list = Array.isArray(sort) ? sort : String(sort).split(',');
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.trim() === '') throw new QueryError('sort must be a field name or a list of field names.');
    const s = raw.trim();
    const direction = s.startsWith('-') ? 'desc' : 'asc';
    const path = s.replace(/^[-+]/, '');
    const loc = ctx.entity.locations.get(path);
    if (!loc || loc.kind !== 'column' || ['richText', 'array', 'blocks', 'json'].includes(loc.field.type) || loc.field.hasMany) {
      throw new QueryError(`Cannot sort on "${path}".`);
    }
    await checkReadAccess(fieldChain(ctx.entity.config.fields, path.split('.')) ?? [loc.field], path, ctx);
    out.push({ table: loc.table, column: loc.column, direction });
  }
  return out;
}
