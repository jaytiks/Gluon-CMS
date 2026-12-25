import { GluonError } from '../errors.js';
import { andNodes, normalizeWhere } from '../query/where.js';
import { cloneData } from '../utils/index.js';
import { readDocs } from './read.js';
import {
  createReq,
  evaluateAccess,
  forbidden,
  mapWriteError,
  nextUpdatedAt,
  notFound,
  withTransaction
} from './context.js';
import { auditWrite } from '../audit/index.js';
import { rebuildOnWrite } from '../rebuild/index.js';
import { accessWhere, entityLabel, getCollection, idCond, readBack, removeAt } from './collections.js';
import { checkAccess, getGlobal } from './globals.js';
import {
  dropMissingReferences,
  hasDrafts,
  removePublished,
  saveVersion,
  targetLocales,
  statusResolver,
  validateForPublish,
  writePublished
} from './drafts.js';
import { indexDocument, lockDocument } from './search.js';

/**
 * Publishing and version history (docs/architecture.md §14). Each operation takes either
 * `{ collection, id }` or `{ global }`.
 */

/**
 * An argument of `publish` and `unpublish` that only Gluon passes: this is a planned one, carried
 * out by the scheduler (the audit log says so).
 */
export const SCHEDULED = Symbol('gluon.scheduled');

const scheduledDetails = (args) => (args[SCHEDULED] ? { scheduled: true } : undefined);

/**
 * The document an operation is about, with access checked: the entity, the document's id and
 * its latest (draft) storage document.
 * @param {'update' | 'readVersions'} operation
 */
export async function target(cms, args, req, operation) {
  const overrideAccess = Boolean(args.overrideAccess);
  if (args.global) {
    const entity = getGlobal(cms, args.global);
    if (operation === 'readVersions') {
      const access = await evaluateAccess(entity.config.access.readVersions, { req, user: req.user }, overrideAccess);
      if (access === false) throw forbidden();
    } else await checkAccess(entity, operation, req, overrideAccess);
    const codes = cms.config.localization?.localeCodes ?? [];
    const stored = await cms.adapter.findGlobal({ entity, locales: codes, tx: req.transaction });
    if (!stored) throw notFound(typeof entity.config.label === 'string' ? entity.config.label : entity.slug);
    return { entity, id: stored.id, stored };
  }
  const entity = getCollection(cms, args.collection);
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('This operation needs an id.', 400);
  let constraint;
  if (operation === 'readVersions') {
    const access = await evaluateAccess(entity.config.access.readVersions, { req, user: req.user, id: args.id }, overrideAccess);
    if (access === false) throw forbidden();
    constraint = access === true ? null : await normalizeWhere(access, { cms, entity, req, checkAccess: false, status: statusResolver(cms, entity, req, true) });
  } else {
    constraint = await accessWhere(cms, entity, req, operation, overrideAccess, { id: args.id });
  }
  const codes = cms.config.localization?.localeCodes ?? [];
  const { docs } = await cms.adapter.find({
    entity,
    where: andNodes(idCond('equals', args.id), constraint),
    limit: 1,
    locales: codes,
    countTotal: false,
    tx: req.transaction
  });
  if (!docs.length) throw notFound(entityLabel(cms, entity), args.id);
  return { entity, id: args.id, stored: docs[0] };
}

/**
 * Publishing does not touch the document's own row, so without this a save or a reindex running
 * beside it could index what it read before this one. Taken before anything is read or written.
 */
async function lockTarget(cms, args, req) {
  if (args.global || typeof args.id !== 'string') return;
  await lockDocument(cms, getCollection(cms, args.collection), args.id, req.transaction);
}

function needDrafts(entity) {
  if (!hasDrafts(entity)) throw new GluonError(`"${entity.slug}" has no drafts: add versions: { drafts: true } to publish separately.`, 400);
}

/**
 * Publish the current draft in one locale, or every locale with `locale: 'all'` (on a site
 * without localization, the whole document). Fully validated first, `required` included.
 * @param {any} cms
 * @param {{ collection?: string, id?: string, global?: string, locale?: string, user?: any, req?: any, overrideAccess?: boolean, depth?: number }} args
 */
export async function publish(cms, args) {
  const req = createReq(cms, { ...args, locale: args.locale === 'all' ? 'all' : args.locale });
  const locale = req.locale;
  let entity;
  let id;
  await withTransaction(cms, req, async () => {
    await lockTarget(cms, args, req);
    const t = await target(cms, args, req, 'update');
    ({ entity, id } = t);
    needDrafts(entity);
    const targets = targetLocales(cms, locale);
    await validateForPublish(cms, entity, req, t.stored, targets);
    try {
      await writePublished(cms, entity, req, t.stored, targets);
    } catch (err) {
      throw mapWriteError(err, entity);
    }
    if (entity.versions) {
      await saveVersion(cms, entity, req, id, { status: 'published', publishedLocale: !targets || locale === 'all' ? '*' : locale });
    }
    await indexDocument(cms, entity, req, id);
    auditWrite(cms, { entity, req, operation: 'publish', id, overrideAccess: Boolean(args.overrideAccess), details: scheduledDetails(args) });
    rebuildOnWrite(cms, { entity, req, operation: 'publish', id });
  });
  const viewReq = locale === 'all' ? createReq(cms, { ...args, locale: undefined }) : req;
  return readBack(cms, entity, viewReq, id, args, Boolean(args.overrideAccess), {
    operation: 'update',
    publish: { action: 'publish', locale: locale ?? null }
  });
}

/**
 * Take one locale (or every locale) off the site. The draft keeps its content.
 * @param {any} cms
 * @param {{ collection?: string, id?: string, global?: string, locale?: string, user?: any, req?: any, overrideAccess?: boolean, depth?: number }} args
 */
