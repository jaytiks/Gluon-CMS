import { describe, test, expect, afterEach, vi } from 'vitest';
import { ConfigError, Forbidden, GluonError, NotFound, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { generateTypes } from '../src/typegen/generate.js';
import { setLogOutput } from '../src/logging/logger.js';
import { writePublished } from '../src/operations/drafts.js';
import { admin, anyone, editor, isAdmin, isEditor, makeCMS, memoryStorage, para, testAdapter, tinyFile, TINY_PNG } from './fixtures.js';

const DAY = 86_400_000;
const TRASH_MESSAGE = 'This value is used by a document in the trash. Restore that document or delete it permanently first.';
const TAKEN_MESSAGE = 'This value is already used by another document.';

/** @type {any} */
let cms;
/** @type {any} */
let storage;
/** @type {any[]} */
let hookCalls = [];
/** @type {any[]} */
let events = [];
/** @type {any[]} */
let changes = [];
/** @type {string[]} */
let errors = [];
/** @type {null | (() => Promise<any>)} */
let duringValidate = null;
/** @type {any} */
let previousLog = null;

afterEach(async () => {
  vi.restoreAllMocks();
  await cms?.close();
  cms = null;
  duringValidate = null;
  if (previousLog) setLogOutput(previousLog);
  previousLog = null;
});

const open = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
const hooks = () => ({
  beforeDelete: [({ id, permanent, doc }) => void hookCalls.push(['beforeDelete', id, permanent, doc.title ?? doc.name])],
  afterDelete: [({ id, permanent }) => void hookCalls.push(['afterDelete', id, permanent])],
  afterRestore: [({ id, doc, collection, req, context }) => void hookCalls.push(['afterRestore', id, doc.id, collection.slug, Boolean(req), context.from])]
});

const linkTo = (id) => {
  const body = /** @type {any} */ (para('see this'));
  body.content[0].content[0].marks = [{ type: 'internalLink', attrs: { relationTo: 'categories', value: id } }];
  return body;
};

function config() {
  return {
    upload: { storage },
    localization: { locales: [{ code: 'en' }, { code: 'ar' }], defaultLocale: 'en' },
    audit: { sinks: [(event) => events.push(event)] },
    rebuild: { trigger: async () => {}, delay: 60_000 },
    collections: [
      {
        slug: 'categories',
        trash: true,
        hooks: hooks(),
        access: {
          ...open,
          read: ({ user }) => (isEditor({ user }) ? true : { public: { equals: true } })
        },
        fields: [
          { name: 'name', type: 'text', unique: true },
          { name: 'public', type: 'checkbox', defaultValue: true },
          { name: 'kind', type: 'text' }
        ]
      },
      {
        slug: 'posts',
        trash: { retentionDays: 30 },
        hooks: hooks(),
        access: open,
        fields: [
          { name: 'title', type: 'text', required: true },
          { name: 'slug', type: 'text', unique: true },
          { name: 'category', type: 'relationship', relationTo: 'categories' }
        ]
      },
      {
        slug: 'articles',
        trash: true,
        versions: { drafts: true },
        access: { ...open, readVersions: isEditor },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'slug', type: 'text', unique: true, validate: async () => (await duringValidate?.(), true) },
          { name: 'category', type: 'relationship', relationTo: 'categories' }
        ]
      },
      {
        slug: 'owned',
        trash: true,
        access: {
          read: ({ user }) => (user?.id === admin.id ? true : { group: { not_equals: 'secret' } }),
          create: anyone,
          update: anyone,
          delete: ({ user }) => (user?.id === admin.id ? true : user ? { owner: { equals: user.id } } : false),
          readVersions: ({ user }) => isEditor({ user })
        },
        versions: { drafts: true },
        fields: [
          { name: 'title', type: 'text' },
          { name: 'owner', type: 'text' },
          { name: 'group', type: 'text' }
        ]
      },
      {
        slug: 'holders',
        versions: true,
        access: open,
        fields: [
          { name: 'title', type: 'text' },
          { name: 'link', type: 'relationship', relationTo: 'categories' },
          { name: 'many', type: 'relationship', relationTo: 'categories', hasMany: true },
          { name: 'picked', type: 'relationship', relationTo: 'categories', filterOptions: { kind: { equals: 'good' } } },
          { name: 'rows', type: 'array', fields: [{ name: 'ref', type: 'relationship', relationTo: 'categories' }] },
          { name: 'body', type: 'richText', features: { internalLinks: ['categories'] } }
        ]
      },
      { slug: 'media', trash: true, upload: true, access: open, fields: [{ name: 'alt', type: 'text' }] },
      { slug: 'plain', hooks: hooks(), access: open, fields: [{ name: 'title', type: 'text' }] }
    ]
  };
}

