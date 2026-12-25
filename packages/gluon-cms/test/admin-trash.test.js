import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { createCMS } from '../src/index.js';
import { actions } from '../src/admin/actions.js';
import { load } from '../src/admin/load.js';
import { getClientConfig } from '../src/admin/client-config.js';
import { parseAdminPath } from '../src/admin/shared/paths.js';
import { PASSWORD, TEST_SECRET, anyone, isAdmin, isEditor, para, testAdapter } from './fixtures.js';

/** The admin panel's trash: the trash view, its actions, and links to trashed documents. */

/** @type {any} */
let cms;
/** @type {Record<string, any>} signed-in users by name */
let users;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';
const writers = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };

beforeEach(async () => {
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    collections: [
      {
        slug: 'users',
        auth: { password: { hashCost: 2 ** 14 } },
        admin: { useAsTitle: 'name' },
        access: { read: anyone, create: isAdmin, update: isAdmin, delete: isAdmin },
        fields: [
          { name: 'name', type: 'text' },
          { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'] }
        ]
      },
      {
        slug: 'targets',
        trash: { retentionDays: 30 },
        admin: { useAsTitle: 'name' },
        access: writers,
        fields: [{ name: 'name', type: 'text' }]
      },
      {
        slug: 'vault',
        trash: true,
        admin: { useAsTitle: 'name' },
        access: { ...writers, read: isAdmin },
        fields: [{ name: 'name', type: 'text' }]
      },
      { slug: 'plain', access: writers, fields: [{ name: 'title', type: 'text' }] },
      {
        slug: 'pages',
        trash: true,
        versions: { drafts: true },
        admin: { useAsTitle: 'title' },
        access: writers,
        fields: [
          { name: 'title', type: 'text' },
          { name: 'link', type: 'relationship', relationTo: 'targets' }
        ]
      },
      // Editors may delete, but not see drafts, so they cannot see the trash.
      {
        slug: 'news',
        trash: true,
        versions: { drafts: true },
        admin: { useAsTitle: 'title' },
        access: { ...writers, readVersions: isAdmin },
        fields: [{ name: 'title', type: 'text' }]
      },
      // Editors may not delete.
      { slug: 'kept', trash: true, access: { ...writers, delete: isAdmin }, fields: [{ name: 'title', type: 'text' }] },
      {
        slug: 'holders',
        access: writers,
        fields: [
          { name: 'title', type: 'text' },
          { name: 'link', type: 'relationship', relationTo: 'targets' },
          { name: 'many', type: 'relationship', relationTo: ['targets', 'pages'], hasMany: true },
          { name: 'hidden', type: 'relationship', relationTo: 'vault' },
          { name: 'body', type: 'richText', features: { internalLinks: ['targets'] } }
        ]
      }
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

/** A request to the admin panel as `name`, after `cms.handle`. */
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
    request: new Request(url, { method: form ? 'POST' : 'GET', headers: { cookie: users[name].cookie, origin: ORIGIN }, body }),
    locals: /** @type {any} */ ({}),
    cookies: { set: () => {}, get: () => undefined, delete: () => {} },
    getClientAddress: () => '10.0.0.7'
  };
  await cms.handle({ event, resolve: async () => new Response('ok') });
  return event;
}

const view = async (name, path, query) => /** @type {any} */ (await load(await request(name, path, { query })));
const run = async (action, name, path, form = {}) => /** @type {any} */ (await actions[action](await request(name, path, { form })));

const create = (collection, data, extra = {}) => cms.create({ collection, data, user: users.Ada, ...extra });
const trash = (collection, id) => cms.delete({ collection, id, user: users.Ada });
const titles = (data, key = 'title') => data.result.docs.map((d) => d[key]);
/** Trashed at different moments, so the order is certain. */
async function trashInOrder(collection, names, key = 'name') {
  const docs = [];
  for (const n of names) {
    const doc = await create(collection, { [key]: n });
    await new Promise((r) => setTimeout(r, 5));
    await trash(collection, doc.id);
    docs.push(doc);
  }
  return docs;
}

describe('routes and client config', () => {
  test('collections/:slug/trash', () => {
    expect(parseAdminPath('collections/pages/trash')).toEqual({ view: 'trash', collection: 'pages' });
    expect(parseAdminPath('collections/pages/trash/')).toEqual({ view: 'trash', collection: 'pages' });
    expect(parseAdminPath('collections/pages/trash/versions')).toEqual({ view: 'notFound' });
    expect(parseAdminPath('collections/trash')).toEqual({ view: 'list', collection: 'trash' });
    expect(parseAdminPath('collections/pages/abc')).toEqual({ view: 'edit', collection: 'pages', id: 'abc' });
  });

  test('each collection says whether it has a trash', () => {
    const config = getClientConfig(cms.config);
    const of = (slug) => config.collections.find((c) => c.slug === slug).trash;
    expect(of('targets')).toEqual({ retentionDays: 30 });
    expect(of('pages')).toEqual({ retentionDays: 0 });
    expect(of('plain')).toBeNull();
    expect(of('users')).toBeNull();
  });
});

describe('the trash view', () => {
  test('lists only trashed documents, newest first', async () => {
    await create('targets', { name: 'Live' });
    await trashInOrder('targets', ['First', 'Second']);
    const data = await view('Eve', 'collections/targets/trash');
    expect(data).toMatchObject({ view: 'trash', collection: 'targets', error: null, query: { q: '', page: 1, limit: 25 } });
    expect(Object.keys(data.query)).toEqual(['q', 'page', 'limit']);
    expect(titles(data, 'name')).toEqual(['Second', 'First']);
    expect(data.result.docs[0].deletedAt).toBeTruthy();
    expect(data.gluon.route).toEqual({ view: 'trash', collection: 'targets' });
  });

  test('searches and pages like the list, and takes no sort or filters', async () => {
    await trashInOrder('targets', ['Apple', 'Banana', 'Apricot']);
    expect(titles(await view('Eve', 'collections/targets/trash', '?q=ap'), 'name')).toEqual(['Apricot', 'Apple']);
    const second = await view('Eve', 'collections/targets/trash', '?limit=10&page=2');
    expect(second.query).toEqual({ q: '', page: 2, limit: 10 });
    expect(second.result).toMatchObject({ docs: [], totalDocs: 3, page: 2 });
    const other = await view('Eve', 'collections/targets/trash', '?sort=name&where[name][equals]=Apple&limit=7');
    expect(other.error).toBeNull();
    expect(other.query.limit).toBe(25);
    expect(titles(other, 'name')).toEqual(['Apricot', 'Banana', 'Apple']);
  });

  test("shows a document's latest draft", async () => {
    const doc = await create('pages', { title: 'Live' });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Newer' }, draft: true, user: users.Ada });
    await trash('pages', doc.id);
    expect(titles(await view('Eve', 'collections/pages/trash'))).toEqual(['Newer']);
  });

  test.each([
    ['without delete access', 'kept'],
    ['with drafts, without readVersions', 'news'],
    ['without read access', 'vault']
  ])('is refused %s', async (_, collection) => {
    const data = await view('Eve', `collections/${collection}/trash`);
    expect(data.view).toBe('noAccess');
    expect(data).not.toHaveProperty('result');
    expect((await view('Ada', `collections/${collection}/trash`)).view).toBe('trash');
  });

  test.each(['plain', 'users', 'nothing'])('%s has no trash', async (collection) => {
    expect((await view('Ada', `collections/${collection}/trash`)).view).toBe('notFound');
  });

  test('a trashed document cannot be opened', async () => {
    const [doc] = await trashInOrder('pages', ['Gone'], 'title');
    expect((await view('Ada', `collections/pages/${doc.id}`)).view).toBe('notFound');
    expect((await view('Ada', `collections/pages/${doc.id}/versions`)).view).toBe('notFound');
  });
});

describe('the list view', () => {
  test('counts the trash, also when it is empty', async () => {
    await create('targets', { name: 'Live' });
    expect((await view('Eve', 'collections/targets')).trash).toEqual({ total: 0 });
    await trashInOrder('targets', ['One', 'Two']);
    const data = await view('Eve', 'collections/targets', '?q=nothing');
    expect(data.trash).toEqual({ total: 2 });
    expect(data.result.totalDocs).toBe(0);
    expect(titles(await view('Eve', 'collections/targets'), 'name')).toEqual(['Live']);
  });

  test('counts drafts that were never published', async () => {
    const doc = await create('pages', { title: 'Draft' }, { draft: true });
    await trash('pages', doc.id);
    expect((await view('Eve', 'collections/pages')).trash).toEqual({ total: 1 });
  });

  test('has no trash for those who cannot see it', async () => {
    for (const collection of ['kept', 'news']) {
      expect((await view('Eve', `collections/${collection}`)).trash).toBeNull();
      expect((await view('Ada', `collections/${collection}`)).trash).toEqual({ total: 0 });
    }
    expect((await view('Ada', 'collections/plain')).trash).toBeNull();
  });
});

describe('actions', () => {
  test('delete says whether the document went to the trash', async () => {
    const page = await create('pages', { title: 'One' });
    expect(await run('delete', 'Eve', `collections/pages/${page.id}`)).toEqual({
      action: 'delete',
      deleted: true,
      trashed: true,
      list: '/admin/collections/pages'
    });
    expect((await view('Eve', 'collections/pages/trash')).result.totalDocs).toBe(1);
    const plain = await create('plain', { title: 'One' });
    expect(await run('delete', 'Eve', `collections/plain/${plain.id}`)).toMatchObject({ deleted: true, trashed: false });
  });

  test('saving the edit form cannot move a document to the trash', async () => {
    const page = await create('pages', { title: 'One' });
    const _data = JSON.stringify({ title: 'Two', deletedAt: new Date().toISOString() });
    await run('save', 'Eve', `collections/pages/${page.id}`, { _data });
    expect((await view('Eve', `collections/pages/${page.id}`)).doc).toMatchObject({ title: 'Two', deletedAt: null });
  });

  test('untrash restores the document', async () => {
    const [doc] = await trashInOrder('pages', ['Back'], 'title');
    expect(await run('untrash', 'Eve', 'collections/pages/trash', { id: doc.id })).toEqual({ action: 'untrash', id: doc.id, restored: true });
    expect((await view('Eve', `collections/pages/${doc.id}`)).doc).toMatchObject({ title: 'Back', updatedAt: doc.updatedAt });
    expect((await view('Eve', 'collections/pages/trash')).result.totalDocs).toBe(0);
  });

  test('deleteForever removes it for good', async () => {
    const [doc] = await trashInOrder('targets', ['Gone']);
    expect(await run('deleteForever', 'Eve', 'collections/targets/trash', { id: doc.id })).toEqual({
      action: 'deleteForever',
      id: doc.id,
      deleted: true
    });
    for (const action of ['untrash', 'deleteForever']) {
      const result = await run(action, 'Eve', 'collections/targets/trash', { id: doc.id });
      expect(isActionFailure(result)).toBe(true);
      expect(result.status).toBe(404);
      expect(result.data.action).toBe(action);
      expect(result.data.message).toBeTruthy();
    }
  });

  test('a restored document cannot be restored again or erased from an old trash page', async () => {
    const [doc] = await trashInOrder('targets', ['Back']);
    await cms.restore({ collection: 'targets', id: doc.id, user: users.Ada });
    for (const action of ['untrash', 'deleteForever']) {
      const result = await run(action, 'Eve', 'collections/targets/trash', { id: doc.id });
      expect(result.status).toBe(404);
      expect(result.data.action).toBe(action);
    }
    expect(await cms.findByID({ collection: 'targets', id: doc.id, user: users.Ada })).toMatchObject({ name: 'Back' });
  });

  test.each(['untrash', 'deleteForever'])('%s needs delete access, an id and the trash route', async (action) => {
    const doc = await create('kept', { title: 'One' });
    await trash('kept', doc.id);
    const refused = await run(action, 'Eve', 'collections/kept/trash', { id: doc.id });
    expect(refused.status).toBe(403);
    expect(refused.data.action).toBe(action);
    for (const form of [{}, { id: '' }, { id: new File(['x'], 'x.txt') }]) {
      expect((await run(action, 'Ada', 'collections/kept/trash', /** @type {any} */ (form))).status).toBe(400);
    }
    const plain = await create('plain', { title: 'One' });
    for (const path of ['collections/plain/trash', 'collections/kept', `collections/kept/${doc.id}`]) {
      expect((await run(action, 'Ada', path, { id: plain.id })).status).toBe(404);
    }
    expect((await view('Ada', 'collections/kept/trash')).result.totalDocs).toBe(1);
    expect((await view('Ada', 'collections/plain')).result.totalDocs).toBe(1);
  });
});

describe('links to trashed documents', () => {
  /** A rich text paragraph holding an internal link to a target. */
  const linking = (id) => {
    const body = /** @type {any} */ (para('see this'));
    body.content[0].content[0].marks = [{ type: 'internalLink', attrs: { relationTo: 'targets', value: id } }];
    return body;
  };

  test('are reported as trashed, without the title or anything else', async () => {
    const target = await create('targets', { name: 'Secret name' });
    const inText = await create('targets', { name: 'Linked in text' });
    const page = await create('pages', { title: 'Secret page' });
    const live = await create('targets', { name: 'Still here' });
    const holder = await create('holders', {
      title: 'Holder',
      link: target.id,
      many: [
        { relationTo: 'targets', value: live.id },
        { relationTo: 'pages', value: page.id }
      ],
      body: linking(inText.id)
    });
    await trash('targets', target.id);
    await trash('targets', inText.id);
    await trash('pages', page.id);
    const data = await view('Eve', `collections/holders/${holder.id}`);
    expect(data.related[`targets:${target.id}`]).toEqual({ relationTo: 'targets', id: target.id, title: '', trashed: true });
    expect(data.related[`targets:${inText.id}`]).toEqual({ relationTo: 'targets', id: inText.id, title: '', trashed: true });
    expect(data.related[`pages:${page.id}`]).toEqual({ relationTo: 'pages', id: page.id, title: '', trashed: true });
    expect(data.related[`targets:${live.id}`]).toEqual({ relationTo: 'targets', id: live.id, title: 'Still here' });
    expect(JSON.stringify(data.related)).not.toMatch(/Secret|Linked in text/);
    // Saving the form as it was loaded still works.
    const saved = await run('save', 'Eve', `collections/holders/${holder.id}`, { _data: JSON.stringify(data.doc) });
    expect(saved.saved).toBe(true);
    await cms.restore({ collection: 'targets', id: target.id, user: users.Ada });
    expect((await view('Eve', `collections/holders/${holder.id}`)).related[`targets:${target.id}`].title).toBe('Secret name');
  });

  test('read as a bare id in the comparison with an old version', async () => {
    const target = await create('targets', { name: 'Secret name' });
    const page = await create('pages', { title: 'One', link: target.id });
    await cms.update({ collection: 'pages', id: page.id, data: { link: null }, user: users.Ada });
    await trash('targets', target.id);
    const { docs } = await cms.findVersions({ collection: 'pages', id: page.id, user: users.Ada });
    const data = await view('Eve', `collections/pages/${page.id}/versions/${docs.at(-1).id}`);
    expect(data.diff.find((row) => row.path === 'link').before).toEqual({ text: target.id });
    expect(JSON.stringify(data.diff)).not.toContain('Secret name');
  });

  test('say nothing to someone who may not read the collection at all', async () => {
    const doc = await create('vault', { name: 'Classified' });
    const holder = await create('holders', { title: 'Holder', hidden: doc.id });
    await trash('vault', doc.id);
    expect((await view('Eve', `collections/holders/${holder.id}`)).related).toEqual({});
    expect((await view('Ada', `collections/holders/${holder.id}`)).related[`vault:${doc.id}`].trashed).toBe(true);
  });
});

describe('saving an entry that somebody moved to the trash', () => {
  const save = (name, collection, doc, title) => run('save', name, `collections/${collection}/${doc.id}`, { _data: JSON.stringify({ title }), _locale: 'en', _updatedAt: doc.updatedAt });

  test('says where it is, and the same form can be saved after a restore', async () => {
    // Also for editors who may not see the trash themselves.
    for (const collection of ['pages', 'kept']) {
      const doc = await create(collection, { title: 'Open' });
      await trash(collection, doc.id);
      const refused = await save('Eve', collection, doc, 'Mine');
      expect(refused.status).toBe(404);
      expect(refused.data.message).toMatch(/^This is in the trash/);
      await cms.restore({ collection, id: doc.id, user: users.Ada });
      expect(await save('Eve', collection, doc, 'Mine')).toMatchObject({ saved: true });
    }
  });

  test('one that is deleted for good, or never was, is not found', async () => {
    const doc = await create('plain', { title: 'Open' });
    await trash('plain', doc.id);
    expect((await save('Eve', 'plain', doc, 'Mine')).data.message).toMatch(/was not found/);
    const gone = { id: 'nothing', updatedAt: doc.updatedAt };
    expect((await save('Eve', 'pages', gone, 'Mine')).data.message).toMatch(/was not found/);
  });
});
