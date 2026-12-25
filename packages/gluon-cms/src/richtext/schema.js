/**
 * The rich text format: ProseMirror JSON as Tiptap writes it, limited to the features a field
 * enables. Browser-safe: the admin editor, the server's validation and the renderers share it.
 *
 *   { type: 'doc', content: [
 *     { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Water' }] },
 *     { type: 'paragraph', content: [
 *       { type: 'text', text: 'See ' },
 *       { type: 'text', text: 'our range', marks: [{ type: 'internalLink', attrs: { relationTo: 'products', value: '0193…' } }] }
 *     ] },
 *     { type: 'upload', attrs: { relationTo: 'media', value: '0193…' } }
 *   ] }
 */

/**
 * @typedef {Object} RichTextFeatures
 * @property {number[]} headings        allowed heading levels (empty: none)
 * @property {boolean} bold
 * @property {boolean} italic
 * @property {boolean} underline
 * @property {boolean} strike
 * @property {boolean} code
 * @property {boolean} lists
 * @property {boolean} blockquote
 * @property {boolean} horizontalRule
 * @property {boolean} links            links to URLs
 * @property {string[]} internalLinks   collections editors can link to
 * @property {string[]} uploads         upload collections whose files can be placed in the text
 */

/** @type {RichTextFeatures} */
export const DEFAULT_FEATURES = {
  headings: [2, 3, 4],
  bold: true,
  italic: true,
  underline: true,
  strike: true,
  code: false,
  lists: true,
  blockquote: true,
  horizontalRule: true,
  links: true,
  internalLinks: [],
  uploads: []
};

export const FEATURE_KEYS = Object.keys(DEFAULT_FEATURES);
const MARKS = ['bold', 'italic', 'underline', 'strike', 'code'];

const LIMITS = { depth: 24, nodes: 50_000, text: 1_000_000 };

/**
 * Is this a safe link target? http(s), mailto, tel, or a relative URL. Never javascript:,
 * data: or any other scheme (also when disguised with whitespace or control characters).
 * @param {unknown} href
 */
export function isSafeHref(href) {
  if (typeof href !== 'string' || href.length === 0 || href.length > 2048) return false;
  const value = href.trim();
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  // Relative. `//host` leaves the site, and browsers read a backslash as a slash.
  if (!scheme) return !/^[\\/]{2}/.test(value);
  return ['http', 'https', 'mailto', 'tel'].includes(scheme[1].toLowerCase());
}

/**
 * Rebuild a rich text value keeping only what the features allow, with only known attributes.
 * Anything that cannot be kept is left for validation to report (it is returned unchanged).
 * @param {unknown} value
 * @param {RichTextFeatures} features
 */
export function cleanRichText(value, features) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || /** @type {any} */ (value).type !== 'doc') return value;
  try {
    return cleanNode(value, features, 0);
  } catch {
    return value;
  }
}

function cleanNode(node, features, depth) {
  if (depth > LIMITS.depth) throw new Error('too deep');
  /** @type {Record<string, any>} */
  const out = { type: node.type };
  const attrs = cleanAttrs(node.type, node.attrs);
  if (attrs) out.attrs = attrs;
  if (node.type === 'text') {
    out.text = node.text;
    if (Array.isArray(node.marks) && node.marks.length) {
      out.marks = node.marks.map((m) => {
        /** @type {Record<string, any>} */
        const mark = { type: m?.type };
        const a = cleanMarkAttrs(m?.type, m?.attrs);
        if (a) mark.attrs = a;
        return mark;
      });
    }
  }
  if (Array.isArray(node.content)) out.content = node.content.map((c) => cleanNode(c, features, depth + 1));
  return out;
}

function cleanAttrs(type, attrs) {
  if (!attrs || typeof attrs !== 'object') return null;
  if (type === 'heading') return { level: attrs.level };
  if (type === 'orderedList') return attrs.start !== undefined && attrs.start !== 1 ? { start: attrs.start } : null;
  if (type === 'upload') return { relationTo: attrs.relationTo, value: refId(attrs.value) };
  return null;
}

function cleanMarkAttrs(type, attrs) {
  if (!attrs || typeof attrs !== 'object') return null;
  if (type === 'link') {
    /** @type {Record<string, any>} */
    const a = { href: typeof attrs.href === 'string' ? attrs.href.trim() : attrs.href };
    if (attrs.newTab === true || attrs.target === '_blank') a.newTab = true;
    return a;
  }
  if (type === 'internalLink') {
    /** @type {Record<string, any>} */
    const a = { relationTo: attrs.relationTo, value: refId(attrs.value) };
    if (attrs.newTab === true) a.newTab = true;
    return a;
  }
  return null;
}

/** A populated document or an id → the id. */
const refId = (v) => (v && typeof v === 'object' ? v.id : v);

/**
 * Check a rich text value against the features. Returns true or a message.
 * @param {unknown} value
 * @param {RichTextFeatures} features
 * @returns {true | string}
 */
export function checkRichText(value, features) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || /** @type {any} */ (value).type !== 'doc') {
    return 'Must be a rich text document.';
  }
  const count = { nodes: 0, text: 0 };
  const problem = checkBlocks(/** @type {any} */ (value).content ?? [], features, 1, count, 'doc');
  return problem ?? true;
}

const BLOCKS = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote', 'horizontalRule', 'upload']);

