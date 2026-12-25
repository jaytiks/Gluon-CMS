import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { createCMS, GluonError } from '../src/index.js';
import { actions } from '../src/admin/actions.js';
import { load } from '../src/admin/load.js';
import { getClientConfig } from '../src/admin/client-config.js';
import { PASSWORD, TEST_SECRET, anyone, isAdmin, isEditor, memoryStorage, testAdapter, tinyFile } from './fixtures.js';

/** Folders in the admin panel: what the list, forms and pickers load, and the folder actions. */

/** @type {any} */
let cms;
/** @type {Record<string, any>} signed-in users by name */
let users;
/** @type {string[]} */
let changed;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';
const writers = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };

beforeEach(async () => {
  changed = [];
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    upload: { storage: memoryStorage() },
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
      {
        slug: 'media',
        trash: true,
        upload: { folders: true },
        admin: { listSearchableFields: ['alt'] },
        // Editors may not change what is locked.
        access: { ...writers, update: ({ user }) => isAdmin({ user }) || (isEditor({ user }) ? { locked: { not_equals: true } } : false) },
        hooks: { afterChange: [({ doc, operation }) => void (operation === 'update' && changed.push(doc.id))] },
        fields: [
          { name: 'alt', type: 'text', required: true },
          { name: 'locked', type: 'checkbox', defaultValue: false }
        ]
      },
      { slug: 'plain', upload: true, access: writers, fields: [{ name: 'alt', type: 'text' }] },
      {
        slug: 'posts',
        access: writers,
        fields: [
          { name: 'image', type: 'upload', relationTo: 'media' },
          { name: 'open', type: 'upload', relationTo: 'media', filterOptions: { locked: { equals: false } } },
          { name: 'other', type: 'upload', relationTo: 'plain' }
        ]
      }
    ]
  });
  users = {};
  for (const [name, role] of [['Ada', 'admin'], ['Eve', 'editor'], ['Vic', 'viewer']]) {
    const email = `${name.toLowerCase()}@example.com`;
    const doc = await cms.create({ collection: 'users', data: { email, name, roles: [role], password: PASSWORD }, overrideAccess: true });
    const { token } = await cms.login({ collection: 'users', email, password: PASSWORD });
    users[name] = { ...doc, collection: 'users', cookie: `gluon_session=${token}` };
  }
});

/** A request to the admin panel as `name` (null: signed out), after `cms.handle`. */
async function request(name, path, { query = '', form } = /** @type {any} */ ({})) {
  const url = new URL(`${ORIGIN}/admin/${path}${query}`);
  let body;
  if (form) {
    body = new FormData();
    for (const [k, v] of Object.entries(form)) for (const one of [v].flat()) body.append(k, String(one));
  }
  const headers = { origin: ORIGIN, ...(name ? { cookie: users[name].cookie } : {}) };
  const event = {
    url,
    params: { path },
    request: new Request(url, { method: form ? 'POST' : 'GET', headers, body }),
    locals: /** @type {any} */ ({}),
    cookies: { set: () => {}, get: () => undefined, delete: () => {} },
    getClientAddress: () => '10.0.0.7'
  };
  await cms.handle({ event, resolve: async () => new Response('ok') });
  return event;
}
const view = async (name, path, query) => /** @type {any} */ (await load(await request(name, path, { query })));
const run = async (action, form = {}, name = /** @type {string | null} */ ('Eve'), path = 'collections/media') =>
  /** @type {any} */ (await actions[action](await request(name, path, { form })));
const folder = (name, parent = null) => cms.create({ collection: 'media-folders', data: { name, parent }, user: users.Ada });
const file = (folderId, alt, extra = {}) => cms.create({ collection: 'media', data: { alt, folder: folderId, ...extra }, file: tinyFile(`${alt}.png`), user: users.Ada });
const alts = (data) => data.result.docs.map((d) => d.alt).sort();
const folderOf = async (doc) => (await cms.findByID({ collection: 'media', id: doc.id })).folder;

test('client config', () => {
  const config = getClientConfig(cms.config);
  const of = (slug) => config.collections.find((c) => c.slug === slug);
  expect(of('media').upload.folders).toBe(true);
  expect(of('plain').upload.folders).toBe(false);
  expect(of('media-folders').folderOf).toBe('media');
  expect(of('media').folderOf).toBeNull();
  expect(of('media').fields.find((f) => f.name === 'folder').folderField).toBe(true);
});

