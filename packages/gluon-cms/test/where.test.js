import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { makeCMS, editor } from './fixtures.js';
import { QueryError } from '../src/index.js';

/** @type {any} */
let cms;
/** @type {Record<string, any>} */
const ids = {};

beforeAll(async () => {
  cms = await makeCMS();
  const u = await cms.create({ collection: 'users', data: { name: 'Sara', email: 'sara@example.com' }, overrideAccess: true });
  const u2 = await cms.create({ collection: 'users', data: { name: 'Omar' }, overrideAccess: true });
  ids.sara = u.id;
  ids.omar = u2.id;
  const mk = (data) => cms.create({ collection: 'products', data, user: editor });
  ids.a = (await mk({ name: 'Alpha Spring', slug: 'alpha', range: 'still', sizes: ['330ml', '500ml'], ph: 7.2, minerals: { calcium: 10 }, featured: true, status: 'published' })).id;
  ids.b = (await mk({ name: 'Beta 100% Natural', slug: 'beta', range: 'sparkling', sizes: ['1.5L'], ph: 6.5, minerals: { calcium: 80 } })).id;
  ids.c = (await mk({ name: 'Gamma_under', slug: 'gamma', ph: 8 })).id;
  await cms.update({ collection: 'products', id: ids.a, locale: 'ar', data: { name: 'ألفا' }, user: editor });

  const i1 = await cms.create({ collection: 'insights', data: { title: 'One', slug: 'one', author: ids.sara, relatedProducts: [ids.a, ids.b], publishedAt: '2026-01-01T00:00:00Z' }, user: editor });
  const i2 = await cms.create({ collection: 'insights', data: { title: 'Two', slug: 'two', author: ids.omar, relatedProducts: [ids.c], publishedAt: '2026-06-01T00:00:00Z' }, user: editor });
  ids.i1 = i1.id;
  ids.i2 = i2.id;

  const p1 = await cms.create({
    collection: 'pages',
    data: {
      title: 'Home', slug: 'home',
      layout: [
        { blockType: 'hero', heading: 'Welcome', cta: { label: 'Go', link: { relationTo: 'products', value: ids.a } } },
        { blockType: 'productGrid', heading: 'Range', products: [ids.a, ids.b] }
      ],
      tags: [{ label: 'main', weight: 5 }]
    },
    user: editor
  });
  const p2 = await cms.create({ collection: 'pages', data: { title: 'About', slug: 'about', parent: p1.id, layout: [{ blockType: 'hero', heading: 'About us' }], tags: [{ label: 'info', weight: 1 }] }, user: editor });
  ids.home = p1.id;
  ids.about = p2.id;
});
afterAll(() => cms.close());

const names = async (where, extra = {}) =>
  (await cms.find({ collection: 'products', where, user: editor, sort: 'slug', limit: 0, ...extra })).docs.map((d) => d.slug);
const slugsOf = async (collection, where, extra = {}) =>
  (await cms.find({ collection, where, user: editor, sort: 'slug', limit: 0, ...extra })).docs.map((d) => d.slug);

describe('scalar operators', () => {
  test('equals / not_equals (including null)', async () => {
    expect(await names({ range: { equals: 'still' } })).toEqual(['alpha']);
    expect(await names({ range: { not_equals: 'still' } })).toEqual(['beta', 'gamma']);
    expect(await names({ range: { equals: null } })).toEqual(['gamma']);
    expect(await names({ range: { not_equals: null } })).toEqual(['alpha', 'beta']);
  });

  test('in / not_in, with arrays or comma-separated strings', async () => {
    expect(await names({ slug: { in: ['alpha', 'gamma'] } })).toEqual(['alpha', 'gamma']);
    expect(await names({ slug: { in: 'alpha,beta' } })).toEqual(['alpha', 'beta']);
    expect(await names({ slug: { not_in: ['alpha'] } })).toEqual(['beta', 'gamma']);
    expect(await names({ slug: { in: [] } })).toEqual([]);
    expect(await names({ range: { not_in: ['still'] } })).toEqual(['beta', 'gamma']);
  });

  test('like / contains are case-insensitive substrings and escape % and _', async () => {
    expect(await names({ name: { like: 'ALPHA' } })).toEqual(['alpha']);
    expect(await names({ name: { contains: 'a s' } })).toEqual(['alpha']);
    expect(await names({ name: { like: '100%' } })).toEqual(['beta']);
    expect(await names({ name: { like: '_under' } })).toEqual(['gamma']);
    expect(await names({ name: { like: 'a_s' } })).toEqual([]); // unescaped, _ would match 'Alpha Spring'
  });

  test('number comparisons, with numeric strings', async () => {
    expect(await names({ ph: { greater_than: 7 } })).toEqual(['alpha', 'gamma']);
    expect(await names({ ph: { less_than_equal: '7.2' } })).toEqual(['alpha', 'beta']);
    expect(await names({ 'minerals.calcium': { greater_than_equal: 10, less_than: 50 } })).toEqual(['alpha']);
  });

  test('date comparisons', async () => {
    expect(await slugsOf('insights', { publishedAt: { greater_than: '2026-03-01' } })).toEqual(['two']);
    expect(await slugsOf('insights', { publishedAt: { less_than: new Date('2026-03-01') } })).toEqual(['one']);
    expect(await slugsOf('insights', { createdAt: { exists: true } })).toEqual(['one', 'two']);
  });

  test('checkbox and exists', async () => {
    expect(await names({ featured: { equals: true } })).toEqual(['alpha']);
    expect(await names({ featured: { equals: 'false' } })).toEqual(['beta', 'gamma']);
    expect(await names({ 'minerals.calcium': { exists: false } })).toEqual(['gamma']);
  });

  test('and / or nesting', async () => {
    expect(await names({ or: [{ slug: { equals: 'alpha' } }, { and: [{ ph: { less_than: 7 } }, { range: { equals: 'sparkling' } }] }] })).toEqual(['alpha', 'beta']);
    expect(await names({ and: [] })).toEqual(['alpha', 'beta', 'gamma']);
    expect(await names({ ph: { greater_than: 6 }, range: { equals: 'sparkling' } })).toEqual(['beta']);
  });

  test('id', async () => {
    expect(await names({ id: { equals: ids.b } })).toEqual(['beta']);
  });
});

