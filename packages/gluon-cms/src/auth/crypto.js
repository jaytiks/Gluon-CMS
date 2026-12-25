import { GluonError } from '../errors.js';
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing with scrypt from node:crypto (OWASP parameters by default: N=2^17, r=8, p=1).
 * Stored as `$scrypt$n=131072,r=8,p=1$<salt base64url>$<hash base64url>`, so the parameters can be
 * raised later and older hashes still verify (and are re-hashed on the next login).
 */

const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const MAX_CONCURRENT = 4;
/** More than this many waiting is a flood: refusing keeps the wait, and the memory, bounded. */
const MAX_WAITING = 100;

/** Each hash uses 128 * N * r bytes (128 MiB at N=2^17): limit how many run at once. */
let running = 0;
/** @type {(() => void)[]} */
const waiting = [];
async function limited(fn) {
  if (running >= MAX_CONCURRENT) {
    if (waiting.length >= MAX_WAITING) throw Object.assign(new GluonError('The server is busy. Wait a moment and try again.', 429), { retryAfter: 10 });
    // Whoever finishes hands its place over, so nobody can take it in between.
    await new Promise((resolve) => waiting.push(() => resolve(undefined)));
  } else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** @returns {Promise<Buffer>} */
function derive(password, salt, N, r, p) {
  return limited(
    () =>
      new Promise((resolve, reject) => {
        scrypt(String(password).normalize('NFKC'), salt, KEY_LENGTH, { N, r, p, maxmem: 256 * N * r + 1024 * 1024 }, (err, key) =>
          err ? reject(err) : resolve(key)
        );
      })
  );
}

/**
 * @param {string} password
 * @param {number} cost  scrypt N, a power of two
 */
export async function hashPassword(password, cost) {
  const salt = randomBytes(16);
  const key = await derive(password, salt, cost, R, P);
  return `$scrypt$n=${cost},r=${R},p=${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

/** @param {string} stored */
function parse(stored) {
  const m = /^\$scrypt\$n=(\d+),r=(\d+),p=(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored ?? '');
  if (!m) return null;
  return { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]), salt: Buffer.from(m[4], 'base64url'), key: Buffer.from(m[5], 'base64url') };
}

/**
 * Check a password against a stored hash in constant time.
 * @param {string} password
 * @param {string | null} stored
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(password, stored) {
  const parsed = parse(stored);
  if (!parsed) return false;
  const key = await derive(password, parsed.salt, parsed.N, parsed.r, parsed.p);
  return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

/** Whether a stored hash uses weaker parameters than the current ones. */
export function needsRehash(stored, cost) {
  const parsed = parse(stored);
  return !parsed || parsed.N < cost || parsed.r !== R || parsed.p !== P;
}

/**
 * Spend the same time as a real check when there is no account, so response times do not reveal
 * which emails exist.
 * @param {string} password
 * @param {number} cost
 */
export async function dummyVerify(password, cost) {
  await derive(password, DUMMY_SALT, cost, R, P);
  return false;
}
const DUMMY_SALT = randomBytes(16);

/** A random token for sessions, reset links and API keys (32 bytes, base64url). */
export function randomToken() {
  return randomBytes(32).toString('base64url');
}

/**
 * The value stored for a token: HMAC-SHA256 keyed with the config secret, so a copy of the
 * database alone cannot be used to check guesses. Without a secret (development only) a plain
 * SHA-256 is used. Changing the secret signs everyone out.
 * @param {string} token
 * @param {string | null} secret
 */
export function hashToken(token, secret) {
  return secret ? createHmac('sha256', secret).update(token).digest('base64url') : createHash('sha256').update(token).digest('base64url');
}
