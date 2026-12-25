import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { createCMS } from '../src/index.js';
import { actions } from '../src/admin/actions.js';
import { PASSWORD, TEST_SECRET, anyone, isAdmin, isEditor, testAdapter } from './fixtures.js';

/** The admin panel's `?/save` when the document changed after the form was opened. */

/** @type {any} */
let cms;
/** @type {Record<string, any>} signed-in users by name */
let users;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';
const INTENTS = ['draft', 'autosave', 'publish', 'publishAll'];
const writers = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
/** An admin reads every account, anybody else only their own. */
const ownAccount = ({ user }) => (isAdmin({ user }) ? true : { id: { equals: user?.id ?? '' } });

/** The same fields everywhere, so every kind of document can be tried the same way. */
const fields = () => [
  { name: 'title', type: 'text', localized: true },
  { name: 'secret', type: 'text', access: { read: isAdmin } },
  { name: 'link', type: 'relationship', relationTo: 'targets' },
  { name: 'hiddenLink', type: 'relationship', relationTo: 'vault' }
];

beforeEach(async () => {
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    localization: { locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }], defaultLocale: 'en' },
    collections: [
      {
        slug: 'users',
        auth: { password: { hashCost: 2 ** 14 } },
        admin: { useAsTitle: 'name' },
        access: { read: ownAccount, create: isAdmin, update: ownAccount, delete: isAdmin },
        fields: [
          { name: 'name', type: 'text' },
          { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'] },
          { name: 'salary', type: 'number', access: { read: isAdmin } }
        ]
      },
      { slug: 'targets', admin: { useAsTitle: 'name' }, access: writers, fields: [{ name: 'name', type: 'text' }] },
      { slug: 'vault', admin: { useAsTitle: 'name' }, access: { ...writers, read: isAdmin }, fields: [{ name: 'name', type: 'text' }] },
      { slug: 'plain', access: writers, fields: fields() },
      { slug: 'history', versions: true, access: writers, fields: fields() },
      { slug: 'pages', versions: { drafts: true }, access: writers, fields: fields() },
      // Editors may edit, but not see drafts or history.
      { slug: 'news', versions: { drafts: true }, access: { ...writers, readVersions: isAdmin }, fields: fields() },
      // An editor may update what they can no longer read.
      {
        slug: 'shy',
        access: { ...writers, read: ({ user }) => (isAdmin({ user }) ? true : { title: { not_equals: 'Hidden' } }) },
        fields: [{ name: 'title', type: 'text' }]
      }
    ],
    globals: [
      { slug: 'settings', access: { read: anyone, update: isEditor }, fields: fields() },
      { slug: 'banner', versions: { drafts: true }, access: { read: anyone, update: isEditor }, fields: fields() }
    ]
  });
  users = {};
  for (const [name, role] of [
    ['Ada', 'admin'],
    ['Eve', 'editor']
  ]) {
    const email = `${name.toLowerCase()}@example.com`;
    const doc = await cms.create({ collection: 'users', data: { email, name, roles: [role], password: PASSWORD }, overrideAccess: true });
    const { token } = await cms.login({ collection: 'users', email, password: PASSWORD });
    users[name] = { ...doc, collection: 'users', cookie: `gluon_session=${token}` };
  }
});

/**
 * Run `?/save` as the panel posts it. `token` is left out of the form when undefined.
 * @param {string} name  who is signed in
 * @param {string} path  admin path after /admin/
 */
async function save(name, path, data, { token, intent = 'publish', locale = 'en' } = {}) {
  const url = new URL(`${ORIGIN}/admin/${path}`);
  const body = new FormData();
  body.set('_data', JSON.stringify(data));
  body.set('_locale', locale);
  body.set('_intent', intent);
  if (token !== undefined) body.set('_updatedAt', token);
  const event = {
    url,
    params: { path },
    request: new Request(url, { method: 'POST', headers: { cookie: users[name].cookie, origin: ORIGIN }, body }),
    locals: /** @type {any} */ ({}),
    cookies: { set: () => {} },
    getClientAddress: () => '10.0.0.7'
  };
  await cms.handle({ event, resolve: async () => new Response('ok') });
  return /** @type {any} */ (await actions.save(event));
}

/** Somebody else's write, through the Local API as that user. */
const by = (name) => ({ user: users[name], locale: 'en' });

const create = (collection, data) => cms.create({ collection, data, ...by('Ada') });
const stored = (collection, id) => cms.findByID({ collection, id, locale: 'en', draft: true, overrideAccess: true });

function expectConflict(result, intent = 'publish') {
  expect(isActionFailure(result)).toBe(true);
  expect(result.status).toBe(409);
  expect(Object.keys(result.data).sort()).toEqual(['action', 'conflict', 'intent', 'message']);
  expect(result.data).toMatchObject({ action: 'save', intent });
  expect(result.data.message).toBeTruthy();
  expect(Object.keys(result.data.conflict).sort()).toEqual(['by', 'doc', 'publication', 'related', 'updatedAt']);
  return result.data.conflict;
}

