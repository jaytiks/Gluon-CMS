import { Forbidden, NotFound } from '../errors.js';
import { keyOf } from './files.js';
import { CACHE_IMMUTABLE, CACHE_SHORT, FILE_TYPES } from './types.js';
import { fileInfo } from './groups.js';

const FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,250}$/;

/**
 * Serve a stored file of an upload collection, if the caller may read the document it belongs to.
 * Files the caller cannot read are "not found", so their names are not confirmed.
 *
 * @param {any} cms
 * @param {any} entity
 * @param {string} filename
 * @param {Request} request
 * @param {any} user
 * @returns {Promise<Response>}
 */
export async function serveFile(cms, entity, filename, request, user) {
  if (!FILENAME_RE.test(filename) || filename.includes('..')) throw new NotFound('Not found.');
  const found = await findOwner(cms, entity, filename, user);
  if (!found) throw new NotFound('Not found.');
  const { doc, mimeType, isSize } = found;

  const publicRead = user ? (await findOwner(cms, entity, filename, null)) !== null : true;
  const cacheControl = !publicRead
    ? 'private, max-age=0, must-revalidate'
    : isSize
      ? CACHE_IMMUTABLE // the name holds a hash of the content
      : CACHE_SHORT;

  const storage = entity.config.upload.storage;
  const key = keyOf(entity, filename);
  const head = await fileInfo(storage, key);
  if (!head) throw new NotFound('Not found.');
  const total = head.totalSize;

  /** @type {Record<string, string>} */
  const headers = {
    'content-type': mimeType,
    'cache-control': cacheControl,
    'accept-ranges': 'bytes'
  };
  if (head.etag) headers.etag = head.etag;
  if (head.lastModified) headers['last-modified'] = head.lastModified.toUTCString();
  if (mimeType === 'image/svg+xml') {
    // SVG can contain scripts: never let it run as a page of this site.
    headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    headers['content-disposition'] = 'inline';
  } else if (mimeType.startsWith('image/')) {
    headers['content-disposition'] = 'inline';
  } else {
    headers['content-disposition'] = `attachment; filename="${filename}"`;
  }

  if (head.etag && request.headers.get('if-none-match') === head.etag) {
    return new Response(null, { status: 304, headers });
  }

  let range = null;
  const rangeHeader = request.headers.get('range');
  if (rangeHeader && total > 0) {
    range = parseRange(rangeHeader, total);
    if (!range) {
      return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${total}` } });
    }
  }
  if (request.method === 'HEAD') {
    headers['content-length'] = String(range ? range.end - range.start + 1 : total);
    return new Response(null, { status: range ? 206 : 200, headers });
  }
  const file = await storage.get(key, range ?? undefined);
  if (!file) throw new NotFound('Not found.');
  headers['content-length'] = String(file.size);
  if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${total}`;
  void doc;
  return new Response(file.body, { status: range ? 206 : 200, headers });
}

/**
 * The document a file name belongs to (the original, or one of its sizes), as `user` sees it.
 * @returns {Promise<null | { doc: any, mimeType: string, isSize: boolean }>}
 */
async function findOwner(cms, entity, filename, user) {
  try {
    return await lookup(cms, entity, filename, user);
  } catch (err) {
    if (err instanceof Forbidden) return null;
    throw err;
  }
}

async function lookup(cms, entity, filename, user) {
  const base = { collection: entity.slug, user, depth: 0, limit: 1, select: { filename: true, mimeType: true, sizes: true } };
  const { docs } = await cms.find({ ...base, where: { filename: { equals: filename } } });
  if (docs[0]) return { doc: docs[0], mimeType: docs[0].mimeType, isSize: false };

  // A size is named <original without extension>-<size>-<hash>.<ext>: find the original by
  // its exact name (any known extension), then check the size really is this file.
  for (const size of entity.config.upload.imageSizes) {
    const m = new RegExp(`^(.+)-${size.name}-[0-9a-f]{8}\\.[a-z0-9]+$`).exec(filename);
    if (!m) continue;
    const originals = FILE_TYPES.map((t) => `${m[1]}.${t.ext}`);
    const { docs: candidates } = await cms.find({ ...base, limit: originals.length, where: { filename: { in: originals } } });
    const doc = candidates.find((d) => d.sizes?.[size.name]?.filename === filename);
    if (doc) return { doc, mimeType: doc.sizes[size.name].mimeType, isSize: true };
  }
  return null;
}

/** One `bytes=start-end` range (or `start-`, or `-suffix`). Multiple ranges are not supported. */
function parseRange(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start;
  let end;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  }
  if (start > end || start >= total) return null;
  return { start, end };
}
