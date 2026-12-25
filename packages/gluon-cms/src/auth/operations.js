import { Forbidden, GluonError, NotFound, Unauthorized, ValidationError } from '../errors.js';
import { uuidv7 } from '../utils/index.js';
import { createReq, withTransaction } from '../operations/context.js';
import { hasDocAccess } from '../operations/collections.js';
import { assertFirstUserAllowed } from './setup.js';
import { dummyVerify, hashPassword, hashToken, needsRehash, randomToken, verifyPassword } from './crypto.js';
import { AUDIT_EVENTS as A, auditAuth } from '../audit/index.js';
import { logger } from '../logging/logger.js';
import { needsSecondFactor, startMfaChallenge } from './mfa.js';

const LOGIN_FAILED =
  'The email or password is incorrect, or the account is locked after too many failed attempts. Try again later.';
const RESET_INVALID = 'This password reset link is invalid or has expired. Ask for a new one.';
const API_KEY_PREFIX = 'gk_';

/** The storage entity of an auth collection, or an error. */
export function authEntity(cms, slug) {
  const entity = cms.model.collections.get(slug);
  if (!entity) throw new NotFound(`Unknown collection "${slug}".`);
  if (!entity.config.auth) throw new GluonError(`"${slug}" is not an auth collection.`, 400);
  return entity;
}

/**
 * Count a wrong password or code toward the lockout, and lock the account when it is one too many.
 * @param {any} cms
 * @param {any} entity
 * @param {string} id
 * @param {Record<string, any>} [onLock]  credentials to set as well when the account gets locked
 * @returns {Promise<boolean>} whether this one locked the account
 */
export async function recordFailure(cms, entity, id, onLock = {}) {
  const { maxLoginAttempts, lockTime } = entity.config.auth;
  if (maxLoginAttempts <= 0) return false;
  const store = cms.adapter.auth;
  if ((await store.countLoginFailure({ entity, id })) < maxLoginAttempts) return false;
  await store.setCredentials({ entity, id, values: { loginAttempts: 0, lockUntil: iso(Date.now() + lockTime * 1000), ...onLock } });
  return true;
}

/**
 * The credentials again, after the slow password check: null when the account was locked, or its
 * password changed, in the meantime. Without this, guesses sent at once would all be checked.
 */
export async function recheck(cms, entity, creds) {
  const now = await cms.adapter.auth.getCredentials({ entity, id: creds.id });
  if (!now || now.passwordHash !== creds.passwordHash) return null;
  return now.lockUntil && Date.parse(now.lockUntil) > Date.now() ? null : now;
}

const CONFIRM = 'Enter your current password to change your password or email address.';
const NOT_CONFIRMED = 'The password is incorrect, or the account is locked after too many failed attempts. Try again later.';

/**
 * Changing your own password or email address needs your current password, so that a borrowed
 * computer or a stolen session is not enough to take the account over. Wrong ones count toward
 * the lockout. Call before the write's transaction: checking a password is slow.
 * @param {any} cms
 * @param {any} entity
 * @param {{ id: string, data: Record<string, any>, user: any, currentPassword?: unknown }} args
 * @returns {Promise<{ path: string, message: string } | null>} the problem, if any
 */
export async function confirmOwnChange(cms, entity, { id, data, user, currentPassword }) {
  const auth = entity.config.auth;
  if (!auth || user?.collection !== entity.slug || String(user.id) !== id) return null;
  if (!data.password && data.email === undefined) return null;
  const store = cms.adapter.auth;
  const creds = await store.getCredentials({ entity, id });
  if (!creds || (!data.password && normalizeEmail(data.email) === creds.email)) return null;

  const problem = (/** @type {string} */ message) => ({ path: 'currentPassword', message });
  if (typeof currentPassword !== 'string' || !currentPassword) return problem(CONFIRM);
  if (creds.lockUntil && Date.parse(creds.lockUntil) > Date.now()) return problem(NOT_CONFIRMED);
  const ok = currentPassword.length <= auth.password.maxLength && (await verifyPassword(currentPassword, creds.passwordHash));
  if (!ok) {
    if (await recordFailure(cms, entity, id)) {
      auditAuth(cms, A.LOCKOUT, { outcome: 'failure', user, target: { collection: entity.slug, id, email: creds.email }, details: { lockTime: auth.lockTime, step: 'confirm' } });
    }
    return problem(NOT_CONFIRMED);
  }
  const now = await recheck(cms, entity, creds);
  if (!now) return problem(NOT_CONFIRMED);
  if (now.loginAttempts) await store.setCredentials({ entity, id, values: { loginAttempts: 0 } });
  return null;
}

