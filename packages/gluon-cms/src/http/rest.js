import { Conflict, FolderNotEmpty, Forbidden, GluonError, NotFound, QueryError, Unauthorized, ValidationError } from '../errors.js';
import { isPlainObject } from '../utils/index.js';
import {
  authEntity,
  createApiKey,
  forgotPassword,
  listApiKeys,
  login,
  logout,
  needsFirstUser,
  registerFirstUser,
  resetPassword,
  revokeApiKey
} from '../auth/operations.js';
import { firstUserMode } from '../auth/setup.js';
import { beginMfaSetup, disableMfa, enableMfa, mfaSetupRequired, mfaStatus, regenerateRecoveryCodes, verifyMfaLogin } from '../auth/mfa.js';
import { authenticate } from './authenticate.js';
import { readCookie, sessionCookieName, sessionSetCookie } from './cookies.js';
import { parseJsonParam, parseQuery } from './query-string.js';
import { serveFile } from '../uploads/serve.js';
import { currentRequestContext, runWithRequestContext } from '../audit/context.js';
import { AUDIT_EVENTS, auditAuth } from '../audit/index.js';
import { logger } from '../logging/logger.js';
import { memoryRateLimitStore } from '../auth/rate-limit.js';
import { evaluateAccess, createReq } from '../operations/context.js';

const MAX_LIMIT = 100;
const MAX_BODY_BYTES = 1024 * 1024;
/** The largest `where` a client may send: more is a mistake, or meant to keep the database busy. */
const MAX_WHERE = { depth: 10, conditions: 200, values: 1000 };
const MAX_SORTS = 10;
/** Refused API keys written to the audit log, per address and minute. */
const MAX_INVALID_KEYS = 10;
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const AUTH_ROUTES = new Set(['login', 'logout', 'me', 'forgot-password', 'reset-password', 'first-register', 'api-keys', 'mfa']);

/**
 * The REST API: a function from a web `Request` to a `Response`, so it runs in any framework.
 * SvelteKit wiring lives in `gluon-cms/sveltekit/rest`.
 *
 * @param {any} cms
 */
export function createRestHandler(cms) {
  const invalidKeys = memoryRateLimitStore();
  /**
   * @param {Request} request
   * @param {{ auth?: import('./authenticate.js').RequestAuth, clientAddress?: string | null }} [ctx]
   * @returns {Promise<Response>}
   */
  return function handleRest(request, ctx = {}) {
    // Requests through the REST API are recorded in the audit log with origin "rest".
    const requestContext = { origin: /** @type {'rest'} */ ('rest'), ip: ctx.clientAddress ?? null, userAgent: request.headers.get('user-agent') };
    return runWithRequestContext(requestContext, () => handle(request, ctx));
  };

  /**
   * @param {Request} request
   * @param {{ auth?: import('./authenticate.js').RequestAuth, clientAddress?: string | null }} ctx
   * @returns {Promise<Response>}
   */
  async function handle(request, ctx) {
    const url = new URL(request.url);
    const cors = corsHeaders(cms, request);
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, ...preflightHeaders(cors) } });

      const base = cms.config.routes.api.replace(/\/$/, '');
      if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) throw new NotFound('Not found.');
      const segments = url.pathname.slice(base.length).split('/').filter(Boolean).map(decodeSegment);

      const auth = ctx.auth ?? (await authenticate(cms, request));
      const requestContext = currentRequestContext();
      if (requestContext) requestContext.auth = auth;
      if (auth.invalidApiKey) {
        if ((await invalidKeys.hit(ctx.clientAddress ?? 'unknown', 60)) <= MAX_INVALID_KEYS) {
          auditAuth(cms, AUDIT_EVENTS.APIKEY_INVALID, { outcome: 'failure', details: { path: url.pathname.slice(0, 300) } });
        }
        throw new Unauthorized('The API key is not valid.');
      }
      if (WRITE_METHODS.has(request.method) && auth.via !== 'apiKey') checkOrigin(request, url);

      const call = { cms, request, url, segments, auth, clientAddress: ctx.clientAddress ?? null };
      const response = await route(cms, call);
      for (const [k, v] of Object.entries(cors)) response.headers.set(k, v);
      return withSecurityHeaders(response, auth);
    } catch (err) {
      return withSecurityHeaders(errorResponse(cms, err, cors), null);
    }
  }
}

