import { keyOf } from './files.js';

/**
 * Add `url` to an upload document and to each of its sizes. Files are served by the REST API
 * (`/api/<collection>/file/<name>`, read access applies) unless the storage adapter has public
 * URLs (a CDN or public bucket).
 * @param {any} cms
 * @param {any} entity
 * @param {Record<string, any>} doc  mutated
 */
export function addFileURLs(cms, entity, doc) {
  if (!doc || typeof doc !== 'object') return doc;
  const urlOf = (filename) => {
    const direct = entity.config.upload.storage.publicURL?.(keyOf(entity, filename));
    if (direct) return direct;
    const base = (cms.config.serverURL ?? '').replace(/\/$/, '');
    return `${base}${cms.config.routes.api}/${entity.slug}/file/${encodeURIComponent(filename)}`;
  };
  if (typeof doc.filename === 'string' && doc.filename) doc.url = urlOf(doc.filename);
  if (doc.sizes && typeof doc.sizes === 'object') {
    for (const size of Object.values(doc.sizes)) {
      if (size && typeof size.filename === 'string') size.url = urlOf(size.filename);
    }
  }
  return doc;
}