describe('the list', () => {
  /** @type {any} */ let a;
  /** @type {any} */ let b;
  beforeEach(async () => {
    a = await folder('A');
    b = await folder('B', a.id);
    await file(null, 'top cat');
    await file(a.id, 'cat in A');
    await file(b.id, 'dog in B');
  });

  test('the top level, and a folder', async () => {
    const top = await view('Eve', 'collections/media');
    expect(alts(top)).toEqual(['top cat']);
    expect(top.result.totalDocs).toBe(1);
    expect(top.folder).toEqual({ id: null, missing: false, searching: false, canManage: true });
    expect(top.gluon.folders.media).toEqual(expect.arrayContaining([{ id: a.id, name: 'A', parent: null }, { id: b.id, name: 'B', parent: a.id }]));
    const inA = await view('Eve', 'collections/media', `?folder=${a.id}`);
    expect(alts(inA)).toEqual(['cat in A']);
    expect(inA.folder.id).toBe(a.id);
  });
  test('searching and filtering look everywhere', async () => {
    for (const query of [`?folder=${b.id}&q=cat`, `?folder=${b.id}&where[alt][like]=cat`]) {
      const data = await view('Eve', 'collections/media', query);
      expect(alts(data)).toEqual(['cat in A', 'top cat']);
      expect(data.folder).toMatchObject({ id: b.id, searching: true });
    }
  });
  test('a page that is no longer there shows the last one', async () => {
    const a = await folder('Many');
    for (let i = 0; i < 11; i++) await file(a.id, `f${i}`);
    const data = await view('Eve', 'collections/media', `?folder=${a.id}&limit=10&page=5`);
    expect(data.result.docs).toHaveLength(1);
    expect(data.query.page).toBe(2);
  });
  test('a folder that is gone', async () => {
    const data = await view('Eve', 'collections/media', '?folder=gone');
    expect(data).toMatchObject({ view: 'list', result: null, error: null, folder: { id: null, missing: true } });
  });
  test('a viewer sees folders but cannot manage them', async () => {
    const data = await view('Vic', 'collections/media');
    expect(data.folder.canManage).toBe(false);
    expect(data.gluon.folders.media).toHaveLength(2);
  });
  test('a collection without folders', async () => {
    const data = await view('Eve', 'collections/plain');
    expect(data.folder).toBeNull();
    expect(data.gluon.folders).not.toHaveProperty('plain');
  });
  test('a new file starts in the open folder', async () => {
    expect((await view('Eve', 'collections/media/create', `?folder=${b.id}`)).doc.folder).toBe(b.id);
    expect((await view('Eve', 'collections/media/create', '?folder=gone')).doc.folder ?? null).toBeNull();
  });
  test('forms get the folders too', async () => {
    expect((await view('Eve', 'collections/posts/create')).gluon.folders.media).toHaveLength(2);
  });
  test('folders have no pages of their own', async () => {
    expect((await view('Ada', 'collections/media-folders')).view).toBe('notFound');
    expect((await view('Ada', `collections/media-folders/${a.id}`)).view).toBe('notFound');
  });
});

describe('folder actions', () => {
  test('create, rename and move', async () => {
    const made = await run('saveFolder', { id: '', name: ' New ', parent: '' });
    expect(made).toEqual({ action: 'saveFolder', created: true, folder: { id: expect.any(String), name: 'New', parent: null } });
    const other = await folder('Other');
    expect((await run('saveFolder', { id: made.folder.id, name: 'Renamed' })).folder.name).toBe('Renamed');
    expect((await run('saveFolder', { id: made.folder.id, parent: other.id })).folder).toMatchObject({ name: 'Renamed', parent: other.id });
    expect((await run('saveFolder', { id: made.folder.id, parent: '' })).folder.parent).toBeNull();
    const clash = await run('saveFolder', { id: '', name: 'other', parent: '' });
    expect(clash).toMatchObject({ status: 400, data: { errors: [{ path: 'name', message: 'A folder with this name already exists here.' }] } });
    expect((await run('saveFolder', { id: '', name: 'X', parent: 'gone' })).data.message).toBe('This folder no longer exists.');
    expect((await run('saveFolder', { id: '', name: 'X' }, 'Vic')).status).toBe(403);
  });
  test('delete only what was confirmed', async () => {
    const a = await folder('A');
    const b = await folder('B', a.id);
    const doc = await file(b.id, 'one');
    expect(await run('folderContents', { id: b.id })).toEqual({ action: 'folderContents', contents: { folders: 0, files: 1 } });
    await file(b.id, 'two');
    const refused = await run('deleteFolder', { id: b.id, folders: 0, files: 1 });
    expect(refused).toMatchObject({ status: 409, data: { action: 'deleteFolder', contents: { folders: 0, files: 2 } } });
    expect(await folderOf(doc)).toBe(b.id);
    expect(await run('deleteFolder', { id: b.id, folders: 0, files: 2 })).toEqual({
      action: 'deleteFolder', deleted: true, trashed: true, parent: a.id, contents: { folders: 0, files: 2 }
    });
    expect((await cms.count({ collection: 'media', trash: true, user: users.Ada })).totalDocs).toBe(2);
    expect((await run('deleteFolder', { id: b.id, folders: 0, files: 0 })).status).toBe(404);
  });
  test('only from the list of a collection with folders, signed in', async () => {
    for (const action of ['saveFolder', 'folderContents', 'deleteFolder', 'moveFiles']) {
      expect((await run(action, { id: 'x' }, 'Eve', 'collections/plain')).status).toBe(404);
      expect((await run(action, { id: 'x' }, 'Eve', 'collections/posts')).status).toBe(404);
      expect((await run(action, { id: 'x' }, null)).status).toBe(401);
    }
  });
});

