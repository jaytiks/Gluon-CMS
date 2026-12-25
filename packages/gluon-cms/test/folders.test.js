import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { createCMS, FolderNotEmpty, Forbidden, NotFound, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { generateTypes } from '../src/typegen/generate.js';
import { childrenOf, descendantIds, folderOptions, folderPath, sameName } from '../src/uploads/folders.js';
import { TEST_SECRET, anyone, isAdmin, isEditor, memoryStorage, testAdapter, tinyFile } from './fixtures.js';

/** @type {any} */
let cms;
/** @type {any} */
let storage;
/** @type {any[]} */
let hookCalls;
/** @type {any[]} */
let events;
/** @type {null | ((args: any) => any)} */
let refuseDelete;

const adminUser = { id: 'admin-1', collection: 'users', roles: ['admin'] };
const editor = { id: 'editor-1', collection: 'users', roles: ['editor'] };
const viewer = { id: 'viewer-1', collection: 'users', roles: ['viewer'] };
/** May update and delete only files credited to them. */
const partial = { id: 'partial-1', collection: 'users', roles: ['partial'] };
/** May update, but never delete. */
const writer = { id: 'writer-1', collection: 'users', roles: ['writer'] };
const customer = { id: 'customer-1', collection: 'customers', roles: [] };

const has = (user, role) => Boolean(user?.roles?.includes(role));
const uploads = (slug, extra = {}) => ({
  slug,
  access: {
    read: anyone,
    create: isEditor,
    update: ({ user }) =>
      isEditor({ user }) || has(user, 'writer') || (has(user, 'partial') || user?.collection === 'customers' ? { credit: { equals: user.id } } : false),
    delete: ({ user }) => isEditor({ user }) || (has(user, 'partial') ? { credit: { equals: user.id } } : false)
  },
  hooks: {
    beforeDelete: [async ({ id, doc }) => (await refuseDelete?.(doc), void hookCalls.push(['before', id]))],
    afterDelete: [({ id }) => void hookCalls.push(['after', id])]
  },
  fields: [
    { name: 'alt', type: 'text' },
    { name: 'credit', type: 'text' }
  ],
  upload: { folders: true },
  ...extra
});

const auth = { password: { hashCost: 2 ** 14 } };
const baseConfig = (collections) => ({
  secret: TEST_SECRET,
  db: testAdapter(),
  upload: { storage },
  audit: { sinks: [(event) => events.push(event)] },
  collections
});
const collections = () => [
  {
    slug: 'users',
    auth,
    access: { read: isEditor, create: isAdmin, update: isAdmin, delete: isAdmin },
    fields: [{ name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor', 'viewer', 'partial', 'writer'] }]
  },
  { slug: 'customers', auth, access: { read: isEditor }, fields: [] },
  uploads('media', { trash: true }),
  uploads('files'),
  {
    slug: 'pages',
    access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
    fields: [
      { name: 'title', type: 'text' },
      { name: 'image', type: 'upload', relationTo: 'media' },
      { name: 'attachment', type: 'upload', relationTo: 'files' }
    ]
  }
];

const folder = (name, parent = null, slug = 'media', user = /** @type {any} */ (editor)) =>
  cms.create({ collection: `${slug}-folders`, data: { name, parent }, user });
const file = (folderId = null, { slug = 'media', name = 'pixel.png', ...data } = /** @type {any} */ ({})) =>
  cms.create({ collection: slug, data: { alt: name, folder: folderId, ...data }, file: tinyFile(name), user: editor });

describe('the tree', () => {
  const tree = [
    { id: 'a', name: 'Campaigns', parent: null },
    { id: 'b', name: '2026', parent: 'a' },
    { id: 'c', name: 'Spring', parent: 'b' },
    { id: 'd', name: 'Logos', parent: null }
  ];
  test('paths, top first', () => {
    expect(folderPath(tree, 'c').map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(folderPath(tree, null)).toEqual([]);
    expect(folderPath(tree, 'gone')).toEqual([]);
  });
  test('a cycle does not loop forever', () => {
    const loop = [{ id: 'x', name: 'X', parent: 'x' }];
    expect(folderPath(loop, 'x')).toHaveLength(1);
    expect(descendantIds(loop, 'x')).toEqual([]);
  });
  test('descendants, deepest last', () => expect(descendantIds(tree, 'a')).toEqual(['b', 'c']));
  test('children by name', () => {
    expect(childrenOf(tree, null).map((f) => f.name)).toEqual(['Campaigns', 'Logos']);
    const numbered = ['10', '9'].map((name) => ({ id: name, name, parent: null }));
    expect(childrenOf(numbered, null).map((f) => f.name)).toEqual(['9', '10']);
  });
  test('options as paths, in tree order', () => {
    expect(folderOptions(tree, new Set(['b', 'c']))).toEqual([{ id: 'a', label: 'Campaigns' }, { id: 'd', label: 'Logos' }]);
    expect(folderOptions(tree)[2]).toEqual({ id: 'c', label: 'Campaigns › 2026 › Spring' });
  });
  test('names are the same whatever their case and outer spaces', () => {
    expect(sameName(' Logos ', 'logos')).toBe(true);
    expect(sameName('Logos', 'Logo')).toBe(false);
  });
});

describe('config', () => {
  beforeEach(() => {
    storage = memoryStorage();
    events = [];
  });
  const media = (extra = {}) => ({ slug: 'media', upload: { folders: true }, fields: [{ name: 'alt', type: 'text' }], ...extra });
  const sanitize = (list, rest = {}) => sanitizeConfig({ ...baseConfig(list), ...rest }, { env: {} });

  test('folders must be true or false', () => {
    expect(() => sanitize([media({ upload: { folders: 'yes' } })])).toThrow(/upload\.folders: must be true or false\./);
  });
  test('the slug must be free', () => {
    const message = /upload\.folders: needs the slug "media-folders", which is already used\./;
    expect(() => sanitize([media(), { slug: 'media-folders', fields: [{ name: 'x', type: 'text' }] }])).toThrow(message);
    expect(() => sanitize([media()], { globals: [{ slug: 'media-folders', fields: [{ name: 'x', type: 'text' }] }] })).toThrow(message);
  });
  test('"folder" is reserved only with folders on', () => {
    const fields = [{ name: 'folder', type: 'text' }];
    expect(() => sanitize([media({ fields })])).toThrow(/"folder" is reserved in upload collections with folders\./);
    expect(() => sanitize([media({ fields, upload: true })])).not.toThrow();
  });
  test('folderOf cannot be set by a site', () => {
    expect(() => sanitize([media({ folderOf: 'x' })])).toThrow(/folderOf/);
  });
  test('off: no table, column or type', () => {
    const config = sanitize([media({ upload: true })]);
    const model = buildTableModel(config);
    expect(model.tables.has('media_folders')).toBe(false);
    expect(model.tables.get('media').columns.some((c) => c.name === 'folder_id')).toBe(false);
    expect(generateTypes(config)).not.toMatch(/folder/i);
  });
  test('on: a hidden collection and a field', () => {
    const config = sanitize([media()]);
    const model = buildTableModel(config);
    expect(model.tables.has('media_folders')).toBe(true);
    const table = model.tables.get('media');
    expect(table.columns.find((c) => c.name === 'folder_id')?.references).toEqual({ table: 'media_folders', column: 'id', onDelete: 'set null' });
    expect(table.indexes.some((i) => i.columns.includes('folder_id'))).toBe(true);
    expect(config.collectionsBySlug.get('media-folders')).toMatchObject({
      folderOf: 'media', admin: { hidden: true, useAsTitle: 'name' }, rebuild: false, defaultSort: 'name', trash: false, search: false
    });
    expect(config.collectionsBySlug.get('media').upload.folders).toBe(true);
    expect(generateTypes(config)).toMatch(/\bfolder: string \| null;/);
  });
});

describe('with a database', () => {
  beforeEach(async () => {
    storage = memoryStorage();
    hookCalls = [];
    events = [];
    refuseDelete = null;
    cms = await createCMS(baseConfig(collections()));
  });
  /** @type {string | null} */
  let dir = null;
  afterEach(async () => {
    await cms?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  describe('reading', () => {
    test('a public file in a folder can be read, and shows only the id', async () => {
      const f = await folder('Secret plans');
      const doc = await file(f.id);
      expect((await cms.findByID({ collection: 'media', id: doc.id, depth: 2 })).folder).toBe(f.id);
      expect((await cms.findByID({ collection: 'media', id: doc.id, depth: 2, overrideAccess: true })).folder).toBe(f.id);
      const page = await cms.create({ collection: 'pages', data: { title: 'P', image: doc.id }, user: editor });
      expect((await cms.findByID({ collection: 'pages', id: page.id, depth: 3 })).image.folder).toBe(f.id);
    });
    test('folders are for people who work with files', async () => {
      await folder('Logos');
      const names = async (user) => (await cms.find({ collection: 'media-folders', user })).docs.map((d) => d.name);
      await expect(names(null)).rejects.toThrow(Forbidden);
      await expect(names(customer)).rejects.toThrow(Forbidden);
      expect(await names(editor)).toEqual(['Logos']);
      expect(await names(viewer)).toEqual(['Logos']);
    });
    test('customers who may change their own files do not manage folders', async () => {
      const f = await folder('Internal');
      const own = await file(null, { credit: customer.id });
      expect((await cms.update({ collection: 'media', id: own.id, data: { alt: 'Mine' }, user: customer })).alt).toBe('Mine');
      const on = { collection: 'media-folders', id: f.id, user: customer };
      await expect(cms.findByID(on)).rejects.toThrow(Forbidden);
      await expect(cms.update({ ...on, data: { name: 'X' } })).rejects.toThrow(Forbidden);
      await expect(cms.delete(on)).rejects.toThrow(Forbidden);
      await expect(folder('Theirs', null, 'media', customer)).rejects.toThrow(Forbidden);
    });
    test('nobody can guess a name by filtering files', async () => {
      await expect(cms.find({ collection: 'media', where: { 'folder.name': { equals: 'Logos' } } })).rejects.toThrow('You cannot query');
    });
    test('files by folder', async () => {
      const f = await folder('Logos');
      const inside = await file(f.id);
      const outside = await file(null);
      const ids = async (where) => (await cms.find({ collection: 'media', where })).docs.map((d) => d.id);
      expect(await ids({ folder: { equals: f.id } })).toEqual([inside.id]);
      expect(await ids({ folder: { exists: false } })).toEqual([outside.id]);
    });
    test('making folders needs update access to the files', async () => {
      await expect(folder('A', null, 'media', viewer)).rejects.toThrow(Forbidden);
      await expect(folder('A', null, 'media', null)).rejects.toThrow(Forbidden);
      expect((await folder('A', null, 'media', partial)).name).toBe('A');
    });
  });

  describe('rules', () => {
    /** The field errors of a refused write. */
    const refused = async (promise) => {
      const err = await promise.then(() => null, (e) => e);
      expect(err).toBeInstanceOf(ValidationError);
      return err.errors.map(({ path, message }) => ({ path, message }));
    };
    const change = (id, data) => cms.update({ collection: 'media-folders', id, data, user: editor });
    const TAKEN = [{ path: 'name', message: 'A folder with this name already exists here.' }];
    const INSIDE = [{ path: 'parent', message: 'A folder cannot be moved into itself.' }];
    const DEEP = [{ path: 'parent', message: 'Folders can be at most 10 levels deep.' }];
    /** Folders inside each other; returns them top first. */
    const chain = async (length, prefix) => {
      const out = [];
      for (let i = 1; i <= length; i++) out.push(await folder(`${prefix}${i}`, out.at(-1)?.id ?? null));
      return out;
    };

    test('a name is used once in each place', async () => {
      const logos = await folder('Logos');
      expect(await refused(folder(' logos '))).toEqual(TAKEN);
      const inner = await folder('Logos', logos.id);
      expect(await refused(folder('LOGOS', logos.id))).toEqual(TAKEN);
      expect(await refused(change(inner.id, { parent: null }))).toEqual(TAKEN);
      const other = await folder('Other');
      expect(await refused(change(other.id, { name: 'logos' }))).toEqual(TAKEN);
    });
    test('a folder can keep or re-case its own name', async () => {
      const f = await folder(' Logos ');
      expect(f.name).toBe('Logos');
      expect((await change(f.id, { name: 'LOGOS' })).name).toBe('LOGOS');
      expect((await change(f.id, {})).name).toBe('LOGOS');
    });
    test('Arabic names', async () => {
      expect((await folder('شعارات')).name).toBe('شعارات');
      expect(await refused(folder('شعارات '))).toEqual(TAKEN);
    });
    test('a name needs text, at most 100 characters', async () => {
      expect(await refused(folder('   '))).toEqual([{ path: 'name', message: 'This field is required.' }]);
      expect((await refused(folder('x'.repeat(101))))[0].path).toBe('name');
      expect((await folder('x'.repeat(100))).name).toHaveLength(100);
    });
    test('no folder inside itself', async () => {
      const [a, , c] = await chain(3, 'a');
      expect(await refused(change(a.id, { parent: a.id }))).toEqual(INSIDE);
      expect(await refused(change(a.id, { parent: c.id }))).toEqual(INSIDE);
    });
    test('at most 10 levels, counting what moves along', async () => {
      const deep = await chain(10, 'd');
      expect(await refused(folder('11', deep[9].id))).toEqual(DEEP);
      const [two] = await chain(2, 't');
      expect(await refused(change(two.id, { parent: deep[8].id }))).toEqual(DEEP);
      expect((await change(two.id, { parent: deep[7].id })).parent).toBeTruthy();
    });
    test('simultaneous writes cannot break the rules together', async () => {
      // SQLite in memory cannot run two transactions at once; a file can, like a real site.
      if ((process.env.GLUON_TEST_DB ?? 'sqlite') === 'sqlite') {
        dir = await mkdtemp(path.join(tmpdir(), 'gluon-folders-'));
        await cms.close();
        cms = await createCMS({ ...baseConfig(collections()), db: sqliteAdapter({ url: `file:${path.join(dir, 'test.db')}`, push: true }) });
      }
      const made = await Promise.allSettled(Array.from({ length: 5 }, () => folder('Same')));
      expect(made.map((r) => (r.status === 'fulfilled' ? 'saved' : r.reason.name)).sort()).toEqual([...Array(4).fill('ValidationError'), 'saved']);
      const a = await folder('A');
      const b = await folder('B');
      const moved = await Promise.allSettled([change(a.id, { parent: b.id }), change(b.id, { parent: a.id })]);
      expect(moved.map((r) => (r.status === 'fulfilled' ? 'saved' : r.reason.name)).sort()).toEqual(['ValidationError', 'saved']);
    });
  });

  describe('deleting', () => {
    /** A folder with 2 files, holding a folder with 1 file. */
    const filled = async (slug = 'media', data = {}) => {
      const a = await folder('A', null, slug);
      const b = await folder('B', a.id, slug);
      const files = [await file(a.id, { slug, name: 'one.png' }), await file(a.id, { slug, name: 'two.png' }), await file(b.id, { slug, name: 'three.png', ...data })];
      hookCalls = [];
      events = [];
      return { a, b, files };
    };
    const remove = (id, { slug = 'media', user = /** @type {any} */ (editor), ...args } = /** @type {any} */ ({})) =>
      cms.delete({ collection: `${slug}-folders`, id, user, ...args });
    const total = async (collection, args = {}) => (await cms.count({ collection, overrideAccess: true, ...args })).totalDocs;
    const untouched = async (slug = 'media') => {
      expect(await total(`${slug}-folders`)).toBe(2);
      expect(await total(slug)).toBe(3);
      expect(storage.files.size).toBe(3);
    };
    const all = { contents: { folders: 1, files: 3 } };

    test('only with the right totals', async () => {
      const { a } = await filled();
      for (const args of [{}, { contents: { folders: 1, files: 2 } }, { contents: { folders: 0, files: 3 } }, { overrideAccess: true }]) {
        const err = await remove(a.id, args).then(() => null, (e) => e);
        expect(err).toBeInstanceOf(FolderNotEmpty);
        expect(err).toMatchObject({ status: 409, code: 'folder_not_empty', contents: { folders: 1, files: 3 } });
      }
      await untouched();
      expect(await remove(a.id, all)).toMatchObject({ id: a.id, name: 'A' });
      expect(await total('media-folders')).toBe(0);
      expect(await total('media')).toBe(0);
    });
    test('an empty folder needs no totals', async () => {
      const f = await folder('Empty');
      await remove(f.id);
      expect(await total('media-folders')).toBe(0);
    });
    test('totals must be numbers', async () => {
      const { a } = await filled();
      for (const contents of ['all', { folders: -1, files: 0 }, { files: 3 }, null]) {
        await expect(remove(a.id, { contents })).rejects.toThrow('contents must be { folders, files }, both whole numbers.');
      }
      await untouched();
    });
    test('a folder that does not exist', async () => {
      await expect(remove('gone')).rejects.toThrow(NotFound);
      await expect(remove(undefined)).rejects.toThrow('delete needs an id.');
    });
    test('with trash the files can be restored, to the top level', async () => {
      const { a, files } = await filled();
      await remove(a.id, all);
      expect(await total('media', { trash: true })).toBe(3);
      expect(storage.files.size).toBe(3);
      expect((await cms.restore({ collection: 'media', id: files[2].id, user: editor })).folder).toBe(null);
    });
    test('files already in the trash are not counted, and stay there', async () => {
      const { a, files } = await filled();
      await cms.delete({ collection: 'media', id: files[0].id, user: editor });
      expect((await cms.restore({ collection: 'media', id: files[0].id, user: editor })).folder).toBe(a.id);
      await cms.delete({ collection: 'media', id: files[0].id, user: editor });
      await remove(a.id, { contents: { folders: 1, files: 2 } });
      expect(await total('media', { trash: true })).toBe(3);
    });
    test('without trash everything is gone for good', async () => {
      const { a, files } = await filled('files');
      const page = await cms.create({ collection: 'pages', data: { title: 'P', attachment: files[2].id }, user: editor });
      await remove(a.id, { slug: 'files', ...all });
      expect(await total('files')).toBe(0);
      expect(storage.files.size).toBe(0);
      expect((await cms.findByID({ collection: 'pages', id: page.id })).attachment).toBe(null);
    });
    test.each(['media', 'files'])('one file the user may not delete stops it all (%s)', async (slug) => {
      const { a, files } = await filled(slug, { credit: partial.id });
      const denied = 'This folder holds files you may not delete.';
      await expect(remove(a.id, { slug, user: partial, ...all })).rejects.toThrow(denied);
      await expect(remove(a.id, { slug, user: partial })).rejects.toThrow(denied);
      await expect(remove(a.id, { slug, user: writer, ...all })).rejects.toThrow(denied);
      await expect(remove(a.id, { slug, user: viewer, ...all })).rejects.toThrow(Forbidden);
      await untouched(slug);
      const own = await cms.findByID({ collection: slug, id: files[2].id, user: editor });
      await remove(own.folder, { slug, user: partial, contents: { folders: 0, files: 1 } });
      expect(await total(slug)).toBe(2);
    });
    test('someone who may never delete files can delete an empty folder', async () => {
      const f = await folder('Empty');
      await remove(f.id, { user: writer });
      expect(await total('media-folders')).toBe(0);
    });
    test('a delete rule about a translated field', async () => {
      await cms.close();
      cms = await createCMS({
        ...baseConfig([
          { slug: 'users', auth, fields: [] },
          uploads('media', {
            access: { read: anyone, create: anyone, update: anyone, delete: () => ({ tag: { equals: 'ok' } }) },
            fields: [{ name: 'tag', type: 'text', localized: true }]
          })
        ]),
        localization: { locales: ['en', 'ar'], defaultLocale: 'en' }
      });
      const f = await folder('A');
      await file(f.id, { tag: 'ok' });
      const other = await file(f.id, { tag: 'no' });
      await expect(remove(f.id, { contents: { folders: 0, files: 2 } })).rejects.toThrow('This folder holds files you may not delete.');
      await cms.update({ collection: 'media', id: other.id, data: { tag: 'ok' }, user: editor });
      await remove(f.id, { contents: { folders: 0, files: 2 } });
      expect(await total('media')).toBe(0);
    });
    // SQLite and PGlite run one transaction at a time, so there nothing can come in between.
    describe.runIf(process.env.GLUON_TEST_DB === 'postgres')('while someone moves a file out', () => {
      const move = (id, to) => cms.update({ collection: 'files', id, data: { folder: to }, user: editor });
      test('just after the count: nothing is deleted', async () => {
        const { a, files } = await filled('files');
        const elsewhere = await folder('Elsewhere', null, 'files');
        const { findIds } = cms.adapter;
        const spy = vi.spyOn(cms.adapter, 'findIds').mockImplementationOnce(async (args) => {
          const ids = await findIds(args);
          await move(files[0].id, elsewhere.id);
          return ids;
        });
        await expect(remove(a.id, { slug: 'files', ...all })).rejects.toMatchObject({ name: 'FolderNotEmpty', contents: { folders: 1, files: 2 } });
        spy.mockRestore();
        expect(await total('files')).toBe(3);
      });
      test('during the delete: the move waits, so no file is deleted from where it was moved to', async () => {
        const { a, files } = await filled('files');
        const elsewhere = await folder('Elsewhere', null, 'files');
        const last = files.map((f) => f.id).sort()[2];
        /** @type {any} */
        let moving;
        let movedMeanwhile = false;
        refuseDelete = async () => {
          moving ??= move(last, elsewhere.id).then(() => (movedMeanwhile = true), () => {});
          await new Promise((r) => setTimeout(r, 150));
          expect(movedMeanwhile).toBe(false);
        };
        await remove(a.id, { slug: 'files', ...all });
        await moving;
        expect(await total('files')).toBe(0);
      });
    });
    test('a hook that refuses one file stops it all', async () => {
      const { a } = await filled('files');
      refuseDelete = (doc) => {
        if (doc.filename === 'three.png') throw new Error('In use');
      };
      await expect(remove(a.id, { slug: 'files', ...all })).rejects.toThrow('In use');
      await untouched('files');
    });
    test.each([['media', 'content.trash'], ['files', 'content.delete']])('hooks and audit events for each document (%s)', async (slug, type) => {
      const { a, b, files } = await filled(slug);
      await remove(a.id, { slug, ...all });
      const ids = files.map((f) => f.id).sort();
      expect(hookCalls.filter(([when]) => when === 'before').map(([, id]) => id).sort()).toEqual(ids);
      expect(hookCalls.filter(([when]) => when === 'after').map(([, id]) => id).sort()).toEqual(ids);
      const seen = (collection) => events.filter((e) => e.target?.collection === collection);
      await vi.waitFor(() => expect(seen(slug)).toHaveLength(3));
      expect(seen(slug).every((e) => e.type === type && e.actor.id === editor.id)).toBe(true);
      expect(seen(`${slug}-folders`).map((e) => [e.type, e.target.id])).toEqual([['content.delete', b.id], ['content.delete', a.id]]);
    });
  });

  describe('REST', () => {
    const call = async (path, user) => {
      const request = new Request(`http://localhost/api/media-folders/${path}`, { method: 'DELETE' });
      const res = await cms.rest(request, { clientAddress: '10.0.0.1', auth: { user, via: user ? 'apiKey' : null, session: null } });
      return { status: res.status, body: await res.json() };
    };
    test('the refusal gives the totals, and the address takes them', async () => {
      const a = await folder('A');
      const b = await folder('B', a.id);
      for (const id of [a.id, a.id, b.id]) await file(id);
      const message = 'This folder is not empty, or its contents have changed. Nothing was deleted.';
      expect(await call(a.id, editor)).toEqual({
        status: 409,
        body: { errors: [{ message, code: 'folder_not_empty', contents: { folders: 1, files: 3 } }] }
      });
      expect((await call(`${a.id}?files=3`, editor)).status).toBe(400);
      const visitor = await call(a.id, null);
      expect(visitor.status).toBe(403);
      expect(JSON.stringify(visitor.body)).not.toContain('contents');
      expect(await call(`${a.id}?folders=1&files=3`, editor)).toMatchObject({ status: 200, body: { message: 'Deleted.' } });
    });
  });
});
