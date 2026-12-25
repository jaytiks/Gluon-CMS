import { describe, test, expect, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { postgresAdapter } from '@gluon-cms/db-postgres';
import { createCMS, Forbidden } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { run } from '../src/cli/index.js';
import { createBackup, restoreBackup } from '../src/backup/index.js';
import { bindToRequest } from '../src/http/authenticate.js';
import { setLogOutput } from '../src/logging/logger.js';
import { admin, anyone, editor, isAdmin, isEditor, para, testAdapter, tinyFile, memoryStorage } from './fixtures.js';

/** Built-in search (`search` on a collection): the index, the Local API, REST and the CLI. */

/** @type {any} */
let cms;
/** @type {any[]} */
let extra = [];
/** @type {string[]} */
const dirs = [];
/** @type {Array<() => Promise<void>>} */
const cleanups = [];
/** @type {any} */
let previousLog = null;

afterEach(async () => {
  for (const other of extra) await other.close();
  extra = [];
  await cms?.close();
  cms = null;
  if (previousLog) setLogOutput(previousLog);
  previousLog = null;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const open = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
const ed = { user: editor };
const all = { overrideAccess: true };
const published = ({ user }) => (isEditor({ user }) ? true : { status: { equals: 'published' } });

function config({ localized = true, fallback = true, postFields, ...overrides } = {}) {
  return {
    scheduler: false,
    upload: { storage: memoryStorage() },
    ...(localized ? { localization: { locales: [{ code: 'en' }, { code: 'ar' }], defaultLocale: 'en', fallback } } : {}),
    collections: [
      {
        slug: 'pages',
        versions: { drafts: { schedule: true } },
        trash: true,
        search: true,
        admin: { useAsTitle: 'title' },
        access: { ...open, readVersions: isEditor },
        fields: [
          { name: 'title', type: 'text', required: true, localized },
          { name: 'body', type: 'richText', localized },
          { name: 'related', type: 'relationship', relationTo: 'posts' },
          { name: 'internal', type: 'text', access: { read: isAdmin } },
          { name: 'secretly', type: 'textarea', hidden: true },
          { name: 'meta', type: 'group', access: { read: isAdmin }, fields: [{ name: 'note', type: 'text' }] }
        ]
      },
      {
        slug: 'posts',
        search: postFields ? { fields: postFields } : true,
        admin: { useAsTitle: 'title' },
        access: { ...open, read: published },
        fields: [
          { name: 'title', type: 'text', required: true },
          { name: 'summary', type: 'textarea' },
          { name: 'extra', type: 'textarea' },
          { name: 'status', type: 'select', options: ['draft', 'published'], defaultValue: 'published' },
          { name: 'author', type: 'relationship', relationTo: 'pages' }
        ]
      },
      { slug: 'media', upload: true, search: true, access: open, fields: [{ name: 'alt', type: 'text' }] },
      { slug: 'vault', search: true, access: { ...open, read: isAdmin }, fields: [{ name: 'title', type: 'text' }] },
      { slug: 'drawer', search: true, admin: { hidden: true }, access: open, fields: [{ name: 'title', type: 'text' }] },
      {
        slug: 'notes',
        access: open,
        fields: [{ name: 'title', type: 'text' }, { name: 'post', type: 'relationship', relationTo: 'posts' }]
      }
    ],
    ...overrides
  };
}

const make = async (options) => (cms = await createCMS({ db: testAdapter(), ...config(options) }, { env: {} }));

const page = (title, text = '', more = {}) =>
  cms.create({ collection: 'pages', data: { title, ...(text ? { body: para(text) } : {}), ...more }, ...all });
const post = (title, summary = '', more = {}) => cms.create({ collection: 'posts', data: { title, summary, ...more }, ...all });

const search = (query, args = {}) => cms.search({ query, ...args });
const titles = async (query, args) => (await search(query, args)).docs.map((d) => d.title);
const rowsOf = async (collection, id) => {
  const rows = await cms.adapter.query(
    `select locale, stage, title, body from _gluon_search where collection = '${collection}' and document_id = '${id}' order by stage, locale`
  );
  return rows.map((r) => `${r.stage}/${r.locale}:${r.title}|${r.body}`);
};

/** The same database for several CMS instances, one after another. */
function persistent() {
  const kind = process.env.GLUON_TEST_DB ?? 'sqlite';
  if (kind === 'postgres') {
    const url = process.env.GLUON_TEST_PG_URL;
    const schema = `s_${process.pid}_${Date.now().toString(36)}_${++count}`;
    cleanups.push(async () => {
      const db = await postgresAdapter({ url, schema }).init({ model: buildTableModel(sanitizeConfig({ db: testAdapter(), collections: [] }, { env: {} })), localeCodes: [] });
      await db.runStatements([`DROP SCHEMA IF EXISTS "${schema}" CASCADE`]);
      await db.close();
    });
    return (extra = {}) => postgresAdapter({ url, schema, max: 4, push: true, ...extra });
  }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-search-'));
  dirs.push(dir);
  if (kind === 'pglite') return (extra = {}) => postgresAdapter({ pglite: path.join(dir, 'pg'), push: true, ...extra });
  return (extra = {}) => sqliteAdapter({ url: `file:${path.join(dir, 'site.db')}`, push: true, ...extra });
}
let count = 0;

/** Collects what is logged. */
function logs() {
  const lines = { info: [], warn: [], error: [] };
  previousLog = setLogOutput({
    info: (...a) => lines.info.push(a.join(' ')),
    warn: (...a) => lines.warn.push(a.join(' ')),
    error: (...a) => lines.error.push(a.join(' '))
  });
  return lines;
}

describe('the schema', () => {
  test('has the index table only when a collection has search', () => {
    const tables = (collections) => [...buildTableModel(sanitizeConfig({ db: testAdapter(), collections }, { env: {} })).tables.keys()];
    const fields = [{ name: 'title', type: 'text' }];
    expect(tables([{ slug: 'a', fields }])).not.toContain('_gluon_search');
    expect(tables([{ slug: 'a', fields, search: true }])).toContain('_gluon_search');
  });

  test('without search there is no store, and `_search` is refused', async () => {
    cms = await createCMS({ db: testAdapter(), collections: [{ slug: 'a', access: open, fields: [{ name: 'title', type: 'text' }] }] }, { env: {} });
    expect(cms.adapter.search).toBeNull();
    await cms.create({ collection: 'a', data: { title: 'x' }, ...all });
    await expect(cms.find({ collection: 'a', where: { _search: { like: 'x' } } })).rejects.toThrow('cannot be searched');
    expect((await cms.search({ query: 'x' })).totalDocs).toBe(0);
  });
});

describe('matching and ranking', () => {
  test('every word, in title or body, from its beginning, without accents or capitals', async () => {
    await make();
    await page('Crème Brûlée', 'A dessert with minerals');
    await page('Water', 'Mineral water');
    expect(await titles('creme BRULEE')).toEqual(['Crème Brûlée']);
    expect(await titles('dess creme')).toEqual(['Crème Brûlée']);
    expect(await titles('essert')).toEqual([]);
    expect((await titles('minerals')).sort()).toEqual(['Crème Brûlée', 'Water']);
    expect(await titles('water dessert')).toEqual([]);
  });

  test('Arabic as people type it', async () => {
    await make();
    const a = await page('الإدارة العامة');
    await cms.update({ collection: 'pages', id: a.id, locale: 'ar', data: { title: 'مُنتَجـات المياه', body: para('والمدرسة في المدينة ١٢٣') }, ...all });
    const ar = { locale: 'ar' };
    for (const query of ['منتجات', 'المياه', 'مياه', 'مدرسه', 'المدرسة', 'درس', 'مدينه 123']) {
      expect(await titles(query, ar), query).toEqual(['مُنتَجـات المياه']);
    }
    expect(await titles('ادارة')).toEqual(['الإدارة العامة']);
    expect(await titles('منتجات', { locale: 'en' })).toEqual([]);
    const [found] = (await search('مياه', ar)).docs;
    expect(found.titleParts.filter((p) => p.hit).map((p) => p.text)).toEqual(['مياه']);
  });

  test('title before body, whole words before beginnings, then the newest', async () => {
    await make();
    await page('Other', 'spring');
    await page('Springs');
    await page('Spring');
    await page('Second', 'spring');
    await page('Spring water');
    await page('Water spring');
    expect(await titles('spring')).toEqual(['Water spring', 'Spring water', 'Spring', 'Springs', 'Second', 'Other']);
    // The words in the title as typed come first.
    expect((await titles('spring water')).slice(0, 2)).toEqual(['Spring water', 'Water spring']);
  });

  test('pages and totals over several collections', async () => {
    await make();
    for (let i = 0; i < 4; i++) {
      await page(`apple page ${i}`);
      await post(`apple post ${i}`);
    }
    await page('pear');
    const one = await search('apple', { limit: 3 });
    expect(one).toMatchObject({ totalDocs: 8, totalPages: 3, page: 1, hasNextPage: true, hasPrevPage: false, nextPage: 2, prevPage: null });
    const seen = [...one.docs];
    for (const n of [2, 3]) seen.push(...(await search('apple', { limit: 3, page: n })).docs);
    expect(new Set(seen.map((d) => d.id)).size).toBe(8);
    expect(seen.map((d) => d.id)).toEqual([...seen].sort((a, b) => b.score - a.score || (a.id < b.id ? 1 : -1)).map((d) => d.id));
    expect(await search('apple', { limit: 3, page: 9 })).toMatchObject({ docs: [], totalDocs: 8 });
    expect((await search('apple', { collections: ['posts'] })).totalDocs).toBe(4);
  });

  test('results carry the document, its title and marked excerpt; no words find nothing', async () => {
    await make();
    const a = await page('Hello', 'the quick fox');
    const b = await post('Linked', 'quick', { author: a.id });
    const result = await search('quick', { depth: 1 });
    expect(result.docs.map((d) => [d.collection, d.id])).toEqual([['posts', b.id], ['pages', a.id]]);
    expect(result.docs[1].doc).toMatchObject({ id: a.id, title: 'Hello', _status: 'published' });
    expect(result.docs[0].doc.author.title).toBe('Hello');
    expect(result.docs[1].excerpt).toEqual([{ text: 'the ', hit: false }, { text: 'quick', hit: true }, { text: ' fox', hit: false }]);
    expect(await search(' ,;% ')).toMatchObject({ docs: [], totalDocs: 0, totalPages: 1 });
    expect(await search("' or 1=1 --_%")).toMatchObject({ totalDocs: 0 });
  });

  test('a site without localization', async () => {
    await make({ localized: false });
    const a = await page('Plain', 'text here');
    expect(await rowsOf('pages', a.id)).toEqual(['main/*: plain | text here ', 'published/*: plain | text here ']);
    expect(await titles('here')).toEqual(['Plain']);
    expect((await cms.find({ collection: 'pages', where: { _search: { like: 'here' } } })).totalDocs).toBe(1);
  });
});

describe('what a user may find', () => {
  test('drafts are found by those who may read them, published text by everyone, per language', async () => {
    await make();
    const a = await page('Original');
    await cms.update({ collection: 'pages', id: a.id, data: { title: 'Rewritten' }, draft: true, ...all });
    expect(await titles('original')).toEqual(['Original']);
    expect(await titles('rewritten')).toEqual([]);
    expect(await titles('rewritten', { ...ed, draft: true })).toEqual(['Rewritten']);
    expect(await titles('original', { ...ed, draft: true })).toEqual([]);
    // Without readVersions, `draft: true` reads what is published.
    expect(await titles('rewritten', { draft: true })).toEqual([]);
    expect(await titles('original', { draft: true })).toEqual(['Original']);

    const b = await cms.create({ collection: 'pages', data: { title: 'Unpublished' }, draft: true, ...all });
    expect(await titles('unpublished')).toEqual([]);
    await cms.publish({ collection: 'pages', id: b.id, ...all });
    expect(await titles('unpublished')).toEqual(['Unpublished']);
    // Published in English only: not found in Arabic, although Arabic falls back to English.
    expect(await titles('unpublished', { locale: 'ar' })).toEqual([]);
    expect(await titles('unpublished', { locale: 'ar', ...ed, draft: true })).toEqual(['Unpublished']);
    await cms.update({ collection: 'pages', id: b.id, locale: 'ar', data: { title: 'Unpublished ar' }, draft: true, ...all });
    await cms.publish({ collection: 'pages', id: b.id, locale: 'ar', ...all });
    expect(await titles('unpublished', { locale: 'ar' })).toEqual(['Unpublished ar']);
    await cms.unpublish({ collection: 'pages', id: b.id, locale: 'en', ...all });
    expect(await titles('unpublished')).toEqual([]);
    expect(await titles('unpublished', { locale: 'ar' })).toEqual(['Unpublished ar']);
    await cms.unpublish({ collection: 'pages', id: b.id, locale: 'all', ...all });
    expect(await titles('unpublished', { locale: 'ar' })).toEqual([]);
  });

  test('a language falls back to the default one as the site does', async () => {
    await make();
    await page('Fallen');
    expect(await titles('fallen', { locale: 'ar' })).toEqual([]);
    expect(await titles('fallen', { locale: 'ar', ...ed, draft: true })).toEqual(['Fallen']);
    await cms.close();
    await make({ fallback: false });
    await page('Fallen');
    expect(await titles('fallen', { locale: 'ar', ...ed, draft: true })).toEqual([]);
  });

  test('hidden and read-restricted fields are never indexed', async () => {
    await make();
    const a = await page('Open', 'visible', { internal: 'payroll', secretly: 'sesame', meta: { note: 'classified' } });
    for (const query of ['payroll', 'sesame', 'classified']) {
      for (const user of [null, admin]) expect((await search(query, { user })).totalDocs).toBe(0);
      expect((await cms.count({ collection: 'pages', where: { _search: { like: query } }, ...all })).totalDocs).toBe(0);
    }
    expect((await rowsOf('pages', a.id)).join()).not.toMatch(/payroll|sesame|classified/);
    const [found] = (await search('visible', { user: admin })).docs;
    expect(JSON.stringify([found.title, found.excerpt])).not.toMatch(/payroll|sesame|classified/);
  });

  test('read constraints narrow the results and the totals; unreadable collections are left out or refused', async () => {
    await make();
    await post('secret plan', 'x', { status: 'draft' });
    await post('public plan', 'x');
    await cms.create({ collection: 'vault', data: { title: 'vault plan' }, ...all });
    await cms.create({ collection: 'drawer', data: { title: 'drawer plan' }, ...all });
    const visitor = await search('plan');
    expect(visitor.totalDocs).toBe(1);
    expect(visitor.docs.map((d) => d.title)).toEqual(['public plan']);
    expect((await titles('plan', ed)).sort()).toEqual(['public plan', 'secret plan']);
    expect((await titles('plan', { user: admin })).sort()).toEqual(['public plan', 'secret plan', 'vault plan']);
    expect((await search('plan', all)).totalDocs).toBe(3);
    expect(await titles('plan', { collections: ['drawer'] })).toEqual(['drawer plan']);
    await expect(search('plan', { collections: ['vault'] })).rejects.toThrow(Forbidden);
  });

  test('wrong arguments are refused', async () => {
    await make();
    for (const args of [
      { query: 1 },
      {},
      { query: 'a', limit: 0 },
      { query: 'a', limit: 101 },
      { query: 'a', page: 0 },
      { query: 'a', collections: ['nope'] },
      { query: 'a', collections: ['notes'] },
      { query: 'a', collections: 'pages' },
      { query: 'a', locale: 'all' },
      { query: 'a', locale: 'fr' }
    ]) {
      await expect(cms.search(args), JSON.stringify(args)).rejects.toMatchObject({ status: 400 });
    }
  });

  test('locals.cms.search is the visitor, in the page language and in preview', async () => {
    await make();
    await cms.create({ collection: 'pages', data: { title: 'Sketch' }, draft: true, ...all });
    const bound = (user, options) => bindToRequest(cms, /** @type {any} */ ({ user, session: null }), options);
    expect((await bound(null, {}).search({ query: 'sketch' })).totalDocs).toBe(0);
    expect((await bound(editor, { preview: true }).search({ query: 'sketch' })).totalDocs).toBe(1);
    expect((await bound(editor, { preview: true, locale: 'ar' }).search({ query: 'sketch' })).totalDocs).toBe(1);
    expect((await bound(null, { preview: true }).search({ query: 'sketch' })).totalDocs).toBe(0);
  });
});

describe('_search in where', () => {
  test('works in find and count, combines with other conditions and follows the read', async () => {
    await make();
    const a = await page('Green tea');
    await page('Black tea');
    await cms.update({ collection: 'pages', id: a.id, data: { title: 'Green coffee' }, draft: true, ...all });
    const where = (q, more = {}) => ({ _search: { like: q }, ...more });
    const found = async (w, args = {}) => (await cms.find({ collection: 'pages', where: w, sort: 'createdAt', ...args })).docs.map((d) => d.title);
    expect(await found(where('tea'))).toEqual(['Green tea', 'Black tea']);
    expect(await found(where('tea'), { ...ed, draft: true })).toEqual(['Black tea']);
    expect(await found(where('coffee'), { ...ed, draft: true })).toEqual(['Green coffee']);
    expect(await found(where('tea', { title: { like: 'black' } }))).toEqual(['Black tea']);
    expect(await found({ or: [where('black'), { title: { equals: 'Green tea' } }] })).toEqual(['Green tea', 'Black tea']);
    expect(await found(where('!!'))).toEqual([]);
    expect(await cms.count({ collection: 'pages', where: where('tea'), locale: 'ar' })).toEqual({ totalDocs: 0 });
  });

  test('is refused where it cannot work', async () => {
    await make();
    const find = (collection, where) => cms.find({ collection, where, ...all });
    await expect(find('notes', { _search: { like: 'a' } })).rejects.toMatchObject({ status: 400 });
    await expect(find('notes', { 'post._search': { like: 'a' } })).rejects.toMatchObject({ status: 400 });
    await expect(find('posts', { 'author._search': { like: 'a' } })).rejects.toMatchObject({ status: 400 });
    await expect(find('posts', { _search: { equals: 'a' } })).rejects.toThrow('takes "like"');
    await expect(find('posts', { _search: { like: ['a'] } })).rejects.toThrow('needs text');
  });

  test('works in access constraints, but not in those followed by a relationship', async () => {
    const base = config();
    base.collections[1].access.read = ({ user }) => (isEditor({ user }) ? true : { _search: { like: 'public' } });
    cms = await createCMS({ db: testAdapter(), ...base }, { env: {} });
    await post('public apple');
    await post('private apple');
    expect((await cms.find({ collection: 'posts' })).docs.map((d) => d.title)).toEqual(['public apple']);
    expect(await titles('apple')).toEqual(['public apple']);
    expect((await search('apple', ed)).totalDocs).toBe(2);
    await expect(cms.find({ collection: 'notes', where: { 'post.title': { like: 'apple' } } })).rejects.toThrow('across a relationship');
  });
});

describe('keeping the index up to date', () => {
  test('trash, restore and permanent delete', async () => {
    await make();
    const a = await page('Disposable');
    await cms.delete({ collection: 'pages', id: a.id, ...all });
    expect(await titles('disposable')).toEqual([]);
    expect(await titles('disposable', { ...ed, draft: true })).toEqual([]);
    expect((await cms.find({ collection: 'pages', trash: true, where: { _search: { like: 'disposable' } }, ...all })).totalDocs).toBe(1);
    await cms.restore({ collection: 'pages', id: a.id, ...all });
    expect(await titles('disposable')).toEqual(['Disposable']);
    await cms.delete({ collection: 'pages', id: a.id, ...all });
    await cms.delete({ collection: 'pages', id: a.id, trash: true, ...all });
    expect(await rowsOf('pages', a.id)).toEqual([]);
    const b = await post('Gone');
    await cms.delete({ collection: 'posts', id: b.id, ...all });
    expect(await rowsOf('posts', b.id)).toEqual([]);
  });

  test('restoring a version, and autosaves', async () => {
    await make();
    const a = await page('First');
    await cms.update({ collection: 'pages', id: a.id, data: { title: 'Second' }, ...all });
    const { docs } = await cms.findVersions({ collection: 'pages', id: a.id, ...all });
    await cms.restoreVersion({ collection: 'pages', id: docs.at(-1).id, ...all });
    expect(await titles('first', { ...ed, draft: true })).toEqual(['First']);
    expect(await titles('second')).toEqual(['Second']);
    await cms.update({ collection: 'pages', id: a.id, data: { title: 'Typing' }, draft: true, autosave: true, ...all });
    expect(await titles('typing', { ...ed, draft: true })).toEqual(['Typing']);
    expect(await titles('second')).toEqual(['Second']);
  });

  test('a write that rolls back leaves the index as it was', async () => {
    await make();
    const a = await page('Steady');
    const before = await rowsOf('pages', a.id);
    await expect(
      cms.transaction(async ({ req }) => {
        await cms.update({ collection: 'pages', id: a.id, data: { title: 'Changed' }, req, ...all });
        await cms.create({ collection: 'posts', data: { title: 'Never' }, req, ...all });
        // A search inside the transaction sees what it wrote.
        expect((await cms.search({ query: 'changed', req, ...all })).totalDocs).toBe(1);
        throw new Error('no');
      })
    ).rejects.toThrow('no');
    expect(await rowsOf('pages', a.id)).toEqual(before);
    expect(await titles('never')).toEqual([]);
  });

  test('a planned publish', async () => {
    await make();
    const a = await cms.create({ collection: 'pages', data: { title: 'Planned' }, draft: true, ...all });
    await cms.schedule({ collection: 'pages', id: a.id, publishAt: new Date(Date.now() + 3_600_000).toISOString(), ...all });
    const [row] = await cms.adapter.schedules.find({ kind: 'collection', slug: 'pages', documentId: a.id });
    await cms.adapter.schedules.set({ entry: { ...row, runAt: new Date(Date.now() - 1000).toISOString() } });
    expect(await titles('planned')).toEqual([]);
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await titles('planned')).toEqual(['Planned']);
  });

  test('an upload is found by its file name', async () => {
    await make();
    await cms.create({ collection: 'media', data: { alt: 'A dot' }, file: tinyFile('holiday-beach.png'), ...all });
    const [found] = (await search('beach', { collections: ['media'] })).docs;
    expect(found.doc.filename).toContain('holiday-beach');
    expect(await titles('dot', { collections: ['media'] })).toEqual([found.title]);
  });

  test('saving, publishing and reindexing one document at once leave it right', async () => {
    const db = persistent();
    cms = await createCMS({ db: db(), ...config() }, { env: {} });
    const a = await page('v0');
    for (let i = 1; i <= 6; i++) {
      await Promise.all([
        cms.update({ collection: 'pages', id: a.id, data: { title: `v${i}` }, draft: i % 2 === 0, ...all }),
        cms.publish({ collection: 'pages', id: a.id, ...all }),
        cms.reindexSearch({ collections: ['pages'] }),
        ...(i === 3 ? [cms.schedule({ collection: 'pages', id: a.id, publishAt: new Date(Date.now() + 1e7).toISOString(), ...all })] : [])
      ]);
      const after = await rowsOf('pages', a.id);
      await cms.reindexSearch();
      expect(await rowsOf('pages', a.id)).toEqual(after);
    }
  });

  test('deleting beside a publish, a save, a planned publish and a reindex leaves no rows', async () => {
    const db = persistent();
    logs();
    cms = await createCMS({ db: db(), ...config() }, { env: {} });
    for (let i = 0; i < 6; i++) {
      const a = await page(`doomed ${i}`);
      await cms.schedule({ collection: 'pages', id: a.id, publishAt: new Date(Date.now() + 3_600_000).toISOString(), ...all });
      const [row] = await cms.adapter.schedules.find({ kind: 'collection', slug: 'pages', documentId: a.id });
      await cms.adapter.schedules.set({ entry: { ...row, runAt: new Date(Date.now() - 1000).toISOString() } });
      await cms.delete({ collection: 'pages', id: a.id, ...all });
      const results = await Promise.allSettled([
        cms.runSchedules(),
        cms.publish({ collection: 'pages', id: a.id, ...all }),
        cms.restore({ collection: 'pages', id: a.id, ...all }),
        cms.update({ collection: 'pages', id: a.id, data: { title: `saved ${i}` }, ...all }),
        cms.reindexSearch({ collections: ['pages'] }),
        cms.delete({ collection: 'pages', id: a.id, ...all }).then(() => cms.delete({ collection: 'pages', id: a.id, trash: true, ...all }))
      ]);
      // Losing the race is "not found"; anything else, a deadlock included, is a bug.
      for (const r of results) if (r.status === 'rejected') expect(r.reason.status, r.reason.stack).toBe(404);
      await cms.reindexSearch({ collections: ['pages'] });
      const left = await cms.adapter.query(`select distinct document_id from _gluon_search where collection = 'pages' and document_id <> ''`);
      const kept = await cms.adapter.query('select id from pages');
      expect(left.map((r) => r.document_id).sort()).toEqual(kept.map((r) => r.id).sort());
    }
  });
});

describe('migrations and backups', () => {
  test('the table comes with a migration, and dropAll takes it', async () => {
    const db = persistent();
    const migrationDir = mkdtempSync(path.join(os.tmpdir(), 'gluon-search-'));
    dirs.push(migrationDir);
    cms = await createCMS({ db: db({ push: false, migrationDir }), ...config() }, { env: {}, cli: true });
    const created = await cms.adapter.migrator.create('init');
    expect(created.up.join()).toContain('_gluon_search');
    await cms.adapter.migrator.migrate({ cms });
    await post('Migrated');
    expect(await titles('migrated')).toEqual(['Migrated']);
    expect(await cms.adapter.migrator.create('again')).toBeNull();
    expect(await cms.adapter.dropAll()).toContain('_gluon_search');
  });

  test('a backup carries the index', async () => {
    const site = () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-search-'));
      dirs.push(dir);
      const userConfig = { db: sqliteAdapter({ url: `file:${path.join(dir, 'site.db')}`, push: true }), ...config() };
      return { dir, open: () => createCMS(userConfig, { env: {}, cli: true }) };
    };
    const from = site();
    const to = site();
    cms = await from.open();
    await post('Kept safe');
    logs();
    const { file } = await createBackup(cms, { key: null, cwd: from.dir, env: {} });
    await restoreBackup(await to.open(), { file, key: null, env: {}, force: true });
    const restored = await to.open();
    extra.push(restored);
    expect((await restored.search({ query: 'safe' })).totalDocs).toBe(1);
  });
});

describe('reindexing', () => {
  test('after the database was changed directly', async () => {
    await make();
    const a = await post('Before');
    const b = await post('Doomed');
    await cms.adapter.query(`update posts set title = 'Afterwards' where id = '${a.id}'`);
    await cms.adapter.query(`delete from posts where id = '${b.id}'`);
    expect(await titles('afterwards')).toEqual([]);
    expect(await titles('doomed')).toEqual([]);
    expect(await cms.reindexSearch({ collections: ['posts'] })).toEqual({ collections: { posts: 1 } });
    expect(await titles('afterwards')).toEqual(['Afterwards']);
    expect(await rowsOf('posts', b.id)).toEqual([]);
    await expect(cms.reindexSearch({ collections: ['notes'] })).rejects.toMatchObject({ status: 400 });
  });

  test('at start, when the settings, the languages or drafts changed, or search is new', async () => {
    const db = persistent();
    const lines = logs();
    const start = async (options, over = (c) => c) => {
      await cms?.close();
      cms = await createCMS({ db: db(), ...over(config(options)) }, { env: {} });
      await cms.settle();
    };
    await start({}, (c) => {
      delete c.collections[1].search;
      return c;
    });
    const a = await post('Alpha', 'beta', { extra: 'gamma' });
    await cms.delete({ collection: 'posts', id: (await post('Spare')).id, ...all });
    lines.info.length = 0;

    await start({ postFields: ['summary'] });
    expect(lines.info).toEqual(['Gluon: indexed 1 document(s) of "posts" for search.']);
    expect(await titles('beta')).toEqual(['Alpha']);
    expect(await titles('gamma')).toEqual([]);

    lines.info.length = 0;
    await start({ postFields: ['summary'] });
    expect(lines.info).toEqual([]);

    await start({ postFields: ['summary', 'extra'] });
    expect(await titles('gamma')).toEqual(['Alpha']);

    // A new language.
    await start({ postFields: ['summary', 'extra'] }, (c) => {
      c.localization.locales.push({ code: 'fr' });
      return c;
    });
    expect(await rowsOf('posts', a.id)).toHaveLength(3);
    expect(await titles('gamma', { locale: 'fr' })).toEqual(['Alpha']);

    // Turned off while another collection keeps it, then on again: indexed afresh.
    await start({}, (c) => {
      delete c.collections[1].search;
      return c;
    });
    await cms.update({ collection: 'posts', id: a.id, data: { title: 'Omega' }, ...all });
    await start({ postFields: ['summary', 'extra'] });
    expect(await titles('omega')).toEqual(['Omega']);
    expect(lines.error).toEqual([]);
  });

  test('close stops it, and the next start finishes it', async () => {
    const db = persistent();
    logs();
    const without = config();
    delete without.collections[1].search;
    cms = await createCMS({ db: db(), ...without }, { env: {} });
    for (let i = 0; i < 60; i++) await post(`item ${i}`);
    await cms.close();
    cms = await createCMS({ db: db(), ...config() }, { env: {} });
    await cms.close();
    cms = await createCMS({ db: db(), ...config() }, { env: {}, cli: true });
    const indexed = async () => (await cms.adapter.query(`select distinct document_id from _gluon_search where collection = 'posts' and document_id <> ''`)).length;
    expect(await indexed()).toBeLessThan(60);
    await cms.close();
    cms = await createCMS({ db: db(), ...config() }, { env: {} });
    await cms.settle();
    expect(await indexed()).toBe(60);
  });

  test('a document that cannot be indexed is logged and does not stop the others or the start', async () => {
    const db = persistent();
    const lines = logs();
    const without = config();
    delete without.collections[1].search;
    cms = await createCMS({ db: db(), ...without }, { env: {} });
    await post('one');
    const bad = await post('two');
    await cms.close();
    const adapter = db();
    const init = adapter.init;
    adapter.init = async (args) => {
      const real = await init(args);
      const find = real.findByIDs;
      real.findByIDs = (a) => (a.ids[0] === bad.id ? Promise.reject(new Error('broken row')) : find(a));
      return real;
    };
    cms = await createCMS({ db: adapter, ...config() }, { env: {} });
    await cms.settle();
    expect(lines.error.join()).toContain('broken row');
    expect(await titles('one')).toEqual(['one']);
    await expect(cms.reindexSearch({ collections: ['posts'] })).rejects.toThrow('could not be indexed');
  });
});

describe('REST', () => {
  const rest = async (url, { method = 'GET', headers = {} } = {}) => {
    const response = await cms.rest(new Request(`http://localhost/api${url}`, { method, headers }), { clientAddress: '10.0.0.1' });
    return { status: response.status, body: await response.json() };
  };

  test('GET /search', async () => {
    await make();
    await page('apple page');
    await post('apple post');
    await cms.create({ collection: 'vault', data: { title: 'apple vault' }, ...all });
    let res = await rest('/search?q=apple&limit=1&page=2');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ totalDocs: 2, limit: 1, page: 2, totalPages: 2 });
    res = await rest('/search?q=apple&collections=pages,posts&depth=0&locale=en&draft=true');
    expect(res.body.totalDocs).toBe(2);
    expect(res.body.docs[0].doc.id).toBeTruthy();
    expect((await rest('/search?q=apple&collections=posts')).body.totalDocs).toBe(1);
    expect((await rest('/search')).body).toMatchObject({ docs: [], totalDocs: 0 });
    expect((await rest('/search?q=apple&collections=vault')).status).toBe(403);
    for (const bad of ['limit=101', 'limit=0', 'page=x', 'collections=notes', 'collections=nope', 'draft=maybe', 'q=b']) {
      expect((await rest(`/search?q=apple&${bad}`)).status, bad).toBe(400);
    }
    expect((await rest('/search/abc')).status).toBe(404);
    expect((await rest('/search?q=apple', { method: 'POST', headers: { origin: 'http://localhost' } })).status).toBe(405);
    res = await rest('/posts?where[_search][like]=apple');
    expect(res.body.totalDocs).toBe(1);
    expect((await rest('/posts/count?where[_search][like]=pear')).body).toEqual({ totalDocs: 0 });
    expect((await rest('/notes?where[_search][like]=pear')).status).toBe(400);
  });

  test('is not there without a searchable collection, and the slug is free', async () => {
    cms = await createCMS({ db: testAdapter(), collections: [{ slug: 'a', access: open, fields: [{ name: 'title', type: 'text' }] }] }, { env: {} });
    expect((await rest('/search?q=a')).status).toBe(404);
    await cms.close();
    cms = await createCMS({ db: testAdapter(), collections: [{ slug: 'search', access: open, fields: [{ name: 'title', type: 'text' }] }] }, { env: {} });
    expect((await rest('/search')).body.docs).toEqual([]);
  });
});

