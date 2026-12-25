import { GluonError, ValidationError } from '../errors.js';
import { andNodes, normalizeSort, normalizeWhere } from '../query/where.js';
import { validateDocument } from '../validation/validate.js';
import { uuidv7, isPlainObject } from '../utils/index.js';
import { localizeDoc, readDocs } from './read.js';
import { applyDefaults, mergeView, prepareInput, viewToStorage } from './write.js';
import { checkPassword, confirmOwnChange } from '../auth/operations.js';
import { hashPassword } from '../auth/crypto.js';
import { deleteKeys, keysOf, readFileInput, recrop, storeUpload } from '../uploads/files.js';
import { removeRichTextRef } from '../richtext/schema.js';
import { RICH_TEXT_SUFFIX } from '../database/model.js';
import { hasDrafts, readMode, saveVersion, statusMeta, statusResolver, targetLocales, writePublished } from './drafts.js';
import {
  afterCommit,
  checkUnchanged,
  nextUpdatedAt,
  onRollback,
  createReq,
  evaluateAccess,
  forbidden,
  mapWriteError,
  notFound,
  withTransaction
} from './context.js';
import { auditWrite } from '../audit/index.js';
import { rebuildOnWrite } from '../rebuild/index.js';
import { TRASHED_BEFORE, olderThan, schedulePurge } from './trash.js';
import { deleteFolder } from './folders.js';
import { indexDocument, lockDocument, unindexDocument } from './search.js';

/** @param {any} cms @param {string} slug */
export function getCollection(cms, slug) {
  const entity = cms.model.collections.get(slug);
  if (!entity) throw new GluonError(`Unknown collection "${slug}".`, 404);
  return entity;
}

export function resolveDepth(cms, depth) {
  if (depth === undefined || depth === null) return cms.config.defaultDepth;
  const n = Number(depth);
  if (!Number.isInteger(n) || n < 0) throw new GluonError('depth must be a whole number ≥ 0.', 400);
  return Math.min(n, cms.config.maxDepth);
}

/** Locales to load from the database for a read in `req.locale`. */
export function localesToLoad(cms, req) {
  const loc = cms.config.localization;
  if (!loc) return [];
  if (req.locale === 'all') return loc.localeCodes;
  return [...new Set([req.locale, req.fallbackLocale].filter(Boolean))];
}

/** The locale used to filter and sort on localized fields. */
export function queryLocale(cms, req) {
  if (!cms.config.localization) return null;
  return req.locale === 'all' ? cms.config.localization.defaultLocale : req.locale;
}

export function writeLocale(cms, req) {
  if (req.locale === 'all') {
    throw new GluonError('Writes need a single locale; locale "all" can only be used for reading.', 400);
  }
  return req.locale;
}

export const idCond = (op, value) => ({
  type: 'cond',
  target: { kind: 'column', table: 'main', column: 'id', valueType: 'scalar' },
  op,
  value
});

/**
 * @param {boolean} [draft]  the constraint applies to drafts (writes, draft reads) rather than to
 *   the published copy; decides what `_status` means in it
 * @param {'exclude' | 'only' | 'include'} [trash]  the trash mode of the query it is part of
 */
export async function accessWhere(cms, entity, req, operation, overrideAccess, extra = {}, draft = true, trash = 'exclude') {
  const access = await evaluateAccess(entity.config.access[operation], { req, user: req.user, ...extra }, overrideAccess);
  if (access === false) throw forbidden();
  if (access === true) return null;
  return normalizeWhere(access, { cms, entity, req, checkAccess: false, reads: operation === 'read' && !draft, status: statusResolver(cms, entity, req, draft, trash) });
}

/** A collection with `trash`, or a 400. */
export function needTrash(entity) {
  if (!entity.config.trash) throw new GluonError(`"${entity.slug}" has no trash: add trash: true to the collection.`, 400);
}

/**
 * The `trash` argument of a read: true reads the trash and nothing else. 'include' (both) is for
 * Gluon's own checks and needs overrideAccess. It is an argument of one call only: nested reads,
 * such as population, never see it.
 * @returns {'exclude' | 'only' | 'include'}
 */
