import { dataFields, isRelationshipField } from '../fields/index.js';
import { normalizeRef } from '../database/model.js';
import { cloneData, isPlainObject, uuidv7 } from '../utils/index.js';
import { cleanRichText } from '../richtext/schema.js';

/**
 * Input handling for create/update. Data arrives in the view of one locale (flat values).
 */

/**
 * Keep only configured, writable fields. Drops unknown keys and system fields, and fields the
 * user may not create/update (field-level access). Inside arrays and blocks, a field the user may
 * not write keeps the value of the existing row with the same id.
 *
 * @param {any[]} fields
 * @param {unknown} data
 * @param {Object} ctx
 * @param {'create' | 'update'} ctx.operation
 * @param {any} ctx.req
 * @param {boolean} ctx.overrideAccess
 * @param {Record<string, any> | null} ctx.originalDoc  existing document (view), for update
 * @param {string} [ctx.id]
 */
export async function prepareInput(fields, data, ctx) {
  if (!isPlainObject(data)) return {};
  return prepareLevel(fields, data, ctx.originalDoc ?? null, data, ctx);
}

async function prepareLevel(fields, data, original, rootData, ctx) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const f of dataFields(fields)) {
    if (f.system || f.managed || !(f.name in data)) continue;
    const fn = f.access?.[ctx.operation];
    if (fn && !ctx.overrideAccess) {
      const ok = await fn({
        req: ctx.req,
        user: ctx.req.user ?? null,
        data: rootData,
        siblingData: data,
        doc: ctx.originalDoc,
        id: ctx.id
      });
      if (!ok) {
        if (original && f.name in original) out[f.name] = cloneData(original[f.name]);
        continue;
      }
    }
    const value = data[f.name];
    if (f.type === 'group' && isPlainObject(value)) {
      out[f.name] = await prepareLevel(f.fields, value, original?.[f.name] ?? null, rootData, ctx);
    } else if (f.type === 'array' && Array.isArray(value)) {
      out[f.name] = await prepareRows(value, () => f.fields, original?.[f.name], rootData, ctx, false);
    } else if (f.type === 'blocks' && Array.isArray(value)) {
      out[f.name] = await prepareRows(
        value,
        (row) => f.blocksBySlug.get(row.blockType)?.fields,
        original?.[f.name],
        rootData,
        ctx,
        true
      );
    } else if (isRelationshipField(f)) {
      out[f.name] = normalizeRelationshipInput(f, value);
    } else if (f.type === 'date' && value instanceof Date) {
      out[f.name] = value.toISOString();
    } else if (f.type === 'date' && typeof value === 'string' && value !== '' && !Number.isNaN(new Date(value).getTime())) {
      out[f.name] = new Date(value).toISOString();
    } else if (f.type === 'richText') {
      out[f.name] = cleanRichText(cloneData(value), f.features);
    } else if (f.type === 'email' && typeof value === 'string') {
      out[f.name] = value.trim().toLowerCase();
    } else {
      out[f.name] = cloneData(value);
    }
  }
  return out;
}

async function prepareRows(rows, fieldsFor, originalRows, rootData, ctx, isBlocks) {
  const originalById = new Map(
    (Array.isArray(originalRows) ? originalRows : []).filter((r) => r && r.id).map((r) => [r.id, r])
  );
  const out = [];
  for (const row of rows) {
    if (!isPlainObject(row)) {
      out.push(row); // validation reports it
      continue;
    }
    const id = typeof row.id === 'string' && row.id ? row.id : uuidv7();
    const fields = fieldsFor(row);
    if (!fields) {
      out.push({ ...row, id }); // unknown block type: validation reports it
      continue;
    }
    const prepared = await prepareLevel(fields, row, originalById.get(id) ?? null, rootData, ctx);
    const base = { id };
    if (isBlocks) {
      base.blockType = row.blockType;
      if (typeof row.blockName === 'string') base.blockName = row.blockName;
    }
    out.push({ ...base, ...prepared });
  }
  return out;
}

/** Accept ids, populated documents or { relationTo, value } and store plain references. */
function normalizeRelationshipInput(field, value) {
  if (value === null || value === undefined || value === '') return value === '' ? null : value;
  const one = (item) => {
    const ref = normalizeRef(field, item);
    if (!ref) return item; // invalid shape: validation reports it
    return field.polymorphic ? { relationTo: ref.relationTo, value: ref.value } : ref.value;
  };
  if (field.hasMany) return Array.isArray(value) ? value.map(one) : value;
  return one(value);
}

/**
 * Fill `defaultValue`s for missing fields. Top-level (and group) defaults apply on create only;
 * defaults inside array rows and blocks apply whenever a row lacks the value.
 * @param {any[]} fields
 * @param {Record<string, any>} data  mutated
 * @param {{ req: any, create: boolean }} ctx
 */
export async function applyDefaults(fields, data, ctx) {
  for (const f of dataFields(fields)) {
    if (f.system) continue;
    if (data[f.name] === undefined && ctx.create && f.defaultValue !== undefined) {
      data[f.name] =
        typeof f.defaultValue === 'function'
          ? await f.defaultValue({ user: ctx.req.user ?? null, locale: ctx.req.locale, req: ctx.req })
          : cloneData(f.defaultValue);
    }
    const value = data[f.name];
    if (f.type === 'group') {
      if (ctx.create && value === undefined) data[f.name] = {};
      if (isPlainObject(data[f.name])) await applyDefaults(f.fields, data[f.name], ctx);
    } else if (f.type === 'array' && Array.isArray(value)) {
      for (const row of value) if (isPlainObject(row)) await applyDefaults(f.fields, row, { ...ctx, create: true });
    } else if (f.type === 'blocks' && Array.isArray(value)) {
      for (const row of value) {
        const block = isPlainObject(row) ? f.blocksBySlug.get(row.blockType) : null;
        if (block) await applyDefaults(block.fields, row, { ...ctx, create: true });
      }
    }
  }
  return data;
}

/**
 * The document as it will be after an update: the existing view with the input applied.
 * Groups merge field by field; every other field is replaced by the input value.
 */
export function mergeView(fields, original, input) {
  /** @type {Record<string, any>} */
  const out = cloneData(original ?? {});
  for (const f of dataFields(fields)) {
    if (!(f.name in input)) continue;
    if (f.type === 'group' && isPlainObject(input[f.name])) {
      out[f.name] = mergeView(f.fields, isPlainObject(out[f.name]) ? out[f.name] : {}, input[f.name]);
    } else {
      out[f.name] = cloneData(input[f.name]);
    }
  }
  return out;
}

/**
 * Write a one-locale view into a storage document (all locales). Localized fields set only the
 * given locale; everything else is shared.
 * @param {any[]} fields
 * @param {Record<string, any> | null} storage  existing storage document, or null on create
 * @param {Record<string, any>} view
 * @param {string | null} locale
 */
export function viewToStorage(fields, storage, view, locale) {
  /** @type {Record<string, any>} */
  const out = cloneData(storage ?? {});
  for (const f of dataFields(fields)) {
    if (f.system) continue;
    const value = view[f.name] === undefined ? null : view[f.name];
    if (f.type === 'group') {
      out[f.name] = viewToStorage(f.fields, isPlainObject(out[f.name]) ? out[f.name] : {}, isPlainObject(value) ? value : {}, locale);
    } else if (f.localized && locale) {
      const map = isPlainObject(out[f.name]) ? out[f.name] : {};
      map[locale] = cloneData(value);
      out[f.name] = map;
    } else {
      out[f.name] = cloneData(value);
    }
  }
  return out;
}
