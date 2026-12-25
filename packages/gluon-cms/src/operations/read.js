import { dataFields, isRelationshipField } from '../fields/index.js';
import { QueryError } from '../errors.js';
import { cloneData, isPlainObject } from '../utils/index.js';
import { addFileURLs } from '../uploads/urls.js';
import { richTextRefs } from '../richtext/schema.js';

/**
 * The read pipeline, applied to every document leaving an operation:
 * locale + fallback → hidden fields and field read access → select → population (depth) →
 * afterRead hooks.
 *
 * @param {any} entity   entity storage
 * @param {Record<string, any>[]} storageDocs
 * @param {{ req: any, cms: any, depth: number, select?: any, overrideAccess: boolean, meta?: Array<Record<string, any>> | null }} options
 *   meta: extra properties per document (`_status`…), aligned with `storageDocs`
 */
export async function readDocs(entity, storageDocs, { req, cms, depth, select, overrideAccess, meta }) {
  const fields = entity.config.fields;
  const docs = [];
  for (const [i, stored] of storageDocs.entries()) {
    let doc = localizeDoc(fields, stored, req.locale, req.fallbackLocale);
    await stripUnreadable(fields, doc, doc, { req, overrideAccess, all: req.locale === 'all' });
    if (select) doc = pick(doc, select);
    if (meta?.[i]) Object.assign(doc, meta[i]);
    if (entity.config.upload) addFileURLs(cms, entity, doc);
    docs.push(doc);
  }
  if (depth > 0) await populate(fields, docs, depth, { req, cms, overrideAccess });
  const hooks = entity.config.hooks.afterRead;
  const out = [];
  for (let doc of docs) {
    for (const hook of hooks) {
      const result = await hook({
        doc,
        req,
        operation: 'read',
        [entity.kind]: entity.config,
        context: req.context
      });
      if (result !== undefined) doc = result;
    }
    out.push(doc);
  }
  return out;
}

/**
 * Storage shape → the view of one locale. Localized values fall back to `fallbackLocale` when
 * empty. With locale 'all' (or no localization) the storage shape is returned as-is.
 * @param {any[]} fields
 * @param {Record<string, any>} stored
 * @param {string | null} locale
 * @param {string | false} fallbackLocale
 */
export function localizeDoc(fields, stored, locale, fallbackLocale) {
  if (!locale || locale === 'all') return cloneData(stored);
  const walk = (fields, src) => {
    /** @type {Record<string, any>} */
    const out = {};
    for (const f of dataFields(fields)) {
      const raw = src?.[f.name];
      if (f.type === 'group') {
        out[f.name] = walk(f.fields, raw ?? {});
        continue;
      }
      let v = raw;
      if (f.localized) {
        v = raw?.[locale];
        if ((v === null || v === undefined || v === '') && fallbackLocale && fallbackLocale !== locale) {
          v = raw?.[fallbackLocale];
        }
      }
      out[f.name] = normalizeRows(f, cloneData(v ?? null), walk);
    }
    return out;
  };
  return walk(fields, stored);
}

/** Give every array row and block all of its fields (missing ones as null). */
function normalizeRows(field, value, walk) {
  if (!Array.isArray(value)) return value;
  if (field.type === 'array') {
    return value.map((row) => (isPlainObject(row) ? { id: row.id ?? null, ...walk(field.fields, row) } : row));
  }
  if (field.type === 'blocks') {
    return value.map((row) => {
      const block = isPlainObject(row) ? field.blocksBySlug.get(row.blockType) : null;
      if (!block) return row;
      const base = { id: row.id ?? null, blockType: row.blockType };
      if (row.blockName !== undefined) base.blockName = row.blockName;
      return { ...base, ...walk(block.fields, row) };
    });
  }
  return value;
}

/** Remove hidden fields and fields the user may not read, at every level. Mutates `data`. */
async function stripUnreadable(fields, data, root, ctx) {
  if (!data || typeof data !== 'object') return;
  for (const f of dataFields(fields)) {
    if (!(f.name in data)) continue;
    if (f.hidden) {
      delete data[f.name];
      continue;
    }
    if (f.access?.read && !ctx.overrideAccess) {
      const ok = await f.access.read({
        req: ctx.req,
        user: ctx.req.user ?? null,
        doc: root,
        siblingData: data,
        id: root.id
      });
      if (!ok) {
        delete data[f.name];
        continue;
      }
    }
    const values = ctx.all && f.localized && f.type !== 'group' ? Object.values(data[f.name] ?? {}) : [data[f.name]];
    for (const value of values) {
      if (f.type === 'group') await stripUnreadable(f.fields, value, root, ctx);
      else if (f.type === 'array' && Array.isArray(value)) {
        for (const row of value) await stripUnreadable(f.fields, row, root, ctx);
      } else if (f.type === 'blocks' && Array.isArray(value)) {
        for (const row of value) {
          const block = f.blocksBySlug.get(row?.blockType);
          if (block) await stripUnreadable(block.fields, row, root, ctx);
        }
      }
    }
  }
}

