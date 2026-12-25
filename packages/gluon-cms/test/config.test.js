import { describe, test, expect } from 'vitest';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { ConfigError, defineConfig, createCMS } from '../src/index.js';
import { uuidv7, toSnakeCase, toLabel } from '../src/utils/index.js';
import { siteConfig } from './fixtures.js';

const db = { init: async () => ({}) };
const base = (over = {}) => ({ db, collections: [], ...over });

/** Collect the problems a config produces. */
function problems(config, env = {}) {
  try {
    sanitizeConfig(config, { env });
    return [];
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return e.problems;
  }
}

describe('config checking', () => {
  test('a valid config has no problems and gets defaults', () => {
    const c = sanitizeConfig(base({ collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }] }] }));
    const posts = c.collectionsBySlug.get('posts');
    expect(posts.labels).toEqual({ singular: 'Post', plural: 'Posts' });
    expect(posts.admin.useAsTitle).toBe('title');
    expect(posts.fields.map((f) => f.name)).toEqual(['id', 'createdAt', 'updatedAt', 'title']);
    expect(posts.access.read({ user: null })).toBe(false);
    expect(posts.access.read({ user: { id: 1 } })).toBe(true);
    expect(c.maxDepth).toBe(3);
    expect(c.defaultDepth).toBe(1);
    expect(c.routes).toEqual({ admin: '/admin', api: '/api' });
  });

  test('the example-site fixture is valid', () => {
    expect(problems({ db, ...siteConfig() })).toEqual([]);
  });

  test('reports every problem with its location', () => {
    const p = problems(
      base({
        collections: [
          { slug: 'Posts', fields: [] },
          { slug: 'pages', fields: [{ name: 'id', type: 'text' }, { name: 'x', type: 'nope' }, { name: 'a b', type: 'text' }] },
          { slug: 'pages', fields: [{ name: 't', type: 'text' }] },
          { slug: 'globals', fields: [{ name: 't', type: 'text' }] }
        ]
      })
    );
    expect(p).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/collections\[0\]: slug must be lowercase/),
        expect.stringMatching(/collections\[1\] \(pages\)\.fields\[0\] \(id\): "id" is reserved/),
        expect.stringMatching(/fields\[1\] \(x\): unknown field type "nope"/),
        expect.stringMatching(/fields\[2\] \(a b\): name must start with a letter/),
        expect.stringMatching(/collections\[2\]: slug "pages" is used more than once/),
        expect.stringMatching(/slug "globals" is reserved/)
      ])
    );
  });

  test.each([
    [{ name: 'x', type: 'text', requird: true }, /unknown option "requird"/],
    [{ name: 'x', type: 'select', options: [] }, /non-empty options/],
    [{ name: 'x', type: 'select', options: ['a', 'a'] }, /option values must be unique/],
    [{ name: 'x', type: 'select', options: ['a'], defaultValue: 'b' }, /defaultValue is not one of the options/],
    [{ name: 'x', type: 'relationship', relationTo: 'nope' }, /relationTo "nope" is not a collection/],
    [{ name: 'x', type: 'upload', relationTo: 'posts' }, /not an upload collection/],
    [{ name: 'x', type: 'number', min: 5, max: 1 }, /min is greater than max/],
    [{ name: 'x', type: 'array', fields: [{ name: 'y', type: 'text', localized: true }] }, /cannot be localized/],
    [{ name: 'x', type: 'array', fields: [{ name: 'y', type: 'text', unique: true }] }, /unique is not supported inside arrays/],
    [{ name: 'x', type: 'select', options: ['a'], hasMany: true, unique: true }, /unique is not supported on hasMany/],
    [{ name: 'x', type: 'blocks', blocks: [{ slug: 'a', fields: [{ name: 'blockType', type: 'text' }] }] }, /reserved inside arrays and blocks/],
    [{ name: 'x', type: 'text', validate: 'no' }, /validate must be a function/],
    [{ name: 'x', type: 'text', access: { read: true } }, /must be a function/],
    [{ name: 'x', type: 'text', admin: { condition: { field: 'missing', equals: 1 } } }, /not a sibling field/],
    [{ name: 'x', type: 'text', hooks: {} }, /unknown option "hooks"/]
  ])('field %j is refused', (field, message) => {
    const p = problems(base({ localization: { locales: ['en'] }, collections: [{ slug: 'posts', fields: [{ name: 'title', type: 'text' }, field] }] }));
    expect(p.join('\n')).toMatch(message);
  });

  test('collection-level checks', () => {
    expect(problems(base({ collections: [{ slug: 'p', fields: [{ name: 'n', type: 'number' }], admin: { useAsTitle: 'missing' } }] })).join()).toMatch(/useAsTitle/);
    expect(problems(base({ collections: [{ slug: 'p', fields: [{ name: 't', type: 'text' }], acces: {} }] })).join()).toMatch(/unknown option "acces"/);
    expect(problems(base({ collections: [{ slug: 'p', fields: [{ name: 't', type: 'text' }], hooks: { afterSave: [] } }] })).join()).toMatch(/unknown option "afterSave"/);
    expect(problems(base({ collections: [{ slug: 'p', fields: [{ name: 't', type: 'text' }], versions: 'yes' }] })).join()).toMatch(/versions: must be true or an object/);
  });

  test('database and secret', () => {
    expect(problems({ collections: [] }).join()).toMatch(/db: is required/);
    expect(problems(base(), { NODE_ENV: 'production' }).join()).toMatch(/secret: is required in production/);
    // Production also wants a random secret and an https:// address: see production.test.js.
    expect(problems(base({ secret: 'x'.repeat(32) }), { NODE_ENV: 'production' }).join()).toMatch(/secret: repeats/);
    expect(problems(base({ secret: 'Vb3q-Lk9_ZpX2mR7tW1yN8cJ4hF6dS0aE5gU' }), { NODE_ENV: 'production', ORIGIN: 'https://example.com' })).toEqual([]);
  });

  test('localization', () => {
    const c = sanitizeConfig(base({ localization: { locales: ['en', { code: 'ar', label: 'العربية' }] } }));
    expect(c.localization).toEqual({
      locales: [{ code: 'en', label: 'en', dir: 'ltr' }, { code: 'ar', label: 'العربية', dir: 'rtl' }],
      localeCodes: ['en', 'ar'],
      defaultLocale: 'en',
      fallback: true
    });
    expect(problems(base({ localization: { locales: ['en'], defaultLocale: 'fr' } })).join()).toMatch(/not one of the locales/);
    expect(problems(base({ localization: { locales: ['english'] } })).join()).toMatch(/valid language code/);
    expect(problems(base({ localization: { locales: ['all'] } })).join()).toMatch(/reserved/);
  });

  test('localized group propagates to its fields; arrays inside are localized whole', () => {
    const c = sanitizeConfig(base({
      localization: { locales: ['en', 'ar'] },
      collections: [{ slug: 'p', fields: [{ name: 'seo', type: 'group', localized: true, fields: [{ name: 't', type: 'text' }, { name: 'list', type: 'array', fields: [{ name: 'x', type: 'text' }] }] }] }]
    }));
    const seo = c.collectionsBySlug.get('p').fields.find((f) => f.name === 'seo');
    expect(seo.fields.map((f) => f.localized)).toEqual([true, true]);
    expect(seo.fields[1].fields[0].localized).toBe(false);
  });

  test('defineConfig and function configs', async () => {
    const fn = defineConfig(({ env }) => ({ db, collections: [], custom: { from: env.X } }));
    expect(typeof fn).toBe('function');
    const raw = await fn({ env: { X: '1' } });
    expect(sanitizeConfig(raw).custom).toEqual({ from: '1' });
  });
});

