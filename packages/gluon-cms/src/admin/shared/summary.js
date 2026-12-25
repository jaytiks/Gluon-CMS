/**
 * How the panel shows a linked document (title, and a thumbnail for files). Browser-safe: the
 * server uses it for the edit view and the search action, the browser for files just uploaded.
 *
 * A linked document in the trash has `trashed: true`, an empty title and nothing else.
 *
 * @typedef {{ id: string, relationTo: string, title: string, filename?: string, mimeType?: string,
 *   url?: string, thumbnail?: string | null, width?: number | null, height?: number | null,
 *   trashed?: boolean }} RelatedSummary
 */

/**
 * @param {{ slug: string, useAsTitle: string, upload: boolean }} collection
 * @param {any} doc
 * @returns {RelatedSummary}
 */
export function summarizeDoc(collection, doc) {
  const raw = collection.useAsTitle && collection.useAsTitle !== 'id' ? doc[collection.useAsTitle] : null;
  /** @type {RelatedSummary} */
  const out = {
    id: doc.id,
    relationTo: collection.slug,
    title: typeof raw === 'string' && raw.trim() ? raw : String(raw ?? doc.id)
  };
  if (collection.upload) {
    out.filename = doc.filename;
    out.mimeType = doc.mimeType;
    out.url = doc.url;
    out.width = doc.width ?? null;
    out.height = doc.height ?? null;
    out.thumbnail = thumbnailOf(doc);
  }
  return out;
}

/** The smallest resized version at least 160px wide, else the original if it is an image. */
function thumbnailOf(doc) {
  const sizes = Object.values(doc.sizes ?? {})
    .filter((s) => s?.url && s.width)
    .sort((a, b) => a.width - b.width);
  const pick = sizes.find((s) => s.width >= 160) ?? sizes.at(-1);
  if (pick) return pick.url;
  return typeof doc.mimeType === 'string' && doc.mimeType.startsWith('image/') ? doc.url : null;
}

/** Key of a summary in the related map. */
export const relatedKey = (/** @type {string} */ slug, /** @type {string} */ id) => `${slug}:${id}`;
