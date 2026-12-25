import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { AUDIT_EVENTS as A, auditAuth } from '../audit/index.js';
import { Forbidden, GluonError, Unauthorized, ValidationError } from '../errors.js';
import { hasDocAccess } from '../operations/collections.js';
import { hashToken, randomToken, verifyPassword } from './crypto.js';
import { authEntity, createSession, loadUser, recheck, recordFailure } from './operations.js';
import { base32Decode, base32Encode, generateTotpSecret, otpauthURI, totpStep, verifyTotp } from './totp.js';

/**
 * Two-factor authentication: TOTP (authenticator apps) plus single-use recovery codes.
 *
 * Storage (credential columns of the auth collection, never document fields):
 * - `mfa_secret` / `mfa_pending_secret`: the TOTP secret, AES-256-GCM encrypted with a key
 *   derived from `config.secret` (HKDF-SHA-256), bound to the user's row (the collection and id
 *   are the additional authenticated data, so a ciphertext cannot be moved to another account);
 * - `mfa_enabled_at`: set once enrolment is confirmed with a valid code;
 * - `mfa_last_step`: the last TOTP time step used, so a code works only once;
 * - `mfa_recovery_codes`: JSON array of keyed hashes of the unused recovery codes;
 * - `mfa_challenge_hash` / `mfa_challenge_expires_at`: the pending sign-in after a correct
 *   password. It is not a session: it can only be exchanged, once, for one with a valid code.
 */

const MFA_FAILED = 'The code is incorrect, or the account is locked after too many failed attempts. Try again later.';
const MFA_EXPIRED = 'This sign-in has expired. Sign in again.';
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
const DEV_KEY_MATERIAL = 'gluon-cms development key: set config.secret in production';

const iso = (ms) => new Date(ms).toISOString();

// --- configuration and policy ------------------------------------------------------------------

/** The sanitized `auth.mfa` options of an auth collection, or false. */
function mfaOptions(entity) {
  return entity.config.auth?.mfa || false;
}

function mfaEntity(cms, slug) {
  const entity = authEntity(cms, slug);
  if (!mfaOptions(entity)) throw new GluonError(`Two-factor authentication is turned off for "${entity.slug}".`, 400);
  return entity;
}

/**
 * Whether the policy requires two-factor authentication for this user.
 * @param {any} entity
 * @param {any} user
 */
export async function isMfaRequired(entity, user) {
  const options = mfaOptions(entity);
  if (!options || !options.required || !user) return false;
  if (options.required === 'all') return true;
  return Boolean(await options.isAdmin({ user }));
}

/**
 * Whether this signed-in user must set up two-factor authentication before doing anything
 * else (the policy requires it and it is not on yet).
 * @param {any} cms
 * @param {any} user  with `collection`
 */
export async function mfaSetupRequired(cms, user) {
  if (!user?.collection || !user.id) return false;
  const entity = cms.model.collections.get(user.collection);
  if (!entity?.config.auth || !(await isMfaRequired(entity, user))) return false;
  const creds = await cms.adapter.auth.getCredentials({ entity, id: user.id });
  return Boolean(creds && !creds.mfaEnabledAt);
}

function issuerFor(cms, entity) {
  const configured = mfaOptions(entity).issuer;
  if (configured) return configured;
  try {
    if (cms.config.serverURL) return new URL(cms.config.serverURL).hostname;
  } catch {
    // fall through
  }
  return 'Gluon CMS';
}

// --- encryption of the TOTP secret -------------------------------------------------------------

/** @type {Map<string, Buffer>} */
const keys = new Map();
function encryptionKey(secret) {
  const material = secret || DEV_KEY_MATERIAL;
  let key = keys.get(material);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', material, 'gluon-cms', 'mfa-totp-secret-v1', 32));
    keys.set(material, key);
  }
  return key;
}

const aadFor = (entity, id) => Buffer.from(`${entity.slug}:${id}`);