describe('table model', () => {
  const model = buildTableModel(sanitizeConfig({ db, ...siteConfig() }));

  test('main, locales and rels tables', () => {
    expect([...model.tables.keys()].sort()).toEqual([
      'insights', 'insights_locales', 'insights_rels', 'media', 'media_locales', 'navigation', 'navigation_locales', 'navigation_rels',
      'pages', 'pages_locales', 'pages_rels', 'products', 'products_locales', 'site_settings', 'users'
    ]);
    const cols = (t) => model.tables.get(t).columns.map((c) => c.name);
    expect(cols('insights')).toEqual(['id', 'created_at', 'updated_at', 'slug', 'status', 'published_at', 'author_id', 'hero_image_id', 'seo_image_id', 'internal_note']);
    expect(cols('insights_locales')).toEqual(['id', '_parent_id', '_locale', 'title', 'excerpt', 'body', 'seo_title']);
    expect(cols('insights_rels')).toEqual(['id', 'parent_id', 'path', 'locale', 'order', 'products_id']);
    expect(cols('pages_rels')).toEqual(['id', 'parent_id', 'path', 'locale', 'order', 'insights_id', 'media_id', 'pages_id', 'products_id']);
  });

  test('foreign keys, unique indexes and locations', () => {
    const insights = model.tables.get('insights');
    expect(insights.columns.find((c) => c.name === 'author_id').references).toEqual({ table: 'users', column: 'id', onDelete: 'set null' });
    expect(insights.indexes.find((i) => i.unique)).toEqual({ name: 'insights_slug_unique', columns: ['slug'], unique: true });
    const loc = model.collections.get('insights').locations;
    expect(loc.get('seo.title')).toMatchObject({ kind: 'column', table: 'locales', column: 'seo_title', localized: true });
    expect(loc.get('relatedProducts')).toMatchObject({ kind: 'rels', localized: false });
  });

  test('column name collisions are reported', () => {
    const config = sanitizeConfig(base({ collections: [{ slug: 'p', fields: [{ name: 'seo_title', type: 'text' }, { name: 'seo', type: 'group', fields: [{ name: 'title', type: 'text' }] }] }] }));
    expect(() => buildTableModel(config)).toThrow(/two columns named "seo_title"/);
  });
});

describe('utils', () => {
  test('uuidv7 is v7, unique and increasing', () => {
    const list = Array.from({ length: 2000 }, () => uuidv7());
    expect(list[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(list).size).toBe(list.length);
    expect([...list].sort()).toEqual(list);
  });

  test('names', () => {
    expect(toSnakeCase('publishedAt')).toBe('published_at');
    expect(toSnakeCase('site-settings')).toBe('site_settings');
    expect(toSnakeCase('HTMLTitle')).toBe('html_title');
    expect(toLabel('publishedAt')).toBe('Published at');
  });
});

describe('createCMS', () => {
  test('throws ConfigError for a bad config before touching the database', async () => {
    await expect(createCMS({ collections: [] }, { env: {} })).rejects.toBeInstanceOf(ConfigError);
  });
});
