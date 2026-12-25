import { describe, test, expect, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { Conflict, Forbidden, NotFound, ValidationError } from '../src/index.js';
import { admin, anyone, editor, isEditor, makeCMS, memoryStorage, tinyFile } from './fixtures.js';

/** @type {any} */
let cms;
/** @type {string[]} */
let hookCalls = [];
let storage = memoryStorage();
/** @type {string | null} */
let dir = null;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await cms?.close();
  cms = null;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

/**
 * In-memory SQLite has one connection, so nothing can run beside an open transaction:
 * simultaneous writers need a database file there.
 */
async function concurrentDb() {
  if ((process.env.GLUON_TEST_DB ?? 'sqlite') !== 'sqlite') return {};
  dir = await mkdtemp(join(tmpdir(), 'gluon-conflicts-'));
  return { db: sqliteAdapter({ url: `file:${join(dir, 'cms.db')}`, push: true }) };
}

const access = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
const record = (name) => ({ data }) => {
  hookCalls.push(name);
  return data;
};
const hooks = {
  beforeValidate: [record('beforeValidate')],
  beforeChange: [record('beforeChange')],
  afterChange: [({ doc }) => void hookCalls.push('afterChange') ?? doc]
};

async function setup(overrides = {}) {
  hookCalls = [];
  storage = memoryStorage();
  cms = await makeCMS({
    upload: { storage },
    collections: [
      { slug: 'posts', versions: true, access, hooks, fields: [{ name: 'title', type: 'text', required: true }] },
      { slug: 'articles', versions: { drafts: true }, access, fields: [{ name: 'title', type: 'text', required: true }] },
      { slug: 'media', upload: true, access, fields: [{ name: 'alt', type: 'text' }] }
    ],
    globals: [
      { slug: 'settings', versions: true, access: { read: anyone, update: isEditor }, hooks, fields: [{ name: 'name', type: 'text' }] },
      { slug: 'banner', versions: { drafts: true }, access: { read: anyone, update: isEditor }, fields: [{ name: 'message', type: 'text' }] }
    ],
    ...overrides
  });
}

const OLD = '2001-01-01T00:00:00.000Z';
const post = () => cms.create({ collection: 'posts', data: { title: 'one' }, user: editor });
const save = (id, title, extra = {}) => cms.update({ collection: 'posts', id, data: { title }, user: editor, ...extra });
const read = (id) => cms.findByID({ collection: 'posts', id });
const versions = async (args) => (await cms.findVersions({ ...args, overrideAccess: true })).totalDocs;
const settings = (name, extra = {}) => cms.updateGlobal({ slug: 'settings', data: { name }, user: editor, ...extra });
const readSettings = () => cms.findGlobal({ slug: 'settings' });
/** The error a promise rejects with. */
const failure = (promise) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (err) => err
  );
/** The same moment, written with a +02:00 offset. */
const offset = (iso) => new Date(Date.parse(iso) + 2 * 3600_000).toISOString().replace('Z', '+02:00');