/** @param {any} cms @param {any} entity @param {string} id @param {Buffer} plain */
function encryptSecret(cms, entity, id, plain) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(cms.config.secret), iv);
  cipher.setAAD(aadFor(entity, id));
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return `v1.${iv.toString('base64url')}.${data.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`;
}

/**
 * @param {any} cms @param {any} entity @param {string} id @param {string | null} stored
 * @returns {Buffer | null} null when missing, or when it cannot be decrypted (`secret` changed)
 */
function decryptSecret(cms, entity, id, stored) {
  if (!stored) return null;
  const m = /^v1\.([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(stored);
  if (!m) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(cms.config.secret), Buffer.from(m[1], 'base64url'));
    decipher.setAAD(aadFor(entity, id));
    decipher.setAuthTag(Buffer.from(m[3], 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(m[2], 'base64url')), decipher.final()]);
  } catch {
    console.error(`Gluon: the two-factor secret of ${entity.slug} ${id} cannot be decrypted (was config.secret changed?). Reset its two-factor authentication.`);
    return null;
  }
}

// --- recovery codes ----------------------------------------------------------------------------

/** Ten codes like `k7mqp-2xw9d` (50 bits each). */
function newRecoveryCodes() {
  const code = () => Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const c = code();
    return `${c.slice(0, 5)}-${c.slice(5)}`;
  });
}

const normalizeRecoveryCode = (code) => String(code).toLowerCase().replace(/[\s-]/g, '');

