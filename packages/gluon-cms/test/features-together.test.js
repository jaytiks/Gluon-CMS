import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { Conflict, NotFound } from '../src/index.js';
import { setLogOutput } from '../src/logging/logger.js';
import { anyone, editor, isEditor, makeCMS, memoryStorage, para, tinyFile } from './fixtures.js';

/**
 * Edit conflicts, the trash, scheduled publishing, remote storage and search on the same
 * collections: what one does must be right for the others.
 */

/** @type {any} */
let cms;
/** @type {any} */
let storage;
/** @type {string[]} */
let errors = [];
/** @type {any} */
let previousLog;

const ed = { user: editor };
const DAY = 86_400_000;
const access = { read: anyone, create: isEditor, update: isEditor, delete: isEditor, readVersions: isEditor };

beforeEach(async () => {
  errors = [];
  previousLog = setLogOutput({ info: () => {}, warn: () => {}, error: (...a) => errors.push(a.join(' ')) });
  storage = memoryStorage({ remote: true });
  cms = await makeCMS(/** @type {any} */ ({
    scheduler: false,
    upload: { storage },
    localization: { locales: [{ code: 'en' }, { code: 'ar' }], defaultLocale: 'en' },
    collections: [
      { slug: 'media', upload: true, trash: { retentionDays: 30 }, search: true, admin: { useAsTitle: 'alt' }, access, fields: [{ name: 'alt', type: 'text' }] },
      {
        slug: 'pages',
        trash: { retentionDays: 30 },
        search: true,
        versions: { drafts: { schedule: true } },
        admin: { useAsTitle: 'title' },
        access,
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'slug', type: 'text', unique: true },
          { name: 'body', type: 'richText', localized: true },
          { name: 'cover', type: 'upload', relationTo: 'media' }
        ]
      }
    ]
  }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cms.close();
  setLogOutput(previousLog);
});

const get = (id, extra = {}) => cms.findByID({ collection: 'pages', id, draft: true, ...ed, ...extra });
const save = (id, data, extra = {}) => cms.update({ collection: 'pages', id, data, ...ed, ...extra });
const trash = (id, collection = 'pages') => cms.delete({ collection, id, ...ed });
const restore = (id) => cms.restore({ collection: 'pages', id, ...ed });
/** The ids a visitor, or with `ed` an editor, finds. */
const found = async (query, extra = {}) => (await cms.search({ query, ...extra })).docs.map((d) => d.id);
const drafted = { ...ed, draft: true };
/** Plan something for a moment from now and let that moment pass. */
async function planned(id, dates) {
  await cms.schedule({ collection: 'pages', id, ...ed, ...dates });
}
async function later(ms, run) {
  const now = Date.now();
  const spy = vi.spyOn(Date, 'now').mockReturnValue(now + ms);
  const RealDate = Date;
  vi.stubGlobal('Date', class extends RealDate {
    constructor(...args) {
      super(...(args.length ? /** @type {[any]} */ (args) : [now + ms]));
    }
  });
  try {
    return await run();
  } finally {
    vi.unstubAllGlobals();
    spy.mockRestore();
  }
}
const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

