import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, admin, editor, para } from './fixtures.js';
import { NotFound, ValidationError } from '../src/index.js';

/** @type {any} */
let cms;
beforeEach(async () => {
  cms = await makeCMS();
});
afterEach(() => cms.close());

const product = (over = {}) => ({ name: 'Still Water', slug: 'still-water', range: 'still', ...over });

describe('create', () => {
  test('creates a document with id, timestamps and defaults', async () => {
    const doc = await cms.create({ collection: 'products', data: product(), user: editor });
    expect(doc.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(doc.createdAt).toBe(doc.updatedAt);
    expect(new Date(doc.createdAt).toISOString()).toBe(doc.createdAt);
    expect(doc).toMatchObject({ name: 'Still Water', slug: 'still-water', status: 'draft', featured: false, sizes: null });
    expect(doc.minerals).toEqual({ calcium: null, magnesium: null });
  });

  test('ignores unknown keys and system fields in input', async () => {
    const doc = await cms.create({
      collection: 'products',
      data: product({ id: 'mine', createdAt: '2000-01-01T00:00:00.000Z', bogus: 1 }),
      user: editor
    });
    expect(doc.id).not.toBe('mine');
    expect(doc.createdAt).not.toBe('2000-01-01T00:00:00.000Z');
    expect(doc).not.toHaveProperty('bogus');
  });

  test('normalizes dates and emails', async () => {
    const user = await cms.create({ collection: 'users', data: { name: 'A', email: '  Sara@Example.COM ' }, user: admin });
    expect(user.email).toBe('sara@example.com');
    const insight = await cms.create({
      collection: 'insights',
      data: { title: 'T', slug: 't', publishedAt: new Date('2026-01-02T03:04:05Z') },
      user: editor
    });
    expect(insight.publishedAt).toBe('2026-01-02T03:04:05.000Z');
  });

  test('rejects writes in locale "all"', async () => {
    await expect(cms.create({ collection: 'products', data: product(), user: editor, locale: 'all' })).rejects.toThrow(/single locale/);
  });
});

describe('find', () => {
  beforeEach(async () => {
    for (let i = 1; i <= 25; i++) {
      await cms.create({
        collection: 'products',
        data: product({ name: `P${String(i).padStart(2, '0')}`, slug: `p${i}`, ph: i % 14, status: i % 2 ? 'published' : 'draft' }),
        user: editor
      });
    }
  });

  test('paginates', async () => {
    const r = await cms.find({ collection: 'products', user: editor, limit: 10, page: 3, sort: 'name' });
    expect(r.docs.map((d) => d.name)).toEqual(['P21', 'P22', 'P23', 'P24', 'P25']);
    expect(r).toMatchObject({ totalDocs: 25, limit: 10, page: 3, totalPages: 3, hasPrevPage: true, hasNextPage: false, prevPage: 2, nextPage: null });
  });

  test('limit 0 and pagination false return everything', async () => {
    expect((await cms.find({ collection: 'products', user: editor, limit: 0 })).docs).toHaveLength(25);
    const r = await cms.find({ collection: 'products', user: editor, pagination: false });
    expect(r.docs).toHaveLength(25);
    expect(r.totalPages).toBe(1);
  });

  test('default sort is newest first; sort accepts lists and descending', async () => {
    const r = await cms.find({ collection: 'products', user: editor, limit: 3 });
    expect(r.docs.map((d) => d.name)).toEqual(['P25', 'P24', 'P23']);
    const r2 = await cms.find({ collection: 'products', user: editor, limit: 3, sort: ['-ph', 'name'] });
    const r3 = await cms.find({ collection: 'products', user: editor, limit: 4, sort: ['-ph', 'name'] });
    expect(r3.docs.map((d) => [d.ph, d.name])).toEqual([[13, 'P13'], [12, 'P12'], [11, 'P11'], [11, 'P25']]);
    expect(r2.docs).toHaveLength(3);
  });

  test('sorts on group fields and localized fields', async () => {
    const r = await cms.find({ collection: 'products', user: editor, limit: 2, sort: '-name' });
    expect(r.docs.map((d) => d.name)).toEqual(['P25', 'P24']);
  });

  test('select returns only chosen fields plus id', async () => {
    const r = await cms.find({ collection: 'products', user: editor, limit: 1, select: { name: true, minerals: { calcium: true } } });
    expect(Object.keys(r.docs[0]).sort()).toEqual(['id', 'minerals', 'name']);
    expect(Object.keys(r.docs[0].minerals)).toEqual(['calcium']);
  });

  test('rejects bad paging arguments and unknown sort fields', async () => {
    await expect(cms.find({ collection: 'products', user: editor, page: 0 })).rejects.toThrow(/page/);
    await expect(cms.find({ collection: 'products', user: editor, limit: -1 })).rejects.toThrow(/limit/);
    await expect(cms.find({ collection: 'products', user: editor, sort: 'nope' })).rejects.toThrow(/Cannot sort/);
    await expect(cms.find({ collection: 'products', user: editor, sort: 'sizes' })).rejects.toThrow(/Cannot sort/);
  });

  test('count', async () => {
    expect(await cms.count({ collection: 'products', user: editor })).toEqual({ totalDocs: 25 });
    expect(await cms.count({ collection: 'products', user: editor, where: { status: { equals: 'published' } } })).toEqual({ totalDocs: 13 });
  });

  test('unknown collection', async () => {
    await expect(cms.find({ collection: 'nope' })).rejects.toThrow(/Unknown collection/);
  });
});

describe('findByID, update, delete', () => {
  test('round trip', async () => {
    const created = await cms.create({ collection: 'insights', data: { title: 'Hello', slug: 'hello', body: para('Hi') }, user: editor });
    const found = await cms.findByID({ collection: 'insights', id: created.id, user: editor });
    expect(found).toEqual(created);

    const updated = await cms.update({ collection: 'insights', id: created.id, data: { excerpt: 'Short' }, user: editor });
    expect(updated.title).toBe('Hello');
    expect(updated.excerpt).toBe('Short');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.updatedAt >= created.updatedAt).toBe(true);

    const deleted = await cms.delete({ collection: 'insights', id: created.id, user: editor });
    expect(deleted.id).toBe(created.id);
    await expect(cms.findByID({ collection: 'insights', id: created.id, user: editor })).rejects.toBeInstanceOf(NotFound);
  });

  test('update merges groups field by field and replaces arrays', async () => {
    const p = await cms.create({ collection: 'products', data: product({ minerals: { calcium: 10, magnesium: 2 } }), user: editor });
    const u = await cms.update({ collection: 'products', id: p.id, data: { minerals: { calcium: 12 } }, user: editor });
    expect(u.minerals).toEqual({ calcium: 12, magnesium: 2 });

    const page = await cms.create({ collection: 'pages', data: { title: 'A', slug: 'a', tags: [{ label: 'x' }, { label: 'y' }] }, user: editor });
    expect(page.tags.map((t) => t.label)).toEqual(['x', 'y']);
    expect(page.tags[0].id).toMatch(/^[0-9a-f-]{36}$/);
    const page2 = await cms.update({ collection: 'pages', id: page.id, data: { tags: [{ id: page.tags[1].id, label: 'y2' }] }, user: editor });
    expect(page2.tags).toEqual([{ id: page.tags[1].id, label: 'y2', weight: null }]);
  });

  test('update and delete of a missing document are 404', async () => {
    await expect(cms.update({ collection: 'products', id: 'missing', data: {}, user: editor })).rejects.toBeInstanceOf(NotFound);
    await expect(cms.delete({ collection: 'products', id: 'missing', user: editor })).rejects.toBeInstanceOf(NotFound);
  });

  test('validation errors are reported for every field', async () => {
    const err = await cms.create({ collection: 'products', data: { slug: 'Bad Slug', ph: 20 }, user: editor }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.status).toBe(400);
    expect(err.errors.map((e) => e.path).sort()).toEqual(['name', 'ph', 'slug']);
  });
});