/** @returns {string[]} */
function parseCodes(stored) {
  if (!stored) return [];
  try {
    const list = JSON.parse(stored);
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Find a recovery code among the stored hashes, comparing every one in constant time.
 * @returns {string[] | null} the remaining hashes, or null if it does not match
 */
function useRecoveryCode(cms, stored, code) {
  const normalized = normalizeRecoveryCode(code);
  if (!/^[a-z0-9]{10}$/.test(normalized)) return null;
  const given = Buffer.from(hashToken(normalized, cms.config.secret));
  const list = parseCodes(stored);
  let index = -1;
  list.forEach((h, i) => {
    const b = Buffer.from(h);
    if (b.length === given.length && timingSafeEqual(b, given) && index === -1) index = i;
  });
  return index === -1 ? null : list.filter((_, i) => i !== index);
}

// --- checking a code ---------------------------------------------------------------------------

/**
 * Check a TOTP code (6 digits) or, unless `allowRecovery` is false, a recovery code.
 * @returns {null | { kind: 'totp', step: number } | { kind: 'recovery', remaining: string[] }}
 */
function checkCode(cms, entity, creds, code, { allowRecovery = true } = {}) {
  if (typeof code !== 'string' || code.length > 64) return null;
  const compact = code.replace(/\s/g, '');
  // Six digits is an app code; a recovery code has ten characters.
  if (/^\d{6}$/.test(compact)) {
    const key = decryptSecret(cms, entity, creds.id, creds.mfaSecret);
    if (!key) return null;
    const step = verifyTotp(key, compact, { afterStep: creds.mfaLastStep });
    return step === null ? null : { kind: 'totp', step };
  }
  if (!allowRecovery) return null;
  const remaining = useRecoveryCode(cms, creds.mfaRecoveryCodes, compact);
  return remaining ? { kind: 'recovery', remaining } : null;
}

/**
 * Record a used code: compare-and-set, so the same code (or recovery code) cannot succeed twice,
 * even in two requests at once.
 * @returns {Promise<boolean>}
 */
function consume(cms, entity, creds, match, { expect = {}, values = {} } = {}) {
  const store = cms.adapter.auth;
  if (match.kind === 'totp') {
    return store.compareAndSetCredentials({
      entity,
      id: creds.id,
      expect: { ...expect, mfaLastStep: creds.mfaLastStep },
      values: { mfaLastStep: match.step, ...values }
    });
  }
  return store.compareAndSetCredentials({
    entity,
    id: creds.id,
    expect: { ...expect, mfaRecoveryCodes: creds.mfaRecoveryCodes },
    values: { ...values, mfaRecoveryCodes: JSON.stringify(match.remaining) }
  });
}

/** A failed code counts toward the account lockout, like a wrong password. */
async function countFailure(cms, entity, creds) {
  // Locked: the pending sign-in ends too.
  if (await recordFailure(cms, entity, creds.id, { mfaChallengeHash: null, mfaChallengeExpiresAt: null })) {
    const { lockTime } = entity.config.auth;
    auditAuth(cms, A.LOCKOUT, { outcome: 'failure', target: { collection: entity.slug, id: creds.id, email: creds.email }, details: { lockTime, step: 'mfa' } });
  }
}

const isLocked = (creds) => Boolean(creds.lockUntil && Date.parse(creds.lockUntil) > Date.now());

// --- signing in --------------------------------------------------------------------------------

/**
 * After a correct password for an account with two-factor authentication: start a pending
 * sign-in. Returns the challenge token (sent to the client once; stored only hashed). It is not a
 * session and works only with `verifyMfaLogin`.
 * @param {any} cms
 * @param {any} entity
 * @param {string} userId
 * @param {{ tx?: any, values?: Record<string, any> }} [options]  more credential values to set
 */
export async function startMfaChallenge(cms, entity, userId, { tx, values = {} } = {}) {
  const token = randomToken();
  const expiresAt = iso(Date.now() + mfaOptions(entity).challengeExpiration * 1000);
  await cms.adapter.auth.setCredentials({
    entity,
    id: userId,
    values: { ...values, mfaChallengeHash: hashToken(token, cms.config.secret), mfaChallengeExpiresAt: expiresAt },
    tx
  });
  return { user: null, mfaRequired: true, mfaToken: token, expiresAt };
}

/** Whether the password step must be followed by a code for these credentials. */
export function needsSecondFactor(entity, creds) {
  return Boolean(mfaOptions(entity) && creds?.mfaEnabledAt);
}

/**
 * The second sign-in step: a TOTP code or a recovery code for a pending sign-in. Wrong codes
 * count toward the lockout; the challenge works once and expires after
 * `mfa.challengeExpiration` seconds.
 * @param {any} cms
 * @param {{ collection: string, token: string, code: string, userAgent?: string }} args
 */
export async function verifyMfaLogin(cms, args) {
  const entity = mfaEntity(cms, args.collection);
  const store = cms.adapter.auth;
  const expired = () => Object.assign(new GluonError(MFA_EXPIRED, 401), { code: 'mfa_expired' });
  if (typeof args.token !== 'string' || args.token.length < 20 || args.token.length > 100) throw expired();
  const challengeHash = hashToken(args.token, cms.config.secret);
  const creds = await store.getCredentials({ entity, mfaChallengeHash: challengeHash });
  if (!creds || !creds.mfaEnabledAt || !creds.mfaChallengeExpiresAt || Date.parse(creds.mfaChallengeExpiresAt) <= Date.now()) {
    throw expired();
  }
  const target = { collection: entity.slug, id: creds.id, email: creds.email };
  if (isLocked(creds)) {
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: 'locked', step: 'mfa' }, userAgent: args.userAgent });
    throw new Unauthorized(MFA_FAILED);
  }
  const match = checkCode(cms, entity, creds, args.code);
  if (!match) {
    auditAuth(cms, A.LOGIN_FAILURE, { outcome: 'failure', target, details: { reason: 'invalid_code', step: 'mfa' }, userAgent: args.userAgent });
    await countFailure(cms, entity, creds);
    throw new Unauthorized(MFA_FAILED);
  }
  const ok = await consume(cms, entity, creds, match, {
    expect: { mfaChallengeHash: challengeHash },
    values: { mfaChallengeHash: null, mfaChallengeExpiresAt: null, loginAttempts: 0, lockUntil: null }
  });
  if (!ok) throw new Unauthorized(MFA_FAILED);
  const session = await createSession(cms, entity, creds.id, { userAgent: args.userAgent });
  const user = await loadUser(cms, entity.slug, creds.id);
  auditAuth(cms, A.LOGIN_SUCCESS, {
    user: user ?? { id: creds.id, collection: entity.slug },
    target,
    details: { secondFactor: match.kind === 'recovery' ? 'recovery_code' : 'totp' },
    userAgent: args.userAgent
  });
  return {
    user,
    token: session.token,
    expiresAt: session.expiresAt,
    sessionId: session.id,
    usedRecoveryCode: match.kind === 'recovery',
    recoveryCodesLeft: match.kind === 'recovery' ? match.remaining.length : parseCodes(creds.mfaRecoveryCodes).length
  };
}