function decodeSegment(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new NotFound('Not found.');
  }
}

/**
 * Cookie-authenticated writes must come from this site. Browsers always send `Origin` on
 * cross-site requests; clients without it (curl, servers) cannot carry a visitor's cookie.
 */
function checkOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) throw new Forbidden('Cross-site request refused.');
  if (request.headers.get('sec-fetch-site') === 'cross-site') throw new Forbidden('Cross-site request refused.');
}

async function route(cms, call) {
  const { request, segments } = call;
  const method = request.method;
  const [first, second, third, fourth, fifth] = segments;
  if (!first) throw new NotFound('Not found.');

  if (first === 'globals') {
    if (!second || fifth) throw new NotFound('Not found.');
    await requireMfaSetupDone(cms, call);
    if (third) return versionRoute(cms, call, { global: second }, third, fourth);
    return allow(method, ['GET', 'POST'], async () => {
      const q = readQuery(call);
      if (method === 'GET') return json(await cms.findGlobal({ slug: second, ...readOptions(q), ...as(call) }));
      const data = await readBody(request);
      const doc = await cms.updateGlobal({ slug: second, data, ...readOptions(q), ...readExpected(q), ...as(call) });
      return json({ result: doc, message: 'Saved.' });
    });
  }

  // Only when something can be searched: otherwise a collection may have this slug.
  if (first === 'search' && !second && [...cms.model.collections.values()].some((c) => c.config.search)) {
    return searchRoute(cms, call);
  }

  const entity = cms.model.collections.get(first);
  if (!entity) throw new NotFound(`Unknown collection "${first}".`);
  if (entity.config.auth && second && AUTH_ROUTES.has(second)) return authRoute(cms, call, entity, second, third, fourth);
  await requireMfaSetupDone(cms, call);

  if (!second) {
    return allow(method, ['GET', 'POST'], async () => {
      const q = readQuery(call);
      if (method === 'GET') {
        const asked = toInt(q.limit, 'limit');
        // REST always paginates: no limit, or limit=0, means the maximum page size.
        const limit = asked === undefined ? 10 : asked === 0 ? MAX_LIMIT : Math.min(MAX_LIMIT, asked);
        return json(
          await cms.find({
            collection: first,
            where: readWhere(q),
            sort: readSort(q),
            limit,
            page: toInt(q.page, 'page') || 1,
            ...readOptions(q),
            ...readTrash(q),
            ...as(call)
          })
        );
      }
      const doc = await cms.create({ collection: first, ...(await readWrite(call, entity, null)), ...readOptions(q), ...as(call) });
      return json({ doc, message: 'Created.' }, 201);
    });
  }
  if (second === 'file' && third && !fourth && entity.config.upload) {
    return allow(method, ['GET', 'HEAD'], () => serveFile(cms, entity, third, request, call.auth.user));
  }
  if (second === 'versions' && third) {
    if (fifth) throw new NotFound('Not found.');
    return versionRoute(cms, call, { collection: first }, 'versions', third, fourth);
  }
  if (third === 'restore' && !fourth) {
    return allow(method, ['POST'], async () => {
      const doc = await cms.restore({ collection: first, id: second, ...readOptions(readQuery(call)), ...as(call) });
      return json({ doc, message: 'Restored.' });
    });
  }
  if (third) {
    if (fifth || (fourth && third !== 'versions')) throw new NotFound('Not found.');
    return versionRoute(cms, call, { collection: first, id: second }, third, fourth);
  }
  if (second === 'count') {
    return allow(method, ['GET'], async () => {
      const q = readQuery(call);
      return json(await cms.count({ collection: first, where: readWhere(q), ...(q.locale !== undefined ? { locale: String(q.locale) } : {}), ...(q.draft !== undefined ? { draft: toBool(q.draft, 'draft') } : {}), ...readTrash(q), ...as(call) }));
    });
  }
  const id = second;
  return allow(method, ['GET', 'PATCH', 'DELETE'], async () => {
    const q = readQuery(call);
    if (method === 'GET') return json(await cms.findByID({ collection: first, id, ...readOptions(q), ...readTrash(q), ...as(call) }));
    if (method === 'PATCH') {
      const write = await readWrite(call, entity, id);
      protectOwnSignIn(call, entity, id, write.data);
      // Sent next to the fields, but not one of them.
      const { currentPassword, ...data } = write.data;
      if (entity.config.auth) Object.assign(write, { data, currentPassword });
      const doc = await cms.update({ collection: first, id, ...write, ...readOptions(q), ...readExpected(q), ...as(call) });
      return json({ doc, message: 'Saved.' });
    }
    const { trash } = readTrash(q);
    const doc = await cms.delete({ collection: first, id, ...(trash === undefined ? {} : { trash }), ...(entity.config.folderOf ? readContents(q) : {}), ...as(call) });
    return json({ doc, message: entity.config.trash && !trash ? 'Moved to trash.' : 'Deleted.' });
  });
}

