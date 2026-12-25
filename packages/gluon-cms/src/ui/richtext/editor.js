import { cleanRichText } from '../../richtext/schema.js';
import { CONTAINER_TYPES, textDirection } from '../../richtext/direction.js';

/**
 * The Tiptap editor behind rich text fields, set up from the field's features. Loaded only in
 * the browser, when a rich text field is shown, so pages without one never download it.
 *
 * Gluon stores `{ href, newTab }` on links; Tiptap's Link keeps `target`. `toEditor` converts
 * on the way in, and `cleanRichText` (shared with the server) on the way out.
 */

/**
 * @param {{
 *   element: HTMLElement,
 *   value: any,
 *   features: import('../../richtext/schema.js').RichTextFeatures,
 *   editable: boolean,
 *   attributes: Record<string, string>,
 *   summary: (relationTo: string, id: string) => { title: string, thumbnail?: string | null, trashed?: boolean } | undefined,
 *   embeddedLabel: (title: string) => string,
 *   onchange: (value: any) => void,
 *   ontransaction: () => void
 * }} options
 */
export async function createEditor(options) {
  const [{ Editor, Extension, Mark, Node, mergeAttributes }, { StarterKit }, { Plugin, PluginKey }, { Decoration, DecorationSet }] =
    await Promise.all([import('@tiptap/core'), import('@tiptap/starter-kit'), import('@tiptap/pm/state'), import('@tiptap/pm/view')]);
  const { features } = options;

  /**
   * Text direction, as on the site (see richtext/direction.js): `dir="auto"` on paragraphs and
   * headings, and lists, list items and quotes take the direction of their first letter. Shown
   * with decorations, so nothing about direction is stored.
   * @param {any} doc
   */
  const directions = (doc) => {
    /** @type {any[]} */
    const decorations = [];
    doc.descendants((/** @type {any} */ node, /** @type {number} */ pos) => {
      if (node.isTextblock) {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: 'auto' }));
        return false;
      }
      if (CONTAINER_TYPES.has(node.type.name)) {
        const dir = textDirection(node.textContent);
        if (dir) decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir }));
      }
      return true;
    });
    return DecorationSet.create(doc, decorations);
  };
  const Direction = Extension.create({
    name: 'gluonDirection',
    addProseMirrorPlugins() {
      const key = new PluginKey('gluonDirection');
      return [
        new Plugin({
          key,
          state: {
            init: (_, state) => directions(state.doc),
            apply: (tr, old) => (tr.docChanged ? directions(tr.doc) : old)
          },
          props: {
            decorations: (state) => key.getState(state)
          }
        })
      ];
    }
  });

  /** A link to another document: stored as `{ relationTo, value }`, resolved by the site. */
  const InternalLink = Mark.create({
    name: 'internalLink',
    inclusive: false,
    excludes: 'link internalLink',
    addAttributes() {
      return {
        relationTo: { default: null, renderHTML: (a) => ({ 'data-relation-to': a.relationTo }) },
        value: { default: null, renderHTML: (a) => ({ 'data-value': a.value }) },
        newTab: { default: false, renderHTML: () => ({}) }
      };
    },
    parseHTML() {
      return [{ tag: 'a[data-relation-to]' }];
    },
    renderHTML({ HTMLAttributes, mark }) {
      const s = options.summary(mark.attrs.relationTo, mark.attrs.value);
      // A target in the trash is said after the link (see admin.css), not only in the tooltip.
      const note = s?.trashed ? { 'data-note': s.title } : {};
      return ['a', mergeAttributes(HTMLAttributes, { class: 'g-rt-internal', title: s?.title ?? '' }, note), 0];
    }
  });

  /** An image or file from an upload collection, placed between paragraphs. */
  const Upload = Node.create({
    name: 'upload',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes() {
      return { relationTo: { default: null }, value: { default: null } };
    },
    parseHTML() {
      return [{ tag: 'figure[data-upload]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['figure', mergeAttributes(HTMLAttributes, { 'data-upload': '' })];
    },
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('figure');
        dom.className = 'g-rt-upload';
        dom.contentEditable = 'false';
        const s = options.summary(node.attrs.relationTo, node.attrs.value);
        if (s?.thumbnail) {
          const img = document.createElement('img');
          img.src = s.thumbnail;
          img.alt = '';
          dom.append(img);
        }
        const caption = document.createElement('figcaption');
        caption.textContent = options.embeddedLabel(s?.title ?? String(node.attrs.value));
        dom.append(caption);
        return { dom };
      };
    }
  });

  const editor = new Editor({
    element: options.element,
    editable: options.editable,
    content: toEditor(options.value),
    extensions: [
      Direction,
      StarterKit.configure({
        heading: features.headings.length ? { levels: /** @type {any} */ (features.headings) } : false,
        bold: features.bold ? {} : false,
        italic: features.italic ? {} : false,
        underline: features.underline ? {} : false,
        strike: features.strike ? {} : false,
        code: features.code ? {} : false,
        codeBlock: false,
        bulletList: features.lists ? {} : false,
        orderedList: features.lists ? {} : false,
        listItem: features.lists ? {} : false,
        listKeymap: features.lists ? {} : false,
        blockquote: features.blockquote ? {} : false,
        horizontalRule: features.horizontalRule ? {} : false,
        trailingNode: false,
        link: features.links
          ? {
              openOnClick: false,
              autolink: true,
              linkOnPaste: true,
              defaultProtocol: 'https',
              protocols: ['mailto', 'tel'],
              HTMLAttributes: { target: null, rel: null, class: null }
            }
          : false
      }),
      ...(features.internalLinks.length ? [InternalLink] : []),
      ...(features.uploads.length ? [Upload] : [])
    ],
    editorProps: { attributes: options.attributes },
    onUpdate: ({ editor: e }) => options.onchange(e.isEmpty ? null : cleanRichText(e.getJSON(), features)),
    onTransaction: () => options.ontransaction()
  });
  return editor;
}

/**
 * Stored rich text → what Tiptap expects (link `newTab` → `target`).
 * @param {any} value
 */
export function toEditor(value) {
  if (!value || typeof value !== 'object' || value.type !== 'doc') return '';
  const visit = (/** @type {any} */ node) => {
    const out = { ...node };
    if (Array.isArray(node.content)) out.content = node.content.map(visit);
    if (Array.isArray(node.marks)) {
      out.marks = node.marks.map((/** @type {any} */ m) =>
        m?.type === 'link' ? { type: 'link', attrs: { href: m.attrs?.href, target: m.attrs?.newTab ? '_blank' : null } } : m
      );
    }
    return out;
  };
  return visit(value);
}