function trashMode(entity, trash, overrideAccess) {
  if (trash === undefined || trash === false) return 'exclude';
  if (trash === 'include' && overrideAccess) return 'include';
  if (trash !== true) throw new GluonError('trash must be true or false.', 400);
  needTrash(entity);
  return 'only';
}

/**
 * What a read sees: the tables, the trash mode and the constraints of access control. Reading the
 * trash needs `delete` access as well as `read`, and with drafts `readVersions`: it always reads
 * the latest drafts.
 */
export async function readScope(cms, entity, req, args, overrideAccess, extra = {}) {
  const trash = trashMode(entity, args.trash, overrideAccess);
  if (trash === 'only' && hasDrafts(entity)) req.draft = true;
  const mode = await readMode(cms, entity, req, trash === 'only' ? { ...args, draft: true } : args, overrideAccess, extra, trash);
  const access = (operation) => accessWhere(cms, entity, req, operation, overrideAccess, extra, mode.draft, trash);
  const read = await access('read');
  const constraint = andNodes(read, trash === 'only' ? await access('delete') : null, mode.constraint);
  return { ...mode, trash, constraint, status: statusResolver(cms, entity, req, mode.draft, trash) };
}

/**
 * Whether the request's user may perform `operation` ('read' | 'update' | 'delete') on one
 * document: the collection's access function is evaluated and, when it returns a constraint,
 * checked against that document. Used by the admin panel to show or hide controls; every
 * operation checks access again by itself.
 * @param {any} cms
 * @param {{ collection: string, id: string, operation: 'read' | 'update' | 'delete', user?: any, req?: any }} args
 */
export async function hasDocAccess(cms, args) {
  const entity = getCollection(cms, args.collection);
  const req = createReq(cms, { user: args.user, req: args.req });
  const access = await evaluateAccess(entity.config.access[args.operation], { req, user: req.user, id: args.id }, false);
  if (access === false) return false;
  const constraint = access === true ? null : await normalizeWhere(access, { cms, entity, req, checkAccess: false });
  const { docs } = await cms.adapter.find({
    entity,
    where: andNodes(idCond('equals', args.id), constraint),
    limit: 1,
    locale: queryLocale(cms, req),
    locales: [],
    countTotal: false,
    tx: req.transaction
  });
  return docs.length > 0;
}

export function hookArgs(entity, req, extra) {
  return { req, [entity.kind]: entity.config, context: req.context, ...extra };
}

async function runBeforeHooks(hooks, data, args) {
  let value = data;
  for (const hook of hooks) {
    const result = await hook({ ...args, data: value });
    if (result !== undefined) value = result;
  }
  return value;
}

export async function runAfterHooks(hooks, doc, args) {
  let value = doc;
  for (const hook of hooks) {
    const result = await hook({ ...args, doc: value });
    if (result !== undefined) value = result;
  }
  return value;
}

// ---------------------------------------------------------------------------------------------

export async function find(cms, args) {
  const entity = getCollection(cms, args.collection);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const mode = await readScope(cms, entity, req, args, overrideAccess);
  const qctx = { cms, entity, req, checkAccess: !overrideAccess, reads: true, status: mode.status };

  const where = andNodes(await normalizeWhere(args.where, qctx), mode.constraint);
  const sort = await normalizeSort(args.sort ?? entity.config.defaultSort, qctx);

  const pagination = args.pagination !== false;
  const limit = pagination ? Number(args.limit ?? 10) : 0;
  const page = Number(args.page ?? 1);
  if (!Number.isInteger(limit) || limit < 0) throw new GluonError('limit must be a whole number ≥ 0.', 400);
  if (!Number.isInteger(page) || page < 1) throw new GluonError('page must be a whole number ≥ 1.', 400);

  const { docs: stored, totalDocs } = await cms.adapter.find({
    entity: mode.storage,
    where,
    sort,
    limit,
    offset: limit ? (page - 1) * limit : 0,
    locale: queryLocale(cms, req),
    locales: localesToLoad(cms, req),
    countTotal: pagination,
    requireLocale: mode.requireLocale,
    trash: mode.trash,
    tx: req.transaction
  });
  const docs = await readDocs(entity, stored, {
    req,
    cms,
    depth: resolveDepth(cms, args.depth),
    select: args.select,
    overrideAccess,
    meta: await statusMeta(cms, entity, stored, req, mode.draft)
  });

  const totalPages = limit ? Math.max(1, Math.ceil(totalDocs / limit)) : 1;
  const effectivePage = limit ? page : 1;
  return {
    docs,
    totalDocs,
    limit,
    page: effectivePage,
    totalPages,
    hasPrevPage: effectivePage > 1,
    hasNextPage: effectivePage < totalPages,
    prevPage: effectivePage > 1 ? effectivePage - 1 : null,
    nextPage: effectivePage < totalPages ? effectivePage + 1 : null
  };
}

