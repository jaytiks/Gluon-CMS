/**
 * Text direction for rich text.
 *
 * Paragraphs and headings use `dir="auto"`: the browser picks each line's direction from its first
 * strong letter. That does not work for lists, list items and quotes: when working out an
 * element's `dir="auto"`, the browser skips children that have their own `dir`, so a list of
 * Arabic paragraphs would come out left to right, with its bullets on the wrong side. Gluon gives
 * those containers an explicit direction from their first letter instead, the same way in the
 * editor, the Svelte renderer and the HTML renderer.
 *
 * Browser-safe; no dependencies.
 */

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}]/u;
const LETTER = /\p{L}/u;

/** Node types that hold other blocks and get an explicit direction. */
export const CONTAINER_TYPES = new Set(['bulletList', 'orderedList', 'listItem', 'blockquote']);

/**
 * The direction of a piece of text, from its first letter (digits and punctuation are neutral).
 * @param {string} text
 * @returns {'rtl' | 'ltr' | undefined}  undefined when there is no letter (inherit)
 */
export function textDirection(text) {
  const m = LETTER.exec(text ?? '');
  if (!m) return undefined;
  return RTL.test(m[0]) ? 'rtl' : 'ltr';
}

/**
 * The direction of a rich text node (stored JSON), from the first letter inside it.
 * @param {any} node
 * @returns {'rtl' | 'ltr' | undefined}
 */
export function nodeDirection(node) {
  /** @type {any[]} */
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== 'object') continue;
    if (n.type === 'text' && typeof n.text === 'string') {
      const d = textDirection(n.text);
      if (d) return d;
    }
    if (Array.isArray(n.content)) for (let i = n.content.length - 1; i >= 0; i--) stack.push(n.content[i]);
  }
  return undefined;
}