describe('moving files', () => {
  test('several at once, each saved like any change', async () => {
    const a = await folder('A');
    const docs = [await file(null, 'one'), await file(null, 'two')];
    expect(await run('moveFiles', { id: docs.map((d) => d.id), folder: a.id })).toEqual({ action: 'moveFiles', moved: 2 });
    for (const d of docs) {
      const now = await cms.findByID({ collection: 'media', id: d.id });
      expect(now).toMatchObject({ folder: a.id, filename: d.filename, url: d.url });
    }
    expect(changed.sort()).toEqual(docs.map((d) => d.id).sort());
    await run('moveFiles', { id: docs[0].id, folder: '' });
    expect(await folderOf(docs[0])).toBeNull();
  });
  test('all or none: a file the user may not change', async () => {
    const a = await folder('A');
    const docs = [await file(null, 'one'), await file(null, 'two', { locked: true })];
    const result = await run('moveFiles', { id: docs.map((d) => d.id), folder: a.id });
    expect(result).toMatchObject({ status: 400, data: { message: '"two.png" could not be moved: You may not change it.' } });
    expect(await folderOf(docs[0])).toBeNull();
  });
  test('all or none: an old file that is no longer valid is named', async () => {
    const a = await folder('A');
    const docs = [await file(null, 'one'), await file(null, 'old')];
    const entity = cms.model.collections.get('media');
    const [stored] = await cms.adapter.findByIDs({ entity, ids: [docs[1].id], locales: [] });
    await cms.adapter.update({ entity, doc: { ...stored, alt: null } });
    const result = await run('moveFiles', { id: docs.map((d) => d.id), folder: a.id });
    expect(result).toMatchObject({ status: 400, data: { message: '"old.png" could not be moved: This field is required.' } });
    expect(await folderOf(docs[0])).toBeNull();
  });
  test('all or none: a hook that refuses is named with the file', async () => {
    const a = await folder('A');
    const doc = await file(null, 'one');
    cms.config.collections.find((c) => c.slug === 'media').hooks.beforeChange.push(() => {
      throw new GluonError('Ask the archive first.', 400);
    });
    expect((await run('moveFiles', { id: doc.id, folder: a.id })).data.message).toBe('"one.png" could not be moved: Ask the archive first.');
  });
  test('limits', async () => {
    const a = await folder('A');
    const message = async (form) => (await run('moveFiles', form)).data.message;
    expect(await message({ folder: a.id })).toBe('Choose at least one file.');
    expect(await message({ id: Array.from({ length: 101 }, (_, i) => `f${i}`), folder: a.id })).toBe('Move at most 100 files at a time.');
    expect(await message({ id: (await file(null, 'one')).id, folder: 'gone' })).toBe('This folder no longer exists.');
  });
});

test('pickers can look in one folder', async () => {
  const a = await folder('A');
  await file(null, 'top');
  await file(a.id, 'inside');
  await file(a.id, 'locked', { locked: true });
  await cms.create({ collection: 'plain', data: { alt: 'plain' }, file: tinyFile('plain.png'), user: users.Ada });
  const search = async (field, relationTo, extra = {}) =>
    (await run('search', { field, path: field, relationTo, q: '', _data: '{}', ...extra }, 'Eve', 'collections/posts/create')).docs.map((d) => d.title).sort();
  expect(await search('image', 'media')).toEqual(['inside.png', 'locked.png', 'top.png']);
  expect(await search('image', 'media', { folder: a.id })).toEqual(['inside.png', 'locked.png']);
  expect(await search('open', 'media', { folder: a.id })).toEqual(['inside.png']);
  expect(await search('other', 'plain', { folder: a.id })).toEqual(['plain.png']);
});