async function setup() {
  storage = memoryStorage();
  hookCalls = [];
  events = [];
  changes = [];
  errors = [];
  previousLog = setLogOutput({ info: () => {}, warn: () => {}, error: (...a) => errors.push(a.join(' ')) });
  cms = await makeCMS(config());
  vi.spyOn(cms.rebuild, 'schedule').mockImplementation((change) => void changes.push(change));
}

const create = (collection, data, extra = {}) => cms.create({ collection, data, user: editor, ...extra });
const trash = (collection, id, extra = {}) => cms.delete({ collection, id, user: editor, ...extra });
const erase = (collection, id, extra = {}) => cms.delete({ collection, id, trash: true, user: editor, ...extra });
const restore = (collection, id, extra = {}) => cms.restore({ collection, id, user: editor, ...extra });
const get = (collection, id, extra = {}) => cms.findByID({ collection, id, user: editor, ...extra });
const list = async (collection, extra = {}) => (await cms.find({ collection, user: editor, sort: 'createdAt', ...extra })).docs.map((d) => d.id);
const total = async (collection, extra = {}) => (await cms.count({ collection, user: editor, ...extra })).totalDocs;
const rejection = (promise) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err) => err
  );
/** Move a trashed document's date into the past. */
async function age(collection, id, days) {
  const entity = cms.model.collections.get(collection);
  await cms.adapter.setTrashed({ entity, id, deletedAt: null });
  await cms.adapter.setTrashed({ entity, id, deletedAt: new Date(Date.now() - days * DAY).toISOString() });
}
const stored = async (collection, id) =>
  (await cms.adapter.findByIDs({ entity: cms.model.collections.get(collection), ids: [id], locales: ['en', 'ar'] }))[0];

describe('configuration', () => {
  const problems = (collection) => {
    try {
      sanitizeConfig({ db: testAdapter(), collections: [{ slug: 'things', fields: [{ name: 'title', type: 'text' }], ...collection }] });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      return err.message;
    }
    return '';
  };

  test('trash is off, on, or has a retention', () => {
    const of = (trash) => sanitizeConfig({ db: testAdapter(), collections: [{ slug: 'things', fields: [{ name: 'title', type: 'text' }], trash }] }).collections[0].trash;
    expect(of(undefined)).toBe(false);
    expect(of(false)).toBe(false);
    expect(of(true)).toEqual({ retentionDays: 0 });
    expect(of({})).toEqual({ retentionDays: 0 });
    expect(of({ retentionDays: 30 })).toEqual({ retentionDays: 30 });
  });

  test('refuses what it cannot do', () => {
    expect(problems({ trash: 'yes' })).toMatch(/must be true or an object/);
    expect(problems({ trash: { retentionDays: -1 } })).toMatch(/retentionDays: must be a whole number/);
    expect(problems({ trash: { retentionDays: 1.5 } })).toMatch(/retentionDays/);
    expect(problems({ trash: { days: 2 } })).toMatch(/days/);
    expect(problems({ trash: true, auth: true })).toMatch(/not available on auth collections/);
    expect(problems({ trash: true, fields: [{ name: 'deletedAt', type: 'date' }] })).toMatch(/"deletedAt" is reserved/);
    expect(problems({ fields: [{ name: 'deletedAt', type: 'date' }] })).toBe('');
  });

  test('only trash collections get the column, the index and the field', () => {
    const build = (trash) =>
      buildTableModel(sanitizeConfig({ db: testAdapter(), collections: [{ slug: 'things', trash, versions: { drafts: true }, fields: [{ name: 'title', type: 'text' }] }] }));
    const without = build(false);
    for (const table of without.tables.values()) {
      expect(table.columns.map((c) => c.name)).not.toContain('deleted_at');
      expect(table.indexes.map((i) => i.name).join()).not.toMatch(/deleted_at/);
    }
    expect(without.collections.get('things').config.fields.map((f) => f.name)).toEqual(['id', 'createdAt', 'updatedAt', 'title']);

    const withTrash = build(true);
    for (const name of ['things', 'things_published']) {
      const table = withTrash.tables.get(name);
      expect(table.columns.find((c) => c.name === 'deleted_at')).toEqual({ name: 'deleted_at', type: 'timestamp' });
      expect(table.indexes.map((i) => i.name)).toContain(`${name}_deleted_at_idx`);
    }
    const field = withTrash.collections.get('things').config.fields.find((f) => f.name === 'deletedAt');
    expect(field).toMatchObject({ type: 'date', system: true, label: { en: 'Deleted', ar: 'تاريخ الحذف' }, admin: { hidden: true, readOnly: true } });
  });

  test('generated types: deletedAt is nullable', () => {
    const types = generateTypes(sanitizeConfig({ db: testAdapter(), collections: [{ slug: 'things', trash: true, fields: [{ name: 'title', type: 'text' }] }] }));
    expect(types).toContain('deletedAt: string | null;');
    expect(types).toContain('createdAt: string;');
  });
});

