import { describe, expect, it } from 'vitest';
import { changedPaths, mergeChanges, normalize } from '../src/ui/form-utils.js';

const fields = [
  { name: 'id', type: 'text', system: true },
  { name: 'updatedAt', type: 'date', system: true },
  { name: 'title', type: 'text' },
  { name: 'count', type: 'number' },
  { type: 'row', fields: [{ name: 'slug', type: 'text' }] },
  { type: 'tabs', tabs: [{ fields: [{ name: 'summary', type: 'textarea' }] }] },
  { name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text' }, { name: 'image', type: 'upload' }, { name: 'social', type: 'group', fields: [{ name: 'card', type: 'text' }] }] },
  { name: 'links', type: 'array', fields: [{ name: 'label', type: 'text' }] },
  { name: 'layout', type: 'blocks', blocks: [{ slug: 'quote', fields: [{ name: 'text', type: 'text' }] }] },
  { name: 'body', type: 'richText' }
];

/** A document as the form holds it. @param {Record<string, any>} values */
const make = (values = {}) =>
  normalize(
    fields,
    structuredClone({
      id: '1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      title: 'Title',
      count: 1,
      slug: 'a',
      summary: 'S',
      seo: { title: 'SEO', image: 'img1', social: { card: 'c' } },
      links: [{ id: 'l1', label: 'One' }],
      layout: [{ id: 'b1', blockType: 'quote', text: 'Q' }],
      body: { type: 'doc', content: [{ type: 'paragraph', attrs: { dir: 'auto' } }] },
      ...values
    })
  );

describe('changedPaths', () => {
  it('finds nothing between equal documents, whatever the key order', () => {
    const after = make({ body: { content: [{ attrs: { dir: 'auto' }, type: 'paragraph' }], type: 'doc' } });
    expect(changedPaths(fields, make(), after)).toEqual([]);
  });

  it('treats null, undefined and a missing key as the same', () => {
    const after = make({ summary: null, seo: { title: 'SEO', image: 'img1', social: { card: 'c' }, extra: null } });
    const before = make({ summary: undefined });
    expect(changedPaths(fields, before, after)).toEqual([]);
    delete after.summary;
    expect(changedPaths(fields, before, after)).toEqual([]);
  });

  it('compares scalars, and fields inside rows and tabs', () => {
    expect(changedPaths(fields, make(), make({ title: 'New', count: 0, slug: 'b', summary: null }))).toEqual(['title', 'count', 'slug', 'summary']);
  });

  it('looks inside groups', () => {
    const after = make({ seo: { title: 'SEO', image: 'img2', social: { card: 'd' } } });
    expect(changedPaths(fields, make(), after)).toEqual(['seo.image', 'seo.social.card']);
  });

  it('compares arrays, blocks and rich text whole', () => {
    const after = make({
      links: [{ id: 'l1', label: 'Two' }],
      layout: [],
      body: { type: 'doc', content: [] }
    });
    expect(changedPaths(fields, make(), after)).toEqual(['links', 'layout', 'body']);
  });

  it('skips system fields', () => {
    expect(changedPaths(fields, make(), make({ id: '2', updatedAt: '2026-02-02T00:00:00.000Z' }))).toEqual([]);
  });

  it('is not fooled by the ids invented for rows stored without one', () => {
    const raw = { links: [{ label: 'One' }], layout: [{ blockType: 'quote', text: 'Q' }] };
    expect(changedPaths(fields, make(raw), make(raw))).toEqual([]);
  });
});

describe('mergeChanges', () => {
  it('keeps my changes on top of theirs, inside groups too', () => {
    const base = make();
    const mine = make({ title: 'Mine', seo: { title: 'My SEO', image: 'img1', social: { card: 'c' } } });
    const theirs = make({ count: 5, seo: { title: 'SEO', image: 'img2', social: { card: 'c' } }, updatedAt: '2026-02-02T00:00:00.000Z' });
    const merged = mergeChanges(fields, base, mine, theirs);
    expect(merged.title).toBe('Mine');
    expect(merged.count).toBe(5);
    expect(merged.seo).toEqual({ title: 'My SEO', image: 'img2', social: { card: 'c' } });
    expect(merged.updatedAt).toBe('2026-02-02T00:00:00.000Z');
  });

  it('takes mine when both changed, arrays as a whole', () => {
    const mine = make({ title: 'Mine', links: [{ id: 'l1', label: 'Mine' }] });
    const theirs = make({ title: 'Theirs', links: [{ id: 'l1', label: 'One' }, { id: 'l2', label: 'Theirs' }] });
    const merged = mergeChanges(fields, make(), mine, theirs);
    expect(merged.title).toBe('Mine');
    expect(merged.links).toEqual([{ id: 'l1', label: 'Mine' }]);
  });

  it('keeps a field I cleared, as null so that it is sent', () => {
    const mine = make({ summary: null });
    delete mine.slug;
    const merged = mergeChanges(fields, make(), mine, make({ summary: 'Theirs', slug: 'b' }));
    expect(merged.summary).toBeNull();
    expect(merged.slug).toBeNull();
  });

  it('does not change or share its inputs', () => {
    const base = make();
    const mine = make({ links: [{ id: 'l1', label: 'Mine' }] });
    const theirs = make({ title: 'Theirs' });
    const copies = structuredClone({ base, mine, theirs });
    const merged = mergeChanges(fields, base, mine, theirs);
    merged.links[0].label = 'changed';
    merged.seo.title = 'changed';
    expect({ base, mine, theirs }).toEqual(copies);
  });
});