describe('saving a collection document', () => {
  test.each(['plain', 'history', 'pages'])('%s: without _updatedAt nothing is checked', async (collection) => {
    const doc = await create(collection, { title: 'One' });
    await cms.update({ collection, id: doc.id, data: { title: 'Two' }, ...by('Ada') });
    const result = await save('Eve', `collections/${collection}/${doc.id}`, { title: 'Mine' });
    expect(result.saved).toBe(true);
    expect(result.doc.title).toBe('Mine');
  });

  test.each(['plain', 'history', 'pages'])('%s: a fresh value saves and returns the new one', async (collection) => {
    const doc = await create(collection, { title: 'One' });
    let token = doc.updatedAt;
    // Each save starts from what the one before returned.
    for (const intent of INTENTS) {
      const result = await save('Eve', `collections/${collection}/${doc.id}`, { title: intent }, { token, intent });
      expect(result.saved).toBe(true);
      expect(result.doc.updatedAt > token).toBe(true);
      token = result.doc.updatedAt;
    }
    expect((await stored(collection, doc.id)).updatedAt).toBe(token);
  });

  test.each(['plain', 'history', 'pages'])('%s: a stale value is refused for every intent and writes nothing', async (collection) => {
    const doc = await create(collection, { title: 'One' });
    await cms.update({ collection, id: doc.id, data: { title: 'Theirs' }, ...by('Ada') });
    const before = await stored(collection, doc.id);
    const versions = async () => (collection === 'plain' ? 0 : (await cms.findVersions({ collection, id: doc.id, overrideAccess: true })).totalDocs);
    const count = await versions();
    for (const intent of INTENTS) {
      const result = await save('Eve', `collections/${collection}/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt, intent });
      const conflict = expectConflict(result, intent);
      expect(conflict.updatedAt).toBe(before.updatedAt);
      expect(conflict.doc).toMatchObject({ id: doc.id, title: 'Theirs', updatedAt: before.updatedAt });
      expect(conflict.publication === null).toBe(collection !== 'pages');
    }
    expect(await stored(collection, doc.id)).toEqual(before);
    expect(await versions()).toBe(count);
  });

  test('doc is the latest draft in the edited language, with its publication state', async () => {
    const doc = await create('pages', { title: 'Live' });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'مسودة' }, user: users.Ada, locale: 'ar', draft: true });
    const result = await save('Eve', `collections/pages/${doc.id}`, { title: 'لي' }, { token: doc.updatedAt, intent: 'draft', locale: 'ar' });
    const conflict = expectConflict(result, 'draft');
    expect(conflict.doc.title).toBe('مسودة');
    expect(conflict.publication.statuses).toEqual({ en: 'published', ar: 'draft' });
  });

  test('without draft access doc is the published copy, but updatedAt is the latest', async () => {
    const doc = await create('news', { title: 'Live' });
    await cms.update({ collection: 'news', id: doc.id, data: { title: 'Unpublished' }, draft: true, ...by('Ada') });
    const latest = (await stored('news', doc.id)).updatedAt;
    const conflict = expectConflict(await save('Eve', `collections/news/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt }));
    expect(conflict.doc.title).toBe('Live');
    expect(conflict.updatedAt).toBe(latest);
    expect(conflict.publication).toBeNull();
  });

  test('by names the other editor, only with versions the user may read', async () => {
    for (const [collection, name] of [
      ['history', 'Eve'],
      ['pages', 'Eve'],
      ['plain', null]
    ]) {
      const doc = await create(collection, { title: 'One' });
      await cms.update({ collection, id: doc.id, data: { title: 'Two' }, ...by('Eve') });
      const result = await save('Ada', `collections/${collection}/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt });
      expect(expectConflict(result).by).toBe(name);
    }
    // No readVersions permission.
    const doc = await create('news', { title: 'One' });
    await cms.update({ collection: 'news', id: doc.id, data: { title: 'Two' }, ...by('Ada') });
    expect(expectConflict(await save('Eve', `collections/news/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt })).by).toBeNull();
  });

  test('by is null when the user may not read that person', async () => {
    const doc = await create('history', { title: 'One' });
    await cms.update({ collection: 'history', id: doc.id, data: { title: 'Two' }, ...by('Ada') });
    const conflict = expectConflict(await save('Eve', `collections/history/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt }));
    expect(conflict.by).toBeNull();
  });

  test('related has the titles of newly linked documents', async () => {
    const target = await create('targets', { name: 'New target' });
    const doc = await create('plain', { title: 'One' });
    await cms.update({ collection: 'plain', id: doc.id, data: { link: target.id }, ...by('Ada') });
    const conflict = expectConflict(await save('Eve', `collections/plain/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt }));
    expect(conflict.related[`targets:${target.id}`].title).toBe('New target');
  });

  test('fields and linked documents the user may not read are not sent', async () => {
    const hidden = await create('vault', { name: 'Classified' });
    for (const collection of ['plain', 'history', 'pages']) {
      const doc = await create(collection, { title: 'One' });
      await cms.update({ collection, id: doc.id, data: { secret: 'do not tell', hiddenLink: hidden.id }, ...by('Ada') });
      const conflict = expectConflict(await save('Eve', `collections/${collection}/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt }));
      expect(conflict.doc).not.toHaveProperty('secret');
      expect(JSON.stringify(conflict)).not.toContain('do not tell');
      expect(JSON.stringify(conflict)).not.toContain('Classified');
    }
  });

  test('a document the user can no longer read is an ordinary failure', async () => {
    const doc = await create('shy', { title: 'One' });
    await cms.update({ collection: 'shy', id: doc.id, data: { title: 'Hidden' }, ...by('Ada') });
    const result = await save('Eve', `collections/shy/${doc.id}`, { title: 'Mine' }, { token: doc.updatedAt });
    expect(result.status).toBe(404);
    expect(result.data).not.toHaveProperty('conflict');
  });

  test('_updatedAt is ignored when creating', async () => {
    for (const token of ['', 'not a date', '2000-01-01T00:00:00.000Z']) {
      const result = await save('Eve', 'collections/plain/create', { title: 'New' }, { token });
      expect(result.created).toBe(true);
    }
  });
});

describe('saving a global', () => {
  test.each(['settings', 'banner'])('%s: fresh saves, stale is refused for every intent', async (slug) => {
    const first = await save('Eve', `globals/${slug}`, { title: 'First' }, { token: '' });
    expect(first.saved).toBe(true);
    let token = first.doc.updatedAt;
    for (const intent of INTENTS) {
      const result = await save('Eve', `globals/${slug}`, { title: intent }, { token, intent });
      expect(result.saved).toBe(true);
      token = result.doc.updatedAt;
    }
    await cms.updateGlobal({ slug, data: { title: 'Theirs', secret: 'do not tell' }, ...by('Ada') });
    const read = () => cms.findGlobal({ slug, locale: 'en', draft: true, overrideAccess: true });
    const before = await read();
    for (const intent of INTENTS) {
      const conflict = expectConflict(await save('Eve', `globals/${slug}`, { title: 'Mine' }, { token, intent }), intent);
      expect(conflict.updatedAt).toBe(before.updatedAt);
      expect(conflict.doc.title).toBe('Theirs');
      expect(conflict.doc).not.toHaveProperty('secret');
      expect(conflict.by).toBeNull();
      expect(conflict.publication === null).toBe(slug === 'settings');
    }
    expect(await read()).toEqual(before);
    expect((await save('Eve', `globals/${slug}`, { title: 'Unchecked' })).saved).toBe(true);
  });

  test.each(['settings', 'banner'])("%s: '' means never saved, so it conflicts once it exists", async (slug) => {
    await cms.updateGlobal({ slug, data: { title: 'Theirs' }, ...by('Ada') });
    const conflict = expectConflict(await save('Eve', `globals/${slug}`, { title: 'Mine' }, { token: '' }));
    expect(conflict.doc.title).toBe('Theirs');
    expect(conflict.updatedAt).toBe(conflict.doc.updatedAt);
    expect(conflict.by).toBeNull();
  });

  test('by names the other editor to someone who may read accounts', async () => {
    await cms.updateGlobal({ slug: 'banner', data: { title: 'Theirs' }, ...by('Eve') });
    expect(expectConflict(await save('Ada', 'globals/banner', { title: 'Mine' }, { token: '' })).by).toBe('Eve');
  });
});

describe('saving the account', () => {
  test("checks the signed-in user's own account", async () => {
    const opened = users.Eve.updatedAt;
    const fresh = await save('Eve', 'account', { name: 'Eve B' }, { token: opened });
    expect(fresh.saved).toBe(true);
    expect(fresh.doc.updatedAt > opened).toBe(true);
    await cms.update({ collection: 'users', id: users.Eve.id, data: { name: 'Eve C', salary: 90210 }, overrideAccess: true });
    const conflict = expectConflict(await save('Eve', 'account', { name: 'Mine' }, { token: fresh.doc.updatedAt }));
    expect(conflict.doc).toMatchObject({ id: users.Eve.id, name: 'Eve C' });
    expect(conflict.doc).not.toHaveProperty('salary');
    expect(conflict).toMatchObject({ by: null, publication: null, related: {} });
    expect((await stored('users', users.Eve.id)).name).toBe('Eve C');
  });
});