/** GET /search?q=&collections=pages,posts&locale=&fallback-locale=&limit=&page=&depth=&draft= */
async function searchRoute(cms, call) {
  await requireMfaSetupDone(cms, call);
  return allow(call.request.method, ['GET'], async () => {
    const q = readQuery(call);
    const { locale, fallbackLocale, depth, draft } = readOptions(q);
    const collections = [q.collections ?? []].flat().flatMap((c) => String(c).split(',')).filter(Boolean);
    return json(
      await cms.search({
        query: q.q ?? '',
        ...(collections.length ? { collections } : {}),
        limit: toInt(q.limit, 'limit'),
        page: toInt(q.page, 'page'),
        ...(locale === undefined ? {} : { locale }),
        ...(fallbackLocale === undefined ? {} : { fallbackLocale }),
        ...(depth === undefined ? {} : { depth }),
        ...(draft === undefined ? {} : { draft }),
        ...as(call)
      })
    );
  });
}

/**
 * Drafts and versions:
 *   POST /:collection/:id/publish | unpublish        (?locale=ar, or locale=all)
 *   GET  /:collection/:id/versions                   (?page, limit)
 *   GET  /:collection/versions/:versionId            (?locale, depth)
 *   POST /:collection/versions/:versionId/restore
 *   GET  /:collection/:id/schedule
 *   POST /:collection/:id/schedule                   (?locale=ar, or locale=all) { publishAt?, unpublishAt? }
 * and the same under /globals/:slug/… without the document id.
 */
async function versionRoute(cms, call, target, action, sub, subAction) {
  const method = call.request.method;
  const q = readQuery(call);
  const opts = { ...target, ...readOptions(q), ...as(call) };
  if ((action === 'publish' || action === 'unpublish') && !sub) {
    return allow(method, ['POST'], async () => {
      const doc = await (action === 'publish' ? cms.publish(opts) : cms.unpublish(opts));
      return json({ doc, message: action === 'publish' ? 'Published.' : 'Unpublished.' });
    });
  }
  if (action === 'schedule' && !sub) {
    return allow(method, ['GET', 'POST'], async () => {
      if (method === 'GET') return json({ docs: await cms.findSchedule({ ...target, ...as(call) }) });
      // Only the two dates come from the body; everything else is from the address and the session.
      const { publishAt, unpublishAt } = await readBody(call.request);
      const result = await cms.schedule({ ...opts, publishAt, unpublishAt });
      return json({ ...result, message: 'Scheduled.' });
    });
  }
  if (action !== 'versions') throw new NotFound('Not found.');
  if (!sub) {
    if (!('id' in target) && !target.global) throw new NotFound('Not found.');
    return allow(method, ['GET'], async () =>
      json(await cms.findVersions({ ...opts, limit: toInt(q.limit, 'limit') ?? 20, page: toInt(q.page, 'page') || 1 }))
    );
  }
  if ('id' in target) throw new NotFound('Not found.');
  const versionId = sub;
  if (subAction === 'restore') {
    return allow(method, ['POST'], async () => {
      const doc = await cms.restoreVersion({ ...opts, id: versionId });
      return json({ doc, message: 'Restored.' });
    });
  }
  if (subAction) throw new NotFound('Not found.');
  return allow(method, ['GET'], async () => json(await cms.findVersionByID({ ...opts, id: versionId })));
}

