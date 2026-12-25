import { createHash } from 'node:crypto';
import { logger } from '../logging/logger.js';

/**
 * Image processing with sharp (an optional dependency). Without sharp, uploads still work:
 * files are stored as uploaded, with no resized versions.
 */

/** @type {Promise<any> | null} */
let sharpPromise = null;
let warned = false;

/** @returns {Promise<any | null>} the sharp function, or null if it is not installed */
export function loadSharp() {
  sharpPromise ??= import('sharp').then((m) => m.default ?? m).catch(() => null);
  return sharpPromise;
}

export function warnNoSharp() {
  if (warned) return;
  warned = true;
  logger.warn('Gluon: "sharp" is not installed, so images are stored as uploaded (no resized versions, metadata kept). Run `npm install sharp`.');
}

const OUTPUT = {
  'image/jpeg': { format: 'jpeg', options: { quality: 90, mozjpeg: true } },
  'image/png': { format: 'png', options: { compressionLevel: 9 } },
  'image/webp': { format: 'webp', options: { quality: 90 } },
  'image/avif': { format: 'avif', options: { quality: 70 } },
  'image/gif': { format: 'gif', options: {} }
};
const SIZE_FORMATS = {
  webp: { mime: 'image/webp', ext: 'webp', options: { quality: 80 } },
  avif: { mime: 'image/avif', ext: 'avif', options: { quality: 55 } },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', options: { quality: 82, mozjpeg: true } },
  png: { mime: 'image/png', ext: 'png', options: { compressionLevel: 9 } }
};

/**
 * Read an image's dimensions, upright (after EXIF orientation).
 * @param {any} sharp
 * @param {Uint8Array} bytes
 * @param {{ maxPixels: number }} limits
 */
export async function imageInfo(sharp, bytes, limits) {
  const meta = await sharp(bytes, { limitInputPixels: limits.maxPixels }).metadata();
  const swap = (meta.orientation ?? 1) >= 5;
  const pageHeight = meta.pageHeight && meta.pages > 1 ? meta.pageHeight : meta.height;
  return {
    width: swap ? pageHeight : meta.width,
    height: swap ? meta.width : pageHeight,
    animated: (meta.pages ?? 1) > 1
  };
}

/**
 * The original, upright and with its metadata (EXIF, GPS, camera details) removed. Animated
 * GIFs are kept as uploaded: GIF has no EXIF, and re-encoding would lose quality.
 * @param {any} sharp
 * @param {Uint8Array} bytes
 * @param {string} mime
 * @param {{ maxPixels: number }} limits
 * @returns {Promise<Uint8Array>}
 */
export async function cleanOriginal(sharp, bytes, mime, limits) {
  if (mime === 'image/gif') return bytes;
  const out = OUTPUT[mime];
  if (!out) return bytes;
  return sharp(bytes, { limitInputPixels: limits.maxPixels }).autoOrient()[out.format](out.options).toBuffer();
}

/**
 * One resized version.
 * @param {any} sharp
 * @param {Uint8Array} bytes   the cleaned original
 * @param {{ width: number, height: number, animated: boolean }} info
 * @param {{ name: string, width?: number, height?: number, fit: 'cover' | 'inside', format: string }} size
 * @param {{ focalX: number, focalY: number, sourceMime: string, maxPixels: number }} ctx
 * @returns {Promise<null | { bytes: Uint8Array, width: number, height: number, mime: string, ext: string }>}
 *   null when the original is too small for this size (images are never enlarged)
 */
export async function resize(sharp, bytes, info, size, ctx) {
  const format = size.format === 'original' ? formatOf(ctx.sourceMime) : SIZE_FORMATS[size.format];
  if (!format) return null;
  const input = () => sharp(bytes, { limitInputPixels: ctx.maxPixels, animated: info.animated });
  let pipeline;
  let width;
  let height;
  if (size.width && size.height && size.fit === 'cover' && info.animated) {
    // Frames of an animation are cropped from the centre.
    if (Math.max(size.width / info.width, size.height / info.height) > 1) return null;
    pipeline = input().resize(size.width, size.height, { fit: 'cover' });
    width = size.width;
    height = size.height;
  } else if (size.width && size.height && size.fit === 'cover') {
    const scale = Math.max(size.width / info.width, size.height / info.height);
    if (scale > 1) return null;
    const sw = Math.max(size.width, Math.round(info.width * scale));
    const sh = Math.max(size.height, Math.round(info.height * scale));
    // Crop a window of the wanted size centred on the focal point, kept inside the image.
    const left = clamp(Math.round((ctx.focalX / 100) * sw - size.width / 2), 0, sw - size.width);
    const top = clamp(Math.round((ctx.focalY / 100) * sh - size.height / 2), 0, sh - size.height);
    pipeline = input().resize(sw, sh).extract({ left, top, width: size.width, height: size.height });
    width = size.width;
    height = size.height;
  } else {
    const scale = Math.min(size.width ? size.width / info.width : Infinity, size.height ? size.height / info.height : Infinity);
    if (scale >= 1) return null;
    width = Math.max(1, Math.round(info.width * scale));
    height = Math.max(1, Math.round(info.height * scale));
    pipeline = input().resize(width, height);
  }
  const out = await pipeline[format.sharp ?? formatName(format.mime)](format.options).toBuffer();
  return { bytes: out, width, height, mime: format.mime, ext: format.ext };
}

/**
 * A tiny blurred preview as a data URL (about 200 bytes), shown while the real image loads.
 * @param {any} sharp
 * @param {Uint8Array} bytes
 * @param {number} maxPixels
 */
export async function placeholder(sharp, bytes, maxPixels) {
  const out = await sharp(bytes, { limitInputPixels: maxPixels }).resize(16, 16, { fit: 'inside' }).webp({ quality: 40 }).toBuffer();
  return `data:image/webp;base64,${Buffer.from(out).toString('base64')}`;
}

/** First 8 hex characters of the SHA-256 of the content: changes whenever the bytes change. */
export function contentHash(bytes) {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 8);
}

function formatOf(mime) {
  const entry = Object.values(SIZE_FORMATS).find((f) => f.mime === mime);
  if (entry) return entry;
  if (mime === 'image/gif') return { mime: 'image/gif', ext: 'gif', options: {} };
  return SIZE_FORMATS.webp;
}

function formatName(mime) {
  return { 'image/webp': 'webp', 'image/avif': 'avif', 'image/jpeg': 'jpeg', 'image/png': 'png', 'image/gif': 'gif' }[mime];
}

const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(min, max));

export const SIZE_FORMAT_NAMES = [...Object.keys(SIZE_FORMATS), 'original'];
