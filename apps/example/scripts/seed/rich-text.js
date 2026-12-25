// A small notation for writing rich text in the seed:
//   ## Heading   - list item   1. numbered item   > quote   ![picture]
//   **bold**   _italic_   [[products/deep-source|a link to an entry]]

/** @param {string} source @param {(ref: string) => { relationTo: string, value: string }} find */
export function rich(source, find) {
  const inline = (/** @type {string} */ line) =>
    line
      .split(/(\*\*.+?\*\*|_[^_]+_|\[\[.+?\]\])/)
      .filter(Boolean)
      .map((part) => {
        if (part.startsWith('**')) return { type: 'text', text: part.slice(2, -2), marks: [{ type: 'bold' }] };
        if (part.startsWith('_')) return { type: 'text', text: part.slice(1, -1), marks: [{ type: 'italic' }] };
        if (!part.startsWith('[[')) return { type: 'text', text: part };
        const [ref, label] = part.slice(2, -2).split('|');
        return { type: 'text', text: label, marks: [{ type: 'internalLink', attrs: find(ref) }] };
      });
  const p = (/** @type {string} */ line) => ({ type: 'paragraph', content: inline(line) });
  /** @type {any[]} */
  const content = [];
  const addTo = (/** @type {string} */ type, /** @type {any} */ item) => {
    if (content.at(-1)?.type !== type) content.push({ type, content: [] });
    content.at(-1).content.push(item);
  };
  for (const line of source.split('\n').map((l) => l.trim()).filter(Boolean)) {
    if (line.startsWith('## ')) content.push({ type: 'heading', attrs: { level: 2 }, content: inline(line.slice(3)) });
    else if (line.startsWith('- ')) addTo('bulletList', { type: 'listItem', content: [p(line.slice(2))] });
    else if (/^\d\. /.test(line)) addTo('orderedList', { type: 'listItem', content: [p(line.slice(3))] });
    else if (line.startsWith('> ')) addTo('blockquote', p(line.slice(2)));
    else if (/^!\[.+\]$/.test(line)) content.push({ type: 'upload', attrs: find(`media/${line.slice(2, -1)}`) });
    else content.push(p(line));
  }
  return { type: 'doc', content };
}
