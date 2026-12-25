import { Forbidden, NotFound } from '../errors.js';
import { andNodes, normalizeWhere } from '../query/where.js';
import { createReq, evaluateAccess } from '../operations/context.js';
import { idCond } from '../operations/collections.js';
import { statusResolver } from '../operations/drafts.js';
import { hasSchedule as entityHasSchedule } from '../operations/schedule.js';
import { authorNames } from './load.js';

/** What the panel shows about planned publishing (`versions.drafts.schedule`). */

/** @param {any} entity  entity storage; null or undefined where there is none */
export const hasSchedule = (entity) => Boolean(entity && entityHasSchedule(entity));

/**
 * What is planned for one document, in every language, with who planned it. Null without
 * scheduling, or when the user may not read the document's versions.
 * @param {any} cms
 * @param {any} entity  entity storage
 * @param {string | null} id  not used for a global
 * @param {{ user: any, session?: any }} as
 * @returns {Promise<null | Array<import('../operations/schedule.js').ScheduleEntry & { authorName: string | null }>>}
 */
export async function scheduleInfo(cms, entity, id, { user, session }) {
  if (!hasSchedule(entity)) return null;
  const as = { user, session };
  let entries;
  try {
    const target =
      entity.kind === 'global' ? { global: entity.slug } : { collection: entity.slug, id };
    entries = await cms.findSchedule({ ...target, ...as });
  } catch (err) {
    if (!(err instanceof Forbidden || err instanceof NotFound)) throw err;
    return null;
  }
  const names = await authorNames(cms, entries, as);
  return entries.map((e) => ({ ...e, authorName: (e.author && names[e.author.id]) || null }));
}

/**
 * The list view's marks: what is planned, in the listed language, for the documents on the page
 * whose versions the user may read. Read straight from the store, so the page takes one query.
 * @param {any} cms
 * @param {any} entity  collection storage
 * @param {Array<{ id: string }>} docs  the page's documents, as the user was given them
 * @param {{ user: any, locale?: string, perms: { readVersions?: boolean } }} options
 * @returns {Promise<Record<string, { publishAt: string | null, unpublishAt: string | null, failed: boolean }>>}
 */
export async function listSchedules(cms, entity, docs, { user, locale, perms }) {
  /** @type {Record<string, { publishAt: string | null, unpublishAt: string | null, failed: boolean }>} */
  const out = {};
  const store = cms.adapter.schedules;
  if (!store || !hasSchedule(entity) || !perms.readVersions || !docs.length) return out;
  const rows = await store.find({
    kind: entity.kind,
    slug: entity.slug,
    documentIds: docs.map((d) => d.id),
    locale: locale ?? '*'
  });
  if (!rows.length) return out;
  const readable = await withReadableVersions(
    cms,
    entity,
    [...new Set(rows.map((r) => r.documentId))],
    user
  );
  for (const row of rows) {
    if (!readable.has(row.documentId)) continue;
    const mark = (out[row.documentId] ??= { publishAt: null, unpublishAt: null, failed: false });
    mark[row.action === 'publish' ? 'publishAt' : 'unpublishAt'] = row.runAt;
    if (row.failedAt) mark.failed = true;
  }
  return out;
}

/**
 * The ids whose versions this user may read. `readVersions` may depend on the document, so it is
 * asked about each one, as `findSchedule` does; documents with the same constraint share a query.
 * @param {any} cms
 * @param {any} entity
 * @param {string[]} ids
 * @param {any} user
 */
async function withReadableVersions(cms, entity, ids, user) {
  const req = createReq(cms, { user });
  /** @type {Set<string>} */
  const out = new Set();
  /** @type {Map<string, { where: any, ids: string[] }>} */
  const constrained = new Map();
  for (const id of ids) {
    const access = await evaluateAccess(
      entity.config.access.readVersions,
      { req, user: req.user, id },
      false
    );
    if (access === true) out.add(id);
    else if (access !== false) {
      const key = JSON.stringify(access);
      const group = constrained.get(key) ?? { where: access, ids: [] };
      group.ids.push(id);
      constrained.set(key, group);
    }
  }
  for (const group of constrained.values()) {
    const where = await normalizeWhere(group.where, {
      cms,
      entity,
      req,
      checkAccess: false,
      status: statusResolver(cms, entity, req, true)
    });
    const { docs } = await cms.adapter.find({
      entity,
      where: andNodes(idCond('in', group.ids), where),
      limit: group.ids.length,
      locales: cms.config.localization?.localeCodes ?? [],
      countTotal: false
    });
    for (const d of docs) out.add(d.id);
  }
  return out;
}