describe('move to the trash, restore, delete permanently', () => {
  test('a trashed document is not there, and comes back exactly as it was', async () => {
    await setup();
    const doc = await create('posts', { title: 'One', slug: 'one' });
    expect(doc.deletedAt).toBeNull();
    const gone = await trash('posts', doc.id);
    expect(gone).toMatchObject({ id: doc.id, title: 'One' });
    expect(Date.parse(gone.deletedAt)).toBeGreaterThan(0);

    await expect(get('posts', doc.id)).rejects.toThrow(NotFound);
    expect(await list('posts')).toEqual([]);
    expect(await total('posts')).toBe(0);
    await expect(get('posts', doc.id, { overrideAccess: true })).rejects.toThrow(NotFound);
    expect(await cms.hasDocAccess({ collection: 'posts', id: doc.id, operation: 'read', user: editor })).toBe(false);

    expect(await list('posts', { trash: true })).toEqual([doc.id]);
    expect(await total('posts', { trash: true })).toBe(1);
    expect(await get('posts', doc.id, { trash: true })).toMatchObject({ title: 'One', deletedAt: gone.deletedAt, updatedAt: doc.updatedAt });

    const back = await restore('posts', doc.id, { context: { from: 'test' } });
    expect(back).toMatchObject({ id: doc.id, deletedAt: null, updatedAt: doc.updatedAt, createdAt: doc.createdAt });
    expect(await get('posts', doc.id)).toEqual(await get('posts', doc.id));
    expect(await list('posts', { trash: true })).toEqual([]);
    expect(hookCalls).toEqual([
      ['beforeDelete', doc.id, false, 'One'],
      ['afterDelete', doc.id, false],
      ['afterRestore', doc.id, doc.id, 'posts', true, 'test']
    ]);
  });

  test('permanent delete only reaches documents in the trash', async () => {
    await setup();
    const doc = await create('posts', { title: 'One' });
    await expect(erase('posts', doc.id)).rejects.toThrow(NotFound);
    await expect(restore('posts', doc.id)).rejects.toThrow(NotFound);
    expect((await get('posts', doc.id)).title).toBe('One');

    await trash('posts', doc.id);
    await expect(trash('posts', doc.id)).rejects.toThrow(NotFound);
    hookCalls = [];
    await erase('posts', doc.id);
    expect(await stored('posts', doc.id)).toBeUndefined();
    expect(hookCalls).toEqual([
      ['beforeDelete', doc.id, true, 'One'],
      ['afterDelete', doc.id, true]
    ]);
    await expect(restore('posts', doc.id)).rejects.toThrow(NotFound);
  });

  test('collections without trash delete at once, and have no trash to ask for', async () => {
    await setup();
    const doc = await create('plain', { title: 'One' });
    expect(doc).not.toHaveProperty('deletedAt');
    for (const call of [
      cms.find({ collection: 'plain', trash: true, user: editor }),
      cms.findByID({ collection: 'plain', id: doc.id, trash: true, user: editor }),
      cms.count({ collection: 'plain', trash: true, user: editor }),
      erase('plain', doc.id),
      restore('plain', doc.id)
    ]) {
      const err = await rejection(call);
      expect(err).toBeInstanceOf(GluonError);
      expect(err.status).toBe(400);
    }
    await trash('plain', doc.id);
    expect(await stored('plain', doc.id)).toBeUndefined();
    expect(hookCalls).toEqual([
      ['beforeDelete', doc.id, true, 'One'],
      ['afterDelete', doc.id, true]
    ]);
  });

  test('trash is true or false; both together is only for trusted code', async () => {
    await setup();
    await create('posts', { title: 'One' });
    await trash('posts', (await create('posts', { title: 'Two' })).id);
    for (const value of ['true', 1, 'include', 'only']) {
      await expect(cms.find({ collection: 'posts', trash: value, user: editor })).rejects.toThrow('trash must be true or false.');
    }
    expect((await cms.find({ collection: 'posts', trash: 'include', overrideAccess: true })).totalDocs).toBe(2);
  });

  test('update, publish and versions treat a trashed document as not there', async () => {
    await setup();
    const doc = await create('articles', { title: 'One', slug: 'one' });
    const { docs: versions } = await cms.findVersions({ collection: 'articles', id: doc.id, user: editor });
    await trash('articles', doc.id);
    const target = { collection: 'articles', id: doc.id, user: editor };
    for (const call of [
      () => cms.update({ ...target, data: { title: 'Two' } }),
      () => cms.update({ ...target, data: { title: 'Two' }, draft: true }),
      () => cms.publish(target),
      () => cms.unpublish(target),
      () => cms.findVersions(target),
      () => cms.findVersionByID({ collection: 'articles', id: versions[0].id, user: editor }),
      () => cms.restoreVersion({ collection: 'articles', id: versions[0].id, user: editor })
    ]) {
      await expect(call()).rejects.toThrow(NotFound);
    }
    await restore('articles', doc.id);
    expect((await cms.findVersions(target)).totalDocs).toBe(versions.length);
    expect((await get('articles', doc.id)).title).toBe('One');
  });

  test('an old version never puts a document in the trash or takes it out', async () => {
    await setup();
    const doc = await create('articles', { title: 'One' });
    await trash('articles', doc.id);
    await restore('articles', doc.id);
    const { docs: versions } = await cms.findVersions({ collection: 'articles', id: doc.id, user: editor });
    const again = await cms.restoreVersion({ collection: 'articles', id: versions[0].id, user: editor, draft: true });
    expect(again.deletedAt).toBeNull();
    // Writes never set the column, whatever the input says.
    const written = await cms.update({ collection: 'articles', id: doc.id, data: { deletedAt: new Date().toISOString() }, user: editor });
    expect(written.deletedAt).toBeNull();
    expect(await list('articles')).toEqual([doc.id]);
  });
});

