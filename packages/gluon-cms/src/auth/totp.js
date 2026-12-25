import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time passwords (RFC 6238, on HOTP from RFC 4226) with node:crypto only.
 * Gluon uses the parameters every authenticator app supports: HMAC-SHA-1, 6 digits, 30-second
 * steps. Secrets are 20 random bytes (160 bits, the RFC 4226 recommendation), shown to people
 * in base32 (RFC 4648) without padding.
 */

export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;
const SECRET_BYTES = 20;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A new random TOTP secret. */
export function generateTotpSecret() {
  return randomBytes(SECRET_BYTES);
}

/** @param {Uint8Array} bytes @returns {string} base32 without padding */
export function base32Encode(bytes) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/**
 * Decode base32, ignoring case, spaces, dashes and padding. Returns null for other characters.
 * @param {string} text
 * @returns {Buffer | null}
 */
export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  const out = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const i = BASE32.indexOf(ch);
    if (i === -1) return null;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * HOTP (RFC 4226): the code for one counter value.
 * @param {Uint8Array} key
 * @param {number} counter
 * @param {{ digits?: number, algorithm?: 'sha1' | 'sha256' | 'sha512' }} [options]
 */
export function hotp(key, counter, { digits = TOTP_DIGITS, algorithm = 'sha1' } = {}) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algorithm, key).update(msg).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The time step a moment falls in. @param {number} [time] ms since the epoch */
export function totpStep(time = Date.now()) {
  return Math.floor(time / 1000 / TOTP_PERIOD);
}

/**
 * TOTP (RFC 6238): the code for a moment.
 * @param {Uint8Array} key
 * @param {{ time?: number, digits?: number, algorithm?: 'sha1' | 'sha256' | 'sha512' }} [options]
 */
export function totp(key, { time = Date.now(), digits = TOTP_DIGITS, algorithm = 'sha1' } = {}) {
  return hotp(key, totpStep(time), { digits, algorithm });
}

/**
 * Check a code, allowing one step of clock drift either way. Steps at or before `afterStep`
 * (the last step already used) are refused, so a code cannot be used twice.
 * @param {Uint8Array} key
 * @param {unknown} code
 * @param {{ time?: number, window?: number, afterStep?: number | null }} [options]
 * @returns {number | null} the matching time step, or null
 */
export function verifyTotp(key, code, { time = Date.now(), window = 1, afterStep = null } = {}) {
  if (typeof code !== 'string') return null;
  const given = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const current = totpStep(time);
  let found = null;
  // Check every step in the window (no early exit), so timing does not tell which one matched.
  for (let step = current - window; step <= current + window; step++) {
    const expected = hotp(key, step);
    const match = timingSafeEqual(Buffer.from(expected), Buffer.from(given));
    if (match && found === null && (afterStep === null || step > afterStep)) found = step;
  }
  return found;
}

/**
 * The `otpauth://` URI authenticator apps read (from a QR code, or a tap on a phone).
 * @param {{ secret: string, issuer: string, account: string }} args  secret in base32
 */
export function otpauthURI({ secret, issuer, account }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  // encodeURIComponent, not URLSearchParams: some apps show a "+" for a space literally.
  const query = `secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD}`;
  return `otpauth://totp/${label}?${query}`;
}