const iso = (ms) => new Date(ms).toISOString();
const normalizeEmail = (email) => (typeof email === 'string' ? email.trim().toLowerCase() : '');

/**
 * Check a new password against the collection's policy. Returns an error message or null.
 * @param {unknown} value
 * @param {{ minLength: number, maxLength: number }} policy
 * @param {boolean} required
 */
export function checkPassword(value, policy, required) {
  if (value === undefined || value === null || value === '') return required ? 'This field is required.' : null;
  if (typeof value !== 'string') return 'Must be text.';
  if (value.length < policy.minLength) return `Must be at least ${policy.minLength} characters.`;
  if (value.length > policy.maxLength) return `Must be at most ${policy.maxLength} characters.`;
  return null;
}

/** Load the user document for a session or key: all fields except hidden ones, no population. */
export async function loadUser(cms, collection, id) {
  try {
    const doc = await cms.findByID({ collection, id, depth: 0, overrideAccess: true });
    return { ...doc, collection };
  } catch (err) {
    if (err instanceof NotFound) return null;
    throw err;
  }
}

/**
 * Start a session. Returns the token (sent to the client once) and its expiry.
 * @param {any} cms
 * @param {any} entity
 * @param {string} userId
 * @param {{ userAgent?: string | null, tx?: any }} [options]
 */
export async function createSession(cms, entity, userId, { userAgent = null, tx } = {}) {
  const auth = entity.config.auth;
  const token = randomToken();
  const now = Date.now();
  const id = uuidv7();
  const expiresAt = iso(now + auth.tokenExpiration * 1000);
  await cms.adapter.auth.createSession({
    row: {
      id,
      tokenHash: hashToken(token, cms.config.secret),
      collection: entity.slug,
      userId,
      createdAt: iso(now),
      lastUsedAt: iso(now),
      expiresAt,
      absoluteExpiresAt: iso(now + auth.maxAge * 1000),
      userAgent: userAgent ? String(userAgent).slice(0, 300) : null
    },
    tx
  });
  return { id, token, expiresAt };
}

/**
 * Email + password login. Failures share one message and similar timing, whether the account
 * is unknown, the password wrong or the account locked.
 * @param {any} cms
 * @param {{ collection: string, email: string, password: string, userAgent?: string }} args
 */
export async function login(cms, args) {
  const entity = authEntity(cms, args.collection);
  const auth = entity.config.auth;
  const store = cms.adapter.auth;
  const password = typeof args.password === 'string' ? args.password : '';
  const email = normalizeEmail(args.email);

  let creds = email ? await store.getCredentials({ entity, email }) : null;
  if (!creds?.passwordHash || !password || password.length > auth.password.maxLength) {
    await dummyVerify(password.slice(0, auth.password.maxLength), auth.password.hashCost);
    const target = creds ? { collection: entity.slug, id: creds.id, email: creds.email } : { collection: entity.slug };
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: creds ? 'invalid_credentials' : 'unknown_account' }, userAgent: args.userAgent });
    throw new Unauthorized(LOGIN_FAILED);
  }
  const now = Date.now();
  const locked = Boolean(creds.lockUntil && Date.parse(creds.lockUntil) > now);
  const ok = await verifyPassword(password, creds.passwordHash);
  const target = { collection: entity.slug, id: creds.id, email: creds.email };

  if (locked) {
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: 'locked' }, userAgent: args.userAgent });
    throw new Unauthorized(LOGIN_FAILED);
  }
  if (!ok) {
    const lockedNow = await recordFailure(cms, entity, creds.id);
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: 'invalid_credentials' }, userAgent: args.userAgent });
    if (lockedNow) auditAuth(cms, A.LOCKOUT, { outcome: 'failure', target, details: { lockTime: auth.lockTime }, userAgent: args.userAgent });
    throw new Unauthorized(LOGIN_FAILED);
  }
  creds = await recheck(cms, entity, creds);
  if (!creds) {
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: 'locked' }, userAgent: args.userAgent });
    throw new Unauthorized(LOGIN_FAILED);
  }

  /** @type {Record<string, any>} */
  const values = {};
  if (needsRehash(creds.passwordHash, auth.password.hashCost)) {
    values.passwordHash = await hashPassword(password, auth.password.hashCost);
  }
  // Two-factor authentication: no session yet, only a pending sign-in for verifyMfaLogin. The
  // failure count is kept until the code is right, so codes cannot be guessed without lockout.
  if (needsSecondFactor(entity, creds)) {
    auditAuth(cms, A.MFA_CHALLENGE, { target, userAgent: args.userAgent });
    return startMfaChallenge(cms, entity, creds.id, { values });
  }
  if (creds.loginAttempts || creds.lockUntil) Object.assign(values, { loginAttempts: 0, lockUntil: null });
  await store.setCredentials({ entity, id: creds.id, values });
  const session = await createSession(cms, entity, creds.id, { userAgent: args.userAgent });
  const user = await loadUser(cms, entity.slug, creds.id);
  auditAuth(cms, A.LOGIN_SUCCESS, { user: user ?? { id: creds.id, collection: entity.slug }, target, userAgent: args.userAgent });
  return { user, token: session.token, expiresAt: session.expiresAt, sessionId: session.id };
}