function checkBlocks(list, features, depth, count, parent) {
  if (!Array.isArray(list)) return `The content of ${parent} must be a list.`;
  if (depth > LIMITS.depth) return 'The text is nested too deeply.';
  for (const node of list) {
    if (++count.nodes > LIMITS.nodes) return 'The text is too long.';
    if (!node || typeof node !== 'object') return 'The text contains an invalid element.';
    const t = node.type;
    if (!BLOCKS.has(t)) return `"${t}" is not allowed here.`;
    let p = null;
    switch (t) {
      case 'paragraph':
        p = checkInline(node.content ?? [], features, count);
        break;
      case 'heading':
        if (!features.headings.includes(node.attrs?.level)) return `Heading level ${node.attrs?.level} is not allowed here.`;
        p = checkInline(node.content ?? [], features, count);
        break;
      case 'bulletList':
      case 'orderedList':
        if (!features.lists) return 'Lists are not allowed here.';
        if (t === 'orderedList' && node.attrs?.start !== undefined && (!Number.isInteger(node.attrs.start) || node.attrs.start < 0)) {
          return 'A numbered list must start at a whole number.';
        }
        if (!Array.isArray(node.content) || node.content.length === 0) return 'A list needs at least one item.';
        for (const item of node.content) {
          if (item?.type !== 'listItem') return 'Lists can only contain list items.';
          if (++count.nodes > LIMITS.nodes) return 'The text is too long.';
          p = checkBlocks(item.content ?? [], features, depth + 2, count, 'a list item');
          if (p) return p;
        }
        break;
      case 'blockquote':
        if (!features.blockquote) return 'Quotes are not allowed here.';
        p = checkBlocks(node.content ?? [], features, depth + 1, count, 'a quote');
        break;
      case 'horizontalRule':
        if (!features.horizontalRule) return 'Dividers are not allowed here.';
        if (node.content?.length) return 'A divider cannot contain anything.';
        break;
      case 'upload':
        if (!features.uploads.includes(node.attrs?.relationTo)) return 'Images and files are not allowed here.';
        if (typeof node.attrs?.value !== 'string' || !node.attrs.value) return 'An image or file in the text is missing its document.';
        break;
    }
    if (p) return p;
  }
  return null;
}

function checkInline(list, features, count) {
  if (!Array.isArray(list)) return 'The text contains an invalid paragraph.';
  for (const node of list) {
    if (++count.nodes > LIMITS.nodes) return 'The text is too long.';
    if (node?.type === 'hardBreak') continue;
    if (node?.type !== 'text') return `"${node?.type}" is not allowed inside a paragraph.`;
    if (typeof node.text !== 'string' || node.text === '') return 'The text contains an empty text node.';
    count.text += node.text.length;
    if (count.text > LIMITS.text) return 'The text is too long.';
    for (const mark of node.marks ?? []) {
      const p = checkMark(mark, features);
      if (p) return p;
    }
  }
  return null;
}

function checkMark(mark, features) {
  const t = mark?.type;
  if (MARKS.includes(t)) return features[t] ? null : `${t[0].toUpperCase()}${t.slice(1)} text is not allowed here.`;
  if (t === 'link') {
    if (!features.links) return 'Links are not allowed here.';
    if (!isSafeHref(mark.attrs?.href)) return 'Links must start with http://, https://, mailto: or tel:, or be a path on this site.';
    return null;
  }
  if (t === 'internalLink') {
    if (!features.internalLinks.includes(mark.attrs?.relationTo)) return 'Links to that kind of document are not allowed here.';
    if (typeof mark.attrs?.value !== 'string' || !mark.attrs.value) return 'A link in the text is missing its document.';
    return null;
  }
  return `"${t}" formatting is not allowed here.`;
}

/**
 * Every reference to another document in a rich text value: internal links and uploads.
 * @param {unknown} value
 * @returns {Array<{ relationTo: string, value: string, holder: Record<string, any> }>}  holder: the attrs object
 */
export function richTextRefs(value) {
  const out = [];
  const visit = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > LIMITS.depth + 2) return;
    if (node.type === 'upload' && node.attrs?.relationTo) out.push({ relationTo: node.attrs.relationTo, value: refId(node.attrs.value), holder: node.attrs });
    if (node.type === 'text') {
      for (const m of node.marks ?? []) {
        if (m?.type === 'internalLink' && m.attrs?.relationTo) out.push({ relationTo: m.attrs.relationTo, value: refId(m.attrs.value), holder: m.attrs });
      }
    }
    if (Array.isArray(node.content)) for (const c of node.content) visit(c, depth + 1);
  };
  visit(value, 0);
  return out.filter((r) => typeof r.value === 'string' && r.value);
}

/**
 * Remove references to a deleted document: its upload nodes go, its links become plain text.
 * @param {any} value
 * @param {string} relationTo
 * @param {string} id
 */
export function removeRichTextRef(value, relationTo, id) {
  const visit = (node) => {
    if (!node || typeof node !== 'object') return node;
    const out = { ...node };
    if (Array.isArray(node.content)) {
      out.content = node.content
        .filter((c) => !(c?.type === 'upload' && c.attrs?.relationTo === relationTo && refId(c.attrs.value) === id))
        .map(visit);
    }
    if (node.type === 'text' && Array.isArray(node.marks)) {
      const marks = node.marks.filter((m) => !(m?.type === 'internalLink' && m.attrs?.relationTo === relationTo && refId(m.attrs.value) === id));
      if (marks.length) out.marks = marks;
      else delete out.marks;
    }
    return out;
  };
  return visit(value);
}
