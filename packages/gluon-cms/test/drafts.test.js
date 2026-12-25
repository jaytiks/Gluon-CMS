import { describe, test, expect, afterEach } from 'vitest';
import { createCMS, Forbidden, NotFound, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { anyone, editor, isEditor, para, testAdapter } from './fixtures.js';

/** @type {any[]} */
const hookCalls = [];

function config({ localized = true, maxPerDoc = 100, autosave = false } = {}) {
  return {
    ...(localized
      ? { localization: { locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }], defaultLocale: 'en' } }
      : {}),
    collections: [
      {
        slug: 'tags',
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        fields: [{ name: 'name', type: 'text', required: true }]
      },
      {
        slug: 'articles',
        versions: { drafts: autosave ? { autosave: true } : true, maxPerDoc },
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        hooks: {
          afterChange: [
            ({ doc, operation, draft, publish }) => {
              hookCalls.push({ id: doc.id, operation, draft, publish });
            }
          ]
        },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'slug', type: 'text', required: true, unique: true },
          { name: 'body', type: 'richText', localized: true },
          { name: 'tag', type: 'relationship', relationTo: 'tags' },
          { name: 'tags', type: 'relationship', relationTo: 'tags', hasMany: true },
          { name: 'related', type: 'relationship', relationTo: 'articles' },
          {
            name: 'layout',
            type: 'blocks',
            localized: true,
            blocks: [{ slug: 'tagged', fields: [{ name: 'tag', type: 'relationship', relationTo: 'tags' }] }]
          }
        ]
      },
      {
        slug: 'notes',
        versions: { maxPerDoc: 3 },
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        fields: [{ name: 'text', type: 'text', localized: localized }]
      }
    ],
    globals: [
      {
        slug: 'banner',
        versions: { drafts: true },
        access: { read: anyone, update: isEditor },
        fields: [{ name: 'message', type: 'text', localized: localized, required: true }]
      }
    ]
  };
}

/** @type {any} */
let cms;
async function setup(options) {
  hookCalls.length = 0;
  cms = await createCMS({ db: testAdapter(), ...config(options) }, { env: {} });
  return cms;
}
afterEach(() => cms?.close());

const ed = { user: editor };

describe('config', () => {
  const problems = (/** @type {any} */ c) => {
    try {
      sanitizeConfig({ db: { init() {} }, ...c }, { env: {} });
      return [];
    } catch (err) {
      return /** @type {any} */ (err).problems ?? [String(err)];
    }
  };
  const col = (/** @type {any} */ extra) => ({ collections: [{ slug: 'p', fields: [{ name: 't', type: 'text' }], ...extra }] });

  test('versions options are checked', () => {
    expect(problems(col({ versions: true }))).toEqual([]);
    expect(problems(col({ versions: { drafts: { autosave: { interval: 500 } }, maxPerDoc: 10 } }))).toEqual([]);
    expect(problems(col({ versions: { drafts: 'yes' } })).join()).toMatch(/drafts: must be true, false or \{ autosave \}/);
    expect(problems(col({ versions: { maxPerDoc: 0 } })).join()).toMatch(/maxPerDoc: must be a whole number/);
    expect(problems(col({ versions: { drafts: { autosave: { interval: 10 } } } })).join()).toMatch(/interval/);
    expect(problems(col({ versions: { keep: 3 } })).join()).toMatch(/unknown option "keep"/i);
    expect(problems(col({ upload: true, versions: true })).join()).toMatch(/not available on upload collections/);
    expect(problems({ collections: [{ slug: 'u', auth: true, fields: [], versions: true }] }).join()).toMatch(/not available on auth collections/);
  });

  test('live preview needs drafts and a url function', () => {
    expect(problems(col({ admin: { livePreview: { url: () => '/' } } })).join()).toMatch(/needs drafts/);
    expect(problems(col({ versions: { drafts: true }, admin: { livePreview: { url: '/x' } } })).join()).toMatch(/url function/);
    expect(problems(col({ versions: { drafts: true }, admin: { livePreview: { url: () => '/', breakpoints: [{ label: 'Phone', width: 375 }] } } }))).toEqual([]);
  });

  test('readVersions defaults to the update rule', () => {
    const update = () => true;
    const s = sanitizeConfig({ db: { init() {} }, ...col({ access: { update } }) }, { env: {} });
    expect(s.collections[0].access.readVersions).toBe(update);
  });

  test('a drafts entity gets published tables and a versions table', () => {
    const model = buildTableModel(sanitizeConfig({ db: { init() {} }, ...config() }, { env: {} }));
    const names = [...model.tables.keys()];
    for (const t of ['articles_published', 'articles_published_locales', 'articles_published_rels', '_articles_versions', '_notes_versions', 'banner_published']) {
      expect(names).toContain(t);
    }
    expect(names).not.toContain('notes_published');
    const pub = model.tables.get('articles_published');
    expect(pub.columns.find((c) => c.name === 'id').references).toEqual({ table: 'articles', column: 'id', onDelete: 'cascade' });
    expect(pub.indexes.map((i) => i.name)).toContain('articles_published_slug_unique');
  });
});

