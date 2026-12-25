import { dataFields, isRelationshipField } from '../fields/index.js';
import { Forbidden } from '../errors.js';
import { richTextRefs } from '../richtext/schema.js';
import { summarizeDoc } from './shared/summary.js';

/** @typedef {import('./shared/summary.js').RelatedSummary} RelatedSummary */

/** @param {any} entity @param {any} doc */
export const summarize = (entity, doc) =>
  summarizeDoc({ slug: entity.slug, useAsTitle: entity.config.admin.useAsTitle, upload: Boolean(entity.config.upload) }, doc);

/**
 * Summaries of every document a form value refers to, keyed `slug:id`. Documents the user cannot
 * read are left out (the panel then shows the id). A document in the trash is listed as
 * `trashed`, with no title or other content.
 * @param {any} cms
 * @param {any[]} fields
 * @param {any} doc
 * @param {{ user: any, session?: any, locale?: string }} as
 * @returns {Promise<Record<string, RelatedSummary>>}
 */
export async function loadRelated(cms, fields, doc, as) {
  /** @type {Map<string, Set<string>>} */
  const wanted = new Map();
  const add = (slug, id) => {
    if (typeof slug !== 'string' || typeof id !== 'string' || !id) return;
    if (!wanted.has(slug)) wanted.set(slug, new Set());
    wanted.get(slug).add(id);
  };
  const visit = (fieldList, data) => {
    if (!data || typeof data !== 'object') return;
    for (const f of dataFields(fieldList)) {
      const value = data[f.name];
      if (value === null || value === undefined) continue;
      if (isRelationshipField(f)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (f.polymorphic) add(item?.relationTo, refId(item?.value));
          else add(f.relationTo, refId(item));
        }
      } else if (f.type === 'richText') {
        for (const ref of richTextRefs(value)) add(ref.relationTo, ref.value);
      } else if (f.type === 'group') visit(f.fields, value);
      else if (f.type === 'array' && Array.isArray(value)) for (const row of value) visit(f.fields, row);
      else if (f.type === 'blocks' && Array.isArray(value)) {
        for (const row of value) {
          const block = f.blocks.find((b) => b.slug === row?.blockType);
          if (block) visit(block.fields, row);
        }
      }
    }
  };
  visit(fields, doc);

  /** @type {Record<string, RelatedSummary>} */
  const out = {};
  for (const [slug, ids] of wanted) {
    const entity = cms.model.collections.get(slug);
    if (!entity) continue;
    try {
      const { docs } = await findLatest(cms, { collection: slug, where: { id: { in: [...ids] } }, limit: ids.size, depth: 0, ...as });
      for (const d of docs) out[`${slug}:${d.id}`] = summarize(entity, d);
      const missing = [...ids].filter((id) => !out[`${slug}:${id}`]);
      for (const id of await trashedIds(cms, entity, missing)) out[`${slug}:${id}`] = { relationTo: slug, id, title: '', trashed: true };
    } catch (err) {
      if (!(err instanceof Forbidden)) throw err;
    }
  }
  return out;
}

/**
 * Which of these documents are in the trash. The Local API never returns them here, so this asks
 * the database, and passes on nothing but their ids. Only for a collection the user may read.
 * @param {any} cms
 * @param {any} entity
 * @param {string[]} ids
 * @returns {Promise<string[]>}
 */
async function trashedIds(cms, entity, ids) {
  if (!entity.config.trash || !ids.length) return [];
  const docs = await cms.adapter.findByIDs({ entity, ids, locales: [] });
  return docs.filter((/** @type {any} */ d) => d.deletedAt).map((/** @type {any} */ d) => d.id);
}

const refId = (v) => (v && typeof v === 'object' ? v.id : v);

/**
 * `cms.find` for the panel: documents' latest state (drafts included) when the collection has
 * drafts and the user may see them, else what is published.
 * @param {any} cms
 * @param {Record<string, any>} args
 */
export async function findLatest(cms, args) {
  if (!cms.model.collections.get(args.collection)?.published) return cms.find(args);
  try {
    return await cms.find({ ...args, draft: true });
  } catch (err) {
    if (!(err instanceof Forbidden)) throw err;
    return cms.find({ ...args, draft: false });
  }
}

/**
 * The field at a schema path (`layout.hero.image`: blocks add the block slug).
 * @param {any[]} fields
 * @param {string} schemaPath
 */
export function fieldAt(fields, schemaPath) {
  let level = fields;
  /** @type {any} */
  let field = null;
  const parts = schemaPath.split('.');
  for (let i = 0; i < parts.length; i++) {
    field = dataFields(level ?? []).find((f) => f.name === parts[i]) ?? null;
    if (!field) return null;
    if (field.type === 'blocks' && i < parts.length - 1) {
      const block = field.blocks.find((b) => b.slug === parts[i + 1]);
      if (!block) return null;
      level = block.fields;
      i++;
    } else {
      level = field.fields;
    }
  }
  return field;
}

/**
 * The object holding the value at a data path (`links.2.url` → the third row), for siblingData.
 * @param {any} doc
 * @param {string} path
 */
export function siblingAt(doc, path) {
  const parts = path.split('.').slice(0, -1);
  let holder = doc;
  for (const p of parts) {
    if (!holder || typeof holder !== 'object') return {};
    holder = holder[p];
  }
  return holder && typeof holder === 'object' && !Array.isArray(holder) ? holder : {};
}
