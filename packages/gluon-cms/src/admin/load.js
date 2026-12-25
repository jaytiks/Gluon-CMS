import { redirect } from '@sveltejs/kit';
import { Forbidden, NotFound, QueryError } from '../errors.js';
import { createReq } from '../operations/context.js';
import { applyDefaults } from '../operations/write.js';
import { getClientConfig } from './client-config.js';
import { folderSlug } from '../config/folders.js';
import { inFolder, loadFolders, openFolder } from './folders.js';
import { readListQuery } from './list-query.js';
import { canSeeTrash, canUseAdmin, entityPermissions, fieldPermissions, searchableCollections } from './permissions.js';
import { adminUser, contentLocale, gluonFrom } from './context.js';
import { PUBLIC_VIEWS, adminHref, parseAdminPath } from './shared/paths.js';
import { loadRelated, summarize } from './related.js';
import { ADMIN_LANG_COOKIE, adminLanguage } from '../http/language.js';
import { publicationInfo, versionDiff } from './publication.js';
import { listSchedules, scheduleInfo } from './schedule.js';
import { firstUserMode } from '../auth/setup.js';
import { logger } from '../logging/logger.js';
import { mfaCookieName, readCookie } from '../http/cookies.js';
import { mfaAccountInfo } from '../auth/mfa.js';
import { canRebuild } from '../rebuild/index.js';

/**
 * `load` for `src/routes/(cms)/admin/[...path]/+page.server.js`. Works out the view from the
 * URL, checks the session and access, and loads that view's data with the Local API acting as
 * the signed-in user.
 * @param {any} event
 */
