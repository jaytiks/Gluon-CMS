import { fail, isRedirect, redirect } from '@sveltejs/kit';
import { Conflict, Forbidden, GluonError, NotFound, ValidationError } from '../errors.js';
import { isPlainObject } from '../utils/index.js';
import {
  adminUser,
  checkOrigin,
  clearSessionCookie,
  clientAddress,
  contentLocale,
  gluonFrom,
  setSessionCookie,
  toFailure
} from './context.js';
import { canUseAdmin, entityPermissions } from './permissions.js';
import { canRebuild } from '../rebuild/index.js';
import { fieldAt, findLatest, loadRelated, siblingAt, summarize } from './related.js';
import { authorNames, readAccountDocument, readEditDocument } from './load.js';
import { publicationInfo } from './publication.js';
import { hasSchedule, scheduleInfo } from './schedule.js';
import { mfaCookieName, mfaCookieOptions, previewCookieName, previewCookieOptions, readCookie } from '../http/cookies.js';
import { PREVIEW_MAX_AGE, previewToken } from '../http/preview.js';
import { ADMIN_LANG_COOKIE } from '../http/language.js';
import { getClientConfig } from './client-config.js';
import { folderActions, inFolder } from './folders.js';
import { searchConditions } from './list-query.js';
import { resolveFilterOptions } from '../validation/validate.js';
import { createReq } from '../operations/context.js';
import { accessWhere, idCond } from '../operations/collections.js';
import { andNodes } from '../query/where.js';
import { adminHref, parseAdminPath, safeRedirect } from './shared/paths.js';

/**
 * Form actions for the admin panel (`?/login`, `?/save`, …). Every action checks the request's
 * origin, and every action that changes content runs through the Local API as the signed-in
 * user, so access control, validation and hooks apply exactly as everywhere else.
 */

/** @param {FormData} form @param {string} name */
const text = (form, name) => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};

const TRASHED_MESSAGE =
  'This is in the trash: someone deleted it while you were editing. Nothing was saved, but your changes are still on this page. When it has been restored, save again.';

/**
 * Whether a document that could not be saved is in the trash. Only says so to people who may edit
 * it, as for anybody else it is simply not found.
 */
async function isTrashed(cms, user, entity, id) {
  if (!entity?.config.trash) return false;
  try {
    const constraint = await accessWhere(cms, entity, createReq(cms, { user }), 'update', false, { id }, true, 'only');
    return (await cms.adapter.count({ entity, where: andNodes(idCond('equals', id), constraint), trash: 'only' })) > 0;
  } catch (err) {
    if (err instanceof Forbidden || err instanceof NotFound) return false;
    throw err;
  }
}

/**
 * The schedule intent's arguments to `cms.schedule`. A date field that is empty cancels that
 * date; one that is missing leaves it.
 * @param {FormData} form @param {string | undefined} locale  the language being edited
 */
function readSchedule(form, locale) {
  const date = (/** @type {string} */ name) => (form.has(name) ? text(form, name) || null : undefined);
  return { locale: text(form, '_scope') === 'all' ? 'all' : locale, publishAt: date('_publishAt'), unpublishAt: date('_unpublishAt') };
}

/** Parse the `_data` field (the document as JSON). */
function readDocument(/** @type {FormData} */ form) {
  const raw = text(form, '_data');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new GluonError('The form data could not be read. Reload the page and try again.', 400);
  }
  if (!isPlainObject(data)) throw new GluonError('The form data could not be read. Reload the page and try again.', 400);
  return data;
}

/**
 * What the panel needs after a save was refused because the document changed: the latest
 * document as its view would load it now, and who saved it. Every read is the signed-in user's
 * own, so this shows nothing they could not open themselves.
 * @param {any} cms
 * @param {any} auth
 * @param {any} route  an 'edit' (with an id), 'global' or 'account' admin route
 * @param {string | undefined} locale  the language being edited
 * @param {Conflict} err
 */