export async function findByID(cms, args) {
  const entity = getCollection(cms, args.collection);
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('findByID needs an id.', 400);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const mode = await readScope(cms, entity, req, args, overrideAccess, { id: args.id });
  const { docs: stored } = await cms.adapter.find({
    entity: mode.storage,
    where: andNodes(idCond('equals', args.id), mode.constraint),
    limit: 1,
    locale: queryLocale(cms, req),
    locales: localesToLoad(cms, req),
    countTotal: false,
    requireLocale: mode.requireLocale,
    trash: mode.trash,
    tx: req.transaction
  });
  if (!stored.length) throw notFound(entityLabel(cms, entity), args.id);
  const [doc] = await readDocs(entity, stored, {
    req,
    cms,
    depth: resolveDepth(cms, args.depth),
    select: args.select,
    overrideAccess,
    meta: await statusMeta(cms, entity, stored, req, mode.draft)
  });
  return doc;
}

export async function count(cms, args) {
  const entity = getCollection(cms, args.collection);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const mode = await readScope(cms, entity, req, args, overrideAccess);
  const where = andNodes(await normalizeWhere(args.where, { cms, entity, req, checkAccess: !overrideAccess, reads: true, status: mode.status }), mode.constraint);
  const totalDocs = await cms.adapter.count({
    entity: mode.storage,
    where,
    locale: queryLocale(cms, req),
    requireLocale: mode.requireLocale,
    trash: mode.trash,
    tx: req.transaction
  });
  return { totalDocs };
}

export async function create(cms, args) {
  const entity = getCollection(cms, args.collection);
  const req = createReq(cms, args);
  const locale = writeLocale(cms, req);
  const overrideAccess = Boolean(args.overrideAccess);
  const fields = entity.config.fields;
  if (!isPlainObject(args.data)) throw new GluonError('create needs data (an object).', 400);
  await accessWhere(cms, entity, req, 'create', overrideAccess, { data: args.data });

  const id = uuidv7();
  const draft = hasDrafts(entity) && Boolean(args.draft);
  const password = await preparePassword(entity, args.data, true);
  const stored = await prepareFile(cms, entity, args, null);
  const { owned } = await withTransaction(cms, req, async () => {
    if (stored) onRollback(req, () => deleteKeys(entity, stored.keys));
    let data = await prepareInput(fields, args.data, { operation: 'create', req, overrideAccess, originalDoc: null });
    await applyDefaults(fields, data, { req, create: true });
    if (stored) Object.assign(data, stored.fields);
    const args0 = hookArgs(entity, req, { operation: 'create', originalDoc: null });
    data = await runBeforeHooks(entity.config.hooks.beforeValidate, data, args0);
    const errors = await validateDocument({ entity, data, req, operation: 'create', cms, draft });
    if (password?.error) errors.push({ path: 'password', message: password.error });
    if (errors.length) throw new ValidationError(errors);
    data = await runBeforeHooks(entity.config.hooks.beforeChange, data, args0);

    const now = new Date().toISOString();
    const storage = { ...viewToStorage(fields, null, data, locale), id, createdAt: now, updatedAt: now };
    try {
      await cms.adapter.create({ entity, doc: storage, tx: req.transaction });
    } catch (err) {
      throw mapWriteError(err, entity);
    }
    if (password?.hash) {
      await cms.adapter.auth.setCredentials({ entity, id, values: { passwordHash: password.hash, loginAttempts: 0 }, tx: req.transaction });
    }
    await afterWrite(cms, entity, req, id, locale, draft, Boolean(args.autosave));
    auditWrite(cms, { entity, req, operation: 'create', id, after: data, password: Boolean(password?.hash), overrideAccess, details: draftDetails(draft, args) });
    rebuildOnWrite(cms, { entity, req, operation: 'create', id, draft });
  });
  void owned;
  return readBack(cms, entity, req, id, args, overrideAccess, { operation: 'create', previousDoc: null });
}

