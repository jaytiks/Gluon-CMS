import { ValidationError } from '../errors.js';
import { FILE_TYPES_BY_MIME, formatBytes, putMeta } from './types.js';
export { formatBytes };
import { sniff } from './sniff.js';
import { cleanOriginal, contentHash, imageInfo, loadSharp, placeholder, resize, warnNoSharp } from './images.js';
import { logger } from '../logging/logger.js';

/**
 * The upload pipeline: check the file, give it a safe unique name, clean and resize images, and
 * store everything. Runs before the database transaction (image work is slow); the caller
 * deletes the written keys if the transaction fails.
 */

/**
 * @typedef {Object} UploadInput
 * @property {Uint8Array | ArrayBuffer | Blob} data
 * @property {string} [name]   the original file name (only used to make a readable name)
 */

/**
 * Accept `{ data, name }`, a Blob or a File.
 * @param {any} file
 * @returns {Promise<{ bytes: Uint8Array, name: string } | null>}
 */
export async function readFileInput(file) {
  if (!file) return null;
  if (typeof Blob !== 'undefined' && file instanceof Blob) {
    return { bytes: new Uint8Array(await file.arrayBuffer()), name: /** @type {any} */ (file).name ?? 'file' };
  }
  const data = file.data;
  let bytes = null;
  if (data instanceof Uint8Array) bytes = data;
  else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (typeof Blob !== 'undefined' && data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
  if (!bytes) throw new ValidationError([{ path: 'file', message: 'file.data must be a Uint8Array, Buffer, ArrayBuffer or Blob.' }]);
  return { bytes, name: typeof file.name === 'string' ? file.name : 'file' };
}

const fileError = (message) => new ValidationError([{ path: 'file', message }]);

/**
 * Check, name, process and store a new file.
 * @param {any} cms
 * @param {any} entity      entity storage of an upload collection
 * @param {{ bytes: Uint8Array, name: string }} file
 * @param {{ focalX: number, focalY: number }} focal
 * @returns {Promise<{ fields: Record<string, any>, keys: string[] }>}
 */
export async function storeUpload(cms, entity, file, focal) {
  const upload = entity.config.upload;
  const { bytes } = file;
  if (bytes.length === 0) throw fileError('The file is empty.');
  if (bytes.length > upload.maxFileSize) {
    throw fileError(`The file is too large (${formatBytes(bytes.length)}). The limit is ${formatBytes(upload.maxFileSize)}.`);
  }
  const type = sniff(bytes);
  if (!type || !upload.mimeTypes.includes(type.mime)) {
    const allowed = upload.mimeTypes.map((m) => FILE_TYPES_BY_MIME.get(m)?.label ?? m).join(', ');
    throw fileError(`This type of file is not allowed. Allowed: ${allowed}.`);
  }

  const keys = [];
  try {
    /** @type {Record<string, any>} */
    const fields = { mimeType: type.mime, width: null, height: null, sizes: {}, placeholder: null };
    let original = bytes;
    const sharp = type.raster ? await loadSharp() : null;
    let info = null;
    if (type.raster && !sharp) warnNoSharp();
    if (sharp) {
      try {
        info = await imageInfo(sharp, bytes, upload);
        original = await cleanOriginal(sharp, bytes, type.mime, upload);
      } catch (err) {
        throw fileError(/pixel limit/i.test(String(err?.message)) ? 'The image has too many pixels.' : 'The image could not be read. It may be damaged.');
      }
      fields.width = info.width;
      fields.height = info.height;
    }
    fields.filesize = original.length;

    const stem = safeStem(file.name);
    const filename = await putUnique(cms, entity, stem, type.ext, original, type.mime);
    keys.push(keyOf(entity, filename));
    fields.filename = filename;

    if (sharp && info) {
      const { sizes, keys: sizeKeys } = await writeSizes(cms, entity, sharp, original, info, upload.imageSizes, {
        ...focal,
        sourceMime: type.mime,
        stem: filename.replace(/\.[^.]+$/, '')
      });
      keys.push(...sizeKeys);
      fields.sizes = sizes;
      if (upload.placeholder) fields.placeholder = await placeholder(sharp, original, upload.maxPixels);
    }
    return { fields, keys };
  } catch (err) {
    await deleteKeys(entity, keys);
    throw err;
  }
}

/**
 * New crops after the focal point moved. Only sizes with both width and height are cropped;
 * they get new names (the hash changes), so cached copies never go stale.
 * @param {any} cms
 * @param {any} entity
 * @param {Record<string, any>} doc  stored document (filename, sizes, width, height, mimeType)
 * @param {{ focalX: number, focalY: number }} focal
 * @returns {Promise<{ sizes: Record<string, any>, keys: string[], oldKeys: string[] } | null>}
 */
export async function recrop(cms, entity, doc, focal) {
  const upload = entity.config.upload;
  const cropped = upload.imageSizes.filter((s) => s.width && s.height && s.fit === 'cover');
  const type = FILE_TYPES_BY_MIME.get(doc.mimeType);
  if (!cropped.length || !type?.raster || !doc.filename) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;
  const stored = await storageOf(entity).get(keyOf(entity, doc.filename));
  if (!stored) return null;
  const original = new Uint8Array(await new Response(stored.body).arrayBuffer());
  const info = await imageInfo(sharp, original, upload);
  const { sizes, keys } = await writeSizes(cms, entity, sharp, original, info, cropped, {
    ...focal,
    sourceMime: doc.mimeType,
    stem: doc.filename.replace(/\.[^.]+$/, '')
  });
  const old = doc.sizes ?? {};
  const oldKeys = cropped.map((s) => old[s.name]?.filename).filter(Boolean).map((f) => keyOf(entity, f));
  /** @type {Record<string, any>} */
  const merged = { ...old };
  for (const s of cropped) {
    if (sizes[s.name]) merged[s.name] = sizes[s.name];
    else delete merged[s.name];
  }
  return { sizes: merged, keys, oldKeys: oldKeys.filter((k) => !keys.includes(k)) };
}

async function writeSizes(cms, entity, sharp, original, info, sizeList, ctx) {
  const upload = entity.config.upload;
  /** @type {Record<string, any>} */
  const sizes = {};
  const keys = [];
  try {
    for (const size of sizeList) {
      const out = await resize(sharp, original, info, size, { ...ctx, maxPixels: upload.maxPixels });
      if (!out) continue;
      const filename = `${ctx.stem}-${size.name}-${contentHash(out.bytes)}.${out.ext}`;
      const key = keyOf(entity, filename);
      try {
        await storageOf(entity).put({ key, body: out.bytes, ...putMeta({ key, mimeType: out.mime, isSize: true }) });
        keys.push(key);
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== 'EEXIST') throw err; // identical bytes: reuse
      }
      sizes[size.name] = { filename, width: out.width, height: out.height, mimeType: out.mime, filesize: out.bytes.length };
    }
    return { sizes, keys };
  } catch (err) {
    await deleteKeys(entity, keys);
    throw err;
  }
}