// --- managing your own two-factor authentication -----------------------------------------------

function self(cms, user) {
  if (!user?.id || !user.collection) throw new Unauthorized('Sign in to manage two-factor authentication.');
  const entity = mfaEntity(cms, user.collection);
  return entity;
}

/**
 * Two-factor state of the signed-in user, for the account page.
 * @param {any} cms
 * @param {{ user: any }} args
 */
export async function mfaStatus(cms, args) {
  const user = args.user;
  if (!user?.id || !user.collection) throw new Unauthorized();
  const entity = authEntity(cms, user.collection);
  if (!mfaOptions(entity)) return { available: false, enabled: false, required: false, pending: false, recoveryCodesLeft: 0, enabledAt: null };
  const creds = await cms.adapter.auth.getCredentials({ entity, id: user.id });
  return {
    available: true,
    enabled: Boolean(creds?.mfaEnabledAt),
    enabledAt: creds?.mfaEnabledAt ?? null,
    required: await isMfaRequired(entity, user),
    pending: Boolean(creds?.mfaPendingSecret),
    recoveryCodesLeft: parseCodes(creds?.mfaRecoveryCodes).length
  };
}

function setupInfo(cms, entity, user, key) {
  const secret = base32Encode(key);
  const account = typeof user.email === 'string' && user.email ? user.email : String(user.id);
  return { secret, uri: otpauthURI({ secret, issuer: issuerFor(cms, entity), account }) };
}

/**
 * Start enrolment: a new secret, kept aside until it is confirmed with `enableMfa`. Starting
 * again replaces it.
 * @param {any} cms
 * @param {{ user: any }} args
 * @returns {Promise<{ secret: string, uri: string }>}  secret in base32, and the otpauth:// URI
 */
export async function beginMfaSetup(cms, args) {
  const entity = self(cms, args.user);
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.user.id });
  if (!creds) throw new Unauthorized();
  if (creds.mfaEnabledAt) throw new GluonError('Two-factor authentication is already on. Turn it off first to set up a new device.', 409);
  const key = generateTotpSecret();
  await cms.adapter.auth.setCredentials({ entity, id: creds.id, values: { mfaPendingSecret: encryptSecret(cms, entity, creds.id, key) } });
  return setupInfo(cms, entity, args.user, key);
}

/**
 * The enrolment in progress, if any (to show the secret again after a reload).
 * @param {any} cms
 * @param {{ user: any }} args
 */
export async function getMfaSetup(cms, args) {
  const entity = self(cms, args.user);
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.user.id });
  if (!creds || creds.mfaEnabledAt) return null;
  const key = decryptSecret(cms, entity, creds.id, creds.mfaPendingSecret);
  return key ? setupInfo(cms, entity, args.user, key) : null;
}