/** Audit details for a save of an entity with drafts. */
const draftDetails = (draft, args) => (draft ? { draft: true, ...(args.autosave ? { autosave: true } : {}) } : undefined);

/**
 * After a save, in its transaction: publish it (entities with drafts, unless saving a draft),
 * store a version (entities with versions) and index its text (collections with search).
 */
export async function afterWrite(cms, entity, req, id, locale, draft, autosave) {
  if (hasDrafts(entity) && !draft) {
    const codes = cms.config.localization?.localeCodes ?? [];
    const [full] = await cms.adapter.findByIDs({ entity, ids: [id], locales: codes, tx: req.transaction });
    try {
      await writePublished(cms, entity, req, full, targetLocales(cms, locale));
    } catch (err) {
      throw mapWriteError(err, entity);
    }
  }
  if (entity.versions) {
    await saveVersion(cms, entity, req, id, {
      status: draft ? 'draft' : 'published',
      publishedLocale: draft ? null : (locale ?? '*'),
      autosave: draft && autosave
    });
  }
  // Saving a draft leaves what is published, and its index, as they are.
  await indexDocument(cms, entity, req, id, draft ? ['main'] : undefined);
}

/** Read a just-written document (its latest state: the draft) and run afterChange hooks on it. */
export async function readBack(cms, entity, req, id, args, overrideAccess, extra) {
  const stored = await cms.adapter.findByIDs({ entity, ids: [id], locales: localesToLoad(cms, req), tx: req.transaction });
  const [doc] = await readDocs(entity, stored, {
    req,
    cms,
    depth: resolveDepth(cms, args.depth),
    overrideAccess,
    meta: await statusMeta(cms, entity, stored, req, true)
  });
  return runAfterHooks(entity.config.hooks.afterChange, doc, hookArgs(entity, req, { ...extra, ...(hasDrafts(entity) ? { draft: Boolean(req.draft) } : {}) }));
}

export async function update(cms, args) {
  const entity = getCollection(cms, args.collection);
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('update needs an id.', 400);
  if (!isPlainObject(args.data)) throw new GluonError('update needs data (an object).', 400);
  const req = createReq(cms, args);
  const locale = writeLocale(cms, req);
  const overrideAccess = Boolean(args.overrideAccess);
  const fields = entity.config.fields;
  const constraint = await accessWhere(cms, entity, req, 'update', overrideAccess, { id: args.id, data: args.data });

  let previousDoc = null;
  const draft = hasDrafts(entity) && Boolean(args.draft);
  const { currentPassword } = args;
  const unconfirmed = overrideAccess ? null : await confirmOwnChange(cms, entity, { id: args.id, data: args.data, user: req.user, currentPassword });
  const password = await preparePassword(entity, args.data, false);
  const stored = await prepareFile(cms, entity, args, args.id);
  await withTransaction(cms, req, async () => {
    if (stored) onRollback(req, () => deleteKeys(entity, stored.keys));
    const { docs: found } = await cms.adapter.find({
      entity,
      where: andNodes(idCond('equals', args.id), constraint),
      limit: 1,
      locale: queryLocale(cms, req),
      locales: cms.config.localization?.localeCodes ?? [],
      countTotal: false,
      tx: req.transaction
    });
    if (!found.length) throw notFound(entityLabel(cms, entity), args.id);
    const original = found[0];
    await checkUnchanged(cms, req, entity, original, args.expectedUpdatedAt);
    const originalView = localizeDoc(fields, original, locale, false);
    previousDoc = originalView;

    const input = await prepareInput(fields, args.data, {
      operation: 'update',
      req,
      overrideAccess,
      originalDoc: originalView,
      id: args.id
    });
    let data = mergeView(fields, originalView, input);
    await applyDefaults(fields, data, { req, create: false });
    if (stored) {
      Object.assign(data, stored.fields);
      afterCommit(req, () => deleteKeys(entity, stored.oldKeys));
    }
    const args0 = hookArgs(entity, req, { operation: 'update', originalDoc: originalView, id: args.id });
    data = await runBeforeHooks(entity.config.hooks.beforeValidate, data, args0);
    const errors = await validateDocument({ entity, data, req, operation: 'update', id: args.id, cms, draft });
    if (password?.error) errors.push({ path: 'password', message: password.error });
    if (unconfirmed) errors.push(unconfirmed);
    if (errors.length) throw new ValidationError(errors);
    data = await runBeforeHooks(entity.config.hooks.beforeChange, data, args0);

    const storage = {
      ...viewToStorage(fields, original, data, locale),
      id: args.id,
      createdAt: original.createdAt,
      updatedAt: nextUpdatedAt(original.updatedAt)
    };
    try {
      await cms.adapter.update({ entity, doc: storage, tx: req.transaction });
    } catch (err) {
      throw mapWriteError(err, entity);
    }
    if (password?.hash) {
      // A new password ends every other session of this user (and any pending reset link).
      const tx = req.transaction;
      await cms.adapter.auth.setCredentials({
        entity,
        id: args.id,
        values: { passwordHash: password.hash, resetTokenHash: null, resetExpiresAt: null, loginAttempts: 0, lockUntil: null },
        tx
      });
      const own = req.user?.collection === entity.slug && req.user?.id === args.id;
      await cms.adapter.auth.deleteUserSessions({ collection: entity.slug, userId: args.id, exceptId: own ? req.session?.id : null, tx });
    }
    await afterWrite(cms, entity, req, args.id, locale, draft, Boolean(args.autosave));
    if (!(draft && args.autosave)) {
      auditWrite(cms, { entity, req, operation: 'update', id: args.id, before: originalView, after: data, password: Boolean(password?.hash), overrideAccess, details: draftDetails(draft, args) });
    }
    rebuildOnWrite(cms, { entity, req, operation: 'update', id: args.id, draft });
  });
  return readBack(cms, entity, req, args.id, args, overrideAccess, { operation: 'update', previousDoc });
}

