import { dataFields, isRelationshipField } from '../fields/index.js';
import { normalizeRef } from '../database/model.js';
import { validateValue } from './validators.js';
import { richTextRefs } from '../richtext/schema.js';

/**
 * Validate a whole document (in the view of one locale): built-in rules, custom `validate`
 * functions, unique values and that referenced documents exist. Collects every error.
 *
 * @param {Object} args
 * @param {any} args.entity        entity storage from the table model
 * @param {Record<string, any>} args.data  the document as it will be saved (one locale)
 * @param {any} args.req
 * @param {'create' | 'update'} args.operation
 * @param {string} [args.id]       id of the document being updated
 * @param {any} args.cms
 * @param {boolean} [args.draft]    saving a draft: `required` is not checked (every other rule is)
 * @returns {Promise<import('../errors.js').FieldError[]>}
 */
export async function validateDocument({ entity, data, req, operation, id, cms, draft = false }) {
  /** @type {import('../errors.js').FieldError[]} */
  const errors = [];
  /** @type {Array<() => Promise<void>>} */
  const deferred = [];
  /** @type {Map<string, Array<{ id: string, path: string }>>} */
  const refs = new Map();
  /** @type {Array<{ path: string, slug: string, ids: string[], where: any }>} */
  const filtered = [];

  const visit = async (fields, siblingData, pathPrefix, columnLevel) => {
    for (const field of dataFields(fields)) {
      if (field.system) continue;
      const path = pathPrefix ? `${pathPrefix}.${field.name}` : field.name;
      const value = siblingData?.[field.name];

      const builtIn = validateValue(field, value, draft ? { required: false } : {});
      if (builtIn !== true) {
        errors.push({ path, message: builtIn });
        continue;
      }
      if (field.validate) {
        const custom = await field.validate(value, {
          data,
          siblingData,
          path,
          field,
          operation,
          id,
          req,
          draft,
          user: req.user ?? null
        });
        if (custom !== true && custom !== undefined) {
          errors.push({ path, message: typeof custom === 'string' ? custom : 'This value is not valid.' });
          continue;
        }
      }

      if (field.unique && columnLevel && value !== null && value !== undefined && value !== '') {
        deferred.push(async () => {
          const location = entity.locations.get(path);
          const where = {
            type: 'and',
            items: [
              { type: 'cond', target: { kind: 'column', table: location.table, column: location.column, valueType: 'scalar' }, op: 'equals', value },
              ...(id ? [{ type: 'cond', target: { kind: 'column', table: 'main', column: 'id', valueType: 'scalar' }, op: 'not_equals', value: id }] : [])
            ]
          };
          // Documents in the trash keep their values, so that restoring them cannot fail.
          const used = (trash) => cms.adapter.count({ entity, where, locale: req.locale, trash, tx: req.transaction });
          if ((await used('exclude')) > 0) errors.push({ path, message: 'This value is already used by another document.' });
          else if (entity.config.trash && (await used('only')) > 0) {
            errors.push({ path, message: 'This value is used by a document in the trash. Restore that document or delete it permanently first.' });
          }
        });
      }

      if (isRelationshipField(field) && value !== null && value !== undefined) {
        /** @type {Map<string, string[]>} */
        const byTarget = new Map();
        for (const item of field.hasMany ? value : [value]) {
          const ref = normalizeRef(field, item);
          if (!ref) continue;
          if (!refs.has(ref.relationTo)) refs.set(ref.relationTo, []);
          refs.get(ref.relationTo).push({ id: ref.value, path });
          if (!byTarget.has(ref.relationTo)) byTarget.set(ref.relationTo, []);
          byTarget.get(ref.relationTo).push(ref.value);
        }
        if (field.filterOptions !== undefined) {
          for (const [slug, ids] of byTarget) {
            const where = await resolveFilterOptions(field, { data, siblingData, req, relationTo: slug });
            if (where !== true) filtered.push({ path, slug, ids, where });
          }
        }
      } else if (field.type === 'richText' && value && typeof value === 'object') {
        for (const ref of richTextRefs(value)) {
          if (!refs.has(ref.relationTo)) refs.set(ref.relationTo, []);
          refs.get(ref.relationTo).push({ id: ref.value, path });
        }
      } else if (field.type === 'group' && value && typeof value === 'object') {
        await visit(field.fields, value, path, columnLevel);
      } else if (field.type === 'array' && Array.isArray(value)) {
        for (const [i, row] of value.entries()) await visit(field.fields, row, `${path}.${i}`, false);
      } else if (field.type === 'blocks' && Array.isArray(value)) {
        for (const [i, row] of value.entries()) {
          const block = field.blocksBySlug.get(row.blockType);
          if (block) await visit(block.fields, row, `${path}.${i}`, false);
        }
      }
    }
  };

  await visit(entity.config.fields, data, '', true);
  for (const task of deferred) await task();

  // Referenced documents must exist (checked without access control: existence only).
  for (const [slug, list] of refs) {
    const target = cms.model.collections.get(slug);
    const ids = [...new Set(list.map((r) => r.id))];
    const found = await cms.adapter.count({
      entity: target,
      where: { type: 'cond', target: { kind: 'column', table: 'main', column: 'id', valueType: 'scalar' }, op: 'in', value: ids },
      // A link to a document in the trash is kept, so saving it again must work.
      trash: 'include',
      tx: req.transaction
    });
    if (found === ids.length) continue;
    const existing = await cms.adapter.findByIDs({ entity: target, ids, locales: [], tx: req.transaction });
    const have = new Set(existing.map((d) => d.id));
    for (const r of list) {
      if (!have.has(r.id) && !errors.some((e) => e.path === r.path)) {
        errors.push({ path: r.path, message: `The referenced document (${r.id}) in "${slug}" does not exist.` });
      }
    }
  }
  // Referenced documents must match the field's filterOptions.
  for (const check of filtered) {
    if (errors.some((e) => e.path === check.path)) continue;
    const ids = [...new Set(check.ids)];
    const ok =
      check.where !== false &&
      // Links to documents in the trash are accepted like any other.
      (await cms.count({ collection: check.slug, where: { and: [{ id: { in: ids } }, check.where] }, overrideAccess: true, draft: true, trash: 'include', req })).totalDocs === ids.length;
    if (!ok) errors.push({ path: check.path, message: 'This choice is not allowed here.' });
  }
  return errors;
}

/**
 * A relationship field's filterOptions for one target collection: `true` (no limit), `false`
 * (nothing allowed) or a where object.
 * @param {any} field
 * @param {{ data: any, siblingData: any, req: any, relationTo: string }} args
 */
export async function resolveFilterOptions(field, args) {
  const f = field.filterOptions;
  if (f === undefined || f === null) return true;
  const result = typeof f === 'function' ? await f({ ...args, user: args.req.user ?? null }) : f;
  if (result === true || result === undefined || result === null) return true;
  if (result === false) return false;
  return result;
}
