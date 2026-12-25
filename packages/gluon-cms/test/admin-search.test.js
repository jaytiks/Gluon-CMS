import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { createCMS } from '../src/index.js';
import { actions } from '../src/admin/actions.js';
import { load } from '../src/admin/load.js';
import { getClientConfig } from '../src/admin/client-config.js';
import { readListQuery } from '../src/admin/list-query.js';
import { adminHref, parseAdminPath, safeRedirect } from '../src/admin/shared/paths.js';
import { PASSWORD, TEST_SECRET, anyone, isAdmin, isEditor, testAdapter } from './fixtures.js';

/** The admin panel's search: the search view, and the search boxes of lists, trash and pickers. */

/** @type {any} */
let cms;
/** @type {Record<string, any>} signed-in users by name */
let users;
afterEach(async () => {
  await cms?.close();
  cms = undefined;
});

const ORIGIN = 'http://localhost:5173';
const writers = { read: isEditor, create: isEditor, update: isEditor, delete: isEditor };
const fields = [
  { name: 'title', type: 'text' },
  { name: 'body', type: 'textarea' }
];

async function setup({ search = true } = {}) {
  const on = search ? { search: true } : {};
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    scheduler: false,
    localization: {
      locales: [
        { code: 'en', label: 'English' },
        { code: 'ar', label: 'العربية' }
      ],
      defaultLocale: 'en'
    },
    collections: [
      {
        slug: 'users',
        auth: { password: { hashCost: 2 ** 14 } },
        admin: { useAsTitle: 'name' },
        access: { read: anyone, create: isAdmin, update: isAdmin, delete: isAdmin },
        fields: [
          { name: 'name', type: 'text' },
          { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor', 'viewer'] }
        ]
      },
      { slug: 'pages', ...on, trash: true, versions: { drafts: true }, admin: { useAsTitle: 'title' }, access: writers, fields },
      { slug: 'notes', ...on, admin: { useAsTitle: 'title' }, access: writers, fields },
      { slug: 'secrets', ...on, admin: { useAsTitle: 'title' }, access: { ...writers, read: isAdmin }, fields },
      { slug: 'internal', ...on, admin: { useAsTitle: 'title', hidden: true }, access: writers, fields },
      { slug: 'plain', admin: { useAsTitle: 'title' }, access: writers, fields },
      {
        slug: 'links',
        admin: { useAsTitle: 'title' },
        access: writers,
        fields: [
          { name: 'title', type: 'text' },
          { name: 'page', type: 'relationship', relationTo: 'pages' }
        ]
      }
    ]
  });
  users = {};
  for (const [name, role] of [
    ['Ada', 'admin'],
    ['Eve', 'editor'],
    ['Vic', 'viewer']
  ]) {
    const email = `${name.toLowerCase()}@example.com`;
    const doc = await cms.create({
      collection: 'users',
      data: { email, name, roles: [role], password: PASSWORD },
      overrideAccess: true
    });
    const { token } = await cms.login({ collection: 'users', email, password: PASSWORD });
    users[name] = { ...doc, collection: 'users', cookie: `gluon_session=${token}` };
  }
}

async function request(name, path, { query = '', form } = {}) {
  const url = new URL(`${ORIGIN}/admin/${path}${query}`);
  let body;
  if (form) {
    body = new FormData();
    for (const [k, v] of Object.entries(form)) body.set(k, v);
  }
  const event = {
    url,
    params: { path },
    request: new Request(url, {
      method: form ? 'POST' : 'GET',
      headers: { cookie: users[name].cookie, origin: ORIGIN },
      body
    }),
    locals: /** @type {any} */ ({}),
    cookies: { set: () => {}, get: () => undefined, delete: () => {} },
    getClientAddress: () => '10.0.0.7'
  };
  await cms.handle({ event, resolve: async () => new Response('ok') });
  return event;
}

const view = async (name, path, query) =>
  /** @type {any} */ (await load(await request(name, path, { query })));
const search = (name, query) => view(name, 'search', query);
const create = (collection, data, extra = {}) =>
  cms.create({ collection, data, user: users.Ada, locale: 'en', ...extra });