/**
 * Confirm enrolment with a code from the app. Turns two-factor authentication on, ends the
 * user's other sessions, and returns the recovery codes (shown once; stored only hashed).
 * @param {any} cms
 * @param {{ user: any, code: string, keepSessionId?: string | null }} args
 * @returns {Promise<{ recoveryCodes: string[] }>}
 */
export async function enableMfa(cms, args) {
  const entity = self(cms, args.user);
  const store = cms.adapter.auth;
  const creds = await store.getCredentials({ entity, id: args.user.id });
  if (!creds) throw new Unauthorized();
  if (creds.mfaEnabledAt) throw new GluonError('Two-factor authentication is already on.', 409);
  const key = decryptSecret(cms, entity, creds.id, creds.mfaPendingSecret);
  if (!key) throw new GluonError('Start the setup again: no setup is in progress.', 400);
  const step = verifyTotp(key, typeof args.code === 'string' ? args.code : '');
  if (step === null) throw new ValidationError([{ path: 'code', message: 'The code is incorrect. Check the time on your device and try again.' }]);
  const recoveryCodes = newRecoveryCodes();
  const hashes = recoveryCodes.map((c) => hashToken(normalizeRecoveryCode(c), cms.config.secret));
  await cms.adapter.transaction(async (tx) => {
    const ok = await store.compareAndSetCredentials({
      entity,
      id: creds.id,
      expect: { mfaPendingSecret: creds.mfaPendingSecret },
      values: {
        mfaSecret: encryptSecret(cms, entity, creds.id, key),
        mfaPendingSecret: null,
        mfaEnabledAt: iso(Date.now()),
        mfaLastStep: step,
        mfaRecoveryCodes: JSON.stringify(hashes),
        mfaChallengeHash: null,
        mfaChallengeExpiresAt: null
      },
      tx
    });
    if (!ok) throw new GluonError('Start the setup again: it changed in the meantime.', 409);
    await store.deleteUserSessions({ collection: entity.slug, userId: creds.id, exceptId: args.keepSessionId ?? null, tx });
  });
  auditAuth(cms, A.MFA_ENABLED, { user: args.user, target: { collection: entity.slug, id: creds.id } });
  return { recoveryCodes };
}

/**
 * Check the password and a current code (or a recovery code) of the signed-in user. Failures
 * count toward the lockout, so a stolen session cannot be used to guess either.
 */
async function confirmIdentity(cms, entity, creds, { password, code }) {
  if (!creds.mfaEnabledAt) throw new GluonError('Two-factor authentication is not on.', 409);
  if (isLocked(creds)) throw new Unauthorized(MFA_FAILED);
  const passwordOk = typeof password === 'string' && password.length <= entity.config.auth.password.maxLength && (await verifyPassword(password, creds.passwordHash));
  const match = passwordOk ? checkCode(cms, entity, creds, code) : null;
  if (passwordOk && !(await recheck(cms, entity, creds))) throw new Unauthorized(MFA_FAILED);
  if (!passwordOk || !match) {
    await countFailure(cms, entity, creds);
    throw new ValidationError([
      { path: passwordOk ? 'code' : 'password', message: passwordOk ? 'The code is incorrect.' : 'The password is incorrect.' }
    ]);
  }
  return match;
}

/**
 * Turn two-factor authentication off. Needs the password and a current code (or a recovery
 * code).
 * @param {any} cms
 * @param {{ user: any, password: string, code: string }} args
 */
export async function disableMfa(cms, args) {
  const entity = self(cms, args.user);
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.user.id });
  if (!creds) throw new Unauthorized();
  const match = await confirmIdentity(cms, entity, creds, args);
  const ok = await consume(cms, entity, creds, match, { values: { ...CLEARED, loginAttempts: 0 } });
  if (!ok) throw new ValidationError([{ path: 'code', message: 'The code is incorrect.' }]);
  auditAuth(cms, A.MFA_DISABLED, { user: args.user, target: { collection: entity.slug, id: creds.id } });
}