describe('drafts and per-locale publishing', () => {
  test('a draft can be saved unfinished, and only editors see it', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', draft: true, data: { slug: 'water' }, ...ed });
    expect(a._status).toBe('draft');
    expect(a.title).toBeNull();

    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    await expect(cms.findByID({ collection: 'articles', id: a.id })).rejects.toBeInstanceOf(NotFound);
    // Asking for drafts without permission is refused, not silently answered.
    await expect(cms.find({ collection: 'articles', draft: true })).rejects.toBeInstanceOf(Forbidden);

    const drafts = await cms.find({ collection: 'articles', draft: true, ...ed });
    expect(drafts.docs.map((d) => [d.slug, d._status, d._changed])).toEqual([['water', 'draft', false]]);
    // Other rules still apply to drafts.
    const err = await cms.update({ collection: 'articles', id: a.id, draft: true, data: { slug: 'Bad Slug!'.repeat(1), tag: 'missing' }, ...ed }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors.map((e) => e.path)).toContain('tag');
  });

  test('each locale is published on its own; required is checked in that locale', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', draft: true, data: { title: 'Water', slug: 'water' }, ...ed });

    // Publishing Arabic needs the Arabic title.
    const err = await cms.publish({ collection: 'articles', id: a.id, locale: 'ar', ...ed }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors).toEqual([{ path: 'title', message: 'This field is required.' }]);

    const published = await cms.publish({ collection: 'articles', id: a.id, locale: 'en', ...ed });
    expect(published._status).toBe('published');
    expect((await cms.findByID({ collection: 'articles', id: a.id })).title).toBe('Water');
    // English is live, Arabic is not: not found, not English shown under /ar.
    await expect(cms.findByID({ collection: 'articles', id: a.id, locale: 'ar' })).rejects.toBeInstanceOf(NotFound);
    expect((await cms.find({ collection: 'articles', locale: 'ar' })).totalDocs).toBe(0);
    expect((await cms.findByID({ collection: 'articles', id: a.id, locale: 'all' }))._status).toEqual({ en: 'published', ar: 'draft' });

    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', draft: true, data: { title: 'الماء' }, ...ed });
    await cms.publish({ collection: 'articles', id: a.id, locale: 'ar', ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id, locale: 'ar' })).title).toBe('الماء');

    // Publishing all locales checks each and names the locale.
    const b = await cms.create({ collection: 'articles', draft: true, data: { title: 'Fizz', slug: 'fizz' }, ...ed });
    const all = await cms.publish({ collection: 'articles', id: b.id, locale: 'all', ...ed }).catch((e) => e);
    expect(all.errors).toEqual([{ path: 'title', message: 'This field is required.', locale: 'ar' }]);
  });

  test('editing after publishing changes the draft only, until published again', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'Water', slug: 'water', body: para('Old') }, ...ed });
    expect(a._status).toBe('published');
    await cms.update({ collection: 'articles', id: a.id, draft: true, data: { title: 'Better water', body: para('New') }, ...ed });

    expect((await cms.findByID({ collection: 'articles', id: a.id })).title).toBe('Water');
    const draft = await cms.findByID({ collection: 'articles', id: a.id, draft: true, ...ed });
    expect([draft.title, draft._status, draft._changed]).toEqual(['Better water', 'published', true]);
    const all = await cms.findByID({ collection: 'articles', id: a.id, draft: true, locale: 'all', ...ed });
    expect(all._changed).toEqual({ en: true, ar: false });

    await cms.publish({ collection: 'articles', id: a.id, ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id })).title).toBe('Better water');
    expect((await cms.findByID({ collection: 'articles', id: a.id, draft: true, ...ed }))._changed).toBe(false);
  });

  test('a save without draft: true publishes the locale it writes', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'Water', slug: 'water' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', data: { title: 'الماء' }, ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id, locale: 'ar' })).title).toBe('الماء');
    // Without draft, required is enforced as usual.
    const err = await cms.create({ collection: 'articles', data: { slug: 'x' }, ...ed }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
  });

  test('shared fields go live with any locale; other locales keep their published text', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'Water', slug: 'water' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', data: { title: 'الماء' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', draft: true, data: { title: 'مياه', slug: 'still-water' }, ...ed });
    await cms.publish({ collection: 'articles', id: a.id, locale: 'en', ...ed });
    const ar = await cms.findByID({ collection: 'articles', id: a.id, locale: 'ar' });
    expect([ar.slug, ar.title]).toEqual(['still-water', 'الماء']);
  });

  test('unpublishing a locale hides it and keeps the draft', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'Water', slug: 'water' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', data: { title: 'الماء' }, ...ed });
    await cms.unpublish({ collection: 'articles', id: a.id, locale: 'ar', ...ed });
    await expect(cms.findByID({ collection: 'articles', id: a.id, locale: 'ar' })).rejects.toBeInstanceOf(NotFound);
    expect((await cms.findByID({ collection: 'articles', id: a.id })).title).toBe('Water');
    expect((await cms.findByID({ collection: 'articles', id: a.id, locale: 'ar', draft: true, ...ed })).title).toBe('الماء');
    await cms.unpublish({ collection: 'articles', id: a.id, locale: 'all', ...ed });
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    expect((await cms.find({ collection: 'articles', draft: true, ...ed })).totalDocs).toBe(1);
    await expect(cms.unpublish({ collection: 'articles', id: a.id, locale: 'en' })).rejects.toBeInstanceOf(Forbidden);
  });

  test('_status can be filtered on, in the query locale', async () => {
    await setup();
    const live = await cms.create({ collection: 'articles', data: { title: 'Live', slug: 'live' }, ...ed });
    await cms.create({ collection: 'articles', draft: true, data: { title: 'Draft', slug: 'draft' }, ...ed });
    const q = (/** @type {any} */ where, /** @type {any} */ extra = {}) =>
      cms.find({ collection: 'articles', draft: true, where, ...ed, ...extra }).then((r) => r.docs.map((d) => d.slug).sort());
    expect(await q({ _status: { equals: 'published' } })).toEqual(['live']);
    expect(await q({ _status: { equals: 'draft' } })).toEqual(['draft']);
    expect(await q({ _status: { in: ['draft', 'published'] } })).toEqual(['draft', 'live']);
    expect(await q({ _status: { equals: 'published' } }, { locale: 'ar' })).toEqual([]);
    expect(await q({ or: [{ _status: { equals: 'published' } }, { slug: { equals: 'draft' } }] })).toEqual(['draft', 'live']);
    // On published content every document is published.
    expect((await cms.find({ collection: 'articles', where: { _status: { equals: 'draft' } } })).totalDocs).toBe(0);
    await expect(q({ _status: { equals: 'changed' } })).rejects.toThrow(/draft" or "published/);
    void live;
  });

  test('a unique value is checked against what is published too', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'A', slug: 'x' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, draft: true, data: { slug: 'y' }, ...ed });
    const b = await cms.create({ collection: 'articles', draft: true, data: { title: 'B', slug: 'x' }, ...ed });
    const err = await cms.publish({ collection: 'articles', id: b.id, ...ed }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors[0].path).toBe('slug');
  });

  test('relationships are populated from the same side: published or draft', async () => {
    await setup();
    const target = await cms.create({ collection: 'articles', data: { title: 'Target', slug: 'target' }, ...ed });
    await cms.update({ collection: 'articles', id: target.id, draft: true, data: { title: 'Target (draft)' }, ...ed });
    const a = await cms.create({ collection: 'articles', data: { title: 'A', slug: 'a', related: target.id }, ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id, depth: 1 })).related.title).toBe('Target');
    expect((await cms.findByID({ collection: 'articles', id: a.id, depth: 1, draft: true, ...ed })).related.title).toBe('Target (draft)');
    // A link to a document that is not published stays a bare id for the public.
    const hidden = await cms.create({ collection: 'articles', draft: true, data: { title: 'Hidden', slug: 'hidden' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, data: { related: hidden.id }, ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id, depth: 1 })).related).toBe(hidden.id);
  });

  test('deleting removes the published copy and history; references are cleared in both', async () => {
    await setup();
    const tag = await cms.create({ collection: 'tags', data: { name: 'Minerals' }, ...ed });
    const a = await cms.create({
      collection: 'articles',
      data: { title: 'A', slug: 'a', tag: tag.id, tags: [tag.id], layout: [{ blockType: 'tagged', tag: tag.id }] },
      ...ed
    });
    await cms.delete({ collection: 'tags', id: tag.id, ...ed });
    const pub = await cms.findByID({ collection: 'articles', id: a.id, depth: 0 });
    expect([pub.tag, pub.tags, pub.layout[0].tag]).toEqual([null, [], null]);
    const draft = await cms.findByID({ collection: 'articles', id: a.id, depth: 0, draft: true, ...ed });
    expect([draft.tag, draft.tags, draft.layout[0].tag]).toEqual([null, [], null]);

    await cms.delete({ collection: 'articles', id: a.id, ...ed });
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    const left = await cms.adapter.findVersions({ entity: cms.model.collections.get('articles'), parentId: a.id });
    expect(left.totalDocs).toBe(0);
  });

  test('hooks are told whether a save is a draft, and about publishing', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', draft: true, data: { title: 'A', slug: 'a' }, ...ed });
    await cms.publish({ collection: 'articles', id: a.id, locale: 'en', ...ed });
    await cms.unpublish({ collection: 'articles', id: a.id, locale: 'en', ...ed });
    expect(hookCalls).toEqual([
      { id: a.id, operation: 'create', draft: true, publish: undefined },
      { id: a.id, operation: 'update', draft: false, publish: { action: 'publish', locale: 'en' } },
      { id: a.id, operation: 'update', draft: false, publish: { action: 'unpublish', locale: 'en' } }
    ]);
  });

  test('without localization, the whole document is published', async () => {
    await setup({ localized: false });
    const a = await cms.create({ collection: 'articles', draft: true, data: { title: 'A', slug: 'a' }, ...ed });
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
    await cms.publish({ collection: 'articles', id: a.id, ...ed });
    const pub = await cms.findByID({ collection: 'articles', id: a.id });
    expect([pub.title, pub._status]).toEqual(['A', 'published']);
    await cms.update({ collection: 'articles', id: a.id, draft: true, data: { title: 'B' }, ...ed });
    expect((await cms.findByID({ collection: 'articles', id: a.id, draft: true, ...ed }))._changed).toBe(true);
    await cms.unpublish({ collection: 'articles', id: a.id, ...ed });
    expect((await cms.find({ collection: 'articles' })).totalDocs).toBe(0);
  });
});

