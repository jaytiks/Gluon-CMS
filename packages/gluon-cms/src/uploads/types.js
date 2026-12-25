/**
 * The file types Gluon accepts. A file's type is read from its first bytes, never from its name
 * or the type the browser claims, so only types that can be recognised from their content are
 * supported. Browser-safe (no Node APIs).
 */

/**
 * @typedef {Object} FileType
 * @property {string} mime
 * @property {string} ext        extension used for stored files
 * @property {string} label      shown in messages
 * @property {boolean} raster    a bitmap image sharp can resize
 */

/** @type {FileType[]} */
export const FILE_TYPES = [
  { mime: 'image/jpeg', ext: 'jpg', label: 'JPEG', raster: true },
  { mime: 'image/png', ext: 'png', label: 'PNG', raster: true },
  { mime: 'image/gif', ext: 'gif', label: 'GIF', raster: true },
  { mime: 'image/webp', ext: 'webp', label: 'WebP', raster: true },
  { mime: 'image/avif', ext: 'avif', label: 'AVIF', raster: true },
  { mime: 'image/svg+xml', ext: 'svg', label: 'SVG', raster: false },
  { mime: 'application/pdf', ext: 'pdf', label: 'PDF', raster: false }
];

export const FILE_TYPES_BY_MIME = new Map(FILE_TYPES.map((t) => [t.mime, t]));

/** Default allowlist for `upload: true`: raster images only (SVG can carry scripts). */
export const DEFAULT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'];

/**
 * Expand an allowlist: `image/*` means every raster image type (never SVG).
 * @param {string[]} list
 */
export function expandMimeTypes(list) {
  const out = new Set();
  for (const m of list) {
    if (m === 'image/*') {
      for (const t of FILE_TYPES) if (t.raster) out.add(t.mime);
    } else {
      out.add(m);
    }
  }
  return [...out];
}

export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable';
export const CACHE_SHORT = 'public, max-age=3600';

/** The content type of a stored file, from its extension. @param {string} filename */
export function mimeTypeOfName(filename) {
  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  return FILE_TYPES.find((t) => t.ext === ext)?.mime ?? 'application/octet-stream';
}

/** Whether a stored file is named like a resized version: `<name>-<size>-<hash>.<ext>`. */
export function isSizeName(imageSizes, filename) {
  return imageSizes.some((s) => new RegExp(`^.+-${s.name}-[0-9a-f]{8}\\.[a-z0-9]+$`).test(filename));
}

/**
 * What a storage is told about a file it stores, besides its bytes. Used by uploads, restores and
 * imports alike.
 * @param {{ key: string, mimeType?: string, isSize: boolean }} file
 */
export function putMeta({ key, mimeType, isSize }) {
  const filename = key.slice(key.lastIndexOf('/') + 1);
  const contentType = mimeType ?? mimeTypeOfName(filename);
  // Straight from the storage an SVG comes without Gluon's sandbox headers, so it must not open as
  // a page (it still shows in an <img>). Also without `publicURL`, which may be set later.
  const inline = isImage(contentType) && contentType !== 'image/svg+xml';
  return {
    contentType,
    cacheControl: isSize ? CACHE_IMMUTABLE : CACHE_SHORT, // a size's name holds a hash of the content
    contentDisposition: inline ? 'inline' : `attachment; filename="${filename}"`
  };
}

/** @param {string} mime */
export const isImage = (mime) => typeof mime === 'string' && mime.startsWith('image/');

/** A file size for people: 512 B, 1.5 KB, 20 MB. @param {number} n */
export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
}