describe('update with expectedUpdatedAt', () => {
  test('without it the last write wins', async () => {
    await setup();
    const doc = await post();
    await save(doc.id, 'two');
    await save(doc.id, 'three');
    expect((await read(doc.id)).title).toBe('three');
  });

  test('a matching value saves', async () => {
    await setup();
    const doc = await post();
    const saved = await save(doc.id, 'two', { expectedUpdatedAt: doc.updatedAt });
    expect(saved.title).toBe('two');
    expect(saved.updatedAt > doc.updatedAt).toBe(true);
    expect((await save(doc.id, 'three', { expectedUpdatedAt: saved.updatedAt })).title).toBe('three');
  });

  test('a stale value is a Conflict and nothing is written or run', async () => {
    await setup();
    const doc = await post();
    const current = await save(doc.id, 'two');
    const before = await versions({ collection: 'posts', id: doc.id });
    hookCalls = [];

    const err = await failure(save(doc.id, 'mine', { expectedUpdatedAt: doc.updatedAt }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err).toMatchObject({ status: 409, code: 'conflict', updatedAt: current.updatedAt });
    expect(await read(doc.id)).toMatchObject({ title: 'two', updatedAt: current.updatedAt });
    expect(await versions({ collection: 'posts', id: doc.id })).toBe(before);
    expect(hookCalls).toEqual([]);
  });

  test('comes before validation', async () => {
    await setup();
    const doc = await post();
    await expect(save(doc.id, '', { expectedUpdatedAt: OLD })).rejects.toThrow(Conflict);
    await expect(save(doc.id, '', { expectedUpdatedAt: doc.updatedAt })).rejects.toThrow(ValidationError);
    expect((await read(doc.id)).updatedAt).toBe(doc.updatedAt);
  });

  test('the same moment in another ISO form is accepted', async () => {
    await setup();
    const doc = await post();
    expect((await save(doc.id, 'two', { expectedUpdatedAt: offset(doc.updatedAt) })).title).toBe('two');
  });

  test.each([['yesterday'], [''], ['1'], ['2026-01-01'], ['2026-13-01T00:00:00Z'], [null], [5], [['2026-01-01T00:00:00Z']]])(
    '%j is refused with 400',
    async (value) => {
      await setup();
      const doc = await post();
      const err = await failure(save(doc.id, 'two', { expectedUpdatedAt: value }));
      expect(err.status).toBe(400);
      expect(err).not.toBeInstanceOf(Conflict);
      expect((await read(doc.id)).title).toBe('one');
    }
  );

  test('no access and unknown id are not reported as Conflict', async () => {
    await setup();
    const doc = await post();
    await expect(save(doc.id, 'two', { user: null, expectedUpdatedAt: OLD })).rejects.toThrow(Forbidden);
    await expect(save('nope', 'two', { expectedUpdatedAt: OLD })).rejects.toThrow(NotFound);
  });

  test('draft and publish saves are both checked', async () => {
    await setup();
    const args = { collection: 'articles', user: editor };
    const doc = await cms.create({ ...args, data: { title: 'one' } });
    const drafted = await cms.update({ ...args, id: doc.id, data: { title: 'draft' }, draft: true, expectedUpdatedAt: doc.updatedAt });
    await expect(
      cms.update({ ...args, id: doc.id, data: { title: 'late' }, draft: true, expectedUpdatedAt: doc.updatedAt })
    ).rejects.toThrow(Conflict);
    await expect(cms.update({ ...args, id: doc.id, data: { title: 'late' }, expectedUpdatedAt: doc.updatedAt })).rejects.toThrow(
      Conflict
    );
    // The published copy still has the old title and date: the draft's date is the one to send.
    expect((await cms.findByID({ collection: 'articles', id: doc.id })).title).toBe('one');
    const published = await cms.update({ ...args, id: doc.id, data: { title: 'live' }, expectedUpdatedAt: drafted.updatedAt });
    expect(published.updatedAt > drafted.updatedAt).toBe(true);
    expect((await cms.findByID({ collection: 'articles', id: doc.id })).title).toBe('live');
  });

  test('several simultaneous updates let exactly one through', async () => {
    await setup(await concurrentDb());
    const doc = await post();
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) => save(doc.id, `writer ${i}`, { expectedUpdatedAt: doc.updatedAt }))
    );
    const won = results.filter((r) => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(Conflict);
    expect((await read(doc.id)).title).toBe(/** @type {any} */ (won[0]).value.title);
    expect(await versions({ collection: 'posts', id: doc.id })).toBe(2);
  });

  test('every update stores a strictly later updatedAt, also restoring a version', async () => {
    await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    const doc = await post();
    const seen = [doc.updatedAt];
    for (const title of ['two', 'three']) seen.push((await save(doc.id, title)).updatedAt);
    const { docs } = await cms.findVersions({ collection: 'posts', id: doc.id, overrideAccess: true });
    seen.push((await cms.restoreVersion({ collection: 'posts', id: docs.at(-1).id, user: editor })).updatedAt);
    seen.push((await settings('a')).updatedAt);
    expect(seen.slice(0, 4)).toEqual([0, 1, 2, 3].map((ms) => new Date(Date.parse(doc.updatedAt) + ms).toISOString()));
    const first = seen[4];
    expect((await settings('b')).updatedAt > first).toBe(true);
  });

  test('a file uploaded with a refused save is removed', async () => {
    await setup();
    const doc = await cms.create({ collection: 'media', data: {}, file: tinyFile(), user: editor });
    const keys = [...storage.files.keys()];
    await expect(
      cms.update({ collection: 'media', id: doc.id, data: {}, file: tinyFile('other.png'), user: editor, expectedUpdatedAt: OLD })
    ).rejects.toThrow(Conflict);
    expect([...storage.files.keys()]).toEqual(keys);
  });
});