/** Delete a document, or a folder with everything in it. */
export function deleteDoc(cms, args) {
  return getCollection(cms, args.collection).config.folderOf ? deleteFolder(cms, args) : deleteOne(cms, args);
}

/**
 * Delete a document. In a collection with trash this moves it to the trash (it keeps its
 * versions, links and files), and `trash: true` deletes permanently a document that is there.
 */
export async function deleteOne(cms, args) {
  const entity = getCollection(cms, args.collection);
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('delete needs an id.', 400);
  if (args.trash !== undefined && typeof args.trash !== 'boolean') throw new GluonError('trash must be true or false.', 400);
  if (args.trash) needTrash(entity);
  const permanent = !entity.config.trash || Boolean(args.trash);
  // The document must be where the caller thinks it is: in the trash to be erased from there, so
  // that an old trash page cannot erase what somebody has just restored; otherwise live.
  const trash = args.trash ? 'only' : 'exclude';
  const before = args.trash ? args[TRASHED_BEFORE] : undefined;
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const constraint = await accessWhere(cms, entity, req, 'delete', overrideAccess, { id: args.id }, true, trash);

  let doc = null;
  await withTransaction(cms, req, async () => {
    // Publishing locks the document before anything else; so must this, or the two could deadlock.
    if (permanent) await lockDocument(cms, entity, args.id, req.transaction);
    const { docs: found } = await cms.adapter.find({
      entity,
      where: andNodes(idCond('equals', args.id), constraint, before ? olderThan(before) : null),
      limit: 1,
      locale: queryLocale(cms, req),
      locales: localesToLoad(cms, req),
      countTotal: false,
      trash,
      tx: req.transaction
    });
    if (!found.length) throw notFound(entityLabel(cms, entity), args.id);
    [doc] = await readDocs(entity, found, { req, cms, depth: 0, overrideAccess });
    if (entity.config.upload && permanent) {
      const keys = keysOf(entity, found[0]);
      afterCommit(req, () => deleteKeys(entity, keys));
    }

    for (const hook of entity.config.hooks.beforeDelete) {
      await hook(hookArgs(entity, req, { id: args.id, doc, permanent }));
    }
    if (permanent) {
      await removeReferences(cms, entity.slug, args.id, req.transaction);
      await cms.adapter.schedules?.remove({ kind: entity.kind, slug: entity.slug, documentId: args.id, tx: req.transaction });
      if (entity.config.auth) {
        await cms.adapter.auth.deleteUserSessions({ collection: entity.slug, userId: args.id, tx: req.transaction });
        await cms.adapter.auth.deleteUserApiKeys({ collection: entity.slug, userId: args.id, tx: req.transaction });
      }
      const trashed = args.trash ? /** @type {const} */ (true) : undefined;
      // Restored or deleted by someone else since the read above: roll everything back.
      if (!(await cms.adapter.delete({ entity, id: args.id, trashed, before, tx: req.transaction }))) {
        throw notFound(entityLabel(cms, entity), args.id);
      }
      await unindexDocument(cms, entity, args.id, req.transaction);
    } else {
      const deletedAt = new Date().toISOString();
      if (!(await cms.adapter.setTrashed({ entity, id: args.id, deletedAt, tx: req.transaction }))) {
        throw notFound(entityLabel(cms, entity), args.id);
      }
      if (doc && 'deletedAt' in doc) doc.deletedAt = deletedAt;
      afterCommit(req, () => schedulePurge(cms));
    }
    const operation = permanent ? 'delete' : 'trash';
    auditWrite(cms, { entity, req, operation, id: args.id, overrideAccess });
    rebuildOnWrite(cms, { entity, req, operation, id: args.id });
  });
  for (const hook of entity.config.hooks.afterDelete) {
    await hook(hookArgs(entity, req, { id: args.id, doc, permanent }));
  }
  return doc;
}