/**
 * A browser session of a user the two-factor policy covers, who has not set it up yet, may only
 * use the auth routes (to set it up). API keys are not affected.
 */
async function requireMfaSetupDone(cms, call) {
  if (call.auth.via !== 'cookie' || !call.auth.user) return;
  if (await mfaSetupRequired(cms, call.auth.user)) {
    throw new Forbidden('Set up two-factor authentication before continuing.');
  }
}

/** The caller's identity, passed to every operation. */
function as(call) {
  return { user: call.auth.user, session: call.auth.session };
}

async function authRoute(cms, call, entity, action, third, fourth) {
  const { request, url, auth } = call;
  const method = request.method;
  const slug = entity.slug;
  const userAgent = request.headers.get('user-agent');
  const limit = async (name, account) => {
    const r = await cms.rateLimiter.check(name, call.clientAddress, { account });
    if (!r.ok) throw Object.assign(new GluonError('Too many attempts. Wait a few minutes and try again.', 429), { retryAfter: r.retryAfter });
  };
  const signedIn = (result, status = 200) => {
    // Two-factor authentication: no cookie yet; the client sends the token and a code to /mfa/verify.
    if (result.mfaRequired) return json({ user: null, mfaRequired: true, mfaToken: result.mfaToken, expiresAt: result.expiresAt });
    const res = json({ user: result.user, expiresAt: result.expiresAt }, status);
    res.headers.append('set-cookie', sessionSetCookie(url, result.token, result.expiresAt));
    return res;
  };

  if (action !== 'api-keys' && action !== 'mfa' && third) throw new NotFound('Not found.');
  switch (action) {
    case 'login':
      return allow(method, ['POST'], async () => {
        const body = await readBody(request);
        await limit('login', body.email);
        return signedIn(await login(cms, { collection: slug, email: body.email, password: body.password, userAgent }));
      });
    case 'logout':
      return allow(method, ['POST'], async () => {
        await logout(cms, { token: readCookie(request.headers.get('cookie'), sessionCookieName(url)) });
        const res = json({ message: 'Signed out.' });
        res.headers.append('set-cookie', sessionSetCookie(url, '', null));
        return res;
      });
    case 'me':
      return allow(method, ['GET'], async () => {
        if (!auth.user || auth.user.collection !== slug) return json({ user: null });
        let user;
        try {
          user = await cms.findByID({ collection: slug, id: auth.user.id, depth: 0, user: auth.user });
        } catch (err) {
          if (!(err instanceof NotFound || err instanceof Forbidden)) throw err;
          user = { id: auth.user.id, email: auth.user.email };
        }
        return json({ user: { ...user, collection: slug }, expiresAt: auth.session?.expiresAt ?? null });
      });
    case 'forgot-password':
      return allow(method, ['POST'], async () => {
        const body = await readBody(request);
        await limit('forgotPassword', body.email);
        await forgotPassword(cms, { collection: slug, email: body.email, origin: url.origin, locale: url.searchParams.get('locale') ?? undefined });
        return json({ message: 'If an account exists for that email, we sent a link to reset the password.' });
      });
    case 'reset-password':
      return allow(method, ['POST'], async () => {
        await limit('resetPassword');
        const body = await readBody(request);
        return signedIn(await resetPassword(cms, { collection: slug, token: body.token, password: body.password, userAgent }));
      });
    case 'first-register':
      if (slug !== cms.config.admin.user) throw new NotFound('Not found.');
      return allow(method, ['GET', 'POST'], async () => {
        if (method === 'GET') return json({ needed: await needsFirstUser(cms), mode: firstUserMode(cms) });
        await limit('login');
        // The setup token (when GLUON_SETUP_TOKEN is set) comes in a header or as `setupToken`.
        const { setupToken, ...data } = await readBody(request);
        const token = request.headers.get('x-gluon-setup-token') ?? setupToken;
        return signedIn(await registerFirstUser(cms, { data, userAgent, setupToken: token }), 201);
      });
    case 'mfa': {
      if (fourth) throw new NotFound('Not found.');
      // Managed only from a signed-in browser session, like API keys.
      const owner = () => {
        if (auth.via !== 'cookie' || auth.user?.collection !== slug) throw new Unauthorized('Sign in to manage two-factor authentication.');
        return auth.user;
      };
      switch (third ?? '') {
        case '':
          return allow(method, ['GET'], async () => json(await mfaStatus(cms, { user: owner() })));
        case 'verify':
          return allow(method, ['POST'], async () => {
            await limit('login');
            const body = await readBody(request);
            return signedIn(await verifyMfaLogin(cms, { collection: slug, token: body.token, code: body.code, userAgent }));
          });
        case 'setup':
          return allow(method, ['POST'], async () => json(await beginMfaSetup(cms, { user: owner() })));
        case 'enable':
          return allow(method, ['POST'], async () => {
            const body = await readBody(request);
            return json(await enableMfa(cms, { user: owner(), code: body.code, keepSessionId: auth.session?.id ?? null }));
          });
        case 'disable':
          return allow(method, ['POST'], async () => {
            const body = await readBody(request);
            await disableMfa(cms, { user: owner(), password: body.password, code: body.code });
            return json({ message: 'Two-factor authentication is off.' });
          });
        case 'recovery-codes':
          return allow(method, ['POST'], async () => {
            const body = await readBody(request);
            return json(await regenerateRecoveryCodes(cms, { user: owner(), code: body.code }));
          });
      }
      throw new NotFound('Not found.');
    }
    case 'api-keys': {
      if (fourth) throw new NotFound('Not found.');
      // Keys are managed only from a signed-in browser session, never with another key.
      const owner = () => {
        if (auth.via !== 'cookie' || auth.user?.collection !== slug) throw new Unauthorized('Sign in to manage API keys.');
        return auth.user;
      };
      if (third) {
        return allow(method, ['DELETE'], async () => {
          await revokeApiKey(cms, { user: owner(), id: third });
          return json({ message: 'API key revoked.' });
        });
      }
      return allow(method, ['GET', 'POST'], async () => {
        if (method === 'GET') return json({ docs: await listApiKeys(cms, { user: owner() }) });
        const body = await readBody(request);
        return json(await createApiKey(cms, { user: owner(), name: body.name }), 201);
      });
    }
  }
  throw new NotFound('Not found.');
}