/** Store under the first free name: photo.jpg, photo-1.jpg, photo-2.jpg … */
async function putUnique(cms, entity, stem, ext, body, contentType) {
  const storage = storageOf(entity);
  for (let n = 0; n < 1000; n++) {
    const filename = n === 0 ? `${stem}.${ext}` : `${stem}-${n}.${ext}`;
    const key = keyOf(entity, filename);
    if (await storage.has(key)) continue;
    if (await filenameTaken(cms, entity, filename)) continue;
    try {
      await storage.put({ key, body, ...putMeta({ key, mimeType: contentType, isSize: false }) });
      return filename;
    } catch (err) {
      if (/** @type {any} */ (err)?.code === 'EEXIST') continue;
      throw err;
    }
  }
  throw new Error('Gluon: could not find a free file name.');
}

async function filenameTaken(cms, entity, filename) {
  const loc = entity.locations.get('filename');
  const n = await cms.adapter.count({
    entity,
    trash: 'include',
    where: { type: 'cond', target: { kind: 'column', table: loc.table, column: loc.column, valueType: 'scalar' }, op: 'equals', value: filename }
  });
  return n > 0;
}

/**
 * A readable, safe file name stem: "Été 2026 (final).JPG" → "ete-2026-final". Lowercase ASCII
 * letters, digits and hyphens only, so names are safe in URLs and on every file system.
 * @param {string} name
 */
export function safeStem(name) {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const stem = base
    .replace(/\.[^.]*$/, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return stem || 'file';
}

/** Every storage key of a stored document: the original and its sizes. */
export function keysOf(entity, doc) {
  if (!doc?.filename) return [];
  const keys = [keyOf(entity, doc.filename)];
  for (const s of Object.values(doc.sizes ?? {})) if (s?.filename) keys.push(keyOf(entity, s.filename));
  return keys;
}

/** @param {any} entity @param {string[]} keys */
export async function deleteKeys(entity, keys) {
  const storage = storageOf(entity);
  for (const key of keys) {
    try {
      await storage.delete(key);
    } catch (err) {
      logger.error(`Gluon: could not delete stored file ${key}:`, err);
    }
  }
}

export const keyOf = (entity, filename) => `${entity.slug}/${filename}`;
export const storageOf = (entity) => entity.config.upload.storage;