/**
 * Take a document out of the trash, exactly as it was: what was published is live again.
 * Needs `delete` access.
 */
export async function restore(cms, args) {
  const entity = getCollection(cms, args.collection);
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('restore needs an id.', 400);
  needTrash(entity);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const constraint = await accessWhere(cms, entity, req, 'delete', overrideAccess, { id: args.id }, true, 'only');

  await withTransaction(cms, req, async () => {
    const { docs: found } = await cms.adapter.find({
      entity,
      where: andNodes(idCond('equals', args.id), constraint),
      limit: 1,
      locales: [],
      countTotal: false,
      trash: 'only',
      tx: req.transaction
    });
    if (!found.length || !(await cms.adapter.setTrashed({ entity, id: args.id, deletedAt: null, tx: req.transaction }))) {
      throw notFound(entityLabel(cms, entity), args.id);
    }
    auditWrite(cms, { entity, req, operation: 'untrash', id: args.id, overrideAccess });
    rebuildOnWrite(cms, { entity, req, operation: 'untrash', id: args.id });
  });
  const stored = await cms.adapter.findByIDs({ entity, ids: [args.id], locales: localesToLoad(cms, req), tx: req.transaction });
  const [doc] = await readDocs(entity, stored, { req, cms, depth: resolveDepth(cms, args.depth ?? 0), overrideAccess });
  for (const hook of entity.config.hooks.afterRestore) {
    await hook(hookArgs(entity, req, { id: args.id, doc }));
  }
  return doc;
}

/**
 * Relationships inside arrays and blocks live in JSON, so the database cannot clear them when
 * the target is deleted. Remove those references here, in the same transaction. (Top-level
 * relationships are handled by foreign keys: set null, or rows removed from the rels table.)
 */
async function removeReferences(cms, targetSlug, id, tx) {
  const refs = await cms.adapter.findReferences({ targetSlug, id, tx });
  /** @type {Map<string, { entity: any, parentId: string, refs: any[] }>} */
  const groups = new Map();
  for (const ref of refs) {
    if (ref.entity.locations.has(ref.path)) continue; // stored relationally, cleaned by the database
    const key = `${ref.entity.main}:${ref.parentId}`;
    if (!groups.has(key)) groups.set(key, { entity: ref.entity, parentId: ref.parentId, refs: [] });
    groups.get(key).refs.push(ref);
  }
  const locales = cms.config.localization?.localeCodes ?? [];
  for (const { entity, parentId, refs: list } of groups.values()) {
    const [doc] = await cms.adapter.findByIDs({ entity, ids: [parentId], locales, tx });
    if (!doc) continue;
    for (const ref of list) removeAt(entity, doc, ref.path, ref.locale, id, targetSlug);
    await cms.adapter.update({ entity, doc, tx });
  }
}