const titles = (data) => data.result.docs.map((d) => d.title).sort();

describe('paths and client config', () => {
  test('/admin/search is the search view, and nothing below it', () => {
    expect(parseAdminPath('search')).toEqual({ view: 'search' });
    expect(parseAdminPath('search/x')).toEqual({ view: 'notFound' });
    expect(parseAdminPath('collections/search')).toEqual({ view: 'list', collection: 'search' });
    expect(adminHref('/admin', 'search')).toBe('/admin/search');
    expect(safeRedirect('/admin/search?q=a', '/admin')).toBe('/admin/search?q=a');
  });

  test('says which collections are searched, not which fields', async () => {
    await setup();
    const of = (slug) => getClientConfig(cms.config).collections.find((c) => c.slug === slug).search;
    expect(of('pages')).toBe(true);
    expect(of('plain')).toBe(false);
  });
});

describe('list query', () => {
  const client = (on, searchable = ['title']) => ({ search: on, admin: { listSearchableFields: searchable, pagination: { defaultLimit: 25, limits: [25] } } });
  const collection = { fields, defaultSort: '-createdAt' };
  const where = (q, c) => readListQuery(new URL(`${ORIGIN}/?q=${encodeURIComponent(q)}`), collection, c).where;

  test('matches the index or the listed fields', () => {
    expect(where('water', client(true))).toEqual({ or: [{ _search: { like: 'water' } }, { title: { like: 'water' } }] });
    expect(where('water', client(true, []))).toEqual({ or: [{ _search: { like: 'water' } }] });
  });

  test('is as before without search', () => {
    expect(where('water', client(false))).toEqual({ or: [{ title: { like: 'water' } }] });
    expect(where('water', client(false, []))).toBeUndefined();
    expect(where('  ', client(true))).toBeUndefined();
  });
});

describe('search view', () => {
  beforeEach(() => setup());

  test('finds words in the body, drafts included, only where the user may read', async () => {
    await create('pages', { title: 'Alpha', body: 'mineral water' }, { draft: true });
    await create('notes', { title: 'Beta', body: 'water' });
    await create('secrets', { title: 'Gamma', body: 'water' });
    await create('internal', { title: 'Delta', body: 'water' });
    await create('plain', { title: 'water', body: 'water' });

    const data = await search('Eve', '?q=water');
    expect(data.view).toBe('search');
    expect(data.locale).toBe('en');
    expect(data.query).toEqual({ q: 'water', collection: null, page: 1 });
    expect(data.collections).toEqual(['pages', 'notes']);
    expect(titles(data)).toEqual(['Alpha', 'Beta']);
    expect(data.result.totalDocs).toBe(2);
    const alpha = data.result.docs.find((d) => d.title === 'Alpha');
    expect(alpha.excerpt).toContainEqual({ text: 'water', hit: true });
    expect(alpha).not.toHaveProperty('doc');
    // Only collections with drafts have a status.
    expect(data.statuses).toEqual({ [`pages:${alpha.id}`]: 'draft' });

    const all = await search('Ada', '?q=water');
    expect(all.collections).toEqual(['pages', 'notes', 'secrets']);
    expect(titles(all)).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  test('statuses tell published, changed and draft apart', async () => {
    const live = await create('pages', { title: 'Live water' });
    const changed = await create('pages', { title: 'Old water' });
    await cms.update({ collection: 'pages', id: changed.id, data: { title: 'New water' }, draft: true, locale: 'en', user: users.Ada });
    const data = await search('Eve', '?q=water');
    expect(data.statuses).toEqual({ [`pages:${live.id}`]: 'published', [`pages:${changed.id}`]: 'changed' });
  });

  test('filters by collection; one that is not for this user means all', async () => {
    await create('pages', { title: 'water page' });
    await create('notes', { title: 'water note' });
    expect(titles(await search('Eve', '?q=water&collection=notes'))).toEqual(['water note']);
    for (const slug of ['secrets', 'internal', 'plain', 'nope', '']) {
      const data = await search('Eve', `?q=water&collection=${slug}`);
      expect(data.query.collection).toBeNull();
      expect(data.result.totalDocs).toBe(2);
    }
  });

  test('pages of 20, and a bad page number is page 1', async () => {
    for (let i = 0; i < 22; i++) await create('notes', { title: `water ${i}` });
    const first = await search('Eve', '?q=water');
    expect(first.result).toMatchObject({ totalDocs: 22, totalPages: 2, page: 1, limit: 20 });
    expect((await search('Eve', '?q=water&page=2')).result.docs).toHaveLength(2);
    for (const bad of ['0', '-3', 'x', '1.5', '1e99']) {
      expect((await search('Eve', `?q=water&page=${bad}`)).query.page).toBe(1);
    }
    expect((await search('Eve', '?q=water&page=9')).result.docs).toEqual([]);
  });

  test('searches the content language asked for', async () => {
    const doc = await create('pages', { title: 'Water' });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'ماء' }, locale: 'ar', user: users.Ada });
    const data = await search('Eve', `?q=${encodeURIComponent('ماء')}&locale=ar`);
    expect(data.locale).toBe('ar');
    expect(data.result.totalDocs).toBe(1);
  });

  test('no query and no words give an empty page', async () => {
    await create('notes', { title: 'water' });
    for (const query of ['', '?q=', `?q=${encodeURIComponent('???')}`]) {
      expect((await search('Eve', query)).result.totalDocs).toBe(0);
    }
  });

  test('is not found for someone with nothing to search, and needs a session', async () => {
    // A viewer may read `users`, which has no search here.
    expect((await search('Vic', '?q=water')).view).toBe('notFound');
    const event = await request('Eve', 'search', { query: '?q=water' });
    event.request = new Request(event.url);
    event.locals = {};
    await cms.handle({ event, resolve: async () => new Response('ok') });
    await expect(load(event)).rejects.toMatchObject({ status: 303, location: `/admin/login?redirect=${encodeURIComponent('/admin/search?q=water')}` });
  });
});

