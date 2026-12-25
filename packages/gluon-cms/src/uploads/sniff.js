import { FILE_TYPES_BY_MIME } from './types.js';

/**
 * Identify a file from its first bytes ("magic numbers").
 * @param {Uint8Array} bytes
 * @returns {import('./types.js').FileType | null}
 */
export function sniff(bytes) {
  const b = bytes;
  const at = (offset, ...values) => values.every((v, i) => b[offset + i] === v);
  const ascii = (offset, text) => at(offset, ...[...text].map((c) => c.charCodeAt(0)));
  let mime = null;

  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) mime = 'image/jpeg';
  else if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) mime = 'image/png';
  else if (b.length >= 6 && (ascii(0, 'GIF87a') || ascii(0, 'GIF89a'))) mime = 'image/gif';
  else if (b.length >= 12 && ascii(0, 'RIFF') && ascii(8, 'WEBP')) mime = 'image/webp';
  else if (b.length >= 12 && ascii(4, 'ftyp') && isAvifBrand(b)) mime = 'image/avif';
  else if (b.length >= 5 && ascii(0, '%PDF-')) mime = 'application/pdf';
  else if (looksLikeSvg(b)) mime = 'image/svg+xml';

  return mime ? (FILE_TYPES_BY_MIME.get(mime) ?? null) : null;
}

/** ISO-BMFF: the major brand or one of the compatible brands is avif/avis. */
function isAvifBrand(b) {
  const size = Math.min((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3], b.length, 64);
  for (let i = 8; i + 4 <= size; i += 4) {
    if (i === 12) continue; // minor version
    const brand = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    if (brand === 'avif' || brand === 'avis') return true;
  }
  return false;
}

/** Text that starts (after an optional BOM, XML declaration, comments and doctype) with <svg. */
function looksLikeSvg(b) {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(0, 4096)).replace(/^\uFEFF/, '');
  const rest = head
    .replace(/^\s*<\?xml[\s\S]*?\?>/, '')
    .replace(/^(\s*<!--[\s\S]*?-->)*/, '')
    .replace(/^\s*<!DOCTYPE\s+svg[\s\S]*?>/i, '')
    .replace(/^(\s*<!--[\s\S]*?-->)*/, '');
  return /^\s*<svg[\s>]/i.test(rest);
}
