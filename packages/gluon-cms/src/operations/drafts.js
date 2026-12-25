import { GluonError, QueryError, ValidationError } from '../errors.js';
import { normalizeWhere } from '../query/where.js';
import { isRelationshipField } from '../fields/index.js';
import { normalizeRef } from '../database/model.js';
import { validateDocument } from '../validation/validate.js';
import { cloneData, uuidv7 } from '../utils/index.js';
import { localizeDoc } from './read.js';
import { evaluateAccess, forbidden } from './context.js';

/**
 * Drafts and versions (docs/architecture.md §14).
 *
 * An entity with `versions.drafts` has two sets of tables: its normal tables hold the latest
 * saved state of every document (drafts included), and a published copy holds what is live, per
 * locale. Reads use the published copy unless they ask for drafts (`draft: true`) and may see
 * them (`access.readVersions`). Publishing copies the shared fields and one locale's values from
 * the draft to the published copy. Every save also stores a version: the whole document, all
 * locales, as JSON.
 */

const STATUSES = ['draft', 'published'];

/** @param {any} entity */
export const hasDrafts = (entity) => Boolean(entity.published);

const idNode = (/** @type {string} */ op, /** @type {any} */ value) => ({
  type: 'cond',
  target: { kind: 'column', table: 'main', column: 'id', valueType: 'scalar' },
  op,
  value
});
const ALWAYS = idNode('exists', true);
const NEVER = idNode('exists', false);

/**
 * Which tables a read uses, and the extra constraint from `readVersions` in draft mode.
 * A read asks for drafts with `draft: true` (or inherits it from its parent request, e.g. when
 * populating relationships). Asked for explicitly without permission, it is refused; inherited,
 * it falls back to published content.
 * @returns {Promise<{ storage: any, draft: boolean, requireLocale: boolean, constraint: any }>}
 */
export async function readMode(cms, entity, req, args, overrideAccess, extra = {}, /** @type {'exclude' | 'only' | 'include'} */ trash = 'exclude') {
  if (!hasDrafts(entity)) return { storage: entity, draft: false, requireLocale: false, constraint: null };
  const wanted = args.draft ?? req.draft ?? false;
  if (wanted) {
    const access = await evaluateAccess(entity.config.access.readVersions, { req, user: req.user, ...extra }, overrideAccess);
    if (access !== false) {
      let constraint = null;
      if (access !== true) {
        if (entity.kind === 'global') throw new GluonError(`Access functions on globals must return true or false (global "${entity.slug}", readVersions).`);
        constraint = await normalizeWhere(access, { cms, entity, req, checkAccess: false, status: statusResolver(cms, entity, req, true, trash) });
      }
      return { storage: entity, draft: true, requireLocale: false, constraint };
    }
    if (args.draft === true) throw forbidden();
  }
  return {
    storage: entity.published,
    draft: false,
    requireLocale: Boolean(cms.config.localization) && req.locale !== 'all',
    constraint: null
  };
}

/**
 * `_status` in a where: 'published' or 'draft' in the query's locale. On the published copy every
 * document is published; on drafts it becomes "id in the published ids".
 * @param {'exclude' | 'only' | 'include'} [trash]  the trash mode of the read this is part of
 * @returns {((op: string, value: any) => Promise<any>) | undefined}
 */
export function statusResolver(cms, entity, req, draft, /** @type {'exclude' | 'only' | 'include'} */ trash = 'exclude') {
  if (!hasDrafts(entity)) return undefined;
  /** @type {Promise<string[]> | null} */
  let ids = null;
  return async (op, value) => {
    const matches = statusMatcher(op, value);
    const published = matches('published');
    const isDraft = matches('draft');
    if (!draft) return published ? ALWAYS : NEVER;
    if (published && isDraft) return ALWAYS;
    if (!published && !isDraft) return NEVER;
    ids ??= publishedIds(cms, entity, req, trash);
    const list = await ids;
    if (published) return list.length ? idNode('in', list) : NEVER;
    return list.length ? idNode('not_in', list) : ALWAYS;
  };
}

