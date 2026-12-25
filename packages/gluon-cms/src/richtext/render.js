import { nodeDirection } from './direction.js';
import { isSafeHref } from './schema.js';

/**
 * Turn rich text into plain text or HTML. Browser-safe. Every piece of text is escaped and only
 * safe link targets are written, so the HTML can be inserted as is. In Svelte, prefer the
 * <RichText> component (no {@html} at all).
 */

/**
 * The text only, for excerpts, search and meta descriptions. Blocks are separated by blank lines.
 * @param {any} value
 * @param {{ maxLength?: number }} [options]  cut at a word boundary and add "…"
 */
export function richTextToPlainText(value, options = {}) {
  const blocks = [];
  const inline = (nodes) => (nodes ?? []).map((n) => (n?.type === 'hardBreak' ? '\n' : typeof n?.text === 'string' ? n.text : '')).join('');
  const visit = (nodes) => {
    for (const n of nodes ?? []) {
      if (!n || typeof n !== 'object') continue;
      if (n.type === 'paragraph' || n.type === 'heading') blocks.push(inline(n.content));
      else if (Array.isArray(n.content)) visit(n.content);
    }
  };
  visit(value?.content);
  let text = blocks.filter((b) => b.trim() !== '').join('\n\n');
  const max = options.maxLength;
  if (max && text.length > max) {
    const cut = text.slice(0, max + 1);
    const space = cut.lastIndexOf(' ');
    text = `${(space > max * 0.5 ? cut.slice(0, space) : cut.slice(0, max)).trimEnd()}…`;
  }
  return text;
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** @param {unknown} s */
export const escapeHTML = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[/** @type {keyof ESC} */ (c)]);

/**
 * @typedef {Object} HTMLOptions
 * @property {(ref: { relationTo: string, value: any }) => string | null} [internalHref]
 *   URL for a link to another document (`value` is the populated document when depth ≥ 1)
 * @property {(ref: { relationTo: string, value: any }) => string} [upload]
 *   HTML for an embedded file; by default an <img> (or a link for other files) if populated
 */

/**
 * @param {any} value
 * @param {HTMLOptions} [options]
 */
export function richTextToHTML(value, options = {}) {
  /** Lists, list items and quotes: an explicit direction (see direction.js). */
  const dir = (/** @type {any} */ n) => {
    const d = nodeDirection(n);
    return d ? ` dir="${d}"` : '';
  };
  const block = (n) => {
    if (!n || typeof n !== 'object') return '';
    const kids = () => (n.content ?? []).map(block).join('');
    switch (n.type) {
      case 'paragraph':
        return `<p dir="auto">${inline(n.content)}</p>`;
      case 'heading': {
        const level = [1, 2, 3, 4, 5, 6].includes(n.attrs?.level) ? n.attrs.level : 2;
        return `<h${level} dir="auto">${inline(n.content)}</h${level}>`;
      }
      case 'bulletList':
        return `<ul${dir(n)}>${kids()}</ul>`;
      case 'orderedList': {
        const start = Number.isInteger(n.attrs?.start) && n.attrs.start !== 1 ? ` start="${n.attrs.start}"` : '';
        return `<ol${start}${dir(n)}>${kids()}</ol>`;
      }
      case 'listItem':
        return `<li${dir(n)}>${kids()}</li>`;
      case 'blockquote':
        return `<blockquote${dir(n)}>${kids()}</blockquote>`;
      case 'horizontalRule':
        return '<hr>';
      case 'upload':
        return options.upload ? options.upload(n.attrs) : defaultUpload(n.attrs);
      default:
        return '';
    }
  };
  const inline = (nodes) => (nodes ?? []).map(text).join('');
  const text = (n) => {
    if (n?.type === 'hardBreak') return '<br>';
    if (n?.type !== 'text') return '';
    let html = escapeHTML(n.text);
    for (const m of n.marks ?? []) html = wrap(m, html);
    return html;
  };
  const wrap = (m, html) => {
    switch (m?.type) {
      case 'bold':
        return `<strong>${html}</strong>`;
      case 'italic':
        return `<em>${html}</em>`;
      case 'underline':
        return `<u>${html}</u>`;
      case 'strike':
        return `<s>${html}</s>`;
      case 'code':
        return `<code>${html}</code>`;
      case 'link':
        return isSafeHref(m.attrs?.href) ? anchor(m.attrs.href.trim(), m.attrs.newTab, html) : html;
      case 'internalLink': {
        const href = options.internalHref?.(m.attrs) ?? null;
        return href && isSafeHref(href) ? anchor(href, m.attrs.newTab, html) : html;
      }
      default:
        return html;
    }
  };
  return (value?.content ?? []).map(block).join('');
}

const anchor = (href, newTab, html) =>
  `<a href="${escapeHTML(href)}"${newTab ? ' target="_blank" rel="noopener noreferrer"' : ''}>${html}</a>`;

function defaultUpload(attrs) {
  const doc = attrs?.value;
  if (!doc || typeof doc !== 'object' || typeof doc.url !== 'string') return '';
  if (typeof doc.mimeType === 'string' && doc.mimeType.startsWith('image/')) {
    const size = doc.width && doc.height ? ` width="${doc.width}" height="${doc.height}"` : '';
    return `<figure><img src="${escapeHTML(doc.url)}" alt="${escapeHTML(doc.alt ?? '')}"${size} loading="lazy"></figure>`;
  }
  return `<p><a href="${escapeHTML(doc.url)}">${escapeHTML(doc.filename ?? 'Download')}</a></p>`;
}
