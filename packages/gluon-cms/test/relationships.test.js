import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, editor, admin, tinyFile } from './fixtures.js';

/** @type {any} */
let cms;
/** @type {Record<string, string>} */
const ids = {};

beforeEach(async () => {
  cms = await makeCMS();
  ids.user = (await cms.create({ collection: 'users', data: { name: 'Sara', salary: 5 }, user: admin })).id;
  ids.img = (await cms.create({ collection: 'media', data: { alt: 'Bottle' }, file: tinyFile(), user: editor })).id;
  ids.live = (await cms.create({ collection: 'products', data: { name: 'Live', slug: 'live', status: 'published', image: ids.img }, user: editor })).id;
  ids.draft = (await cms.create({ collection: 'products', data: { name: 'Draft', slug: 'draft' }, user: editor })).id;
  ids.insight = (
    await cms.create({
      collection: 'insights',
      data: {
        title: 'Hello', slug: 'hello', status: 'published', author: ids.user, heroImage: ids.img,
        relatedProducts: [ids.draft, ids.live], seo: { image: ids.img }
      },
      user: editor
    })
  ).id;
});
afterEach(() => cms.close());

describe('population (depth)', () => {
  test('depth 0 returns ids, in order', async () => {
    const d = await cms.findByID({ collection: 'insights', id: ids.insight, depth: 0, user: editor });
    expect(d.author).toBe(ids.user);
    expect(d.relatedProducts).toEqual([ids.draft, ids.live]);
    expect(d.seo.image).toBe(ids.img);
  });

  test('depth 1 (default) populates hasOne, hasMany and group relationships', async () => {
    const d = await cms.findByID({ collection: 'insights', id: ids.insight, user: editor });
    expect(d.author.name).toBe('Sara');
    expect(d.heroImage.alt).toBe('Bottle');
    expect(d.seo.image.id).toBe(ids.img);
    expect(d.relatedProducts.map((p) => p.slug)).toEqual(['draft', 'live']);
    // depth 1 means the populated products still hold ids
    expect(d.relatedProducts[1].image).toBe(ids.img);
  });

  test('depth 2 goes one level further; maxDepth caps it', async () => {
    const d = await cms.findByID({ collection: 'insights', id: ids.insight, depth: 2, user: editor });
    expect(d.relatedProducts[1].image.alt).toBe('Bottle');
    const capped = await cms.findByID({ collection: 'insights', id: ids.insight, depth: 99, user: editor });
    expect(capped.relatedProducts[1].image.alt).toBe('Bottle');
  });

  test("population applies the target's access control and field access", async () => {
    const d = await cms.findByID({ collection: 'insights', id: ids.insight });
    // anonymous: the draft product is not readable, so it stays an id
    expect(d.relatedProducts[0]).toBe(ids.draft);
    expect(d.relatedProducts[1].slug).toBe('live');
    // users are readable, but salary is admin-only
    expect(d.author.name).toBe('Sara');
    expect(d.author).not.toHaveProperty('salary');
  });

  test('loads each target collection once per level', async () => {
    const calls = [];
    const original = cms.adapter.find;
    cms.adapter.find = (args) => (calls.push(args.entity.slug), original(args));
    await cms.find({ collection: 'insights', depth: 1, user: editor, limit: 0 });
    cms.adapter.find = original;
    expect(calls.sort()).toEqual(['insights', 'media', 'products', 'users']);
  });

  test('polymorphic relationships and relationships inside blocks', async () => {
    const page = await cms.create({
      collection: 'pages',
      data: {
        title: 'Home', slug: 'home',
        layout: [
          { blockType: 'hero', heading: 'Hi', image: ids.img, cta: { label: 'Read', link: { relationTo: 'insights', value: ids.insight } } },
          { blockType: 'productGrid', products: [ids.live, ids.draft] }
        ]
      },
      user: editor
    });
    expect(page.layout[0].cta.link.relationTo).toBe('insights');
    expect(page.layout[0].cta.link.value.title).toBe('Hello');
    expect(page.layout[0].image.alt).toBe('Bottle');
    expect(page.layout[1].products.map((p) => p.slug)).toEqual(['live', 'draft']);
    const flat = await cms.findByID({ collection: 'pages', id: page.id, depth: 0, user: editor });
    expect(flat.layout[0].cta.link).toEqual({ relationTo: 'insights', value: ids.insight });
  });

  test('accepts populated documents as input and stores ids', async () => {
    const d = await cms.findByID({ collection: 'insights', id: ids.insight, user: editor });
    const saved = await cms.update({ collection: 'insights', id: ids.insight, data: { author: d.author, relatedProducts: d.relatedProducts }, depth: 0, user: editor });
    expect(saved.author).toBe(ids.user);
    expect(saved.relatedProducts).toEqual([ids.draft, ids.live]);
  });
});

describe('deleting referenced documents', () => {
  test('hasOne becomes null, hasMany drops the id', async () => {
    await cms.delete({ collection: 'users', id: ids.user, user: admin });
    await cms.delete({ collection: 'products', id: ids.draft, user: editor });
    const d = await cms.findByID({ collection: 'insights', id: ids.insight, depth: 0, user: editor });
    expect(d.author).toBeNull();
    expect(d.relatedProducts).toEqual([ids.live]);
  });

  test('references inside blocks, arrays and localized blocks are removed (JSON sweep)', async () => {
    const page = await cms.create({
      collection: 'pages',
      data: {
        title: 'Home', slug: 'home',
        layout: [
          { blockType: 'hero', heading: 'Hi', image: ids.img, cta: { link: { relationTo: 'products', value: ids.live } } },
          { blockType: 'productGrid', products: [ids.live, ids.draft] }
        ]
      },
      user: editor
    });
    await cms.update({ collection: 'pages', id: page.id, locale: 'ar', data: { title: 'الرئيسية', layout: [{ blockType: 'productGrid', products: [ids.live] }] }, user: editor });
    await cms.updateGlobal({ slug: 'navigation', data: { items: [{ label: 'Home', page: page.id }] }, user: editor });

    await cms.delete({ collection: 'products', id: ids.live, user: editor });
    const en = await cms.findByID({ collection: 'pages', id: page.id, depth: 0, user: editor });
    expect(en.layout[0].cta.link).toBeNull();
    expect(en.layout[1].products).toEqual([ids.draft]);
    const ar = await cms.findByID({ collection: 'pages', id: page.id, depth: 0, locale: 'ar', fallbackLocale: 'none', user: editor });
    expect(ar.layout[0].products).toEqual([]);

    await cms.delete({ collection: 'pages', id: page.id, user: editor });
    const nav = await cms.findGlobal({ slug: 'navigation', depth: 0 });
    expect(nav.items[0].page).toBeNull();
  });
});