/**
 * Keep only selected fields: `{ title: true, seo: { title: true } }`. `id` is always kept.
 * @param {Record<string, any>} doc
 * @param {Record<string, any>} select
 */
export function pick(doc, select, top = true) {
  if (!isPlainObject(select)) throw new QueryError('select must be an object such as { title: true }.');
  /** @type {Record<string, any>} */
  const out = top ? { id: doc.id } : {};
  for (const [key, value] of Object.entries(select)) {
    if (!(key in doc)) continue;
    if (value === true) out[key] = doc[key];
    else if (isPlainObject(value) && isPlainObject(doc[key])) out[key] = pick(doc[key], value, false);
  }
  return out;
}

/**
 * Replace relationship ids with documents, `depth` levels deep. Ids are loaded in one query
 * per target collection per level, through the find operation, so the target's access control
 * and hooks apply. Documents the user cannot read stay as bare ids.
 */
export async function populate(fields, docs, depth, { req, cms, overrideAccess }) {
  /** @type {Array<{ holder: any, key: string | number, slug: string, id: string, poly: boolean }>} */
  const slots = [];

  const addSlot = (field, holder, key) => {
    const item = holder[key];
    if (item === null || item === undefined) return;
    if (field.polymorphic) {
      if (isPlainObject(item) && typeof item.value === 'string') {
        slots.push({ holder: item, key: 'value', slug: item.relationTo, id: item.value, poly: true });
      }
    } else if (typeof item === 'string') {
      slots.push({ holder, key, slug: field.relationTo, id: item, poly: false });
    }
  };

  const walk = (fields, data) => {
    if (!data || typeof data !== 'object') return;
    for (const f of dataFields(fields)) {
      // A file's folder stays an id: whoever may read the file may not read its folder.
      if (!(f.name in data) || f.folderField) continue;
      const values = req.locale === 'all' && f.localized && f.type !== 'group'
        ? Object.entries(data[f.name] ?? {}).map(([k]) => [data[f.name], k])
        : [[data, f.name]];
      for (const [holder, key] of values) {
        const value = holder[key];
        if (isRelationshipField(f)) {
          if (f.hasMany && Array.isArray(value)) value.forEach((_, i) => addSlot(f, value, i));
          else if (!f.hasMany) addSlot(f, holder, key);
        } else if (f.type === 'richText') {
          for (const ref of richTextRefs(value)) slots.push({ holder: ref.holder, key: 'value', slug: ref.relationTo, id: ref.value, poly: true });
        } else if (f.type === 'group') walk(f.fields, value);
        else if (f.type === 'array' && Array.isArray(value)) value.forEach((row) => walk(f.fields, row));
        else if (f.type === 'blocks' && Array.isArray(value)) {
          value.forEach((row) => {
            const block = f.blocksBySlug.get(row?.blockType);
            if (block) walk(block.fields, row);
          });
        }
      }
    }
  };
  for (const doc of docs) walk(fields, doc);
  if (!slots.length) return;

  req.populationCache ??= new Map();
  const cache = req.populationCache;
  const key = (slug, id) => `${slug}|${depth - 1}|${req.locale}|${id}`;

  /** @type {Map<string, Set<string>>} */
  const missing = new Map();
  for (const s of slots) {
    if (cache.has(key(s.slug, s.id))) continue;
    if (!missing.has(s.slug)) missing.set(s.slug, new Set());
    missing.get(s.slug).add(s.id);
  }
  for (const [slug, ids] of missing) {
    if (!cms.model.collections.has(slug)) continue;
    const { docs: found } = await cms.find({
      collection: slug,
      where: { id: { in: [...ids] } },
      depth: depth - 1,
      limit: 0,
      req,
      overrideAccess,
      pagination: false
    });
    const byId = new Map(found.map((d) => [d.id, d]));
    for (const id of ids) cache.set(key(slug, id), byId.get(id) ?? null);
  }
  for (const s of slots) {
    const doc = cache.get(key(s.slug, s.id));
    if (doc) s.holder[s.key] = doc;
  }
}