export async function load(event) {
  const { cms, auth } = gluonFrom(event);
  const config = cms.config;
  const base = config.routes.admin;
  const route = parseAdminPath(event.params.path ?? '');
  const user = adminUser(cms, auth);
  const common = {
    gluon: {
      config: getClientConfig(config),
      base,
      route,
      user: user ? publicUser(cms, user) : null,
      permissions: null,
      /** Folders by upload collection, in the views that show them. @type {Record<string, import('../uploads/folders.js').Folder[]>} */
      folders: {},
      lang: adminLanguage(cms, event.cookies?.get?.(ADMIN_LANG_COOKIE))
    }
  };

  if (!config.admin.user) return { ...common, view: 'noAuthCollection' };

  if (!user) {
    const needsFirst = await cms.needsFirstUser();
    if (needsFirst && route.view !== 'firstUser') redirect(303, adminHref(base, 'create-first-user'));
    if (!needsFirst && route.view === 'firstUser') redirect(303, adminHref(base, 'login'));
    if (!PUBLIC_VIEWS.has(route.view)) {
      const back = event.url.pathname + event.url.search;
      redirect(303, `${adminHref(base, 'login')}?redirect=${encodeURIComponent(back)}`);
    }
    if (route.view === 'firstUser') {
      const entity = cms.model.collections.get(config.admin.user);
      const req = createReq(cms, {});
      const doc = {};
      await applyDefaults(entity.config.fields, doc, { req, create: true });
      // 'open', 'token' (ask for GLUON_SETUP_TOKEN) or 'locked' (explain how to create it).
      return { ...common, view: 'firstUser', collection: config.admin.user, doc, setup: firstUserMode(cms) };
    }
    // The code step needs the pending sign-in from the password step.
    if (route.view === 'mfa' && !readCookie(event.request.headers.get('cookie'), mfaCookieName(event.url))) {
      redirect(303, adminHref(base, 'login'));
    }
    return { ...common, view: route.view };
  }

  if (PUBLIC_VIEWS.has(route.view)) redirect(303, base);
  if (!(await canUseAdmin(cms, user))) return { ...common, view: 'noAccess' };
  // The two-factor policy covers this user and it is not set up yet: set it up first.
  const mfaSetupRequired = auth.via === 'cookie' && (await cms.mfaSetupRequired(user));
  if (mfaSetupRequired && route.view !== 'mfaSetup') redirect(303, adminHref(base, 'account', 'two-factor'));

  const permissions = await entityPermissions(cms, user);
  common.gluon.permissions = /** @type {any} */ (permissions);
  const locale = contentLocale(cms, event.url.searchParams.get('locale'));
  const as = { user, session: auth.session };

  if (FOLDER_VIEWS.has(route.view)) common.gluon.folders = await loadFolders(cms, as);
  // Folders are managed in the list of their files, not as documents.
  if ('collection' in route && cms.model.collections.get(route.collection ?? '')?.config.folderOf) return { ...common, view: 'notFound' };

  switch (route.view) {
    case 'dashboard':
      return { ...common, view: 'dashboard', rebuild: await rebuildStatus(cms, user) };

    case 'account': {
      const slug = config.admin.user;
      const doc = await readAccountDocument(cms, as);
      const apiKeysOn = Boolean(cms.model.collections.get(slug).config.auth.apiKeys);
      return {
        ...common,
        view: 'account',
        collection: slug,
        doc,
        apiKeys: apiKeysOn ? await cms.listApiKeys({ user }) : null,
        sessions: await cms.countSessions({ collection: slug, id: user.id, user }).catch(() => null),
        mfa: await cms.mfaStatus({ user }),
        // Two-factor settings change only from a browser session (not with an API key).
        canManageMfa: auth.via === 'cookie'
      };
    }

    case 'mfaSetup': {
      const mfa = await cms.mfaStatus({ user });
      if (!mfa.available) return { ...common, view: 'notFound' };
      return {
        ...common,
        view: 'mfaSetup',
        mfa,
        mfaSetupRequired,
        setup: mfa.enabled ? null : await cms.getMfaSetup({ user })
      };
    }

    case 'search': {
      const collections = searchableCollections(cms, permissions.collections);
      if (!collections.length) return { ...common, view: 'notFound' };
      const params = event.url.searchParams;
      const q = (params.get('q') ?? '').trim().slice(0, 200);
      const pageNum = Number(params.get('page') ?? '1');
      const page = Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= 1_000_000 ? pageNum : 1;
      // An unknown, hidden or unreadable collection in the URL searches all of them.
      const collection = collections.find((slug) => slug === params.get('collection')) ?? null;
      const found = await cms.search({
        query: q,
        collections: collection ? [collection] : collections,
        locale,
        // Editors find every document's latest state, drafts included where they may see them.
        draft: true,
        limit: SEARCH_PAGE_SIZE,
        page,
        depth: 0,
        ...as
      });
      /** Publication state per result, as lists show it, keyed `collection:id`. @type {Record<string, 'published' | 'changed' | 'draft'>} */
      const statuses = {};
      for (const { collection: slug, id, doc } of found.docs) {
        if (!cms.model.collections.get(slug).published) continue;
        statuses[`${slug}:${id}`] = doc._status === 'published' ? (doc._changed ? 'changed' : 'published') : 'draft';
      }
      return {
        ...common,
        view: 'search',
        locale,
        query: { q, collection, page },
        collections,
        // The documents themselves stay on the server: the view shows only title and excerpt.
        result: { ...found, docs: found.docs.map((/** @type {any} */ { doc, ...hit }) => hit) },
        statuses
      };
    }

    case 'list': {
      const entity = cms.model.collections.get(route.collection);
      if (!entity) return { ...common, view: 'notFound' };
      if (!permissions.collections[route.collection].read) return { ...common, view: 'noAccess' };
      const client = getClientConfig(config).collections.find((/** @type {any} */ c) => c.slug === route.collection);
      const query = readListQuery(event.url, entity.config, client);
      const folder = openFolder(event.url, common.gluon.folders[route.collection], query, permissions.collections[folderSlug(route.collection)]?.update);
      let result = null;
      let error = query.error;
      if (!error && !folder?.missing) {
        const find = (/** @type {number} */ page) =>
          cms.find({
            collection: route.collection,
            // Without a search or filters there is no other condition.
            where: folder && !folder.searching ? inFolder(folder.id) : query.where,
            sort: query.sort,
            page,
            limit: query.limit,
            depth: 0,
            locale,
            // Editors see every document's latest state, drafts included.
            draft: Boolean(entity.published && permissions.collections[route.collection].readVersions),
            ...as
          });
        try {
          result = await find(query.page);
          // The last entries of the last page were moved or deleted: show the page before.
          if (!result.docs.length && result.totalDocs) result = await find((query.page = result.totalPages));
        } catch (err) {
          if (!(err instanceof QueryError)) throw err;
          error = err.message;
        }
      }
      return {
        ...common,
        view: 'list',
        collection: route.collection,
        locale,
        query: { q: query.q, page: query.page, limit: query.limit, sort: query.sort, filters: query.filters },
        result,
        error,
        folder,
        schedules: await listSchedules(cms, entity, result?.docs ?? [], { user, locale, perms: permissions.collections[route.collection] }),
        trash: canSeeTrash(entity, permissions.collections[route.collection]) ? await trashCount(cms, entity, { ...as, locale }) : null
      };
    }

    case 'trash': {
      const entity = cms.model.collections.get(route.collection);
      if (!entity?.config.trash) return { ...common, view: 'notFound' };
      if (!canSeeTrash(entity, permissions.collections[route.collection])) return { ...common, view: 'noAccess' };
      const client = getClientConfig(config).collections.find((/** @type {any} */ c) => c.slug === route.collection);
      // Only search and paging: the trash has no filters, and is always newest first.
      const url = new URL(event.url);
      for (const key of [...url.searchParams.keys()]) if (!TRASH_PARAMS.has(key)) url.searchParams.delete(key);
      const query = readListQuery(url, entity.config, client);
      let result = null;
      let error = query.error;
      if (!error) {
        try {
          result = await cms.find({
            collection: route.collection,
            trash: true,
            where: query.where,
            sort: '-deletedAt',
            page: query.page,
            limit: query.limit,
            depth: 0,
            locale,
            draft: Boolean(entity.published),
            ...as
          });
        } catch (err) {
          if (err instanceof Forbidden) return { ...common, view: 'noAccess' };
          if (!(err instanceof QueryError)) throw err;
          error = err.message;
        }
      }
      return {
        ...common,
        view: 'trash',
        collection: route.collection,
        locale,
        query: { q: query.q, page: query.page, limit: query.limit },
        result,
        error
      };
    }

    case 'edit': {
      const entity = cms.model.collections.get(route.collection);
      if (!entity) return { ...common, view: 'notFound' };
      const perms = permissions.collections[route.collection];
      if (route.id === null) {
        if (!perms.create) return { ...common, view: 'noAccess' };
        const req = createReq(cms, { user, locale });
        const doc = {};
        await applyDefaults(entity.config.fields, doc, { req, create: true });
        const folder = event.url.searchParams.get('folder');
        if (common.gluon.folders[route.collection]?.some((f) => f.id === folder)) Object.assign(doc, { folder });
        return {
          ...common,
          view: 'edit',
          collection: route.collection,
          id: null,
          locale,
          doc,
          docPermissions: { update: true, delete: false },
          fieldPermissions: await fieldPermissions(entity.config.fields, { cms, user, doc: null, operation: 'create' }),
          related: await loadRelated(cms, entity.config.fields, doc, { ...as, locale })
        };
      }
      let drafts;
      let doc;
      try {
        ({ drafts, doc } = await readEditDocument(cms, entity, route.id, { perms, locale, as }));
      } catch (err) {
        if (err instanceof NotFound) return { ...common, view: 'notFound' };
        throw err;
      }
      const update = perms.update && (await cms.hasDocAccess({ collection: route.collection, id: route.id, operation: 'update', user }));
      const del = perms.delete && (await cms.hasDocAccess({ collection: route.collection, id: route.id, operation: 'delete', user }));
      const isAuth = Boolean(entity.config.auth);
      return {
        ...common,
        view: 'edit',
        collection: route.collection,
        id: route.id,
        locale,
        doc,
        docPermissions: { update, delete: del },
        fieldPermissions: await fieldPermissions(entity.config.fields, { cms, user, doc, operation: 'update', id: route.id }),
        account: isAuth && update ? await accountInfo(cms, route.collection, route.id, user) : null,
        related: await loadRelated(cms, entity.config.fields, doc, { ...as, locale }),
        publication: drafts ? await publicationInfo(cms, entity, route.id) : null,
        schedule: drafts ? await scheduleInfo(cms, entity, route.id, as) : null,
        canReadVersions: perms.readVersions,
        preview: drafts ? previewInfo(cms, entity, doc, locale) : null
      };
    }

    case 'global': {
      const entity = cms.model.globals.get(route.global);
      if (!entity) return { ...common, view: 'notFound' };
      const perms = permissions.globals[route.global];
      if (!perms.read) return { ...common, view: 'noAccess' };
      const { drafts, doc } = await readEditDocument(cms, entity, null, { perms, locale, as });
      return {
        ...common,
        view: 'global',
        global: route.global,
        locale,
        doc,
        docPermissions: { update: perms.update, delete: false },
        fieldPermissions: await fieldPermissions(entity.config.fields, { cms, user, doc, operation: 'update' }),
        related: await loadRelated(cms, entity.config.fields, doc, { ...as, locale }),
        publication: drafts ? await publicationInfo(cms, entity, doc.id ?? null) : null,
        schedule: drafts ? await scheduleInfo(cms, entity, doc.id ?? null, as) : null,
        canReadVersions: perms.readVersions,
        preview: drafts ? previewInfo(cms, entity, doc, locale) : null
      };
    }

    case 'versions':
    case 'version': {
      const entity = route.global ? cms.model.globals.get(route.global) : cms.model.collections.get(route.collection ?? '');
      if (!entity || !entity.versions) return { ...common, view: 'notFound' };
      const perms = route.global ? permissions.globals[route.global] : permissions.collections[route.collection ?? ''];
      if (!perms.readVersions) return { ...common, view: 'noAccess' };
      const target = route.global ? { global: route.global } : { collection: route.collection, id: route.id };
      try {
        const current = route.global
          ? await cms.findGlobal({ slug: route.global, depth: 0, locale, fallbackLocale: 'none', draft: Boolean(entity.published), ...as })
          : await cms.findByID({ collection: route.collection, id: route.id, depth: 0, locale, fallbackLocale: 'none', draft: Boolean(entity.published), ...as });
        if (route.view === 'versions') {
          const page = Math.max(1, Number.parseInt(event.url.searchParams.get('page') ?? '1', 10) || 1);
          const list = await cms.findVersions({ ...target, page, limit: 20, ...as });
          return { ...common, view: 'versions', target, locale, doc: current, result: list, authors: await authorNames(cms, list.docs, as) };
        }
        const version = await cms.findVersionByID({ ...target, id: route.versionId, locale, fallbackLocale: 'none', ...as });
        // The version must belong to the document in the URL.
        if (!route.global && String(version.parent) !== String(route.id)) return { ...common, view: 'notFound' };
        const titles = {
          ...(await loadRelated(cms, entity.config.fields, version.version, { ...as, locale })),
          ...(await loadRelated(cms, entity.config.fields, current, { ...as, locale }))
        };
        return {
          ...common,
          view: 'version',
          target,
          locale,
          doc: current,
          version,
          diff: versionDiff(entity.config.fields, version.version, current, (slug, id) => titles[`${slug}:${id}`]?.title || null),
          canRestore: Boolean(perms.update),
          authors: await authorNames(cms, [version], as)
        };
      } catch (err) {
        if (err instanceof NotFound) return { ...common, view: 'notFound' };
        throw err;
      }
    }

    default:
      return { ...common, view: 'notFound' };
  }
}