export async function unpublish(cms, args) {
  const req = createReq(cms, { ...args, locale: args.locale === 'all' ? 'all' : args.locale });
  const locale = req.locale;
  let entity;
  let id;
  await withTransaction(cms, req, async () => {
    await lockTarget(cms, args, req);
    const t = await target(cms, args, req, 'update');
    ({ entity, id } = t);
    needDrafts(entity);
    await removePublished(cms, entity, req, id, targetLocales(cms, locale));
    await indexDocument(cms, entity, req, id);
    auditWrite(cms, { entity, req, operation: 'unpublish', id, overrideAccess: Boolean(args.overrideAccess), details: scheduledDetails(args) });
    rebuildOnWrite(cms, { entity, req, operation: 'unpublish', id });
  });
  const viewReq = locale === 'all' ? createReq(cms, { ...args, locale: undefined }) : req;
  return readBack(cms, entity, viewReq, id, args, Boolean(args.overrideAccess), {
    operation: 'update',
    publish: { action: 'unpublish', locale: locale ?? null }
  });
}

/**
 * A document's versions, newest first, without their content.
 * @param {any} cms
 * @param {{ collection?: string, id?: string, global?: string, limit?: number, page?: number, user?: any, req?: any, overrideAccess?: boolean }} args
 */
export async function findVersions(cms, args) {
  const req = createReq(cms, args);
  const t = await target(cms, args, req, 'readVersions');
  if (!t.entity.versions) throw new GluonError(`"${t.entity.slug}" keeps no versions.`, 400);
  const limit = Number(args.limit ?? 20);
  const page = Number(args.page ?? 1);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new GluonError('limit must be a whole number from 1 to 100.', 400);
  if (!Number.isInteger(page) || page < 1) throw new GluonError('page must be a whole number ≥ 1.', 400);
  const { versions, totalDocs } = await cms.adapter.findVersions({
    entity: t.entity,
    parentId: t.id,
    limit,
    offset: (page - 1) * limit,
    tx: req.transaction
  });
  const totalPages = Math.max(1, Math.ceil(totalDocs / limit));
  return {
    docs: versions,
    totalDocs,
    limit,
    page,
    totalPages,
    hasPrevPage: page > 1,
    hasNextPage: page < totalPages,
    prevPage: page > 1 ? page - 1 : null,
    nextPage: page < totalPages ? page + 1 : null
  };
}

/**
 * One version, with its content (`version`) read like a document: in the request's locale, with
 * hidden fields and fields the user may not read removed.
 * @param {any} cms
 * @param {{ collection?: string, global?: string, id: string, locale?: string, depth?: number, user?: any, req?: any, overrideAccess?: boolean }} args
 */
export async function findVersionByID(cms, args) {
  const req = createReq(cms, args);
  const { entity, version } = await loadVersion(cms, args, req, 'readVersions');
  const [doc] = await readDocs(entity, [version.snapshot], {
    req,
    cms,
    depth: Math.min(Number(args.depth ?? 0) || 0, cms.config.maxDepth),
    overrideAccess: Boolean(args.overrideAccess)
  });
  const { snapshot, ...rest } = version;
  void snapshot;
  return { ...rest, version: doc };
}

/**
 * Copy an old version back. With drafts it becomes the current draft (publishing is a separate
 * step); without drafts it is live at once. References to documents deleted since are dropped.
 * @param {any} cms
 * @param {{ collection?: string, global?: string, id: string, locale?: string, depth?: number, user?: any, req?: any, overrideAccess?: boolean }} args
 */
export async function restoreVersion(cms, args) {
  const req = createReq(cms, args);
  let entity;
  let parentId;
  await withTransaction(cms, req, async () => {
    const loaded = await loadVersion(cms, args, req, 'update');
    entity = loaded.entity;
    parentId = loaded.parentId;
    const doc = cloneData(loaded.version.snapshot);
    await dropMissingReferences(cms, entity, doc, req, removeAt);
    const current = loaded.current;
    Object.assign(doc, { id: parentId, createdAt: current.createdAt, updatedAt: nextUpdatedAt(current.updatedAt) });
    delete doc._publishedAt;
    try {
      await cms.adapter.update({ entity, doc, tx: req.transaction });
    } catch (err) {
      throw mapWriteError(err, entity);
    }
    await indexDocument(cms, entity, req, parentId);
    const drafts = hasDrafts(entity);
    await saveVersion(cms, entity, req, parentId, { status: drafts ? 'draft' : 'published', publishedLocale: drafts ? null : '*' });
    auditWrite(cms, { entity, req, operation: 'restore', id: parentId, before: current, after: doc, overrideAccess: Boolean(args.overrideAccess), details: { versionId: args.id } });
    rebuildOnWrite(cms, { entity, req, operation: 'restore', id: parentId });
  });
  return readBack(cms, entity, req, parentId, args, Boolean(args.overrideAccess), { operation: 'update', restoredVersion: args.id });
}

/** A version by id, with access to its document checked. */
async function loadVersion(cms, args, req, operation) {
  if (typeof args.id !== 'string' || !args.id) throw new GluonError('This operation needs a version id.', 400);
  const entity = args.global ? getGlobal(cms, args.global) : getCollection(cms, args.collection);
  if (!entity.versions) throw new GluonError(`"${entity.slug}" keeps no versions.`, 400);
  const version = await cms.adapter.findVersion({ entity, id: args.id, tx: req.transaction });
  if (!version) throw notFound('Version', args.id);
  const t = await target(cms, args.global ? { ...args } : { ...args, id: version.parent }, req, operation);
  if (t.id !== version.parent) throw notFound('Version', args.id);
  return { entity, version, parentId: t.id, current: t.stored };
}