describe('command line', () => {
  test('gluon search:reindex indexes what a CLI start leaves alone', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-search-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }');
    const load = (specifier) => JSON.stringify(new URL(specifier, import.meta.url).href);
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `import { sqliteAdapter } from ${load('../../db-sqlite/src/index.js')};
const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
const fields = [{ name: 'title', type: 'text' }];
export default ({ env }) => ({
  db: sqliteAdapter({ url: env.DATABASE_URL, push: true }),
  collections: ['posts', 'pages'].map((slug) => ({ slug, search: true, access: open, fields }))
});
`
    );
    const env = { DATABASE_URL: `file:${path.join(dir, 'site.db')}` };
    const out = [];
    const cli = (...argv) => run(argv, { cwd: dir, env, log: (m) => out.push(m) });
    const { default: userConfig } = await import(/* @vite-ignore */ path.join(dir, 'cms.config.js'));
    cms = await createCMS(userConfig, { env, cli: true });
    await cms.create({ collection: 'posts', data: { title: 'Hello' }, overrideAccess: true });
    await cms.adapter.query('delete from _gluon_search');
    await cms.close();
    expect(await cli('search:reindex')).toBe(0);
    expect(out.at(-1)).toBe('Search index rebuilt:\n  posts: 1 document(s)\n  pages: 0 document(s)');
    expect(await cli('search:reindex', 'pages')).toBe(0);
    expect(await cli('search:reindex', 'nope')).toBe(1);
    expect(out.at(-1)).toContain('Unknown collection "nope"');
    cms = await createCMS(userConfig, { env, cli: true });
    expect((await cms.search({ query: 'hello' })).totalDocs).toBe(1);
  });
});