/**
 * Resolve a session token to its user. Extends the session when less than half of its idle
 * lifetime is left (never beyond the absolute maximum); `refreshed` tells the caller to re-send
 * the cookie with the new expiry.
 * @param {any} cms
 * @param {string | null | undefined} token
 */
export async function verifySession(cms, token) {
  const store = cms.adapter.auth;
  if (!store || typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const session = await store.findSession({ tokenHash: hashToken(token, cms.config.secret) });
  if (!session) return null;
  const now = Date.now();
  const expires = Date.parse(session.expiresAt);
  const absolute = Date.parse(session.absoluteExpiresAt);
  const entity = cms.model.collections.get(session.collection);
  if (expires <= now || absolute <= now || !entity?.config.auth) {
    await store.deleteSession({ id: session.id });
    return null;
  }
  const user = await loadUser(cms, session.collection, session.userId);
  if (!user) {
    await store.deleteSession({ id: session.id });
    return null;
  }
  const idle = entity.config.auth.tokenExpiration * 1000;
  let expiresAt = session.expiresAt;
  let refreshed = false;
  if (expires - now < idle / 2 && expires < absolute) {
    expiresAt = iso(Math.min(now + idle, absolute));
    refreshed = true;
    await store.touchSession({ id: session.id, values: { expiresAt, lastUsedAt: iso(now) } });
  }
  return { user, session: { id: session.id, expiresAt }, refreshed };
}

/** End the session a token belongs to. Unknown tokens are ignored. */
export async function logout(cms, { token }) {
  const store = cms.adapter.auth;
  if (!store || typeof token !== 'string' || !token) return;
  const session = await store.findSession({ tokenHash: hashToken(token, cms.config.secret) });
  if (session) {
    await store.deleteSession({ id: session.id });
    const user = { id: session.userId, collection: session.collection };
    auditAuth(cms, A.LOGOUT, { user, target: { collection: session.collection, id: session.userId } });
  }
}

/**
 * Start a password reset. Always resolves the same way, whether or not the account exists; the
 * link is made and sent in the background so response time does not reveal it either.
 * @param {any} cms
 * @param {{ collection: string, email: string, origin?: string, locale?: string }} args
 */
export async function forgotPassword(cms, args) {
  const entity = authEntity(cms, args.collection);
  const auth = entity.config.auth;
  const email = normalizeEmail(args.email);
  if (!email) return;
  const creds = await cms.adapter.auth.getCredentials({ entity, email });
  if (!creds) {
    auditAuth(cms, A.RESET_REQUESTED, { outcome: 'failure', target: { collection: entity.slug }, details: { reason: 'unknown_account' } });
    return;
  }
  auditAuth(cms, A.RESET_REQUESTED, { target: { collection: entity.slug, id: creds.id, email: creds.email } });

  const token = randomToken();
  const base = (cms.config.serverURL ?? args.origin ?? '').replace(/\/$/, '');
  const url = `${base}${cms.config.routes.admin}/reset/${token}`;

  const send = async () => {
    await cms.adapter.auth.setCredentials({
      entity,
      id: creds.id,
      values: {
        resetTokenHash: hashToken(token, cms.config.secret),
        resetExpiresAt: iso(Date.now() + auth.forgotPassword.expiration * 1000)
      }
    });
    const user = await loadUser(cms, entity.slug, creds.id);
    const minutes = Math.round(auth.forgotPassword.expiration / 60);
    const message = auth.forgotPassword.generateEmail
      ? await auth.forgotPassword.generateEmail({ url, token, user, locale: args.locale ?? null })
      : defaultResetEmail(url, minutes);
    if (!cms.config.email) {
      if (cms.env.NODE_ENV === 'production') {
        logger.error('Gluon: a password reset was requested but no email is configured (config.email.send), so nothing was sent.');
      } else {
        // Development only: the link is printed so you can sign in without an email provider.
        const link = auth.forgotPassword.generateEmail ? (message.text ?? url) : url; // a custom email may link elsewhere
        logger.devUnredacted(cms.env, `Gluon (development): password reset link for ${email}: ${link}`);
      }
      return;
    }
    await cms.config.email.send({ to: creds.email, from: cms.config.email.from ?? undefined, ...message });
  };
  // Not awaited: the caller's response must not wait for (or reveal) the email.
  cms.background(send().catch((err) => logger.error('Gluon: sending the password reset email failed:', err)));
}

function defaultResetEmail(url, minutes) {
  return {
    subject: 'Reset your password',
    text:
      `Someone asked to reset the password for this account.\n\n` +
      `To choose a new password, open this link within ${minutes} minutes:\n${url}\n\n` +
      `If it was not you, ignore this email: your password stays the same.`,
    html:
      `<p>Someone asked to reset the password for this account.</p>` +
      `<p><a href="${escapeHtml(url)}">Choose a new password</a> (the link works for ${minutes} minutes).</p>` +
      `<p>If it was not you, ignore this email: your password stays the same.</p>`
  };
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * Finish a password reset: set the new password, end every session, unlock the account and
 * sign the user in.
 * @param {any} cms
 * @param {{ collection: string, token: string, password: string, userAgent?: string }} args
 */
export async function resetPassword(cms, args) {
  const entity = authEntity(cms, args.collection);
  const auth = entity.config.auth;
  const problem = checkPassword(args.password, auth.password, true);
  if (problem) throw new ValidationError([{ path: 'password', message: problem }]);
  if (typeof args.token !== 'string' || args.token.length < 20 || args.token.length > 100) {
    throw new GluonError(RESET_INVALID, 400);
  }
  const store = cms.adapter.auth;
  const creds = await store.getCredentials({ entity, resetTokenHash: hashToken(args.token, cms.config.secret) });
  if (!creds || !creds.resetExpiresAt || Date.parse(creds.resetExpiresAt) <= Date.now()) {
    const target = creds ? { collection: entity.slug, id: creds.id, email: creds.email } : { collection: entity.slug };
    auditAuth(cms, A.RESET_FAILED, { outcome: 'failure', target, details: { reason: creds ? 'expired' : 'invalid_token' }, userAgent: args.userAgent });
    throw new GluonError(RESET_INVALID, 400);
  }
  const passwordHash = await hashPassword(args.password, auth.password.hashCost);
  // The link works once: of two requests with it at the same moment, one finds it used.
  const useLink = async (/** @type {any} */ tx) => {
    const values = { resetTokenHash: null, resetExpiresAt: null };
    const ok = await store.compareAndSetCredentials({ entity, id: creds.id, expect: { resetTokenHash: creds.resetTokenHash }, values, tx });
    if (!ok) throw new GluonError(RESET_INVALID, 400);
  };
  if (needsSecondFactor(entity, creds)) {
    // A reset link proves access to the email, not the second factor: set the password and end
    // every session, but signing in still needs a code. The lockout state is left as it is.
    const challenge = await cms.adapter.transaction(async (tx) => {
      await useLink(tx);
      await store.deleteUserSessions({ collection: entity.slug, userId: creds.id, tx });
      return startMfaChallenge(cms, entity, creds.id, { tx, values: { passwordHash } });
    });
    auditAuth(cms, A.RESET_COMPLETED, { target: { collection: entity.slug, id: creds.id, email: creds.email }, details: { secondFactor: 'pending' }, userAgent: args.userAgent });
    return challenge;
  }
  const session = await cms.adapter.transaction(async (tx) => {
    await useLink(tx);
    await store.setCredentials({
      entity,
      id: creds.id,
      values: { passwordHash, loginAttempts: 0, lockUntil: null },
      tx
    });
    await store.deleteUserSessions({ collection: entity.slug, userId: creds.id, tx });
    return createSession(cms, entity, creds.id, { userAgent: args.userAgent, tx });
  });
  const user = await loadUser(cms, entity.slug, creds.id);
  auditAuth(cms, A.RESET_COMPLETED, { user: user ?? { id: creds.id, collection: entity.slug }, target: { collection: entity.slug, id: creds.id, email: creds.email }, userAgent: args.userAgent });
  return { user, token: session.token, expiresAt: session.expiresAt, sessionId: session.id };
}

/**
 * Whether the admin user collection is still empty (so the first user may register).
 * @param {any} cms
 */
export async function needsFirstUser(cms) {
  const slug = cms.config.admin.user;
  if (!slug) return false;
  const { totalDocs } = await cms.count({ collection: slug, overrideAccess: true });
  return totalDocs === 0;
}

/**
 * Create the first user of the admin user collection, with every role in its `roles` field,
 * and sign them in. Refused once any user exists, and (unless `overrideAccess`) when the
 * first-user mode forbids it: see auth/setup.js.
 * @param {any} cms
 * @param {{ data: Record<string, any>, userAgent?: string, setupToken?: string, overrideAccess?: boolean }} args
 */
export async function registerFirstUser(cms, args) {
  const slug = cms.config.admin.user;
  if (!slug) throw new GluonError('No collection has auth enabled.', 400);
  if (!args.overrideAccess) assertFirstUserAllowed(cms, args.setupToken);
  const entity = authEntity(cms, slug);
  const roles = entity.config.fields.find((f) => f.name === 'roles' && f.type === 'select');
  const data = { ...(args.data ?? {}) };
  if (roles) data.roles = roles.hasMany ? roles.options.map((o) => o.value) : roles.options[0].value;

  const req = createReq(cms, {});
  const { result } = await withTransaction(cms, req, async () => {
    // One at a time, or two requests at the same moment could both find no user.
    await cms.adapter.lockName?.({ name: 'gluon:first-user', tx: req.transaction });
    const { totalDocs } = await cms.count({ collection: slug, overrideAccess: true, req });
    if (totalDocs > 0) throw new Forbidden('A first user already exists. Sign in instead.');
    const doc = await cms.create({ collection: slug, data, overrideAccess: true, req, depth: 0 });
    const session = await createSession(cms, entity, doc.id, { userAgent: args.userAgent, tx: req.transaction });
    return { id: doc.id, session };
  });
  const user = await loadUser(cms, slug, result.id);
  auditAuth(cms, A.FIRST_USER, { user: user ?? { id: result.id, collection: slug }, target: { collection: slug, id: result.id }, userAgent: args.userAgent });
  return { user, token: result.session.token, expiresAt: result.session.expiresAt, sessionId: result.session.id };
}

// --- API keys --------------------------------------------------------------------------------

function keyOwner(cms, user) {
  if (!user?.id || !user.collection) throw new Unauthorized('Sign in to manage API keys.');
  const entity = authEntity(cms, user.collection);
  if (!entity.config.auth.apiKeys) throw new Forbidden(`API keys are turned off for "${entity.slug}".`);
  return entity;
}

/**
 * Create an API key for the signed-in user. The key is returned once and stored only hashed.
 * @param {any} cms
 * @param {{ user: any, name: string }} args
 */
export async function createApiKey(cms, args) {
  const entity = keyOwner(cms, args.user);
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name || name.length > 100) throw new ValidationError([{ path: 'name', message: 'Give the key a name (at most 100 characters).' }]);
  const key = `${API_KEY_PREFIX}${randomToken()}`;
  const row = {
    id: uuidv7(),
    keyHash: hashToken(key, cms.config.secret),
    prefix: key.slice(0, API_KEY_PREFIX.length + 6),
    name,
    collection: entity.slug,
    userId: args.user.id,
    createdAt: new Date().toISOString()
  };
  await cms.adapter.auth.createApiKey({ row });
  auditAuth(cms, A.APIKEY_CREATED, { user: args.user, target: { collection: entity.slug, id: args.user.id }, details: { apiKeyId: row.id, apiKeyName: name } });
  return { id: row.id, name, prefix: row.prefix, createdAt: row.createdAt, key };
}

/** @param {any} cms @param {{ user: any }} args */
export async function listApiKeys(cms, args) {
  const entity = keyOwner(cms, args.user);
  return cms.adapter.auth.listApiKeys({ collection: entity.slug, userId: args.user.id });
}

/** @param {any} cms @param {{ user: any, id: string }} args */
export async function revokeApiKey(cms, args) {
  const entity = keyOwner(cms, args.user);
  const deleted = await cms.adapter.auth.deleteApiKey({ id: String(args.id ?? ''), collection: entity.slug, userId: args.user.id });
  if (!deleted) throw new NotFound('API key not found.');
  auditAuth(cms, A.APIKEY_REVOKED, { user: args.user, target: { collection: entity.slug, id: args.user.id }, details: { apiKeyId: String(args.id) } });
}

/**
 * Resolve an API key to its user. Keys of collections with apiKeys turned off stop working.
 * @param {any} cms
 * @param {string} key
 */
export async function verifyApiKey(cms, key) {
  const store = cms.adapter.auth;
  if (!store || typeof key !== 'string' || !key.startsWith(API_KEY_PREFIX) || key.length > 100) return null;
  const found = await store.findApiKey({ keyHash: hashToken(key, cms.config.secret) });
  if (!found) return null;
  const entity = cms.model.collections.get(found.collection);
  if (!entity?.config.auth?.apiKeys) return null;
  const user = await loadUser(cms, found.collection, found.userId);
  if (!user) return null;
  const now = Date.now();
  if (!found.lastUsedAt || now - Date.parse(found.lastUsedAt) > 60_000) {
    await store.touchApiKey({ id: found.id, lastUsedAt: iso(now) });
  }
  return { user, apiKey: { id: found.id, name: found.name } };
}

/**
 * Lock state of an account, for the admin panel. Needs update access to that user.
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any }} args
 * @returns {Promise<{ locked: boolean, lockUntil: string | null }>}
 */
export async function lockStatus(cms, args) {
  const entity = authEntity(cms, args.collection);
  await requireUpdateAccess(cms, args);
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.id });
  const lockUntil = creds?.lockUntil && Date.parse(creds.lockUntil) > Date.now() ? creds.lockUntil : null;
  return { locked: Boolean(lockUntil), lockUntil };
}