async function allow(method, methods, fn) {
  if (!methods.includes(method)) {
    throw Object.assign(new GluonError(`Method ${method} is not allowed here.`, 405), { allow: methods.join(', ') });
  }
  return fn();
}

function readQuery(call) {
  if (call.url.search.includes('%00')) throw new QueryError('The query string contains a NUL character.');
  return parseQuery(call.url.searchParams);
}

function readWhere(q) {
  if (q.where === undefined) return undefined;
  const where = typeof q.where === 'string' ? parseJsonParam(q.where, 'where') : q.where;
  checkSize(where, 0, { conditions: 0, values: 0 });
  return where;
}

/** Refuse a `where` that is too large. Its meaning is checked by the operation. */
function checkSize(where, depth, seen) {
  if (!isPlainObject(where)) return;
  if (depth > MAX_WHERE.depth) throw new QueryError('where is nested too deeply.');
  for (const [key, value] of Object.entries(where)) {
    if ((key === 'and' || key === 'or') && Array.isArray(value)) {
      for (const item of value) checkSize(item, depth + 1, seen);
      continue;
    }
    for (const operand of isPlainObject(value) ? Object.values(value) : []) {
      seen.conditions++;
      if (Array.isArray(operand)) seen.values += operand.length;
      else if (typeof operand === 'string') seen.values += operand.split(',').length;
    }
    if (seen.conditions > MAX_WHERE.conditions) throw new QueryError(`where can have at most ${MAX_WHERE.conditions} conditions.`);
    if (seen.values > MAX_WHERE.values) throw new QueryError(`where can have at most ${MAX_WHERE.values} values.`);
  }
}

function readSort(q) {
  const list = [q.sort ?? []].flat();
  if (list.flatMap((s) => String(s).split(',')).length > MAX_SORTS) throw new QueryError(`sort can have at most ${MAX_SORTS} fields.`);
  return q.sort;
}