/** Views that show folders, or a form or picker in which one is chosen. */
const FOLDER_VIEWS = new Set(['list', 'edit', 'global', 'account']);

/** Results on one page of the search view. */
const SEARCH_PAGE_SIZE = 20;

/** The query parameters the trash view reads. */
const TRASH_PARAMS = new Set(['q', 'page', 'limit']);

/**
 * How many documents are in the trash, for the list view's link; null when this user may not
 * read them after all.
 * @param {any} cms
 * @param {any} entity
 * @param {{ user: any, session?: any, locale?: string }} as
 * @returns {Promise<{ total: number } | null>}
 */
async function trashCount(cms, entity, as) {
  try {
    const { totalDocs } = await cms.count({ collection: entity.slug, trash: true, draft: Boolean(entity.published), ...as });
    return { total: totalDocs };
  } catch (err) {
    if (!(err instanceof Forbidden)) throw err;
    return null;
  }
}

/**
 * A document as the edit and global views read it: one language without fallbacks, and the
 * latest draft when the user may see drafts. A save refused as out of date reads it the same way.
 * @param {any} cms
 * @param {any} entity
 * @param {string | null} id  null for a global
 * @param {{ perms: { readVersions?: boolean }, locale?: string, as: { user: any, session?: any } }} options
 */
