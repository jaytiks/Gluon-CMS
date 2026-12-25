import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * A minimal POSIX ustar writer and reader: regular files only, enough for backups that standard
 * `tar` can list and unpack (unencrypted backups are plain .tar files).
 */
const BLOCK = 512;
const MAX_OCTAL_SIZE = 8 ** 11 - 1;

/**
 * Split a path into ustar's `prefix` (155 bytes) and `name` (100 bytes) fields.
 * @param {string} name
 */
function splitName(name) {
  if (Buffer.byteLength(name) <= 100) return { prefix: '', name };
  for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
    const prefix = name.slice(0, i);
    const rest = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100) return { prefix, name: rest };
  }
  throw new Error(`Path too long for a backup archive: ${name}`);
}

/** @param {Buffer} buf @param {number} offset @param {number} length @param {number} value */
function writeOctal(buf, offset, length, value) {
  buf.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii');
}

/**
 * @param {string} name
 * @param {number} size
 * @param {number} mtime  seconds
 */
export function header(name, size, mtime) {
  const buf = Buffer.alloc(BLOCK);
  const parts = splitName(name);
  buf.write(parts.name, 0, 100, 'utf8');
  writeOctal(buf, 100, 8, 0o600);
  writeOctal(buf, 108, 8, 0);
  writeOctal(buf, 116, 8, 0);
  if (size <= MAX_OCTAL_SIZE) writeOctal(buf, 124, 12, size);
  else {
    // GNU base-256 for files of 8 GiB and more.
    buf[124] = 0x80;
    buf.writeBigUInt64BE(BigInt(size), 128);
  }
  writeOctal(buf, 136, 12, Math.floor(mtime));
  buf.fill(0x20, 148, 156); // checksum is computed with this field as spaces
  buf.write('0', 156, 1, 'ascii');
  buf.write('ustar\0', 257, 6, 'ascii');
  buf.write('00', 263, 2, 'ascii');
  buf.write(parts.prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of buf) sum += b;
  buf.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return buf;
}

/**
 * @typedef {Object} OpenedFile
 * @property {number} size
 * @property {AsyncIterable<Uint8Array>} body
 * @property {number} [mtime]  seconds
 *
 * @typedef {Object} TarInput   one of `file`, `data` or `open`
 * @property {string} name
 * @property {string} [file]
 * @property {Buffer} [data]
 * @property {() => Promise<OpenedFile | null>} [open]  called when its turn comes; null leaves the
 *   entry out
 * @typedef {{ size: number, sha256: string }} FileRecord
 */

/**
 * Yield the bytes of a tar archive. Each entry's size and SHA-256 are recorded in `records` as
 * it is written. `entries` may be an async iterable, so later entries (the manifest) can depend
 * on the records of earlier ones.
 * @param {AsyncIterable<TarInput> | Iterable<TarInput>} entries
 * @param {Record<string, FileRecord>} records
 */
export async function* tarStream(entries, records) {
  for await (const entry of entries) {
    const hash = createHash('sha256');
    let size = 0;
    if (entry.data) {
      size = entry.data.length;
      yield header(entry.name, size, Date.now() / 1000);
      hash.update(entry.data);
      yield entry.data;
    } else if (entry.file) {
      const info = await stat(entry.file);
      size = info.size;
      yield header(entry.name, size, info.mtimeMs / 1000);
      let read = 0;
      for await (const chunk of createReadStream(entry.file, { end: Math.max(0, size - 1) })) {
        if (size === 0) break;
        read += chunk.length;
        hash.update(chunk);
        yield chunk;
      }
      if (read !== size) throw new Error(`${entry.file} changed size while it was being backed up.`);
    } else if (entry.open) {
      const opened = await entry.open();
      if (!opened) continue;
      size = opened.size;
      // The size is written before the bytes, so it has to be known and to be right.
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`The size of ${entry.name} is not known.`);
      yield header(entry.name, size, opened.mtime ?? Date.now() / 1000);
      let read = 0;
      for await (const chunk of opened.body) {
        read += chunk.length;
        if (read > size) break;
        hash.update(chunk);
        yield chunk;
      }
      if (read !== size) throw new Error(`${entry.name} is not the size it was said to be (${size} bytes): it changed or was cut off.`);
    } else throw new Error(`Tar entry ${entry.name} has no content.`);
    const pad = (BLOCK - (size % BLOCK)) % BLOCK;
    if (pad) yield Buffer.alloc(pad);
    records[entry.name] = { size, sha256: hash.digest('hex') };
  }
  yield Buffer.alloc(BLOCK * 2);
}