/** Options shared by reads and writes: locale, fallback-locale, depth, select. */
function readOptions(q) {
  /** @type {Record<string, any>} */
  const out = {};
  if (q.locale !== undefined) out.locale = String(q.locale);
  if (q['fallback-locale'] !== undefined) out.fallbackLocale = String(q['fallback-locale']);
  if (q.depth !== undefined) out.depth = toInt(q.depth, 'depth');
  if (q.select !== undefined) out.select = toSelect(typeof q.select === 'string' ? parseJsonParam(q.select, 'select') : q.select);
  if (q.draft !== undefined) out.draft = toBool(q.draft, 'draft');
  if (q.autosave !== undefined) out.autosave = toBool(q.autosave, 'autosave');
  return out;
}

/** `?trash=true`: read the trash, or delete a document permanently from it. @returns {{ trash?: boolean }} */
function readTrash(q) {
  return q.trash === undefined ? {} : { trash: toBool(q.trash, 'trash') };
}

/**
 * The totals of a folder's contents, needed to delete one that is not empty. The operation
 * refuses one without the other.
 * @returns {{ contents?: any }}
 */
function readContents(q) {
  if (q.folders === undefined && q.files === undefined) return {};
  return { contents: { folders: toInt(q.folders, 'folders'), files: toInt(q.files, 'files') } };
}

/**
 * `expectedUpdatedAt` of an update; the text `null` is null. The operation validates it.
 * @returns {{ expectedUpdatedAt?: any }}
 */
function readExpected(q) {
  const value = q.expectedUpdatedAt;
  if (value === undefined) return {};
  return { expectedUpdatedAt: value === 'null' ? null : value };
}

/** `select[title]=true&select[seo][title]=true` arrives as strings; turn them into booleans. */
function toSelect(v) {
  if (!isPlainObject(v)) throw new QueryError('select must be an object, e.g. select[title]=true.');
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, isPlainObject(x) ? toSelect(x) : x === true || x === 'true' || x === '1'])
  );
}

function toBool(v, name) {
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  throw new QueryError(`${name} must be true or false.`);
}

function toInt(v, name) {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new QueryError(`${name} must be a whole number ≥ 0.`);
  if (n > 1e9) throw new QueryError(`${name} is too large.`);
  return n;
}

/**
 * The body of a create or update: JSON, or for upload collections `multipart/form-data` with a
 * `file` part and the other fields as JSON in a `_payload` part.
 * @returns {Promise<{ data: Record<string, any>, file?: File }>}
 */
async function readWrite(call, entity, id) {
  const { request } = call;
  const type = request.headers.get('content-type') ?? '';
  if (!/^multipart\/form-data\b/i.test(type)) return { data: await readBody(request) };
  if (!entity.config.upload) throw new GluonError('Send the body as JSON (Content-Type: application/json).', 415);
  await refuseEarly(call, entity, id);
  const limit = entity.config.upload.maxFileSize + MAX_BODY_BYTES;
  const bytes = await readLimited(request, limit);
  let form;
  try {
    form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
  } catch {
    throw new GluonError('The upload could not be read.', 400);
  }
  const payload = form.get('_payload');
  let data = {};
  if (typeof payload === 'string' && payload.trim()) {
    checkNesting(payload);
    try {
      data = JSON.parse(payload);
    } catch {
      throw new GluonError('_payload is not valid JSON.', 400);
    }
    if (!isPlainObject(data)) throw new GluonError('_payload must be a JSON object.', 400);
  }
  const file = form.get('file');
  return { data, file: file && typeof file === 'object' && file.size > 0 ? /** @type {File} */ (file) : undefined };
}

/**
 * Refuse an upload before reading it when the access rule already says no, so that visitors cannot
 * make the server hold large files in memory. A rule that looks at the data is left to the
 * operation, which checks access again in any case.
 */
async function refuseEarly(call, entity, id) {
  let looked = false;
  const req = createReq(call.cms, { user: call.auth.user });
  const args = {
    req,
    user: req.user,
    ...(id === null ? {} : { id }),
    get data() {
      looked = true;
      return {};
    }
  };
  let allowed;
  try {
    allowed = await evaluateAccess(entity.config.access[id === null ? 'create' : 'update'], args, false);
  } catch (err) {
    if (looked) return;
    throw err;
  }
  if (allowed === false && !looked) throw new Forbidden();
}