function statusMatcher(op, value) {
  const check = (/** @type {any} */ v) => {
    if (typeof v !== 'string' || !STATUSES.includes(v)) throw new QueryError('_status is "draft" or "published".');
    return v;
  };
  switch (op) {
    case 'equals':
      return (/** @type {string} */ s) => s === check(value);
    case 'not_equals':
      return (/** @type {string} */ s) => s !== check(value);
    case 'in':
    case 'not_in': {
      if (!Array.isArray(value)) throw new QueryError(`"${op}" needs an array.`);
      const set = new Set(value.map(check));
      return op === 'in' ? (/** @type {string} */ s) => set.has(s) : (/** @type {string} */ s) => !set.has(s);
    }
    case 'exists':
      return () => Boolean(value);
    default:
      throw new QueryError(`Operator "${op}" cannot be used on _status.`);
  }
}

/** Ids of documents published in the request's locale (any locale for 'all'). */
async function publishedIds(cms, entity, req, trash) {
  const localized = Boolean(cms.config.localization);
  const locale = localized ? (req.locale === 'all' ? cms.config.localization.defaultLocale : req.locale) : null;
  return cms.adapter.findIds({
    entity: entity.published,
    locale,
    requireLocale: localized && req.locale !== 'all',
    trash,
    tx: req.transaction
  });
}

/**
 * `_status` (and, on drafts, `_changed`) for documents leaving a read, aligned with `stored`.
 * In one locale they are scalars; with locale 'all', maps per locale, like localized fields.
 * @returns {Promise<Array<Record<string, any>> | null>}
 */
export async function statusMeta(cms, entity, stored, req, draft) {
  if (!hasDrafts(entity) || !stored.length) return null;
  const codes = cms.config.localization?.localeCodes ?? null;
  const all = Boolean(codes) && req.locale === 'all';
  const targets = codes ? (all ? codes : [req.locale]) : [null];
  const shape = (/** @type {(l: string | null) => any} */ fn) =>
    all ? Object.fromEntries(targets.map((l) => [l, fn(l)])) : fn(targets[0]);

  if (!draft) {
    return stored.map((doc) => ({
      _status: shape((l) => (l === null || doc._publishedAt?.[l] ? 'published' : 'draft'))
    }));
  }
  const published = await cms.adapter.findByIDs({
    entity: entity.published,
    ids: stored.map((d) => d.id).filter(Boolean),
    locales: codes ? targets : [],
    tx: req.transaction
  });
  const byId = new Map(published.map((d) => [d.id, d]));
  return stored.map((doc) => {
    const pub = byId.get(doc.id);
    const isPublished = (/** @type {string | null} */ l) => Boolean(pub && (l === null ? pub._publishedAt : pub._publishedAt?.[l]));
    return {
      _status: shape((l) => (isPublished(l) ? 'published' : 'draft')),
      _changed: shape((l) => isPublished(l) && !sameContent(entity, doc, pub, l))
    };
  });
}

/** Whether the draft and published documents hold the same content (shared fields + one locale). */
export function sameContent(entity, a, b, locale) {
  for (const loc of entity.locations.values()) {
    if (loc.field.system) continue;
    let x = getPath(a, loc.path);
    let y = getPath(b, loc.path);
    if (loc.localized && locale !== null) {
      x = x?.[locale];
      y = y?.[locale];
    }
    if (stable(x) !== stable(y)) return false;
  }
  return true;
}

/** Shared fields whose draft differs from what is published (for "this also changes…"). */
export function changedSharedFields(entity, draftDoc, publishedDoc) {
  if (!publishedDoc) return [];
  const paths = [];
  for (const loc of entity.locations.values()) {
    if (loc.field.system || loc.localized) continue;
    if (stable(getPath(draftDoc, loc.path)) !== stable(getPath(publishedDoc, loc.path))) paths.push(loc.path);
  }
  return paths;
}