export async function readEditDocument(cms, entity, id, { perms, locale, as }) {
  const drafts = Boolean(entity.published && perms.readVersions);
  const args = { depth: 0, locale, fallbackLocale: 'none', draft: drafts, ...as };
  const doc =
    entity.kind === 'global'
      ? await cms.findGlobal({ slug: entity.slug, ...args })
      : await cms.findByID({ collection: entity.slug, id, ...args });
  return { drafts, doc };
}

/**
 * The signed-in user's own account, as the account view reads it.
 * @param {any} cms
 * @param {{ user: any, session?: any }} as
 */
export function readAccountDocument(cms, as) {
  return cms.findByID({ collection: cms.config.admin.user, id: as.user.id, depth: 0, ...as });
}

/**
 * The live preview URL for the document being edited, when the collection or global sets
 * `admin.livePreview`. Computed on the server: the url function is part of the config.
 */
function previewInfo(cms, entity, doc, locale) {
  const lp = entity.config.admin?.livePreview;
  if (!lp) return null;
  let url = null;
  try {
    url = lp.url({ data: doc, locale, collection: entity.kind === 'collection' ? entity.slug : undefined, global: entity.kind === 'global' ? entity.slug : undefined });
  } catch (err) {
    logger.error('Gluon: admin.livePreview.url failed:', err);
  }
  return {
    url: typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : null,
    breakpoints: lp.breakpoints ?? null,
    interval: entity.config.versions.drafts.autosave ? entity.config.versions.drafts.autosave.interval : 800
  };
}

