import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';

/**
 * Encrypted backup files (format version 1):
 *
 *   "GLUONBAK" (8 bytes) | version 0x01 (1) | key id (8) | IV (12) | AES-256-GCM ciphertext | tag (16)
 *
 * The 29-byte header is the GCM additional authenticated data, so it cannot be changed either.
 * The key id is an HMAC of a fixed label under the key: it tells "wrong key" apart from "damaged
 * file" without revealing anything about the key.
 */
export const MAGIC = Buffer.from('GLUONBAK', 'ascii');
const VERSION = 1;
const HEADER_LENGTH = MAGIC.length + 1 + 8 + 12;
const TAG_LENGTH = 16;

/** The env variable that holds the backup key. */
export const KEY_ENV = 'GLUON_BACKUP_KEY';

/**
 * Parse a key given as base64 (or base64url) of exactly 32 random bytes.
 * @param {string | undefined} text
 * @returns {Buffer | null} null when not set
 */
export function parseKey(text) {
  if (text === undefined || text.trim() === '') return null;
  const t = text.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) throw new Error(`${KEY_ENV} must be base64 (32 random bytes). Make one with \`gluon backup:keygen\`.`);
  const key = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (key.length !== 32) {
    throw new Error(`${KEY_ENV} must decode to exactly 32 bytes (it decodes to ${key.length}). Make one with \`gluon backup:keygen\`.`);
  }
  return key;
}

/** A new random key, base64. */
export const generateKey = () => randomBytes(32).toString('base64');

/** @param {Buffer} key */
export const keyId = (key) => createHmac('sha256', key).update('gluon-backup-key-id-v1').digest().subarray(0, 8);

/**
 * A transform pipeline step that encrypts: prepend the header and let the caller append the tag
 * (`finish()` after the stream ends).
 * @param {Buffer} key
 */
export function createEncryptor(key) {
  const iv = randomBytes(12);
  const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), keyId(key), iv]);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  return {
    header,
    cipher,
    /** The 16-byte tag, once the cipher has flushed. */
    tag: () => cipher.getAuthTag()
  };
}

/**
 * Whether a file is an encrypted Gluon backup, judged by its first bytes.
 * @param {string} file
 */
export async function isEncrypted(file) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(MAGIC.length);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead === MAGIC.length && buf.equals(MAGIC);
  } finally {
    await fh.close();
  }
}

/**
 * A readable stream of the decrypted contents of an encrypted backup. The data it yields is not
 * authenticated until the stream ends without an error: callers must not act on it before then.
 * @param {string} file
 * @param {Buffer} key
 */
export async function openDecrypted(file, key) {
  const size = (await stat(file)).size;
  if (size < HEADER_LENGTH + TAG_LENGTH) throw new Error('The backup file is too short: it is damaged or not a Gluon backup.');
  const fh = await open(file, 'r');
  const header = Buffer.alloc(HEADER_LENGTH);
  const tag = Buffer.alloc(TAG_LENGTH);
  try {
    await fh.read(header, 0, HEADER_LENGTH, 0);
    await fh.read(tag, 0, TAG_LENGTH, size - TAG_LENGTH);
  } finally {
    await fh.close();
  }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not an encrypted Gluon backup.');
  const version = header[MAGIC.length];
  if (version !== VERSION) throw new Error(`This backup uses format version ${version}; this Gluon reads version ${VERSION}.`);
  const fileKeyId = header.subarray(MAGIC.length + 1, MAGIC.length + 9);
  if (!fileKeyId.equals(keyId(key))) {
    throw new Error(
      `This backup was encrypted with a different key (key id ${fileKeyId.toString('hex')}; ${KEY_ENV} has key id ${keyId(key).toString('hex')}).`
    );
  }
  const iv = header.subarray(MAGIC.length + 9);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  const source = createReadStream(file, { start: HEADER_LENGTH, end: size - TAG_LENGTH - 1 });
  return { source, decipher };
}

/** Make GCM's authentication failure readable. @param {any} err */
export function explainDecryptError(err) {
  if (/unable to authenticate|auth/i.test(err?.message ?? '')) {
    return new Error('The backup failed its integrity check (AES-GCM tag mismatch): the file is damaged or was changed.');
  }
  return err;
}