describe('drafts', () => {
  test('the published copy disappears with the document and comes back with it', async () => {
    await setup();
    const live = await create('articles', { title: 'Live', slug: 'live' });
    const draft = await create('articles', { title: 'Draft', slug: 'draft' }, { draft: true });
    await trash('articles', live.id);
    await trash('articles', draft.id);
    for (const user of [null, editor]) {
      await expect(cms.findByID({ collection: 'articles', id: live.id, user })).rejects.toThrow(NotFound);
      expect((await cms.find({ collection: 'articles', user })).totalDocs).toBe(0);
      expect((await cms.count({ collection: 'articles', user })).totalDocs).toBe(0);
    }
    expect((await cms.find({ collection: 'articles', locale: 'all', user: null })).totalDocs).toBe(0);
    expect(await total('articles', { draft: true })).toBe(0);

    // The trash shows the latest drafts, with their status, also filtered by it.
    expect(await list('articles', { trash: true })).toEqual([live.id, draft.id]);
    expect(await list('articles', { trash: true, where: { _status: { equals: 'published' } } })).toEqual([live.id]);
    expect(await list('articles', { trash: true, where: { _status: { equals: 'draft' } } })).toEqual([draft.id]);
    expect(await list('articles', { draft: true, where: { _status: { equals: 'draft' } } })).toEqual([]);
    expect(await get('articles', live.id, { trash: true })).toMatchObject({ _status: 'published', _changed: false });
    expect(await total('articles', { trash: true, where: { _status: { equals: 'published' } } })).toBe(1);

    await restore('articles', live.id);
    await restore('articles', draft.id);
    expect((await cms.find({ collection: 'articles', user: null })).docs.map((d) => d.id)).toEqual([live.id]);
    expect((await cms.findByID({ collection: 'articles', id: live.id })).title).toBe('Live');
  });

  test('a publish that commits after the move to the trash does not put the document back', async () => {
    await setup();
    const doc = await create('articles', { title: 'Never published' }, { draft: true });
    const entity = cms.model.collections.get('articles');
    const before = await stored('articles', doc.id);
    await trash('articles', doc.id);
    // What a publish that read the document before the move would write.
    await writePublished(cms, entity, { transaction: undefined }, before, ['en']);
    expect(await cms.adapter.findByIDs({ entity: entity.published, ids: [doc.id], locales: ['en'] })).toHaveLength(1);
    await expect(cms.findByID({ collection: 'articles', id: doc.id })).rejects.toThrow(NotFound);
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    expect((await cms.count({ collection: 'articles' })).totalDocs).toBe(0);
  });

  // Needs two connections at once, which only a Postgres server has here.
  test.runIf(process.env.GLUON_TEST_DB === 'postgres')('the same, with two transactions', async () => {
    await setup();
    const doc = await create('articles', { title: 'Never published', slug: 'race' }, { draft: true });
    duringValidate = async () => {
      duringValidate = null;
      await trash('articles', doc.id);
    };
    await cms.publish({ collection: 'articles', id: doc.id, user: editor }).catch(() => {});
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    expect(await list('articles', { trash: true })).toEqual([doc.id]);
  });
});