/**
 * Replace the recovery codes (the old ones stop working). Needs a current code from the app.
 * @param {any} cms
 * @param {{ user: any, code: string }} args
 * @returns {Promise<{ recoveryCodes: string[] }>}
 */
export async function regenerateRecoveryCodes(cms, args) {
  const entity = self(cms, args.user);
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.user.id });
  if (!creds) throw new Unauthorized();
  if (!creds.mfaEnabledAt) throw new GluonError('Two-factor authentication is not on.', 409);
  if (isLocked(creds)) throw new Unauthorized(MFA_FAILED);
  const match = checkCode(cms, entity, creds, args.code, { allowRecovery: false });
  if (!match) {
    await countFailure(cms, entity, creds);
    throw new ValidationError([{ path: 'code', message: 'The code is incorrect.' }]);
  }
  const recoveryCodes = newRecoveryCodes();
  const hashes = recoveryCodes.map((c) => hashToken(normalizeRecoveryCode(c), cms.config.secret));
  const ok = await consume(cms, entity, creds, match, { values: { mfaRecoveryCodes: JSON.stringify(hashes), loginAttempts: 0 } });
  if (!ok) throw new ValidationError([{ path: 'code', message: 'The code is incorrect.' }]);
  auditAuth(cms, A.MFA_RECOVERY_CODES, { user: args.user, target: { collection: entity.slug, id: creds.id } });
  return { recoveryCodes };
}

const CLEARED = {
  mfaSecret: null,
  mfaPendingSecret: null,
  mfaEnabledAt: null,
  mfaLastStep: null,
  mfaRecoveryCodes: null,
  mfaChallengeHash: null,
  mfaChallengeExpiresAt: null
};

// --- administrators ----------------------------------------------------------------------------

/**
 * Turn off another user's two-factor authentication (a lost phone and no recovery codes), and
 * end their sessions. Needs update access to that user, and the caller must count as an admin
 * under `mfa.isAdmin`. Not for your own account: use `disableMfa`.
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any }} args
 */
export async function resetMfa(cms, args) {
  const entity = mfaEntity(cms, args.collection);
  const actor = args.user;
  if (!actor) throw new Unauthorized();
  if (actor.collection === entity.slug && String(actor.id) === String(args.id)) {
    throw new Forbidden('To turn off your own two-factor authentication, use your account page.');
  }
  const ok = await hasDocAccess(cms, { collection: entity.slug, id: args.id, operation: 'update', user: actor });
  if (!ok || !(await mfaOptions(entity).isAdmin({ user: actor }))) throw new Forbidden();
  const store = cms.adapter.auth;
  await cms.adapter.transaction(async (tx) => {
    await store.setCredentials({ entity, id: args.id, values: CLEARED, tx });
    await store.deleteUserSessions({ collection: entity.slug, userId: args.id, tx });
  });
  auditAuth(cms, A.MFA_RESET, { user: actor, target: { collection: entity.slug, id: String(args.id) } });
}

/**
 * Whether another user has two-factor authentication on, and whether the caller may reset it.
 * Needs update access to that user.
 * @param {any} cms
 * @param {{ collection: string, id: string, user: any }} args
 */
export async function mfaAccountInfo(cms, args) {
  const entity = authEntity(cms, args.collection);
  const options = mfaOptions(entity);
  if (!options || !args.user) return null;
  const creds = await cms.adapter.auth.getCredentials({ entity, id: args.id });
  if (!creds) return null;
  const selfView = args.user.collection === entity.slug && String(args.user.id) === String(args.id);
  return {
    enabled: Boolean(creds.mfaEnabledAt),
    canReset: Boolean(creds.mfaEnabledAt || creds.mfaPendingSecret) && !selfView && Boolean(await options.isAdmin({ user: args.user }))
  };
}

// Exposed for tests.
export const _internal = { encryptSecret, decryptSecret, newRecoveryCodes, totpStep, base32Decode };
