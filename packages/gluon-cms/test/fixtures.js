import { createCMS, slugField } from '../src/index.js';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { postgresAdapter } from '@gluon-cms/db-postgres';

export const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));
export const isEditor = ({ user }) => Boolean(user?.roles?.some((r) => r === 'admin' || r === 'editor'));
export const anyone = () => true;
export const publishedOrEditor = ({ user }) => (isEditor({ user }) ? true : { status: { equals: 'published' } });

export const admin = { id: 'admin-1', roles: ['admin'] };
export const editor = { id: 'editor-1', roles: ['editor'] };
export const visitor = null;

/** A content model close to the example corporate site. */
/** A 1×1 PNG, for upload collections in tests. */
export const TINY_PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
);
export const tinyFile = (name = 'pixel.png') => ({ data: TINY_PNG, name });

/**
 * Storage adapter that keeps files in memory, so tests never touch the disk. With `remote` it also
 * has everything optional a bucket has: `stat`, `list`, `location` and `overwrite`.
 * @param {{ remote?: string | boolean }} [options]  remote: true, or the name of the place
 */
export function memoryStorage({ remote = false } = {}) {
  const files = new Map();
  const storage = {
    name: 'memory',
    files,
    async put({ key, body, contentType, cacheControl = undefined, contentDisposition = undefined, overwrite = false }) {
      if (files.has(key) && !(remote && overwrite)) throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      files.set(key, { body: new Uint8Array(body), contentType, cacheControl, contentDisposition });
    },
    async get(key, range) {
      const f = files.get(key);
      if (!f) return null;
      const start = range?.start ?? 0;
      const end = range?.end ?? f.body.length - 1;
      const slice = f.body.subarray(start, end + 1);
      return { body: new Response(slice).body, size: slice.length, totalSize: f.body.length, etag: null, lastModified: null };
    },
    async has(key) {
      return files.has(key);
    },
    async delete(key) {
      files.delete(key);
    }
  };
  if (!remote) return storage;
  return Object.assign(storage, {
    location: `memory:${typeof remote === 'string' ? remote : 'bucket'}`,
    async stat(key) {
      const f = files.get(key);
      return f ? { totalSize: f.body.length, etag: null, lastModified: null } : null;
    },
    async *list({ prefix }) {
      for (const [key, f] of [...files]) if (key.startsWith(prefix)) yield { key, size: f.body.length };
    }
  });
}

export function siteConfig(overrides = {}) {
  return {
    upload: { storage: memoryStorage() },
    localization: {
      locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }],
      defaultLocale: 'en'
    },
    collections: [
      {
        slug: 'users',
        admin: { useAsTitle: 'name' },
        access: { read: anyone, create: isAdmin, update: isAdmin, delete: isAdmin },
        fields: [
          { name: 'name', type: 'text', required: true },
          { name: 'email', type: 'email', unique: true },
          { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'], access: { update: isAdmin } },
          { name: 'salary', type: 'number', access: { read: isAdmin } }
        ]
      },
      {
        slug: 'media',
        upload: true,
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        fields: [{ name: 'alt', type: 'text', required: true, localized: true }]
      },
      {
        slug: 'products',
        admin: { useAsTitle: 'name' },
        access: { read: publishedOrEditor, create: isEditor, update: isEditor, delete: isEditor },
        fields: [
          { name: 'name', type: 'text', required: true, localized: true },
          slugField({ from: 'name' }),
          { name: 'status', type: 'select', options: ['draft', 'published'], defaultValue: 'draft' },
          { name: 'range', type: 'select', options: ['still', 'sparkling'] },
          { name: 'sizes', type: 'select', hasMany: true, options: ['330ml', '500ml', '1.5L'] },
          { name: 'image', type: 'upload', relationTo: 'media' },
          {
            name: 'minerals',
            type: 'group',
            fields: [
              { name: 'calcium', type: 'number', min: 0 },
              { name: 'magnesium', type: 'number', min: 0 }
            ]
          },
          { name: 'ph', type: 'number', min: 0, max: 14 },
          { name: 'featured', type: 'checkbox', defaultValue: false }
        ]
      },
      {
        slug: 'insights',
        access: { read: publishedOrEditor, create: isEditor, update: isEditor, delete: isEditor },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true, maxLength: 160 },
          slugField({ from: 'title' }),
          { name: 'status', type: 'select', options: ['draft', 'published'], defaultValue: 'draft' },
          { name: 'publishedAt', type: 'date' },
          { name: 'author', type: 'relationship', relationTo: 'users' },
          { name: 'heroImage', type: 'upload', relationTo: 'media' },
          { name: 'excerpt', type: 'textarea', localized: true },
          { name: 'body', type: 'richText', localized: true },
          { name: 'relatedProducts', type: 'relationship', relationTo: 'products', hasMany: true, maxRows: 4 },
          {
            name: 'seo',
            type: 'group',
            fields: [
              { name: 'title', type: 'text', localized: true, maxLength: 70 },
              { name: 'image', type: 'upload', relationTo: 'media' }
            ]
          },
          { name: 'internalNote', type: 'text', access: { read: isEditor, create: isEditor, update: isEditor } }
        ]
      },
      {
        slug: 'pages',
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'slug', type: 'text', required: true, unique: true },
          {
            name: 'layout',
            type: 'blocks',
            localized: true,
            blocks: [
              {
                slug: 'hero',
                fields: [
                  { name: 'heading', type: 'text', required: true },
                  { name: 'image', type: 'upload', relationTo: 'media' },
                  {
                    name: 'cta',
                    type: 'group',
                    fields: [
                      { name: 'label', type: 'text' },
                      { name: 'link', type: 'relationship', relationTo: ['pages', 'insights', 'products'] }
                    ]
                  }
                ]
              },
              {
                slug: 'productGrid',
                fields: [
                  { name: 'heading', type: 'text' },
                  { name: 'products', type: 'relationship', relationTo: 'products', hasMany: true }
                ]
              }
            ]
          },
          { name: 'parent', type: 'relationship', relationTo: 'pages' },
          { name: 'tags', type: 'array', fields: [{ name: 'label', type: 'text', required: true }, { name: 'weight', type: 'number' }] }
        ]
      }
    ],
    globals: [
      {
        slug: 'navigation',
        access: { read: anyone, update: isEditor },
        fields: [
          {
            name: 'items',
            type: 'array',
            localized: true,
            maxRows: 8,
            fields: [
              { name: 'label', type: 'text', required: true },
              { name: 'page', type: 'relationship', relationTo: 'pages' }
            ]
          }
        ]
      },
      {
        slug: 'site-settings',
        access: { read: anyone, update: isAdmin },
        fields: [
          { name: 'siteName', type: 'text', defaultValue: 'Example Co.' },
          { name: 'analyticsId', type: 'text', access: { read: isAdmin } }
        ]
      }
    ],
    ...overrides
  };
}