describe('access', () => {
  const ann = { id: 'ann', roles: ['editor'] };
  const bob = { id: 'bob', roles: ['editor'] };
  const viewer = { id: 'viewer', roles: [] };

  test('moving, restoring and deleting need delete access; the trash also needs read', async () => {
    await setup();
    const make = (title, owner, group = 'open') => cms.create({ collection: 'owned', data: { title, owner, group }, overrideAccess: true });
    const mine = await make('mine', 'ann');
    const theirs = await make('theirs', 'bob');
    const secret = await make('secret', 'ann', 'secret');

    await expect(cms.delete({ collection: 'owned', id: theirs.id, user: ann })).rejects.toThrow(NotFound);
    await expect(cms.delete({ collection: 'owned', id: mine.id, user: null })).rejects.toThrow(Forbidden);
    for (const doc of [mine, theirs, secret]) await cms.delete({ collection: 'owned', id: doc.id, overrideAccess: true });

    const seen = async (user) => (await cms.find({ collection: 'owned', trash: true, user, sort: 'createdAt' })).docs.map((d) => d.title);
    // Both constraints apply: what Ann may read and may delete.
    expect(await seen(ann)).toEqual(['mine']);
    expect(await seen(bob)).toEqual(['theirs']);
    expect(await seen(admin)).toEqual(['mine', 'theirs', 'secret']);
    expect((await cms.count({ collection: 'owned', trash: true, user: ann })).totalDocs).toBe(1);
    await expect(cms.findByID({ collection: 'owned', id: theirs.id, trash: true, user: ann })).rejects.toThrow(NotFound);
    await expect(cms.find({ collection: 'owned', trash: true, user: null })).rejects.toThrow(Forbidden);
    // Without readVersions (drafts), no trash.
    await expect(cms.find({ collection: 'owned', trash: true, user: viewer })).rejects.toThrow(Forbidden);
    await expect(cms.find({ collection: 'owned', trash: true, draft: false, user: viewer })).rejects.toThrow(Forbidden);

    await expect(cms.restore({ collection: 'owned', id: theirs.id, user: ann })).rejects.toThrow(NotFound);
    await expect(cms.delete({ collection: 'owned', id: theirs.id, trash: true, user: ann })).rejects.toThrow(NotFound);
    await expect(cms.restore({ collection: 'owned', id: mine.id, user: null })).rejects.toThrow(Forbidden);
    await cms.restore({ collection: 'owned', id: mine.id, user: ann });
    await cms.delete({ collection: 'owned', id: theirs.id, trash: true, user: bob });
  });
});

