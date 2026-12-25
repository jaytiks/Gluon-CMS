/** The little XML that S3 answers with. No dependency: only the elements named here are read. */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** @param {string} text */
export function decodeXML(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (all, name) => {
    if (name[0] !== '#') return ENTITIES[name];
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/** The text of the first `<name>` element, or null. @param {string} xml @param {string} name */
export function element(xml, name) {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? decodeXML(match[1]) : null;
}

/**
 * One page of a ListObjectsV2 answer, or null if it is something else.
 * @param {string} xml
 */
export function parseList(xml) {
  if (!/<ListBucketResult[\s>]/.test(xml) || !xml.includes('</ListBucketResult>')) return null;
  const objects = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, item]) => ({
    key: element(item, 'Key') ?? '',
    size: Number(element(item, 'Size'))
  }));
  return {
    objects,
    truncated: element(xml, 'IsTruncated') === 'true',
    token: element(xml, 'NextContinuationToken')
  };
}