/** Names of the people who saved these versions (titles from the admin user collection). */
export async function authorNames(cms, versions, as) {
  /** @type {Record<string, string>} */
  const out = {};
  const ids = [...new Set(versions.map((v) => v.author?.id).filter(Boolean))];
  const slug = cms.config.admin.user;
  if (!ids.length || !slug) return out;
  try {
    const { docs } = await cms.find({ collection: slug, where: { id: { in: ids } }, limit: 0, pagination: false, depth: 0, ...as });
    const entity = cms.model.collections.get(slug);
    for (const d of docs) out[d.id] = summarize(entity, d).title;
  } catch {
    // The user may not be allowed to read accounts: show no names.
  }
  return out;
}

/** Only what the panel shows about the signed-in user. */
function publicUser(cms, user) {
  const entity = cms.model.collections.get(user.collection);
  const titleField = entity?.config.admin.useAsTitle;
  const title = titleField && titleField !== 'id' ? user[titleField] : null;
  return { id: user.id, collection: user.collection, email: user.email ?? null, title: typeof title === 'string' ? title : null };
}

/** Lock state and session count of an account, for editors allowed to change it. */
async function accountInfo(cms, collection, id, user) {
  const lock = await cms.lockStatus({ collection, id, user });
  const sessions = await cms.countSessions({ collection, id, user });
  const mfa = await mfaAccountInfo(cms, { collection, id, user });
  return { ...lock, sessions, mfa, self: user.id === id && user.collection === collection };
}

/**
 * The dashboard's "Rebuild site" panel: null unless rebuilds are on and this user may request one.
 * `last` is this server process's last request, so it resets on restart. With `rebuild.inApp` the
 * panel updates the static pages instead, and also needs to know whether this server can.
 */
async function rebuildStatus(cms, user) {
  if (!cms.rebuild.enabled || !(await canRebuild(cms, user))) return null;
  const { pending, busy, last, inApp, connected } = cms.rebuild;
  return { pending, busy, last, ...(inApp ? { inApp, connected } : {}) };
}