describe('without search anywhere', () => {
  beforeEach(() => setup({ search: false }));

  test('there is no search view', async () => {
    expect((await search('Ada', '?q=water')).view).toBe('notFound');
  });
});

describe('search boxes', () => {
  beforeEach(() => setup());

  const listed = async (path, q) => (await view('Eve', path, `?q=${encodeURIComponent(q)}`)).result.docs.map((d) => d.title);
  const picked = async (q) => {
    const link = await create('links', { title: 'Link' });
    const answer = await actions.search(
      await request('Eve', `collections/links/${link.id}`, { form: { field: 'page', relationTo: 'pages', q } })
    );
    return /** @type {any} */ (answer).docs.map((d) => d.title);
  };

  test('a list matches the body, and the title as before', async () => {
    await create('pages', { title: 'Alpha ???', body: 'mineral water' });
    await create('pages', { title: 'Beta', body: 'nothing' });
    expect(await listed('collections/pages', 'water')).toEqual(['Alpha ???']);
    expect(await listed('collections/pages', 'bet')).toEqual(['Beta']);
    // Text without a word finds nothing in the index, but the title is still matched.
    expect(await listed('collections/pages', '???')).toEqual(['Alpha ???']);
    expect(await picked('water')).toEqual(['Alpha ???']);
    expect(await picked('???')).toEqual(['Alpha ???']);
  });

  test('a list without search matches only the listed fields', async () => {
    await create('plain', { title: 'Alpha', body: 'water' });
    expect(await listed('collections/plain', 'water')).toEqual([]);
    expect(await listed('collections/plain', 'alp')).toEqual(['Alpha']);
  });

  test('the trash matches the body too', async () => {
    const doc = await create('pages', { title: 'Alpha', body: 'water' });
    await cms.delete({ collection: 'pages', id: doc.id, user: users.Ada });
    expect(await listed('collections/pages/trash', 'water')).toEqual(['Alpha']);
    expect((await search('Eve', '?q=water')).result.totalDocs).toBe(0);
  });
});