/**
 * An API key may not change how its own user signs in. Otherwise a leaked key, which can be
 * revoked, would become the whole account.
 */
function protectOwnSignIn(call, entity, id, data) {
  const { auth } = call;
  if (auth.via !== 'apiKey' || auth.user.collection !== entity.slug || auth.user.id !== id) return;
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : data.email;
  if (data.password || (email !== undefined && email !== auth.user.email)) {
    throw new Forbidden('An API key cannot change the email address or password of its own user. Sign in to do that.');
  }
}

/** Read the body, stopping as soon as it passes `limit` bytes. */
async function readLimited(request, limit, message = 'The file is too large.') {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > limit) throw new GluonError(message, 413);
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new GluonError(message, 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** `\u0000` in JSON: no text needs it, and Postgres cannot store it. */
const NUL_ESCAPE = /(?<!\\)(?:\\\\)*\\u0000/;

/** Documents are walked level by level: refuse JSON deep enough to exhaust the stack. */
const MAX_NESTING = 500;

function checkNesting(/** @type {string} */ text) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (quoted) {
      if (c === 92) i++; // a backslash: skip what it escapes
      else if (c === 34) quoted = false;
    } else if (c === 34) quoted = true;
    else if (c === 91 || c === 123) {
      if (++depth > MAX_NESTING) throw new GluonError('The JSON is nested too deeply.', 400);
    } else if (c === 93 || c === 125) depth--;
  }
}

async function readBody(request) {
  const type = request.headers.get('content-type') ?? '';
  const text = new TextDecoder().decode(await readLimited(request, MAX_BODY_BYTES, 'The request body is too large.'));
  if (NUL_ESCAPE.test(text)) throw new GluonError('The request body contains a NUL character.', 400);
  if (!text.trim()) return {};
  if (!/^application\/json\b/i.test(type)) throw new GluonError('Send the body as JSON (Content-Type: application/json).', 415);
  checkNesting(text);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new GluonError('The request body is not valid JSON.', 400);
  }
  if (!isPlainObject(body)) throw new GluonError('The request body must be a JSON object.', 400);
  return body;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

function errorResponse(cms, err, cors) {
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/json; charset=utf-8', ...cors };
  if (err instanceof ValidationError) {
    return new Response(JSON.stringify({ errors: err.errors.map((e) => ({ message: e.message, path: e.path })) }), { status: 400, headers });
  }
  if (err instanceof GluonError) {
    const e = /** @type {any} */ (err);
    if (e.allow) headers.allow = e.allow;
    if (e.retryAfter) headers['retry-after'] = String(e.retryAfter);
    const body = {
      message: err.message,
      ...(typeof e.code === 'string' ? { code: e.code } : {}),
      ...(err instanceof Conflict ? { updatedAt: err.updatedAt } : {}),
      ...(err instanceof FolderNotEmpty ? { contents: err.contents } : {})
    };
    return new Response(JSON.stringify({ errors: [body] }), { status: err.status ?? 400, headers });
  }
  logger.error('Gluon REST API error:', err);
  return new Response(JSON.stringify({ errors: [{ message: 'Something went wrong on the server.' }] }), { status: 500, headers });
}

function withSecurityHeaders(response, auth) {
  const h = response.headers;
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'same-origin');
  // Data, not a page: nothing in it may run or load, should a browser ever show it as one.
  if (!h.has('content-security-policy') && /^application\/json\b/.test(h.get('content-type') ?? '')) {
    h.set('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  }
  // Responses may depend on who is asking: never let a shared cache store them.
  if (!h.has('cache-control')) h.set('cache-control', auth?.user || h.has('set-cookie') ? 'private, no-store' : 'no-cache');
  h.append('vary', 'Cookie, Authorization');
  return response;
}

/** CORS for origins listed in `config.cors` (for API-key clients; cookies are never shared). */
function corsHeaders(cms, request) {
  const origin = request.headers.get('origin');
  if (!origin || !cms.config.cors.includes(origin)) return {};
  return { 'access-control-allow-origin': origin, vary: 'Origin' };
}

function preflightHeaders(cors) {
  if (!cors['access-control-allow-origin']) return {};
  return {
    'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'Authorization, Content-Type',
    'access-control-max-age': '600'
  };
}