async function conflictState(cms, auth, route, locale, err) {
  const as = { user: auth.user, session: auth.session };
  const slug = route.view === 'global' ? route.global : route.view === 'account' ? cms.config.admin.user : route.collection;
  const global = route.view === 'global';
  const entity = global ? cms.model.globals.get(slug) : cms.model.collections.get(slug);
  const id = global ? null : route.view === 'account' ? auth.user.id : route.id;
  let doc;
  let publication = null;
  let schedule = null;
  if (route.view === 'account') {
    doc = await readAccountDocument(cms, as);
  } else {
    const permissions = await entityPermissions(cms, auth.user);
    const perms = global ? permissions.globals[slug] : permissions.collections[slug];
    const read = await readEditDocument(cms, entity, id, { perms, locale, as });
    doc = read.doc;
    if (read.drafts) {
      publication = await publicationInfo(cms, entity, doc.id ?? null);
      schedule = await scheduleInfo(cms, entity, doc.id ?? null, as);
    }
  }
  return {
    // Not `doc.updatedAt`: without draft access `doc` is the published copy, which has its own.
    updatedAt: err.updatedAt,
    by: await lastAuthor(cms, entity, global ? { global: slug } : { collection: slug, id }, as),
    doc,
    publication,
    ...(hasSchedule(entity) ? { schedule } : {}),
    related: await loadRelated(cms, entity.config.fields, doc, { ...as, locale })
  };
}

/**
 * The name of whoever saved the latest version, or null when there is no version history, the
 * user may not read it, or they may not read that person's name.
 */
async function lastAuthor(cms, entity, target, as) {
  if (!entity.versions) return null;
  let versions;
  try {
    ({ docs: versions } = await cms.findVersions({ ...target, limit: 1, ...as }));
  } catch (err) {
    if (!(err instanceof Forbidden || err instanceof NotFound)) throw err;
    return null;
  }
  const id = versions[0]?.author?.id;
  const name = id ? (await authorNames(cms, versions, as))[id] : null;
  // A title that is only the id means the name itself could not be read.
  return name && name !== id ? name : null;
}

/**
 * Wrap an action: origin check, the CMS and sign-in, the parsed form, and error mapping.
 * @param {(ctx: { event: any, cms: any, auth: any, form: FormData, base: string }) => Promise<any>} fn
 * @param {{ signedIn?: boolean, name: string }} options
 */
function action(fn, { signedIn = true, name }) {
  return async (/** @type {any} */ event) => {
    const { cms, auth } = gluonFrom(event);
    const base = cms.config.routes.admin;
    try {
      checkOrigin(event);
    } catch (err) {
      return toFailure(err, { action: name });
    }
    if (signedIn) {
      const user = adminUser(cms, auth);
      if (!user) return fail(401, { action: name, message: 'Your session has ended. Sign in again.', signedOut: true });
      if (!(await canUseAdmin(cms, user))) return toFailure(new Forbidden(), { action: name });
      // The two-factor policy covers this user and it is not set up yet: only setting it up works.
      if (auth.via === 'cookie' && !MFA_SETUP_ACTIONS.has(name) && (await cms.mfaSetupRequired(user))) {
        return fail(403, { action: name, message: 'Set up two-factor authentication before continuing.', mfaSetupRequired: true });
      }
    }
    const form = await event.request.formData();
    try {
      return await fn({ event, cms, auth, form, base });
    } catch (err) {
      if (isRedirect(err)) throw err;
      return toFailure(err, { action: name });
    }
  };
}

/**
 * The document a trash view action is about: its collection from the URL, its id from the form.
 * Null when the URL is not the trash of a collection that has one.
 * @param {any} cms @param {any} event @param {FormData} form
 */
function trashTarget(cms, event, form) {
  const route = parseAdminPath(event.params.path ?? '');
  if (route.view !== 'trash' || !cms.model.collections.get(route.collection)?.config.trash) return null;
  const id = text(form, 'id');
  if (!id) throw new GluonError('Choose a document.', 400);
  return { collection: route.collection, id };
}

/** Actions allowed before a user the two-factor policy covers has set it up. */
const MFA_SETUP_ACTIONS = new Set(['mfaSetup', 'mfaEnable']);

/** Two-factor authentication is managed only from a browser session, never with an API key. */
function requireCookie(auth) {
  if (auth.via !== 'cookie') throw new Forbidden('Two-factor authentication can only be managed from a signed-in session.');
}

/**
 * After a correct password for an account with two-factor authentication: keep the pending
 * sign-in in a short-lived cookie and ask for the code.
 * @param {any} event @param {{ mfaToken: string, expiresAt: string }} challenge @param {string} base @param {string} [back]
 */