export function removeAt(entity, doc, refPath, locale, id, targetSlug) {
  const richText = refPath.endsWith(RICH_TEXT_SUFFIX);
  const path = richText ? refPath.slice(0, -RICH_TEXT_SUFFIX.length) : refPath;
  const segments = path.split('.');
  let storagePath = segments;
  // The nearest column-stored ancestor (or the field itself) decides where the locale goes.
  for (let i = segments.length; i >= 1; i--) {
    const loc = entity.locations.get(segments.slice(0, i).join('.'));
    if (loc) {
      storagePath = loc.localized && locale
        ? [...segments.slice(0, i), locale, ...segments.slice(i)]
        : segments;
      break;
    }
  }
  let holder = doc;
  for (const key of storagePath.slice(0, -1)) {
    if (holder === null || typeof holder !== 'object') return;
    holder = holder[key];
  }
  if (holder === null || typeof holder !== 'object') return;
  const last = storagePath[storagePath.length - 1];
  if (richText) {
    if (holder[last] && typeof holder[last] === 'object') holder[last] = removeRichTextRef(holder[last], targetSlug, id);
    return;
  }
  const matches = (v) => v === id || (v && typeof v === 'object' && (v.value === id || v.value?.id === id || v.id === id));
  const value = holder[last];
  if (Array.isArray(value)) holder[last] = value.filter((v) => !matches(v));
  else if (matches(value)) holder[last] = null;
}

/**
 * For upload collections: store a new file (create, or update with `file`), or re-crop the
 * sizes when an update moves the focal point. Runs before the transaction because image work is
 * slow; the transaction deletes the new files if it rolls back, and the old ones once it commits.
 * @returns {Promise<null | { fields: Record<string, any>, keys: string[], oldKeys: string[] }>}
 */
async function prepareFile(cms, entity, args, id) {
  const upload = entity.config.upload;
  if (!upload) {
    if (args.file) throw new GluonError(`"${entity.slug}" is not an upload collection, so it does not take a file.`, 400);
    return null;
  }
  const file = await readFileInput(args.file);
  const previous = id ? (await cms.adapter.findByIDs({ entity, ids: [id], locales: [], tx: args.req?.transaction }))[0] ?? null : null;
  // Also a document in the trash, so that no file is stored for it: the operation reports "not found".
  if (id && (!previous || previous.deletedAt)) return null;
  const focal = {
    focalX: focalValue(args.data?.focalX, previous?.focalX),
    focalY: focalValue(args.data?.focalY, previous?.focalY)
  };
  if (file) {
    const { fields, keys } = await storeUpload(cms, entity, file, focal);
    return { fields, keys, oldKeys: previous ? keysOf(entity, previous) : [] };
  }
  if (!id) throw new ValidationError([{ path: 'file', message: 'Choose a file to upload.' }]);
  const moved = focal.focalX !== (previous.focalX ?? 50) || focal.focalY !== (previous.focalY ?? 50);
  if (!upload.focalPoint || !moved) return null;
  const result = await recrop(cms, entity, previous, focal);
  return result ? { fields: { sizes: result.sizes }, keys: result.keys, oldKeys: result.oldKeys } : null;
}

/** A focal point coordinate from input, if valid (0–100), else the stored one, else 50. */
function focalValue(input, stored) {
  if (typeof input === 'number' && Number.isFinite(input) && input >= 0 && input <= 100) return input;
  return typeof stored === 'number' ? stored : 50;
}

/** The singular label in the default locale, for error messages. */
export function entityLabel(cms, entity) {
  const label = entity.config.labels?.singular;
  if (typeof label === 'string') return label;
  return label?.[cms.config.localization?.defaultLocale ?? 'en'] ?? entity.slug;
}

/**
 * For auth collections: check and hash a `password` in the input before the transaction starts
 * (hashing is slow and should not hold the database's write lock). On update, a missing or empty
 * password means "unchanged".
 * @returns {Promise<{ hash?: string, error?: string } | null>}
 */
async function preparePassword(entity, data, required) {
  const auth = entity.config.auth;
  if (!auth) return null;
  const value = data?.password;
  const error = checkPassword(value, auth.password, required);
  if (error) return { error };
  if (value === undefined || value === null || value === '') return null;
  return { hash: await hashPassword(value, auth.password.hashCost) };
}