describe('links', () => {
  async function linked() {
    await setup();
    const category = await create('categories', { name: 'News', kind: 'good' });
    const id = category.id;
    const holder = await create('holders', { title: 'H', link: id, many: [id], picked: id, rows: [{ ref: id }], body: linkTo(id) });
    return { id, holder };
  }
  const links = (doc) => [doc.link, doc.many, doc.picked, doc.rows?.[0]?.ref, doc.body.content[0].content[0].marks[0].attrs.value];

  test('are kept in the trash, read as bare ids, and work again after a restore', async () => {
    const { id, holder } = await linked();
    await trash('categories', id);
    for (const overrideAccess of [false, true]) {
      const doc = await get('holders', holder.id, { depth: 1, overrideAccess });
      expect(links(doc)).toEqual([id, [id], id, id, id]);
    }
    // Saving a document that holds such links still works, filterOptions included.
    const saved = await cms.update({
      collection: 'holders',
      id: holder.id,
      data: { title: 'H2', link: id, many: [id], picked: id, rows: holder.rows.map((r) => ({ id: r.id, ref: id })), body: linkTo(id) },
      user: editor,
      depth: 0
    });
    expect(links(saved)).toEqual([id, [id], id, id, id]);

    await restore('categories', id);
    const doc = await get('holders', holder.id, { depth: 1 });
    expect(links(doc).flat().map((v) => v.name)).toEqual(['News', 'News', 'News', 'News', 'News']);
  });

  test('filterOptions still refuse what does not match', async () => {
    await setup();
    const bad = await create('categories', { name: 'Bad', kind: 'bad' });
    await trash('categories', bad.id);
    await expect(create('holders', { picked: bad.id })).rejects.toThrow(ValidationError);
    await expect(create('holders', { link: 'no-such-id' })).rejects.toThrow(ValidationError);
  });

  test('are cleared by permanent delete', async () => {
    const { id, holder } = await linked();
    await trash('categories', id);
    await erase('categories', id);
    const doc = await get('holders', holder.id, { depth: 0 });
    expect(doc).toMatchObject({ link: null, many: [], picked: null });
    expect(doc.rows[0].ref).toBeNull();
    expect(JSON.stringify(doc.body)).not.toContain(id);
  });

  test('a trashed document keeps its own links, cleaned when their target is deleted for good', async () => {
    await setup();
    const category = await create('categories', { name: 'News' });
    const post = await create('posts', { title: 'One', category: category.id });
    await trash('posts', post.id);
    await trash('categories', category.id);
    expect((await get('posts', post.id, { trash: true, depth: 1 })).category).toBe(category.id);
    await restore('categories', category.id);
    // Population of a trash read is an ordinary read: it does not look in the trash.
    expect((await get('posts', post.id, { trash: true, depth: 1 })).category.name).toBe('News');
    await trash('categories', category.id);
    await erase('categories', category.id);
    expect((await get('posts', post.id, { trash: true, depth: 0 })).category).toBeNull();
    expect((await stored('posts', post.id)).deletedAt).toBeTruthy();
  });

  test('filters through a relationship do not match trashed targets', async () => {
    await setup();
    const category = await create('categories', { name: 'News' });
    const post = await create('posts', { title: 'One', category: category.id });
    const article = await create('articles', { title: 'Two', category: category.id });
    const where = { 'category.name': { equals: 'News' } };
    expect(await list('posts', { where })).toEqual([post.id]);
    await trash('categories', category.id);
    expect(await list('posts', { where })).toEqual([]);
    expect(await total('posts', { where })).toBe(0);
    expect(await list('articles', { where })).toEqual([]);
    // The link itself is still there to filter on.
    expect(await list('posts', { where: { category: { equals: category.id } } })).toEqual([post.id]);
    await restore('categories', category.id);
    expect(await list('articles', { where })).toEqual([article.id]);
  });
});

describe('unique values', () => {
  test('stay reserved, with a message that says where the value is', async () => {
    await setup();
    const first = await create('posts', { title: 'One', slug: 'same' });
    const other = await create('posts', { title: 'Other', slug: 'other' });
    const messageOf = async (promise) => (await rejection(promise)).errors;
    expect(await messageOf(create('posts', { title: 'Two', slug: 'same' }))).toEqual([{ path: 'slug', message: TAKEN_MESSAGE }]);
    await trash('posts', first.id);
    expect(await messageOf(create('posts', { title: 'Two', slug: 'same' }))).toEqual([{ path: 'slug', message: TRASH_MESSAGE }]);
    expect(await messageOf(cms.update({ collection: 'posts', id: other.id, data: { slug: 'same' }, user: editor }))).toEqual([
      { path: 'slug', message: TRASH_MESSAGE }
    ]);
    await restore('posts', first.id);
    expect((await get('posts', first.id)).slug).toBe('same');
    await trash('posts', first.id);
    await erase('posts', first.id);
    expect((await create('posts', { title: 'Two', slug: 'same' })).slug).toBe('same');
  });
});

describe('uploads', () => {
  const file = (name) => cms.rest(new Request(`https://example.com/api/media/file/${name}`));

  test('files are kept in the trash but not served, and removed by permanent delete', async () => {
    await setup();
    const doc = await create('media', { alt: 'a' }, { file: tinyFile('photo.png') });
    const keys = [...storage.files.keys()];
    expect((await file(doc.filename)).status).toBe(200);
    await trash('media', doc.id);
    expect([...storage.files.keys()]).toEqual(keys);
    expect((await file(doc.filename)).status).toBe(404);

    // Replacing the file of a trashed document stores nothing.
    const put = vi.spyOn(storage, 'put');
    await expect(cms.update({ collection: 'media', id: doc.id, data: {}, file: { data: TINY_PNG, name: 'new.png' }, user: editor })).rejects.toThrow(NotFound);
    expect(put).not.toHaveBeenCalled();
    // Its name stays taken, even if the file itself is missing.
    const bytes = storage.files.get(`media/${doc.filename}`);
    storage.files.delete(`media/${doc.filename}`);
    const second = await create('media', { alt: 'b' }, { file: tinyFile('photo.png') });
    expect(second.filename).not.toBe(doc.filename);
    storage.files.set(`media/${doc.filename}`, bytes);

    await restore('media', doc.id);
    expect((await file(doc.filename)).status).toBe(200);
    await trash('media', doc.id);
    await erase('media', doc.id);
    expect(storage.files.has(`media/${doc.filename}`)).toBe(false);
  });
});