function askForCode(event, challenge, base, back) {
  event.cookies.set(mfaCookieName(event.url), challenge.mfaToken, mfaCookieOptions(event.url, challenge.expiresAt));
  const target = safeRedirect(back, base);
  const root = base.replace(/\/$/, '') || '/';
  redirect(303, adminHref(base, 'login', 'verify') + (target !== root ? `?redirect=${encodeURIComponent(target)}` : ''));
}

/** @param {any} event */
function clearMfaCookie(event) {
  event.cookies.set(mfaCookieName(event.url), '', mfaCookieOptions(event.url, null));
}

/**
 * @param {any} cms @param {any} event @param {'login' | 'forgotPassword' | 'resetPassword'} kind @param {string} name
 * @param {string} [account]  the email address being tried, also limited across addresses
 */
async function rateLimited(cms, event, kind, name, account) {
  const r = await cms.rateLimiter.check(kind, clientAddress(event, cms), { account });
  if (r.ok) return null;
  const minutes = Math.max(1, Math.ceil(r.retryAfter / 60));
  return fail(429, { action: name, message: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
}

export const actions = {
  login: action(
    async ({ event, cms, form, base }) => {
      const email = text(form, 'email');
      const limited = await rateLimited(cms, event, 'login', 'login', email);
      if (limited) return limited;
      const back = text(form, 'redirect') || event.url.searchParams.get('redirect') || '';
      let result;
      try {
        result = await cms.login({
          collection: cms.config.admin.user,
          email,
          password: text(form, 'password'),
          userAgent: event.request.headers.get('user-agent') ?? undefined
        });
      } catch (err) {
        return toFailure(err, { action: 'login', email });
      }
      if (result.mfaRequired) askForCode(event, result, base, back);
      setSessionCookie(event, result.token, result.expiresAt);
      redirect(303, safeRedirect(back, base));
    },
    { signedIn: false, name: 'login' }
  ),

  /** The second sign-in step: a code from the authenticator app, or a recovery code. */
  mfa: action(
    async ({ event, cms, form, base }) => {
      const token = readCookie(event.request.headers.get('cookie'), mfaCookieName(event.url));
      if (!token) return fail(401, { action: 'mfa', message: 'This sign-in has expired. Sign in again.', expired: true });
      const limited = await rateLimited(cms, event, 'login', 'mfa');
      if (limited) return limited;
      let result;
      try {
        result = await cms.verifyMfaLogin({
          collection: cms.config.admin.user,
          token,
          code: text(form, 'code'),
          userAgent: event.request.headers.get('user-agent') ?? undefined
        });
      } catch (err) {
        if (/** @type {any} */ (err)?.code === 'mfa_expired') {
          clearMfaCookie(event);
          return fail(401, { action: 'mfa', message: /** @type {any} */ (err).message, expired: true });
        }
        return toFailure(err, { action: 'mfa' });
      }
      clearMfaCookie(event);
      setSessionCookie(event, result.token, result.expiresAt);
      redirect(303, safeRedirect(text(form, 'redirect') || event.url.searchParams.get('redirect'), base));
    },
    { signedIn: false, name: 'mfa' }
  ),

  logout: action(
    async ({ event, cms, auth, base }) => {
      if (auth.via === 'cookie' && auth.token) await cms.logout({ token: auth.token });
      clearSessionCookie(event);
      event.cookies.delete(previewCookieName(event.url), previewCookieOptions(event.url, 0));
      redirect(303, adminHref(base, 'login'));
    },
    { signedIn: false, name: 'logout' }
  ),

  /** Choose the interface language (English or Arabic) for this browser, then go back. */
  language: action(
    async ({ event, form, base }) => {
      const lang = text(form, 'lang');
      if (lang !== 'en' && lang !== 'ar') return fail(400, { action: 'language', message: 'Unknown language.' });
      event.cookies.set(ADMIN_LANG_COOKIE, lang, {
        path: base.replace(/\/$/, '') || '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: event.url.protocol === 'https:',
        maxAge: 60 * 60 * 24 * 365
      });
      redirect(303, safeRedirect(text(form, 'redirect'), base, { allowPublic: true }));
    },
    { signedIn: false, name: 'language' }
  ),

  forgot: action(
    async ({ event, cms, form }) => {
      const email = text(form, 'email');
      const limited = await rateLimited(cms, event, 'forgotPassword', 'forgot', email);
      if (limited) return limited;
      await cms.forgotPassword({ collection: cms.config.admin.user, email, origin: event.url.origin });
      return { action: 'forgot', sent: true };
    },
    { signedIn: false, name: 'forgot' }
  ),

  reset: action(
    async ({ event, cms, form, base }) => {
      const route = parseAdminPath(event.params.path ?? '');
      if (route.view !== 'reset') return fail(404, { action: 'reset', message: 'Not found.' });
      const password = text(form, 'password');
      if (password !== text(form, 'confirm')) {
        return fail(400, { action: 'reset', errors: [{ path: 'confirm', message: 'The passwords do not match.' }] });
      }
      const limited = await rateLimited(cms, event, 'resetPassword', 'reset');
      if (limited) return limited;
      const result = await cms.resetPassword({
        collection: cms.config.admin.user,
        token: route.token,
        password,
        userAgent: event.request.headers.get('user-agent') ?? undefined
      });
      // The reset link does not replace the second factor.
      if (result.mfaRequired) askForCode(event, result, base);
      setSessionCookie(event, result.token, result.expiresAt);
      redirect(303, base);
    },
    { signedIn: false, name: 'reset' }
  ),

  firstUser: action(
    async ({ event, cms, form, base }) => {
      const data = readDocument(form);
      if (data.password !== text(form, 'confirm')) {
        return fail(400, { action: 'firstUser', errors: [{ path: 'confirm', message: 'The passwords do not match.' }] });
      }
      const limited = await rateLimited(cms, event, 'login', 'firstUser');
      if (limited) return limited;
      delete data.setupToken;
      const result = await cms.registerFirstUser({
        data,
        setupToken: text(form, 'setupToken'),
        userAgent: event.request.headers.get('user-agent') ?? undefined
      });
      setSessionCookie(event, result.token, result.expiresAt);
      redirect(303, base);
    },
    { signedIn: false, name: 'firstUser' }
  ),

  /**
   * Save the form. On a collection or global with drafts, `_intent` says what to do:
   * 'draft' (save without publishing), 'autosave' (the same, replacing the last autosave),
   * 'publish' (save and publish the language being edited), 'publishAll' (save, then publish
   * every language) or 'schedule' (save a draft, then plan publishing and unpublishing from
   * `_publishAt`, `_unpublishAt` and `_scope`).
   *
   * `_updatedAt` is the `updatedAt` the form started from ('' for a global never saved). If the
   * document has changed since, nothing is written and the failure carries the latest state.
   */
  save: action(
    async ({ event, cms, auth, form }) => {
      const route = parseAdminPath(event.params.path ?? '');
      const data = readDocument(form);
      const locale = contentLocale(cms, text(form, '_locale'));
      const as = { user: auth.user, session: auth.session, locale, depth: 0, fallbackLocale: 'none' };
      const upload = form.get('file');
      const file = upload && typeof upload === 'object' && upload.size > 0 ? upload : undefined;
      if (file && !(route.view === 'edit' && cms.model.collections.get(route.collection)?.config.upload)) {
        return fail(400, { action: 'save', message: 'Files can only be uploaded to upload collections.' });
      }
      const entity =
        route.view === 'edit' ? cms.model.collections.get(route.collection) : route.view === 'global' ? cms.model.globals.get(route.global) : null;
      const intent = text(form, '_intent') || 'publish';
      const drafts = Boolean(entity?.published);
      const mode = drafts
        ? { draft: intent !== 'publish', autosave: intent === 'autosave' }
        : {};
      const target = route.view === 'global' ? { global: route.global } : { collection: /** @type {any} */ (route).collection };
      // Refused before anything is written: there would be nothing to do after the save.
      if (intent === 'schedule' && !hasSchedule(entity)) {
        return fail(400, { action: 'save', intent, message: 'Scheduled publishing is not turned on here.' });
      }
      const planned = async (/** @type {any} */ id) => (drafts ? scheduleInfo(cms, entity, id, { user: auth.user, session: auth.session }) : null);
      const finish = async (/** @type {any} */ doc, /** @type {Record<string, any>} */ extra = {}) => {
        if (drafts && intent === 'publishAll') {
          try {
            await cms.publish({ ...target, ...(route.view === 'edit' ? { id: doc.id } : {}), ...as, locale: 'all' });
          } catch (err) {
            if (!(err instanceof ValidationError)) throw err;
            // The draft is saved; publishing found problems (possibly in another language).
            const publication = await publicationInfo(cms, entity, doc.id ?? null);
            const schedule = await planned(doc.id ?? null);
            return fail(400, { action: 'save', saved: true, intent, doc, publication, schedule, ...extra, message: 'Saved as a draft, but not published.', errors: err.errors });
          }
          doc = route.view === 'global'
            ? await cms.findGlobal({ slug: route.global, ...as, draft: true })
            : await cms.findByID({ collection: /** @type {any} */ (route).collection, id: doc.id, ...as, draft: true });
        }
        let problems;
        if (intent === 'schedule') {
          try {
            ({ problems } = await cms.schedule({
              ...target,
              ...(route.view === 'edit' ? { id: doc.id } : {}),
              ...readSchedule(form, locale),
              user: auth.user,
              session: auth.session
            }));
          } catch (err) {
            // The draft is saved, so whatever refused the dates says so with the new document.
            const publication = await publicationInfo(cms, entity, doc.id ?? null);
            const schedule = await planned(doc.id ?? null);
            const state = { action: 'save', saved: true, intent, doc, publication, schedule, ...extra };
            if (!(err instanceof ValidationError)) return toFailure(err, state);
            return fail(400, { ...state, message: 'Saved as a draft, but not scheduled.', errors: err.errors });
          }
        }
        const publication = drafts ? await publicationInfo(cms, entity, doc.id ?? null) : null;
        const schedule = await planned(doc.id ?? null);
        return { action: 'save', saved: true, intent, doc, publication, schedule, ...(problems ? { problems } : {}), ...extra };
      };
      const expectedUpdatedAt = form.has('_updatedAt') ? text(form, '_updatedAt') || null : undefined;
      // Needed to change your own password or email address.
      const currentPassword = text(form, '_currentPassword') || undefined;
      // Only the save itself is checked: what runs after it (publishing) is not a lost edit.
      const update = async (/** @type {() => Promise<any>} */ write) => {
        try {
          return { doc: await write() };
        } catch (err) {
          if (err instanceof NotFound && route.view === 'edit' && route.id && (await isTrashed(cms, auth.user, entity, route.id))) {
            return { failure: fail(404, { action: 'save', intent, message: TRASHED_MESSAGE }) };
          }
          if (!(err instanceof Conflict)) throw err;
          const conflict = await conflictState(cms, auth, route, locale, err);
          return { failure: fail(409, { action: 'save', intent, message: err.message, conflict }) };
        }
      };
      if (route.view === 'edit' && route.id === null) {
        const doc = await cms.create({ collection: route.collection, data, file, ...as, ...mode });
        return finish(doc, { created: true, id: doc.id });
      }
      if (route.view === 'edit') {
        const { doc, failure } = await update(() =>
          cms.update({ collection: route.collection, id: route.id, data, file, expectedUpdatedAt, currentPassword, ...as, ...mode })
        );
        return failure ?? finish(doc);
      }
      if (route.view === 'global') {
        const { doc, failure } = await update(() => cms.updateGlobal({ slug: route.global, data, expectedUpdatedAt, ...as, ...mode }));
        return failure ?? finish(doc);
      }
      if (route.view === 'account') {
        const { doc, failure } = await update(() =>
          cms.update({ collection: cms.config.admin.user, id: auth.user.id, data, expectedUpdatedAt, currentPassword, ...as })
        );
        return failure ?? { action: 'save', saved: true, doc };
      }
      return fail(404, { action: 'save', message: 'Not found.' });
    },
    { name: 'save' }
  ),

  /** Take the language being edited (or every language, `_scope=all`) off the site. */
  unpublish: action(
    async ({ event, cms, auth, form }) => {
      const route = parseAdminPath(event.params.path ?? '');
      const locale = text(form, '_scope') === 'all' ? 'all' : contentLocale(cms, text(form, '_locale'));
      const as = { user: auth.user, session: auth.session, depth: 0, fallbackLocale: 'none' };
      if (route.view === 'edit' && route.id) {
        const entity = cms.model.collections.get(route.collection);
        await cms.unpublish({ collection: route.collection, id: route.id, locale, ...as });
        const schedule = await scheduleInfo(cms, entity, route.id, as);
        return { action: 'unpublish', publication: await publicationInfo(cms, entity, route.id), schedule };
      }
      if (route.view === 'global') {
        const entity = cms.model.globals.get(route.global);
        const doc = await cms.unpublish({ global: route.global, locale, ...as });
        const schedule = await scheduleInfo(cms, entity, doc.id, as);
        return { action: 'unpublish', publication: await publicationInfo(cms, entity, doc.id), schedule };
      }
      return fail(404, { action: 'unpublish', message: 'Not found.' });
    },
    { name: 'unpublish' }
  ),

  /**
   * Cancel what is planned (`_kind`: 'publish', 'unpublish' or 'both') for the language being
   * edited, or for every language (`_scope=all`).
   */
  unschedule: action(
    async ({ event, cms, auth, form }) => {
      const route = parseAdminPath(event.params.path ?? '');
      const entity =
        route.view === 'edit' && route.id ? cms.model.collections.get(route.collection) : route.view === 'global' ? cms.model.globals.get(route.global) : null;
      if (!entity) return fail(404, { action: 'unschedule', message: 'Not found.' });
      const kind = text(form, '_kind');
      if (!['publish', 'unpublish', 'both'].includes(kind)) return fail(400, { action: 'unschedule', message: 'Choose what to cancel.' });
      const target = route.view === 'global' ? { global: route.global } : { collection: /** @type {any} */ (route).collection, id: /** @type {any} */ (route).id };
      const as = { user: auth.user, session: auth.session };
      await cms.schedule({
        ...target,
        locale: text(form, '_scope') === 'all' ? 'all' : contentLocale(cms, text(form, '_locale')),
        ...(kind !== 'unpublish' ? { publishAt: null } : {}),
        ...(kind !== 'publish' ? { unpublishAt: null } : {}),
        ...as
      });
      return { action: 'unschedule', schedule: await scheduleInfo(cms, entity, /** @type {any} */ (route).id ?? null, as) };
    },
    { name: 'unschedule' }
  ),

  /**
   * Start (or renew) live preview for this browser: pages then show the drafts this user may
   * read. Tied to the session: it ends when the session ends.
   */
  preview: action(
    async ({ event, cms, auth }) => {
      if (!auth.session) return fail(400, { action: 'preview', message: 'Live preview needs a signed-in session.' });
      event.cookies.set(previewCookieName(event.url), previewToken(cms, auth.session.id), previewCookieOptions(event.url, PREVIEW_MAX_AGE));
      return { action: 'preview', on: true };
    },
    { name: 'preview' }
  ),

  /** End live preview for this browser. */
  endPreview: action(
    async ({ event }) => {
      event.cookies.delete(previewCookieName(event.url), previewCookieOptions(event.url, 0));
      return { action: 'endPreview', on: false };
    },
    { name: 'endPreview' }
  ),

  /** Make an old version the current draft (or, without drafts, the live content). */
  restore: action(
    async ({ event, cms, auth, base }) => {
      const route = parseAdminPath(event.params.path ?? '');
      if (route.view !== 'version') return fail(404, { action: 'restore', message: 'Not found.' });
      const target = route.global ? { global: route.global } : { collection: route.collection };
      const as = { user: auth.user, session: auth.session, depth: 0 };
      const version = await cms.findVersionByID({ ...target, id: route.versionId, ...as });
      if (!route.global && String(version.parent) !== String(route.id)) return fail(404, { action: 'restore', message: 'Not found.' });
      await cms.restoreVersion({ ...target, id: route.versionId, ...as });
      const href = route.global ? adminHref(base, 'globals', route.global) : adminHref(base, 'collections', route.collection, route.id);
      return { action: 'restore', restored: true, href };
    },
    { name: 'restore' }
  ),

  /**
   * Search documents a relationship, upload or rich text field may point to, for the pickers.
   * Applies the field's filterOptions and the user's read access.
   */
  search: action(
    async ({ event, cms, auth, form }) => {
      const route = parseAdminPath(event.params.path ?? '');
      const owner =
        route.view === 'edit'
          ? cms.model.collections.get(route.collection)
          : route.view === 'global'
            ? cms.model.globals.get(route.global)
            : route.view === 'account'
              ? cms.model.collections.get(cms.config.admin.user)
              : null;
      if (!owner) return fail(404, { action: 'search', message: 'Not found.' });
      const field = fieldAt(owner.config.fields, text(form, 'field'));
      const relationTo = text(form, 'relationTo');
      const allowed = !field
        ? []
        : field.type === 'richText'
          ? text(form, 'kind') === 'upload'
            ? field.features.uploads
            : field.features.internalLinks
          : field.type === 'relationship' || field.type === 'upload'
            ? [field.relationTo].flat()
            : [];
      if (!allowed.includes(relationTo)) return fail(400, { action: 'search', message: 'This field cannot link to that collection.' });
      const target = cms.model.collections.get(relationTo);

      /** @type {any[]} */
      const and = [];
      const q = text(form, 'q').trim().slice(0, 200);
      const client = getClientConfig(cms.config).collections.find((/** @type {any} */ c) => c.slug === relationTo);
      const matches = q ? searchConditions(client, q) : [];
      if (q) and.push(matches.length ? { or: matches } : { id: { equals: q } });
      const folder = text(form, 'folder');
      if (folder && target.config.upload?.folders) and.push(inFolder(folder));
      if (field.filterOptions !== undefined) {
        let data = {};
        try {
          data = readDocument(form);
        } catch {
          data = {};
        }
        const req = createReq(cms, { user: auth.user });
        const where = await resolveFilterOptions(field, { data, siblingData: siblingAt(data, text(form, 'path')), req, relationTo });
        if (where === false) return { action: 'search', docs: [], hasNextPage: false, page: 1 };
        if (where !== true) and.push(where);
      }
      const page = Math.max(1, Math.min(1000, Number.parseInt(text(form, 'page'), 10) || 1));
      const result = await findLatest(cms, {
        collection: relationTo,
        where: and.length ? { and } : undefined,
        page,
        limit: 12,
        depth: 0,
        locale: contentLocale(cms, text(form, '_locale')),
        user: auth.user,
        session: auth.session
      });
      return {
        action: 'search',
        docs: result.docs.map((/** @type {any} */ d) => summarize(target, d)),
        hasNextPage: result.hasNextPage,
        page: result.page,
        totalDocs: result.totalDocs
      };
    },
    { name: 'search' }
  ),

  delete: action(
    async ({ event, cms, auth, base }) => {
      const route = parseAdminPath(event.params.path ?? '');
      if (route.view !== 'edit' || route.id === null) return fail(404, { action: 'delete', message: 'Not found.' });
      await cms.delete({ collection: route.collection, id: route.id, user: auth.user, session: auth.session, depth: 0 });
      // In a collection with trash that was a move there, not a permanent delete.
      const trashed = Boolean(cms.model.collections.get(route.collection)?.config.trash);
      if (auth.user.collection === route.collection && auth.user.id === route.id) {
        clearSessionCookie(event);
        redirect(303, adminHref(base, 'login'));
      }
      return { action: 'delete', deleted: true, trashed, list: adminHref(base, 'collections', route.collection) };
    },
    { name: 'delete' }
  ),

  /** Take a document out of the trash, exactly as it was (from the trash view, field `id`). */
  untrash: action(
    async ({ event, cms, auth, form }) => {
      const target = trashTarget(cms, event, form);
      if (!target) return fail(404, { action: 'untrash', message: 'Not found.' });
      await cms.restore({ ...target, user: auth.user, session: auth.session, depth: 0 });
      return { action: 'untrash', id: target.id, restored: true };
    },
    { name: 'untrash' }
  ),

  /** Permanently delete a document that is in the trash (from the trash view, field `id`). */
  deleteForever: action(
    async ({ event, cms, auth, form }) => {
      const target = trashTarget(cms, event, form);
      if (!target) return fail(404, { action: 'deleteForever', message: 'Not found.' });
      await cms.delete({ ...target, trash: true, user: auth.user, session: auth.session, depth: 0 });
      return { action: 'deleteForever', id: target.id, deleted: true };
    },
    { name: 'deleteForever' }
  ),

  // Folders of upload collections, all posted from the list view.
  saveFolder: action(folderActions.saveFolder, { name: 'saveFolder' }),
  folderContents: action(folderActions.folderContents, { name: 'folderContents' }),
  deleteFolder: action(folderActions.deleteFolder, { name: 'deleteFolder' }),
  moveFiles: action(folderActions.moveFiles, { name: 'moveFiles' }),

  unlock: action(
    async ({ event, cms, auth }) => {
      const route = parseAdminPath(event.params.path ?? '');
      if (route.view !== 'edit' || !route.id) return fail(404, { action: 'unlock', message: 'Not found.' });
      await cms.unlock({ collection: route.collection, id: route.id, user: auth.user });
      return { action: 'unlock', unlocked: true };
    },
    { name: 'unlock' }
  ),

  rebuild: action(
    async ({ cms, auth }) => {
      if (!cms.rebuild.enabled) return fail(404, { action: 'rebuild', message: 'Not found.' });
      if (!(await canRebuild(cms, auth.user))) throw new Forbidden();
      const { inApp } = cms.rebuild;
      if (!cms.rebuild.connected) {
        return fail(409, { action: 'rebuild', message: 'This server cannot update the site\'s pages. Start the site with "gluon start" and check the server log.' });
      }
      const ok = await cms.rebuild.now({ user: auth.user });
      if (!ok) {
        const message = inApp
          ? 'The site could not be updated. Visitors still see the previous version, and it will be tried again automatically.'
          : 'The site rebuild could not be started. Try again later.';
        return fail(502, { action: 'rebuild', message });
      }
      return { action: 'rebuild', requested: true };
    },
    { name: 'rebuild' }
  ),

  revokeSessions: action(
    async ({ event, cms, auth }) => {
      const route = parseAdminPath(event.params.path ?? '');
      const target =
        route.view === 'account'
          ? { collection: auth.user.collection, id: auth.user.id }
          : route.view === 'edit' && route.id
            ? { collection: route.collection, id: route.id }
            : null;
      if (!target) return fail(404, { action: 'revokeSessions', message: 'Not found.' });
      const self = target.collection === auth.user.collection && target.id === auth.user.id;
      const ended = await cms.revokeSessions({ ...target, user: auth.user, keepSessionId: self ? auth.session?.id : null });
      return { action: 'revokeSessions', ended };
    },
    { name: 'revokeSessions' }
  ),

  createApiKey: action(
    async ({ cms, auth, form }) => {
      if (auth.via !== 'cookie') throw new Forbidden('API keys can only be managed from a signed-in session.');
      const created = await cms.createApiKey({ user: auth.user, name: text(form, 'name').trim() });
      return { action: 'createApiKey', apiKey: created };
    },
    { name: 'createApiKey' }
  ),

  /** Start setting up two-factor authentication (a new secret, shown by the page). */
  mfaSetup: action(
    async ({ cms, auth }) => {
      requireCookie(auth);
      await cms.beginMfaSetup({ user: auth.user });
      return { action: 'mfaSetup', started: true };
    },
    { name: 'mfaSetup' }
  ),

  /** Confirm the setup with a code; the recovery codes are returned once. */
  mfaEnable: action(
    async ({ cms, auth, form }) => {
      requireCookie(auth);
      const { recoveryCodes } = await cms.enableMfa({ user: auth.user, code: text(form, 'code'), keepSessionId: auth.session?.id ?? null });
      return { action: 'mfaEnable', recoveryCodes };
    },
    { name: 'mfaEnable' }
  ),

  mfaDisable: action(
    async ({ cms, auth, form }) => {
      requireCookie(auth);
      await cms.disableMfa({ user: auth.user, password: text(form, 'password'), code: text(form, 'code') });
      return { action: 'mfaDisable', disabled: true };
    },
    { name: 'mfaDisable' }
  ),

  mfaRecoveryCodes: action(
    async ({ cms, auth, form }) => {
      requireCookie(auth);
      const { recoveryCodes } = await cms.regenerateRecoveryCodes({ user: auth.user, code: text(form, 'code') });
      return { action: 'mfaRecoveryCodes', recoveryCodes };
    },
    { name: 'mfaRecoveryCodes' }
  ),

  /** An admin turns off another user's two-factor authentication. */
  mfaReset: action(
    async ({ event, cms, auth }) => {
      const route = parseAdminPath(event.params.path ?? '');
      if (route.view !== 'edit' || !route.id) return fail(404, { action: 'mfaReset', message: 'Not found.' });
      await cms.resetMfa({ collection: route.collection, id: route.id, user: auth.user });
      return { action: 'mfaReset', reset: true };
    },
    { name: 'mfaReset' }
  ),

  revokeApiKey: action(
    async ({ cms, auth, form }) => {
      if (auth.via !== 'cookie') throw new Forbidden('API keys can only be managed from a signed-in session.');
      await cms.revokeApiKey({ user: auth.user, id: text(form, 'id') });
      return { action: 'revokeApiKey', revoked: true };
    },
    { name: 'revokeApiKey' }
  )
};