function stable(value) {
  if (value === undefined || value === null || value === '') return 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

// --- publishing ------------------------------------------------------------------------------

/**
 * The locales a publish or unpublish acts on: one, or every one for 'all'. Null on a site
 * without localization (the whole document).
 * @returns {string[] | null}
 */
export function targetLocales(cms, locale) {
  const loc = cms.config.localization;
  if (!loc) return null;
  if (locale === 'all') return [...loc.localeCodes];
  if (!loc.localeCodes.includes(locale)) throw new GluonError(`Unknown locale "${locale}".`, 400);
  return [locale];
}

/**
 * Full validation of a draft before it is published: every rule, `required` included, in each
 * locale being published. Errors carry the locale when more than one is checked.
 */
export async function validateForPublish(cms, entity, req, stored, targets) {
  const errors = [];
  for (const locale of targets ?? [null]) {
    const view = localizeDoc(entity.config.fields, stored, locale, false);
    const lreq = { ...req, locale, draft: false };
    const found = await validateDocument({ entity, data: view, req: lreq, operation: 'update', id: stored.id ?? undefined, cms });
    for (const e of found) errors.push(targets && targets.length > 1 ? { ...e, locale } : e);
  }
  if (errors.length) throw new ValidationError(errors);
}

/**
 * Copy a draft (storage shape, all locales) to the published tables: the shared fields, and the
 * values of `targets` locales. Other locales keep what they had published.
 */
export async function writePublished(cms, entity, req, stored, targets) {
  // A planned publish of these languages has now happened.
  await unplan(cms, entity, req, stored.id, 'publish', targets);
  const pub = entity.published;
  const codes = cms.config.localization?.localeCodes ?? [];
  const [existing] = await cms.adapter.findByIDs({ entity: pub, ids: [stored.id], locales: codes, tx: req.transaction });
  const now = new Date().toISOString();
  const doc = cloneData(stored);
  if (pub.publication === 'locales') {
    const list = targets ?? codes;
    for (const loc of entity.locations.values()) {
      if (!loc.localized) continue;
      const draftValue = getPath(stored, loc.path) ?? {};
      const publishedValue = existing ? (getPath(existing, loc.path) ?? {}) : {};
      setPath(doc, loc.path, Object.fromEntries(codes.map((l) => [l, list.includes(l) ? (draftValue[l] ?? null) : (publishedValue[l] ?? null)])));
    }
    doc._publishedAt = Object.fromEntries(codes.map((l) => [l, list.includes(l) ? now : (existing?._publishedAt?.[l] ?? null)]));
  } else {
    doc._publishedAt = now;
  }
  if (existing) await cms.adapter.update({ entity: pub, doc, tx: req.transaction });
  else await cms.adapter.create({ entity: pub, doc, tx: req.transaction });
}

/**
 * Take `targets` locales (or the whole document) off the site. The draft keeps its content.
 * @returns {Promise<boolean>} whether anything was published before
 */
export async function removePublished(cms, entity, req, id, targets) {
  // Also when nothing is live: whoever takes a page off the site has done what was planned.
  await unplan(cms, entity, req, id, 'unpublish', targets);
  const pub = entity.published;
  const codes = cms.config.localization?.localeCodes ?? [];
  const [existing] = await cms.adapter.findByIDs({ entity: pub, ids: [id], locales: codes, tx: req.transaction });
  if (!existing) return false;
  if (pub.publication === 'locales' && targets) {
    const was = targets.some((l) => existing._publishedAt?.[l]);
    for (const l of targets) existing._publishedAt[l] = null;
    for (const loc of entity.locations.values()) {
      if (!loc.localized) continue;
      const value = getPath(existing, loc.path) ?? {};
      for (const l of targets) value[l] = null;
      setPath(existing, loc.path, value);
    }
    if (codes.some((l) => existing._publishedAt[l])) await cms.adapter.update({ entity: pub, doc: existing, tx: req.transaction });
    else await cms.adapter.delete({ entity: pub, id, tx: req.transaction });
    return was;
  }
  await cms.adapter.delete({ entity: pub, id, tx: req.transaction });
  return true;
}

/** Remove the planned entries of one kind for `targets` (null: all of the document). */
async function unplan(cms, entity, req, id, action, targets) {
  const locales = cms.config.localization ? (targets ?? undefined) : undefined;
  await cms.adapter.schedules?.remove({ kind: entity.kind, slug: entity.slug, documentId: id, action, locales, tx: req.transaction });
}

// --- versions --------------------------------------------------------------------------------

/**
 * Store the document's current state (draft tables, all locales) as a version. An autosave
 * replaces the latest version when that one is an autosave too, so typing does not pile up rows.
 * @param {{ status: 'draft' | 'published', publishedLocale?: string | null, autosave?: boolean }} info
 */
export async function saveVersion(cms, entity, req, id, info) {
  if (!entity.versions) return;
  const codes = cms.config.localization?.localeCodes ?? [];
  const [snapshot] = await cms.adapter.findByIDs({ entity, ids: [id], locales: codes, tx: req.transaction });
  if (!snapshot) return;
  const now = new Date().toISOString();
  const author = req.user ? { authorCollection: req.user.collection ?? null, authorId: req.user.id ?? null } : { authorCollection: null, authorId: null };
  if (info.autosave) {
    const { versions } = await cms.adapter.findVersions({ entity, parentId: id, limit: 1, tx: req.transaction });
    const latest = versions[0];
    if (latest?.autosave) {
      await cms.adapter.updateVersion({ entity, id: latest.id, values: { snapshot, updatedAt: now, ...author }, tx: req.transaction });
      return;
    }
  }
  await cms.adapter.insertVersion({
    entity,
    version: {
      id: uuidv7(),
      parentId: id,
      createdAt: now,
      updatedAt: now,
      status: info.status,
      publishedLocale: info.publishedLocale ?? null,
      autosave: Boolean(info.autosave),
      ...author,
      snapshot
    },
    tx: req.transaction
  });
  await pruneVersions(cms, entity, req, id);
}

/**
 * Keep at most `maxPerDoc` versions. The newest publish of each locale is always kept, so the
 * history can show what is live.
 */
async function pruneVersions(cms, entity, req, id) {
  const max = entity.config.versions.maxPerDoc;
  const { versions, totalDocs } = await cms.adapter.findVersions({ entity, parentId: id, tx: req.transaction });
  if (totalDocs <= max) return;
  const keep = new Set(versions.slice(0, max).map((v) => v.id));
  const seen = new Set();
  for (const v of versions) {
    if (!v.publishedLocale) continue;
    const locales = v.publishedLocale === '*' ? (cms.config.localization?.localeCodes ?? ['*']) : [v.publishedLocale];
    for (const l of locales) {
      if (seen.has(l)) continue;
      seen.add(l);
      keep.add(v.id);
    }
  }
  await cms.adapter.deleteVersions({ entity, ids: versions.filter((v) => !keep.has(v.id)).map((v) => v.id), tx: req.transaction });
}

/**
 * References in a restored version to documents that no longer exist are removed, so the old
 * version can be saved again.
 * @param {(entity: any, doc: any, path: string, locale: string | null, id: string, slug: string) => void} removeAt
 */
export async function dropMissingReferences(cms, entity, doc, req, removeAt) {
  /** @type {Array<{ path: string, locale: string | null, slug: string, id: string }>} */
  const refs = entity.extractRels(doc).map((r) => ({ path: r.path, locale: r.locale, slug: r.relationTo, id: r.value }));
  for (const loc of entity.locations.values()) {
    if (loc.kind !== 'column' || !isRelationshipField(loc.field)) continue;
    const value = getPath(doc, loc.path);
    const items = loc.localized ? Object.entries(value ?? {}) : [[null, value]];
    for (const [locale, item] of items) {
      const ref = item ? normalizeRef(loc.field, item) : null;
      if (ref) refs.push({ path: loc.path, locale, slug: ref.relationTo, id: ref.value });
    }
  }
  /** @type {Map<string, Set<string>>} */
  const bySlug = new Map();
  for (const r of refs) {
    if (!bySlug.has(r.slug)) bySlug.set(r.slug, new Set());
    bySlug.get(r.slug).add(r.id);
  }
  for (const [slug, ids] of bySlug) {
    const target = cms.model.collections.get(slug);
    const have = target ? new Set((await cms.adapter.findByIDs({ entity: target, ids: [...ids], locales: [], tx: req.transaction })).map((d) => d.id)) : new Set();
    for (const r of refs) {
      if (r.slug !== slug || have.has(r.id)) continue;
      if (entity.locations.get(r.path)?.kind === 'column') {
        const value = getPath(doc, r.path);
        if (r.locale) value[r.locale] = null;
        else setPath(doc, r.path, null);
      } else removeAt(entity, doc, r.path, r.locale, r.id, slug);
    }
  }
}

// --- small helpers ---------------------------------------------------------------------------

/** @param {any} obj @param {string} path */
export function getPath(obj, path) {
  let cur = obj;
  for (const key of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[key];
  }
  return cur;
}

/** @param {any} obj @param {string} path @param {any} value */
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (const key of keys.slice(0, -1)) {
    if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
    cur = cur[key];
  }
  cur[keys[keys.length - 1]] = value;
}