/**
 * A fresh, empty database for one CMS, with push on. The database comes from GLUON_TEST_DB:
 * - `sqlite` (default): in-memory SQLite;
 * - `pglite`: in-memory PGlite (Postgres in WebAssembly);
 * - `postgres`: a new schema in the server at GLUON_TEST_PG_URL, dropped when the CMS closes.
 */
export function testAdapter(extra = {}) {
  const kind = process.env.GLUON_TEST_DB ?? 'sqlite';
  if (kind === 'sqlite') return sqliteAdapter({ url: ':memory:', push: true, ...extra });
  if (kind === 'pglite') return postgresAdapter({ pglite: true, push: true, ...extra });
  if (kind === 'postgres') {
    const url = process.env.GLUON_TEST_PG_URL;
    if (!url) throw new Error('GLUON_TEST_DB=postgres needs GLUON_TEST_PG_URL');
    const schema = `t_${process.pid}_${++schemas}_${Date.now().toString(36)}`;
    const adapter = postgresAdapter({ url, schema, max: 4, push: true, ...extra });
    const init = adapter.init;
    adapter.init = async (args) => {
      const db = await init(args);
      const close = db.close;
      db.close = async () => {
        await db.runStatements([`DROP SCHEMA IF EXISTS "${schema}" CASCADE`]).catch(() => {});
        await close();
      };
      return db;
    };
    return adapter;
  }
  throw new Error(`Unknown GLUON_TEST_DB "${kind}"`);
}
let schemas = 0;

/** A fresh CMS on an empty test database (see testAdapter). */
export async function makeCMS(config = siteConfig()) {
  return createCMS({ db: testAdapter(), ...config }, { env: {} });
}

/** Rich text with one paragraph. */
export const para = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

export const TEST_SECRET = 'test-secret-that-is-at-least-32-characters';
export const PASSWORD = 'correct horse battery staple';

/**
 * The site config with `users` as an auth collection: low hashing cost (fast tests), three
 * attempts before lockout, and an email `send` that records messages in `outbox`.
 */
export function authSiteConfig({ auth = {}, ...overrides } = {}) {
  const config = siteConfig();
  /** @type {any[]} */
  const outbox = [];
  const users = config.collections.find((c) => c.slug === 'users');
  Object.assign(users, {
    auth: { password: { hashCost: 2 ** 14 }, maxLoginAttempts: 3, lockTime: 60, ...auth },
    access: {
      read: anyone,
      create: isAdmin,
      update: ({ user }) => (isAdmin({ user }) ? true : { id: { equals: user?.id ?? '' } }),
      delete: isAdmin
    }
  });
  return {
    config: {
      ...config,
      secret: TEST_SECRET,
      email: { from: 'cms@example.com', send: async (message) => void outbox.push(message) },
      ...overrides
    },
    outbox
  };
}

/** A user in the auth config, created with overrideAccess. */
export async function seedUser(cms, { email = 'sara@example.com', roles = ['editor'], password = PASSWORD, name = 'Sara' } = {}) {
  return cms.create({ collection: 'users', data: { name, email, roles, password }, overrideAccess: true });
}