describe('the features together', () => {
  test('a planned publish makes a page searchable, and is no conflict for who has it open', async () => {
    const page = await cms.create({ collection: 'pages', data: { title: 'Winter hours', slug: 'winter' }, draft: true, ...ed });
    await planned(page.id, { publishAt: inAnHour() });
    expect(await found('winter')).toEqual([]);
    expect(await found('winter', drafted)).toEqual([page.id]);
    expect(await later(2 * 3_600_000, () => cms.runSchedules())).toMatchObject({ done: 1, failed: 0 });
    expect(await found('winter')).toEqual([page.id]);
    // Opened before the publish, saved after it.
    await save(page.id, { title: 'Summer hours' }, { draft: true, expectedUpdatedAt: page.updatedAt });
    // The new draft is the editor's only.
    expect(await found('summer')).toEqual([]);
    expect(await found('winter')).toEqual([page.id]);
    expect(await found('summer', drafted)).toEqual([page.id]);
  });

  test('a page in the trash is not found, published or saved over; restored, all of it goes on', async () => {
    const page = await cms.create({ collection: 'pages', data: { title: 'Lantern walk', slug: 'lantern' }, draft: true, ...ed });
    await planned(page.id, { publishAt: inAnHour() });
    await trash(page.id);
    expect(await found('lantern', drafted)).toEqual([]);
    // Who had it open is told, and nothing is written.
    await expect(save(page.id, { title: 'Lost' }, { draft: true, expectedUpdatedAt: page.updatedAt })).rejects.toThrow(NotFound);
    expect(await later(2 * 3_600_000, () => cms.runSchedules())).toMatchObject({ done: 0, failed: 0 });

    await restore(page.id);
    expect((await get(page.id)).title).toBe('Lantern walk');
    expect(await found('lantern')).toEqual([]);
    expect(await later(2 * 3_600_000, () => cms.runSchedules())).toMatchObject({ done: 1, failed: 0 });
    expect(await found('lantern')).toEqual([page.id]);
  });

  test('restoring an old version is a conflict for who has the page open, and updates the search', async () => {
    const page = await cms.create({ collection: 'pages', data: { title: 'First name', slug: 'names' }, ...ed });
    const open = await save(page.id, { title: 'Second name' });
    const { docs } = await cms.findVersions({ collection: 'pages', id: page.id, ...ed });
    await cms.restoreVersion({ collection: 'pages', id: docs.at(-1).id, ...ed });
    await expect(save(page.id, { slug: 'other' }, { expectedUpdatedAt: open.updatedAt })).rejects.toThrow(Conflict);
    expect(await found('first', drafted)).toEqual([page.id]);
    expect(await found('second')).toEqual([page.id]);
  });

  test('a stale save with a new file leaves no file behind', async () => {
    const image = await cms.create({ collection: 'media', data: { alt: 'A boat' }, file: tinyFile('boat.png'), ...ed });
    await cms.update({ collection: 'media', id: image.id, data: { alt: 'A blue boat' }, ...ed });
    const before = [...storage.files.keys()];
    await expect(
      cms.update({ collection: 'media', id: image.id, data: {}, file: tinyFile('ship.png'), expectedUpdatedAt: image.updatedAt, ...ed })
    ).rejects.toThrow(Conflict);
    expect([...storage.files.keys()]).toEqual(before);
  });

  test('a picture in the trash: its page can be saved and published, and it is erased after its time', async () => {
    const image = await cms.create({ collection: 'media', data: { alt: 'A boat' }, file: tinyFile('boat.png'), ...ed });
    const page = await cms.create({ collection: 'pages', data: { title: 'Harbour', slug: 'harbour', body: para('Boats at rest'), cover: image.id }, draft: true, ...ed });
    await planned(page.id, { publishAt: inAnHour() });
    await trash(image.id, 'media');
    expect(await found('boat')).toEqual([]);
    expect(storage.files.size).toBeGreaterThan(0);
    await save(page.id, { title: 'Old harbour' }, { draft: true, expectedUpdatedAt: page.updatedAt });
    expect(await later(2 * 3_600_000, () => cms.runSchedules())).toMatchObject({ done: 1, failed: 0 });
    expect(await found('harbour')).toEqual([page.id]);

    const entity = cms.model.collections.get('media');
    await cms.adapter.setTrashed({ entity, id: image.id, deletedAt: null });
    await cms.adapter.setTrashed({ entity, id: image.id, deletedAt: new Date(Date.now() - 31 * DAY).toISOString() });
    expect(await cms.purgeTrash()).toBe(1);
    await cms.settle();
    expect(storage.files.size).toBe(0);
    expect((await get(page.id)).cover ?? null).toBeNull();
    expect((await cms.findByID({ collection: 'pages', id: page.id })).cover ?? null).toBeNull();
    // The page is as it was for its editor, and still found.
    expect(await found('harbour')).toEqual([page.id]);
    expect(errors).toEqual([]);
  });

  test('erasing a page removes its plans and its search rows, and frees its slug', async () => {
    const page = await cms.create({ collection: 'pages', data: { title: 'Gone', slug: 'gone' }, draft: true, ...ed });
    await planned(page.id, { publishAt: inAnHour(), unpublishAt: new Date(Date.now() + 2 * 3_600_000).toISOString() });
    await trash(page.id);
    await cms.delete({ collection: 'pages', id: page.id, trash: true, ...ed });
    expect(await cms.adapter.search.documentIds({ collection: 'pages' })).toEqual([]);
    expect(await cms.adapter.schedules.find({ kind: 'collection', slug: 'pages', documentId: page.id })).toEqual([]);
    expect(await later(5 * 3_600_000, () => cms.runSchedules())).toEqual({ done: 0, failed: 0, retrying: 0 });
    await cms.create({ collection: 'pages', data: { title: 'New', slug: 'gone' }, ...ed });
  });

  test('a language published on its own date is found in that language only', async () => {
    const page = await cms.create({ collection: 'pages', data: { title: 'Spring festival', slug: 'festival' }, draft: true, ...ed });
    await save(page.id, { title: 'مهرجان الربيع' }, { locale: 'ar', draft: true });
    await planned(page.id, { publishAt: inAnHour(), locale: 'ar' });
    await later(2 * 3_600_000, () => cms.runSchedules());
    expect(await found('الربيع', { locale: 'ar' })).toEqual([page.id]);
    expect(await found('festival', { locale: 'en' })).toEqual([]);
    await planned(page.id, { unpublishAt: inAnHour(), locale: 'ar' });
    await later(2 * 3_600_000, () => cms.runSchedules());
    expect(await found('الربيع', { locale: 'ar' })).toEqual([]);
  });
});