/** @param {Buffer} buf @param {number} offset @param {number} length */
function readString(buf, offset, length) {
  const s = buf.subarray(offset, offset + length);
  const end = s.indexOf(0);
  return s.subarray(0, end === -1 ? length : end).toString('utf8');
}

/** @param {Buffer} buf @param {number} offset @param {number} length */
function readNumber(buf, offset, length) {
  if (buf[offset] & 0x80) {
    let n = 0n;
    for (let i = offset + 1; i < offset + length; i++) n = (n << 8n) | BigInt(buf[i]);
    return Number(n);
  }
  const s = readString(buf, offset, length).trim();
  if (!/^[0-7]*$/.test(s)) throw new Error('Damaged archive: bad number in a header.');
  return s ? parseInt(s, 8) : 0;
}

/**
 * Unpack a tar stream into `dest`. Only regular files are accepted, and every name must pass
 * `allow` (callers restrict names to the shapes they expect), so a crafted archive cannot write
 * outside `dest`.
 * @param {AsyncIterable<Buffer>} source
 * @param {string} dest
 * @param {(name: string) => boolean} allow
 * @returns {Promise<Record<string, FileRecord>>}
 */
export async function extractTar(source, dest, allow) {
  /** @type {Record<string, FileRecord>} */
  const records = {};
  const root = path.resolve(dest);
  let buf = Buffer.alloc(0);
  /** @type {{ name: string, remaining: number, pad: number, fh: import('node:fs/promises').FileHandle, hash: import('node:crypto').Hash, size: number } | null} */
  let current = null;
  let ended = false;

  const finishEntry = async () => {
    if (!current) return;
    await current.fh.close();
    records[current.name] = { size: current.size, sha256: current.hash.digest('hex') };
    current = null;
  };

  try {
    for await (const chunk of source) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
      while (buf.length) {
        if (ended) {
          buf = Buffer.alloc(0);
          break;
        }
        if (current) {
          if (current.remaining > 0) {
            const take = Math.min(current.remaining, buf.length);
            const part = buf.subarray(0, take);
            current.hash.update(part);
            await current.fh.write(part);
            current.remaining -= take;
            buf = buf.subarray(take);
            continue;
          }
          if (buf.length < current.pad) break;
          buf = buf.subarray(current.pad);
          await finishEntry();
          continue;
        }
        if (buf.length < BLOCK) break;
        const block = buf.subarray(0, BLOCK);
        buf = buf.subarray(BLOCK);
        if (block.every((b) => b === 0)) {
          ended = true;
          continue;
        }
        let sum = 0;
        for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i];
        if (readNumber(block, 148, 8) !== sum) throw new Error('Damaged archive: header checksum mismatch.');
        const type = String.fromCharCode(block[156] || 0x30);
        if (type !== '0') throw new Error('Unexpected entry type in the backup archive (only regular files are allowed).');
        const prefix = readString(block, 345, 155);
        const name = prefix ? `${prefix}/${readString(block, 0, 100)}` : readString(block, 0, 100);
        if (!allow(name) || name.split('/').some((p) => p === '..' || p === '.' || p === '') || records[name]) {
          throw new Error(`Unexpected file in the backup archive: ${JSON.stringify(name)}`);
        }
        const target = path.resolve(root, name);
        if (!target.startsWith(root + path.sep)) throw new Error(`Unexpected file in the backup archive: ${JSON.stringify(name)}`);
        await mkdir(path.dirname(target), { recursive: true });
        const size = readNumber(block, 124, 12);
        current = {
          name,
          size,
          remaining: size,
          pad: (BLOCK - (size % BLOCK)) % BLOCK,
          fh: await open(target, 'wx', 0o600),
          hash: createHash('sha256')
        };
      }
    }
    if (current && current.remaining === 0 && buf.length >= current.pad) await finishEntry();
    if (current || !ended) throw new Error('The backup archive is incomplete (it ends early).');
  } finally {
    if (current) await current.fh.close().catch(() => {});
  }
  return records;
}