describe('updateGlobal with expectedUpdatedAt', () => {
  test('null saves a global that was never saved', async () => {
    await setup();
    expect((await settings('a', { expectedUpdatedAt: null })).name).toBe('a');
  });

  test('null is a Conflict once the global exists', async () => {
    await setup();
    const saved = await settings('a');
    hookCalls = [];
    const err = await failure(settings('mine', { expectedUpdatedAt: null }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err.updatedAt).toBe(saved.updatedAt);
    expect((await readSettings()).name).toBe('a');
    expect(await versions({ global: 'settings' })).toBe(1);
    expect(hookCalls).toEqual([]);
  });

  test('a date for a global that was never saved is a Conflict with updatedAt null', async () => {
    await setup();
    const err = await failure(settings('a', { expectedUpdatedAt: OLD }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err.updatedAt).toBeNull();
    expect((await readSettings()).updatedAt).toBeNull();
  });

  test('matching, stale, invalid and forbidden', async () => {
    await setup();
    const first = await settings('a');
    const second = await settings('b', { expectedUpdatedAt: offset(first.updatedAt) });
    const err = await failure(settings('mine', { expectedUpdatedAt: first.updatedAt }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err.updatedAt).toBe(second.updatedAt);
    expect((await failure(settings('mine', { expectedUpdatedAt: 'soon' }))).status).toBe(400);
    await expect(settings('mine', { user: null, expectedUpdatedAt: OLD })).rejects.toThrow(Forbidden);
    expect((await readSettings()).name).toBe('b');
  });

  test('a draft save is checked against the draft', async () => {
    await setup();
    const args = { slug: 'banner', user: editor };
    const published = await cms.updateGlobal({ ...args, data: { message: 'a' } });
    const drafted = await cms.updateGlobal({ ...args, data: { message: 'b' }, draft: true, expectedUpdatedAt: published.updatedAt });
    await expect(cms.updateGlobal({ ...args, data: { message: 'c' }, expectedUpdatedAt: published.updatedAt })).rejects.toThrow(Conflict);
    expect((await cms.updateGlobal({ ...args, data: { message: 'c' }, expectedUpdatedAt: drafted.updatedAt })).message).toBe('c');
  });

  test.each([['never saved'], ['saved']])('several simultaneous updates of a global (%s) let exactly one through', async (state) => {
    await setup(await concurrentDb());
    const expectedUpdatedAt = state === 'saved' ? (await settings('start')).updatedAt : null;
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => settings(`writer ${i}`, { expectedUpdatedAt })));
    const won = results.filter((r) => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(Conflict);
    const current = await readSettings();
    expect(current.name).toBe(/** @type {any} */ (won[0]).value.name);
    for (const r of results) if (r.status === 'rejected') expect(r.reason.updatedAt).toBe(current.updatedAt);
    expect(await versions({ global: 'settings' })).toBe(state === 'saved' ? 2 : 1);
  });
});

/**
 * Two transactions that both read the row before either writes it: what Postgres allows, and
 * what the simultaneous tests above only hit by luck.
 */
describe('a write that lands between the read and the save', () => {
  test('on a document: refused, with the value stored now', async () => {
    await setup();
    const doc = await post();
    const current = await save(doc.id, 'theirs');
    const find = cms.adapter.find;
    vi.spyOn(cms.adapter, 'find').mockImplementationOnce(async (args) => {
      const found = await find(args);
      found.docs[0].updatedAt = doc.updatedAt;
      return found;
    });
    const err = await failure(save(doc.id, 'mine', { expectedUpdatedAt: doc.updatedAt }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err.updatedAt).toBe(current.updatedAt);
    expect((await read(doc.id)).title).toBe('theirs');
  });

  test('on a global being saved for the first time: refused, and no second row', async () => {
    await setup();
    const current = await settings('theirs', { expectedUpdatedAt: null });
    vi.spyOn(cms.adapter, 'findGlobal').mockResolvedValueOnce(null);
    const err = await failure(settings('mine', { expectedUpdatedAt: null }));
    expect(err).toBeInstanceOf(Conflict);
    expect(err.updatedAt).toBe(current.updatedAt);
    expect((await readSettings()).name).toBe('theirs');
    expect(await versions({ global: 'settings' })).toBe(1);
  });

  // Only a real server runs two transactions at once: hold both until each has read.
  test.runIf(process.env.GLUON_TEST_DB === 'postgres').each([
    ['a document', 'find'],
    ['a saved global', 'findGlobal'],
    ['a global never saved', 'findGlobal']
  ])('two real transactions on %s', async (subject, method) => {
    await setup();
    let write;
    if (subject === 'a document') {
      const doc = await post();
      write = (title) => save(doc.id, title, { expectedUpdatedAt: doc.updatedAt });
    } else {
      const expectedUpdatedAt = subject === 'a saved global' ? (await settings('start')).updatedAt : null;
      write = (name) => settings(name, { expectedUpdatedAt });
    }
    const original = cms.adapter[method];
    let waiting = 2;
    let release;
    const bothRead = new Promise((resolve) => (release = resolve));
    vi.spyOn(cms.adapter, method).mockImplementation(async (args) => {
      const result = await original(args);
      if (args.tx && waiting > 0) {
        if (--waiting === 0) release();
        await bothRead;
      }
      return result;
    });
    const results = await Promise.allSettled([write('first'), write('second')]);
    expect(waiting).toBe(0);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: expect.any(Conflict) });
  });
});

describe('REST', () => {
  async function api(method, path, body) {
    const request = new Request(`http://localhost/api${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const res = await cms.rest(request, { auth: { user: admin, session: null, via: 'apiKey' } });
    return { status: res.status, body: await res.json() };
  }
  const conflict = (updatedAt) => ({ errors: [{ message: expect.any(String), code: 'conflict', updatedAt }] });
  const q = (value) => `?expectedUpdatedAt=${encodeURIComponent(value)}`;

  test('collection update', async () => {
    await setup();
    const doc = await post();
    const ok = await api('PATCH', `/posts/${doc.id}${q(doc.updatedAt)}`, { title: 'two' });
    expect(ok.status).toBe(200);
    const stale = await api('PATCH', `/posts/${doc.id}${q(doc.updatedAt)}`, { title: 'late' });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual(conflict(ok.body.doc.updatedAt));
    expect((await api('PATCH', `/posts/${doc.id}?expectedUpdatedAt=null`, { title: 'late' })).status).toBe(400);
    expect((await api('PATCH', `/posts/${doc.id}?expectedUpdatedAt=soon`, { title: 'late' })).status).toBe(400);
    expect((await api('PATCH', `/posts/${doc.id}`, { title: 'last wins' })).status).toBe(200);
    expect((await read(doc.id)).title).toBe('last wins');
  });

  test('global update', async () => {
    await setup();
    const ok = await api('POST', '/globals/settings?expectedUpdatedAt=null', { name: 'a' });
    expect(ok.status).toBe(200);
    const taken = await api('POST', '/globals/settings?expectedUpdatedAt=null', { name: 'late' });
    expect(taken.status).toBe(409);
    expect(taken.body).toEqual(conflict(ok.body.result.updatedAt));
    expect((await api('POST', `/globals/settings${q(OLD)}`, { name: 'late' })).status).toBe(409);
    expect((await api('POST', `/globals/settings${q(ok.body.result.updatedAt)}`, { name: 'b' })).status).toBe(200);
    expect((await api('POST', '/globals/settings', { name: 'c' })).status).toBe(200);
  });

  test('a global never saved answers updatedAt null', async () => {
    await setup();
    const res = await api('POST', `/globals/settings${q(OLD)}`, { name: 'a' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual(conflict(null));
  });
});