describe('localized fields', () => {
  test('filter in the requested locale', async () => {
    expect(await names({ name: { equals: 'ألفا' } }, { locale: 'ar' })).toEqual(['alpha']);
    expect(await names({ name: { equals: 'ألفا' } }, { locale: 'en' })).toEqual([]);
  });
});

describe('hasMany select (JSON array)', () => {
  test('equals/contains/in/not_in/exists', async () => {
    expect(await names({ sizes: { contains: '500ml' } })).toEqual(['alpha']);
    expect(await names({ sizes: { equals: '1.5L' } })).toEqual(['beta']);
    expect(await names({ sizes: { in: ['1.5L', '330ml'] } })).toEqual(['alpha', 'beta']);
    expect(await names({ sizes: { not_in: ['1.5L'] } })).toEqual(['alpha', 'gamma']);
    expect(await names({ sizes: { exists: false } })).toEqual(['gamma']);
  });
});

describe('relationships', () => {
  test('hasOne by id, in, exists', async () => {
    expect(await slugsOf('insights', { author: { equals: ids.sara } })).toEqual(['one']);
    expect(await slugsOf('insights', { author: { in: [ids.sara, ids.omar] } })).toEqual(['one', 'two']);
    expect(await slugsOf('insights', { heroImage: { exists: false } })).toEqual(['one', 'two']);
  });

  test('hasMany relationships', async () => {
    expect(await slugsOf('insights', { relatedProducts: { contains: ids.a } })).toEqual(['one']);
    expect(await slugsOf('insights', { relatedProducts: { in: [ids.b, ids.c] } })).toEqual(['one', 'two']);
    expect(await slugsOf('insights', { relatedProducts: { not_equals: ids.a } })).toEqual(['two']);
  });

  test('one hop across a hasOne relationship', async () => {
    expect(await slugsOf('insights', { 'author.name': { equals: 'Omar' } })).toEqual(['two']);
    expect(await slugsOf('insights', { 'author.name': { like: 'sa' } })).toEqual(['one']);
  });

  test('fields the user cannot read cannot be queried, even through a relationship', async () => {
    await expect(cms.find({ collection: 'insights', where: { 'author.salary': { greater_than: 0 } }, user: editor })).rejects.toThrow(/cannot query/);
  });
});

describe('inside arrays and blocks (JSON)', () => {
  test('block type and block fields', async () => {
    expect(await slugsOf('pages', { 'layout.blockType': { equals: 'productGrid' } })).toEqual(['home']);
    expect(await slugsOf('pages', { 'layout.heading': { like: 'about' } })).toEqual(['about']);
    expect(await slugsOf('pages', { 'layout.cta.label': { equals: 'Go' } })).toEqual(['home']);
  });

  test('array fields', async () => {
    expect(await slugsOf('pages', { 'tags.label': { in: ['info', 'nope'] } })).toEqual(['about']);
    expect(await slugsOf('pages', { 'tags.weight': { greater_than: 2 } })).toEqual(['home']);
    expect(await slugsOf('pages', { 'tags.label': { not_equals: 'main' } })).toEqual(['about']);
  });
});

describe('bad queries', () => {
  test.each([
    [{ nope: { equals: 1 } }, /Unknown field/],
    [{ slug: { bogus: 1 } }, /Unknown operator/],
    [{ ph: { like: 'x' } }, /cannot be used/],
    [{ ph: { equals: 'abc' } }, /not a number/],
    [{ slug: 'alpha' }, /must be an object of operators/],
    [{ or: {} }, /must be an array/],
    [{ sizes: { greater_than: 'a' } }, /cannot be used/],
    [{ 'layout.products': { equals: 'x' } }, /cannot be queried/]
  ])('%j is refused', async (where, message) => {
    const collection = Object.keys(where)[0].startsWith('layout') ? 'pages' : 'products';
    const err = await cms.find({ collection, where, user: editor }).catch((e) => e);
    expect(err).toBeInstanceOf(QueryError);
    expect(err.message).toMatch(message);
  });
});