describe('globals with drafts', () => {
  test('a draft global stays unpublished; publishing is per locale', async () => {
    await setup();
    await cms.updateGlobal({ slug: 'banner', draft: true, data: { message: 'Hello' }, ...ed });
    const pub = await cms.findGlobal({ slug: 'banner' });
    expect([pub.message, pub._status]).toEqual([null, 'draft']);
    expect((await cms.findGlobal({ slug: 'banner', draft: true, ...ed })).message).toBe('Hello');
    await cms.publish({ global: 'banner', locale: 'en', ...ed });
    expect((await cms.findGlobal({ slug: 'banner' })).message).toBe('Hello');
    expect((await cms.findGlobal({ slug: 'banner', locale: 'ar' })).message).toBeNull();
    const versions = await cms.findVersions({ global: 'banner', ...ed });
    expect(versions.docs.map((v) => [v.status, v.publishedLocale])).toEqual([['published', 'en'], ['draft', null]]);
  });
});

describe('versions', () => {
  test('every save is a version; restoring makes an old one the draft', async () => {
    await setup();
    const a = await cms.create({ collection: 'articles', data: { title: 'One', slug: 'a' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, draft: true, data: { title: 'Two' }, ...ed });
    await cms.update({ collection: 'articles', id: a.id, locale: 'ar', draft: true, data: { title: 'ثلاثة' }, ...ed });

    const list = await cms.findVersions({ collection: 'articles', id: a.id, ...ed });
    expect(list.totalDocs).toBe(3);
    expect(list.docs.map((v) => [v.status, v.publishedLocale, v.author?.id])).toEqual([
      ['draft', null, 'editor-1'],
      ['draft', null, 'editor-1'],
      ['published', 'en', 'editor-1']
    ]);
    expect(list.docs[0].snapshot).toBeUndefined();

    const first = await cms.findVersionByID({ collection: 'articles', id: list.docs[2].id, ...ed });
    expect(first.version.title).toBe('One');
    const firstAr = await cms.findVersionByID({ collection: 'articles', id: list.docs[0].id, locale: 'ar', ...ed });
    expect(firstAr.version.title).toBe('ثلاثة');

    const restored = await cms.restoreVersion({ collection: 'articles', id: list.docs[2].id, ...ed });
    expect([restored.title, restored._status, restored._changed]).toEqual(['One', 'published', false]);
    const all = await cms.findByID({ collection: 'articles', id: a.id, draft: true, locale: 'all', ...ed });
    expect(all.title).toEqual({ en: 'One', ar: null });
    expect((await cms.findVersions({ collection: 'articles', id: a.id, ...ed })).totalDocs).toBe(4);

    await expect(cms.findVersions({ collection: 'articles', id: a.id })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.restoreVersion({ collection: 'articles', id: list.docs[2].id })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.findVersionByID({ collection: 'articles', id: 'nope', ...ed })).rejects.toBeInstanceOf(NotFound);
  });

  test('restoring drops links to documents deleted since', async () => {
    await setup();
    const tag = await cms.create({ collection: 'tags', data: { name: 'Gone' }, ...ed });
    const keep = await cms.create({ collection: 'tags', data: { name: 'Kept' }, ...ed });
    const a = await cms.create({
      collection: 'articles',
      data: { title: 'A', slug: 'a', tag: tag.id, tags: [tag.id, keep.id], layout: [{ blockType: 'tagged', tag: tag.id }] },
      ...ed
    });
    const [v] = (await cms.findVersions({ collection: 'articles', id: a.id, ...ed })).docs;
    await cms.delete({ collection: 'tags', id: tag.id, ...ed });
    const restored = await cms.restoreVersion({ collection: 'articles', id: v.id, depth: 0, ...ed });
    expect([restored.tag, restored.tags, restored.layout[0].tag]).toEqual([null, [keep.id], null]);
  });

  test('autosaves update one version in place', async () => {
    await setup({ autosave: true });
    const a = await cms.create({ collection: 'articles', data: { title: 'A', slug: 'a' }, ...ed });
    for (const title of ['A1', 'A12', 'A123']) {
      await cms.update({ collection: 'articles', id: a.id, draft: true, autosave: true, data: { title }, ...ed });
    }
    const list = await cms.findVersions({ collection: 'articles', id: a.id, ...ed });
    expect(list.docs.map((v) => [v.status, v.autosave])).toEqual([['draft', true], ['published', false]]);
    expect((await cms.findVersionByID({ collection: 'articles', id: list.docs[0].id, ...ed })).version.title).toBe('A123');
  });

  test('old versions are pruned, keeping the newest publish of each locale', async () => {
    await setup();
    const n = await cms.create({ collection: 'notes', data: { text: 'en 1' }, ...ed });
    await cms.update({ collection: 'notes', id: n.id, locale: 'ar', data: { text: 'ar 1' }, ...ed });
    for (const text of ['en 2', 'en 3', 'en 4']) await cms.update({ collection: 'notes', id: n.id, data: { text }, ...ed });
    const list = await cms.findVersions({ collection: 'notes', id: n.id, ...ed });
    // maxPerDoc 3, plus the newest Arabic publish, which is older than those three.
    expect(list.docs.map((v) => v.publishedLocale)).toEqual(['en', 'en', 'en', 'ar']);
  });

  test('without drafts, restoring is live at once', async () => {
    await setup();
    const n = await cms.create({ collection: 'notes', data: { text: 'first' }, ...ed });
    await cms.update({ collection: 'notes', id: n.id, data: { text: 'second' }, ...ed });
    const [, oldest] = (await cms.findVersions({ collection: 'notes', id: n.id, ...ed })).docs;
    await cms.restoreVersion({ collection: 'notes', id: oldest.id, ...ed });
    expect((await cms.findByID({ collection: 'notes', id: n.id })).text).toBe('first');
    await expect(cms.publish({ collection: 'notes', id: n.id, ...ed })).rejects.toThrow(/has no drafts/);
  });
});
