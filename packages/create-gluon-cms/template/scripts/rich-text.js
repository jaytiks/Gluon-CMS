/**
 * Rich text from a small notation, one line for each paragraph:
 *   ## Heading   ### Smaller heading   - list item   1. numbered item   > quote
 *   **bold**   _italic_   [label](https://example.com)   [label](pages:<entry id>)
 * @param {string} source
 */
export function rich(source) {
  const inline = (/** @type {string} */ line) =>
    line
      .split(/(\*\*.+?\*\*|(?<!\w)_[^_]+_(?!\w)|\[[^\]]+\]\([^)]+\))/)
      .filter(Boolean)
      .map((part) => {
        if (part.startsWith('**')) return { type: 'text', text: part.slice(2, -2), marks: [{ type: 'bold' }] };
        if (/^_.+_$/.test(part)) return { type: 'text', text: part.slice(1, -1), marks: [{ type: 'italic' }] };
        const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (!link) return { type: 'text', text: part };
        const entry = link[2].match(/^([a-z][a-z0-9-]*):([0-9a-f-]{36})$/);
        const mark = entry
          ? { type: 'internalLink', attrs: { relationTo: entry[1], value: entry[2] } }
          : { type: 'link', attrs: { href: link[2] } };
        return { type: 'text', text: link[1], marks: [mark] };
      });
  const paragraph = (/** @type {string} */ line) => ({ type: 'paragraph', content: inline(line) });
  /** @type {any[]} */
  const content = [];
  const addTo = (/** @type {string} */ type, /** @type {any} */ item) => {
    if (content.at(-1)?.type !== type) content.push({ type, content: [] });
    content.at(-1).content.push(item);
  };
  for (const line of source.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const heading = line.match(/^(#{2,3}) (.+)$/);
    const numbered = line.match(/^\d+\. (.+)$/);
    if (heading) content.push({ type: 'heading', attrs: { level: heading[1].length }, content: inline(heading[2]) });
    else if (line.startsWith('- ')) addTo('bulletList', { type: 'listItem', content: [paragraph(line.slice(2))] });
    else if (numbered) addTo('orderedList', { type: 'listItem', content: [paragraph(numbered[1])] });
    else if (line.startsWith('> ')) addTo('blockquote', paragraph(line.slice(2)));
    else content.push(paragraph(line));
  }
  return /** @type {any} */ ({ type: 'doc', content });
}