describe('audit and rebuild', () => {
  const content = () => events.filter((e) => e.type.startsWith('content.')).map((e) => [e.type, e.outcome]);

  test('each step is recorded and rebuilds the site', async () => {
    await setup();
    const doc = await create('articles', { title: 'One' });
    events = [];
    changes = [];
    await trash('articles', doc.id);
    await restore('articles', doc.id);
    await trash('articles', doc.id);
    await erase('articles', doc.id);
    expect(content()).toEqual([
      ['content.trash', 'success'],
      ['content.untrash', 'success'],
      ['content.trash', 'success'],
      ['content.delete', 'success']
    ]);
    expect(events[0].target).toMatchObject({ collection: 'articles', id: doc.id });
    expect(changes.map((c) => c.operation)).toEqual(['trash', 'untrash', 'trash', 'delete']);
  });

  test('refusals are recorded as what was asked', async () => {
    await setup();
    const doc = await create('posts', { title: 'One' });
    events = [];
    const nobody = { collection: 'posts', id: doc.id, user: null };
    await expect(cms.delete(nobody)).rejects.toThrow(Forbidden);
    await expect(cms.restore(nobody)).rejects.toThrow(Forbidden);
    await expect(cms.delete({ ...nobody, trash: true })).rejects.toThrow(Forbidden);
    await expect(cms.delete({ ...nobody, collection: 'plain' })).rejects.toThrow(Forbidden);
    expect(content()).toEqual([
      ['content.trash', 'denied'],
      ['content.untrash', 'denied'],
      ['content.delete', 'denied'],
      ['content.delete', 'denied']
    ]);
    expect(events[1].target.id).toBe(doc.id);
  });
});

describe('retention', () => {
  test('purgeTrash deletes what is older than retentionDays', async () => {
    await setup();
    const old = await create('posts', { title: 'Old', slug: 'old' });
    const recent = await create('posts', { title: 'Recent' });
    const live = await create('posts', { title: 'Live' });
    const forever = await create('categories', { name: 'Kept' });
    await trash('posts', old.id);
    await trash('posts', recent.id);
    await trash('categories', forever.id);
    await cms.settle();
    await age('posts', old.id, 31);
    await age('posts', recent.id, 29);
    await age('categories', forever.id, 1000);
    hookCalls = [];
    events = [];
    expect(await cms.purgeTrash()).toBe(1);
    expect(await stored('posts', old.id)).toBeUndefined();
    expect(await list('posts', { trash: true })).toEqual([recent.id]);
    expect(await list('posts')).toEqual([live.id]);
    expect(await list('categories', { trash: true })).toEqual([forever.id]);
    expect(hookCalls).toEqual([
      ['beforeDelete', old.id, true, 'Old'],
      ['afterDelete', old.id, true]
    ]);
    expect(events.map((e) => [e.type, e.actor.type])).toEqual([['content.delete', 'system']]);
    expect(await cms.purgeTrash()).toBe(0);
  });

  test('one that fails is logged and the rest go on', async () => {
    await setup();
    const a = await create('posts', { title: 'A' });
    const b = await create('posts', { title: 'B' });
    await trash('posts', a.id);
    await trash('posts', b.id);
    await cms.settle();
    await age('posts', a.id, 40);
    await age('posts', b.id, 40);
    cms.model.collections.get('posts').config.hooks.beforeDelete.push(({ id }) => {
      if (id === a.id) throw new Error('not this one');
    });
    expect(await cms.purgeTrash()).toBe(1);
    expect(await list('posts', { trash: true })).toEqual([a.id]);
    expect(errors.join()).toMatch(/could not delete/);
  });

  test('one restored while the purge runs is kept', async () => {
    await setup();
    const a = await create('posts', { title: 'A' });
    const b = await create('posts', { title: 'B' });
    await trash('posts', a.id);
    await trash('posts', b.id);
    await cms.settle();
    await age('posts', a.id, 40);
    await age('posts', b.id, 40);
    // While the first is being deleted, the second is restored and trashed again.
    const run = cms.delete;
    cms.delete = async (args) => {
      if (args.id === b.id) await age('posts', b.id, 0);
      return run(args);
    };
    expect(await cms.purgeTrash()).toBe(1);
    cms.delete = run;
    expect(await list('posts', { trash: true })).toEqual([b.id]);
    expect(errors).toEqual([]);
  });

  test('runs shortly after the start and every hour, also when nothing else is trashed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      await setup();
      const entity = cms.model.collections.get('posts');
      const past = async (title) => {
        const { id } = await create('posts', { title });
        await cms.adapter.setTrashed({ entity, id, deletedAt: new Date(Date.now() - 31 * DAY).toISOString() });
        return id;
      };
      const first = await past('First');
      vi.advanceTimersByTime(9_000);
      expect(await stored('posts', first)).toBeDefined();
      vi.advanceTimersByTime(1_000);
      await cms.settle();
      expect(await stored('posts', first)).toBeUndefined();
      const second = await past('Second');
      vi.advanceTimersByTime(3_600_000);
      await cms.settle();
      expect(await stored('posts', second)).toBeUndefined();
      // Closing ends it.
      await cms.close();
      expect(vi.getTimerCount()).toBe(0);
      cms = null;
    } finally {
      vi.useRealTimers();
    }
  });

  test('runs by itself after a move to the trash, at most hourly, and never fails that call', async () => {
    await setup();
    const old = await create('posts', { title: 'Old' });
    const next = await create('posts', { title: 'Next' });
    const entity = cms.model.collections.get('posts');
    await cms.adapter.setTrashed({ entity, id: old.id, deletedAt: new Date(Date.now() - 31 * DAY).toISOString() });
    const trigger = await create('posts', { title: 'Trigger' });
    await trash('posts', trigger.id);
    await cms.settle();
    expect(await stored('posts', old.id)).toBeUndefined();

    await cms.adapter.setTrashed({ entity, id: next.id, deletedAt: new Date(Date.now() - 31 * DAY).toISOString() });
    await trash('posts', (await create('posts', { title: 'Again' })).id);
    await cms.settle();
    expect(await stored('posts', next.id)).toBeDefined();

    vi.spyOn(Date, 'now').mockReturnValue(new Date().getTime() + 2 * 3600_000);
    vi.spyOn(cms.adapter, 'findIds').mockRejectedValue(new Error('database is away'));
    await trash('posts', (await create('posts', { title: 'Last' })).id);
    await cms.settle();
    expect(errors.join()).toMatch(/emptying old documents from the trash failed/);
  });
});