/**
 * Unlock an account locked by failed logins, before the lock expires. Needs update access.
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any }} args
 */
export async function unlock(cms, args) {
  const entity = authEntity(cms, args.collection);
  await requireUpdateAccess(cms, args);
  await cms.adapter.auth.setCredentials({ entity, id: args.id, values: { loginAttempts: 0, lockUntil: null } });
  auditAuth(cms, A.UNLOCK, { user: args.user, target: { collection: entity.slug, id: args.id } });
}

/**
 * Sign a user out everywhere. Needs update access to that user. `keepSessionId` keeps one
 * session (the caller's own, for "sign out of my other sessions").
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any, keepSessionId?: string | null }} args
 * @returns {Promise<number>} sessions ended
 */
export async function revokeSessions(cms, args) {
  authEntity(cms, args.collection);
  await requireUpdateAccess(cms, args);
  const store = cms.adapter.auth;
  const before = await store.listSessions({ collection: args.collection, userId: args.id });
  await store.deleteUserSessions({ collection: args.collection, userId: args.id, exceptId: args.keepSessionId ?? null });
  const ended = before.filter((s) => s.id !== args.keepSessionId).length;
  auditAuth(cms, A.SESSIONS_REVOKED, { user: args.user, target: { collection: args.collection, id: args.id }, details: { ended, keptOwn: Boolean(args.keepSessionId) } });
  return ended;
}

/**
 * How many sessions a user has (for the account page). Needs update access to that user.
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any }} args
 */
export async function countSessions(cms, args) {
  authEntity(cms, args.collection);
  await requireUpdateAccess(cms, args);
  const now = Date.now();
  const list = await cms.adapter.auth.listSessions({ collection: args.collection, userId: args.id });
  return list.filter((s) => Date.parse(s.expiresAt) > now).length;
}

/** @param {any} cms @param {{ collection: string, id: string, user: any }} args */
async function requireUpdateAccess(cms, args) {
  if (!args.user) throw new Unauthorized();
  const ok = await hasDocAccess(cms, { collection: args.collection, id: args.id, operation: 'update', user: args.user });
  if (!ok) throw new Forbidden();
}
