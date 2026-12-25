import { Conflict, GluonError, ValidationError } from '../errors.js';
import { validateDocument } from '../validation/validate.js';
import { isPlainObject, uuidv7 } from '../utils/index.js';
import { localizeDoc, readDocs } from './read.js';
import { applyDefaults, mergeView, prepareInput, viewToStorage } from './write.js';
import {
  checkUnchanged,
  createReq,
  evaluateAccess,
  forbidden,
  mapWriteError,
  nextUpdatedAt,
  withTransaction
} from './context.js';
import { auditWrite } from '../audit/index.js';
import { rebuildOnWrite } from '../rebuild/index.js';
import { afterWrite, localesToLoad, resolveDepth, writeLocale } from './collections.js';
import { hasDrafts, readMode, statusMeta } from './drafts.js';

/**
 * The id of a global first saved with `expectedUpdatedAt: null`. Fixed, so that of two such
 * saves at once the database lets only one create the row: there is no row to lock yet.
 */
const FIRST_SAVE_ID = '00000000-0000-7000-8000-000000000000';

export function getGlobal(cms, slug) {
  const entity = cms.model.globals.get(slug);
  if (!entity) throw new GluonError(`Unknown global "${slug}".`, 404);
  return entity;
}

/** Globals take boolean access only: there is one document, so a where constraint means nothing. */
export async function checkAccess(entity, operation, req, overrideAccess) {
  const access = await evaluateAccess(entity.config.access[operation], { req, user: req.user }, overrideAccess);
  if (access === false) throw forbidden();
  if (access !== true) {
    throw new GluonError(`Access functions on globals must return true or false (global "${entity.slug}", ${operation}).`);
  }
}

/**
 * The stored global, or an unsaved one built from default values. On a published copy, a global
 * not published in the request's locale reads as never saved.
 */
async function loadOrDefault(cms, entity, req, locales, from = entity) {
  const stored = await cms.adapter.findGlobal({ entity: from, locales, tx: req.transaction });
  const live = !stored || from.publication !== 'locales' || req.locale === 'all' || Boolean(stored._publishedAt?.[req.locale]);
  if (stored && live) return { stored, exists: true };
  const defaults = await applyDefaults(entity.config.fields, {}, { req, create: true });
  const locale = cms.config.localization ? cms.config.localization.defaultLocale : null;
  const storage = viewToStorage(entity.config.fields, null, defaults, req.locale === 'all' ? locale : req.locale);
  return { stored: { ...storage, id: null, createdAt: null, updatedAt: null }, exists: false };
}

export async function findGlobal(cms, args) {
  const entity = getGlobal(cms, args.slug);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  await checkAccess(entity, 'read', req, overrideAccess);
  const mode = await readMode(cms, entity, req, args, overrideAccess);
  const { stored, exists } = await loadOrDefault(cms, entity, req, localesToLoad(cms, req), mode.storage);
  const [doc] = await readDocs(entity, [stored], {
    req,
    cms,
    depth: resolveDepth(cms, args.depth),
    select: args.select,
    overrideAccess,
    meta: exists ? await statusMeta(cms, entity, [stored], req, mode.draft) : hasDrafts(entity) ? [{ _status: 'draft' }] : null
  });
  return doc;
}

export async function updateGlobal(cms, args) {
  const entity = getGlobal(cms, args.slug);
  if (!isPlainObject(args.data)) throw new GluonError('updateGlobal needs data (an object).', 400);
  const req = createReq(cms, args);
  const locale = writeLocale(cms, req);
  const overrideAccess = Boolean(args.overrideAccess);
  const fields = entity.config.fields;
  await checkAccess(entity, 'update', req, overrideAccess);
  const draft = hasDrafts(entity) && Boolean(args.draft);

  let id = null;
  let previousDoc = null;
  let lostFirstSave = false;
  const write = async () => {
    const { stored: original, exists } = await loadOrDefault(cms, entity, req, cms.config.localization?.localeCodes ?? []);
    await checkUnchanged(cms, req, entity, original, args.expectedUpdatedAt);
    const originalView = localizeDoc(fields, original, locale, false);
    previousDoc = exists ? originalView : null;
    const input = await prepareInput(fields, args.data, {
      operation: 'update',
      req,
      overrideAccess,
      originalDoc: originalView
    });
    let data = mergeView(fields, originalView, input);
    await applyDefaults(fields, data, { req, create: false });
    const hookArgs = { req, global: entity.config, context: req.context, operation: 'update', originalDoc: previousDoc };
    for (const hook of entity.config.hooks.beforeValidate) data = (await hook({ ...hookArgs, data })) ?? data;
    const errors = await validateDocument({ entity, data, req, operation: 'update', id: original.id ?? undefined, cms, draft });
    if (errors.length) throw new ValidationError(errors);
    for (const hook of entity.config.hooks.beforeChange) data = (await hook({ ...hookArgs, data })) ?? data;

    const now = nextUpdatedAt(original.updatedAt);
    const firstSave = !exists && args.expectedUpdatedAt === null;
    id = original.id ?? (firstSave ? FIRST_SAVE_ID : uuidv7());
    const storage = {
      ...viewToStorage(fields, exists ? original : null, data, locale),
      id,
      createdAt: original.createdAt ?? now,
      updatedAt: now
    };
    try {
      if (exists) await cms.adapter.update({ entity, doc: storage, tx: req.transaction });
      else await cms.adapter.create({ entity, doc: storage, tx: req.transaction });
    } catch (err) {
      lostFirstSave = firstSave && /** @type {any} */ (err)?.gluonCode === 'unique';
      throw mapWriteError(err, entity);
    }
    await afterWrite(cms, entity, req, id, locale, draft, Boolean(args.autosave));
    if (!(draft && args.autosave)) {
      auditWrite(cms, { entity, req, operation: 'update', id, before: previousDoc, after: data, overrideAccess, details: draft ? { draft: true } : undefined });
    }
    rebuildOnWrite(cms, { entity, req, operation: 'update', id, draft });
  };
  try {
    await withTransaction(cms, req, write);
  } catch (err) {
    if (!lostFirstSave) throw err;
    // Read outside the failed transaction: Postgres runs nothing more in it.
    const winner = await cms.adapter.findGlobal({ entity, locales: [] });
    throw new Conflict(winner?.updatedAt ?? null);
  }

  const stored = await cms.adapter.findGlobal({ entity, locales: localesToLoad(cms, req), tx: req.transaction });
  let [doc] = await readDocs(entity, [stored], {
    req,
    cms,
    depth: resolveDepth(cms, args.depth),
    overrideAccess,
    meta: await statusMeta(cms, entity, [stored], req, true)
  });
  const extra = hasDrafts(entity) ? { draft } : {};
  for (const hook of entity.config.hooks.afterChange) {
    doc = (await hook({ req, global: entity.config, context: req.context, operation: 'update', doc, previousDoc, ...extra })) ?? doc;
  }
  return doc;
}