describe('REST', () => {
  async function call(method, path) {
    const response = await cms.rest(new Request(`https://example.com/api/${path}`, { method }), { auth: { user: editor, via: 'apiKey', session: null } });
    return { status: response.status, body: await response.json() };
  }

  test('the trash routes', async () => {
    await setup();
    const doc = await create('posts', { title: 'One' });
    const plain = await create('plain', { title: 'One' });
    expect((await call('DELETE', `posts/${doc.id}?trash=true`)).status).toBe(404);
    expect(await call('DELETE', `posts/${doc.id}`)).toMatchObject({ status: 200, body: { message: 'Moved to trash.', doc: { id: doc.id } } });
    expect((await call('GET', `posts/${doc.id}`)).status).toBe(404);
    expect((await call('GET', `posts/${doc.id}?trash=true`)).body.title).toBe('One');
    expect((await call('GET', 'posts?trash=true')).body.totalDocs).toBe(1);
    expect((await call('GET', 'posts?trash=false')).body.totalDocs).toBe(0);
    expect((await call('GET', 'posts/count?trash=true')).body).toEqual({ totalDocs: 1 });
    expect((await call('GET', 'posts/count')).body).toEqual({ totalDocs: 0 });
    for (const bad of ['posts?trash=include', 'posts/count?trash=only', `plain/${plain.id}?trash=true`, 'plain?trash=true']) {
      expect((await call('GET', bad)).status).toBe(400);
    }
    expect((await call('GET', `posts/${doc.id}/restore`)).status).toBe(405);
    expect((await call('POST', `plain/${plain.id}/restore`)).status).toBe(400);
    expect(await call('POST', `posts/${doc.id}/restore`)).toMatchObject({ status: 200, body: { message: 'Restored.', doc: { id: doc.id, deletedAt: null } } });
    expect((await call('POST', `posts/${doc.id}/restore`)).status).toBe(404);
    await call('DELETE', `posts/${doc.id}`);
    expect(await call('DELETE', `posts/${doc.id}?trash=true`)).toMatchObject({ status: 200, body: { message: 'Deleted.' } });
    expect(await call('DELETE', `plain/${plain.id}`)).toMatchObject({ status: 200, body: { message: 'Deleted.' } });
  });
});
