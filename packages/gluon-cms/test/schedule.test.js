import { describe, test, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCMS, ConfigError, Forbidden, GluonError, NotFound, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { buildTableModel } from '../src/database/model.js';
import { run } from '../src/cli/index.js';
import { createBackup, restoreBackup } from '../src/backup/index.js';
import { setLogOutput } from '../src/logging/logger.js';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { admin, anyone, editor, isAdmin, isEditor, testAdapter } from './fixtures.js';

/** Scheduled publishing: `versions.drafts.schedule`, the Local API, the job, REST and the CLI. */

/** @type {any} */
let cms;
/** @type {any[]} */
let extra = [];
/** @type {any[]} */
let events = [];
/** @type {any[]} */
let changes = [];
/** @type {any[]} */
let hookCalls = [];
/** @type {string[]} */
let errors = [];
/** @type {null | (() => any)} */
let onChange = null;
/** @type {any} */
let previousLog = null;
/** @type {string[]} */
const dirs = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const other of extra) await other.close();
  extra = [];
  await cms?.close();
  cms = null;
  onChange = null;
  if (previousLog) setLogOutput(previousLog);
  previousLog = null;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ed = { user: editor };
const open = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
const scheduled = { drafts: { schedule: true } };

function config({ localized = true, schedule = true, ...overrides } = {}) {
  const versions = schedule ? scheduled : { drafts: true };
  return {
    scheduler: false,
    ...(localized ? { localization: { locales: [{ code: 'en' }, { code: 'ar' }], defaultLocale: 'en' } } : {}),
    audit: { sinks: [(event) => events.push(event)] },
    rebuild: { trigger: async (batch) => void changes.push(...batch.changes), delay: 60_000 },
    collections: [
      {
        slug: 'pages',
        versions,
        trash: true,
        access: { ...open, readVersions: isEditor },
        hooks: {
          afterChange: [
            async ({ doc, publish }) => {
              if (!publish) return;
              hookCalls.push([publish.action, publish.locale, doc.title]);
              await onChange?.();
            }
          ]
        },
        fields: [
          { name: 'title', type: 'text', required: true, localized },
          { name: 'slug', type: 'text', unique: true }
        ]
      },
      {
        slug: 'mine',
        versions,
        access: {
          ...open,
          update: ({ user }) => (isAdmin({ user }) ? true : { owner: { equals: user?.id ?? '' } }),
          readVersions: ({ user }) => (isAdmin({ user }) ? true : { owner: { equals: user?.id ?? '' } })
        },
        fields: [{ name: 'owner', type: 'text' }]
      },
      { slug: 'plain', versions: { drafts: true }, access: open, fields: [{ name: 'title', type: 'text' }] }
    ],
    globals: [
      {
        slug: 'banner',
        versions,
        access: { read: anyone, update: isEditor, readVersions: isEditor },
        fields: [{ name: 'message', type: 'text', localized, required: true }]
      }
    ],
    ...overrides
  };
}

async function setup(options) {
  events = [];
  changes = [];
  hookCalls = [];
  errors = [];
  previousLog ??= setLogOutput({ info: () => {}, warn: () => {}, error: (...a) => void errors.push(a.map(String).join(' ')) });
  cms = await createCMS({ db: testAdapter(), ...config(options) }, { env: {} });
  return cms;
}

const HOUR = 3_600_000;
const inHours = (h) => new Date(Date.now() + h * HOUR).toISOString();
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A draft page. */
const draft = (data = {}, args = {}) => cms.create({ collection: 'pages', data: { title: 'Hello', ...data }, draft: true, ...ed, ...args });
const plan = (id, dates, args = {}) => cms.schedule({ collection: 'pages', id, ...dates, ...ed, ...args });
const planned = async (id) => (await cms.findSchedule({ collection: 'pages', id, ...ed })).map((e) => [e.locale, e.action]);
const rows = (id, slug = 'pages', kind = 'collection') => cms.adapter.schedules.find({ kind, slug, documentId: id });

/** Move an entry's date into the past, so that it is due without waiting. */
async function makeDue(id, action, minutes = 1, { locale, slug = 'pages', kind = 'collection', keepAttempts = false } = {}) {
  for (const row of await rows(id, slug, kind)) {
    if (row.action !== action || (locale && row.locale !== locale)) continue;
    await cms.adapter.schedules.set({ entry: { ...row, runAt: ago(minutes) } });
    if (keepAttempts && row.attempts) {
      const [fresh] = (await rows(id, slug, kind)).filter((r) => r.action === action && r.locale === row.locale);
      await cms.adapter.schedules.fail({ entry: fresh, attempts: row.attempts, retryAt: ago(minutes), failedAt: null, errors: row.errors ?? [] });
    }
  }
}

const live = async (id, locale) => {
  const { docs } = await cms.find({ collection: 'pages', where: { id: { equals: id } }, locale, fallbackLocale: 'none' });
  return docs[0]?.title ?? null;
};

const problemsOf = async (promise) => {
  const err = await promise.then(
    () => null,
    (e) => e
  );
  expect(err).toBeInstanceOf(ValidationError);
  return err.errors.map((e) => [e.path, e.message]);
};

describe('config', () => {
  const problems = (/** @type {any} */ c) => {
    try {
      sanitizeConfig({ db: { init() {} }, ...c }, { env: {} });
      return [];
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      return /** @type {any} */ (err).problems;
    }
  };
  const col = (drafts) => ({ collections: [{ slug: 'p', versions: { drafts }, fields: [{ name: 't', type: 'text' }] }] });
  const clean = (c) => sanitizeConfig({ db: { init() {} }, ...c }, { env: {} });

  test('schedule and scheduler are checked and filled in', () => {
    expect(problems(col({ schedule: 'yes' })).join()).toMatch(/drafts.schedule: must be true or false/);
    expect(clean(col(true)).collections[0].versions.drafts).toEqual({ autosave: false, schedule: false });
    expect(clean(col({ schedule: true, autosave: true })).collections[0].versions.drafts).toEqual({ autosave: { interval: 800 }, schedule: true });
    expect(clean({}).scheduler).toEqual({ interval: 30_000 });
    expect(clean({ scheduler: true }).scheduler).toEqual({ interval: 30_000 });
    expect(clean({ scheduler: false }).scheduler).toBe(false);
    expect(clean({ scheduler: { interval: 1000 } }).scheduler).toEqual({ interval: 1000 });
    expect(clean({ scheduler: {} }).scheduler).toEqual({ interval: 30_000 });
    for (const scheduler of [{ interval: 999 }, { interval: 1000.5 }, { interval: '5000' }, { interval: 2 ** 31 }]) {
      expect(problems({ scheduler }).join()).toMatch(/scheduler.interval: must be a whole number of milliseconds ≥ 1000/);
    }
    expect(problems({ scheduler: 'often' }).join()).toMatch(/scheduler: must be true, false or \{ interval \}/);
    expect(problems({ scheduler: { every: 1000 } }).join()).toMatch(/every/);
  });

  test('the table exists only when something uses it', () => {
    const tables = (drafts) => [...buildTableModel(clean(col(drafts))).tables.keys()];
    expect(tables(true)).not.toContain('_gluon_schedules');
    expect(tables({ schedule: false })).toEqual(tables(true));
    expect(tables({ schedule: true })).toEqual([...tables(true), '_gluon_schedules']);
    const global = clean({ globals: [{ slug: 'g', versions: scheduled, fields: [{ name: 't', type: 'text' }] }] });
    expect([...buildTableModel(global).tables.keys()]).toContain('_gluon_schedules');
  });

  test('without scheduling there is no store, and publishing works as before', async () => {
    await setup({ schedule: false });
    expect(cms.adapter.schedules).toBeNull();
    const doc = await draft();
    await cms.publish({ collection: 'pages', id: doc.id, ...ed });
    await cms.unpublish({ collection: 'pages', id: doc.id, ...ed });
    await cms.delete({ collection: 'pages', id: doc.id, ...ed });
    await cms.delete({ collection: 'pages', id: doc.id, trash: true, ...ed });
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
    await expect(plan(doc.id, { publishAt: inHours(1) })).rejects.toMatchObject({ status: 400 });
    await expect(cms.findSchedule({ collection: 'pages', id: doc.id, ...ed })).rejects.toBeInstanceOf(GluonError);
  });
});

describe('planning', () => {
  test('set, change, leave and cancel', async () => {
    await setup();
    const doc = await draft();
    const at = inHours(2);
    const first = await plan(doc.id, { publishAt: at });
    expect(first).toEqual({
      entries: [{ locale: 'en', action: 'publish', at, author: { collection: null, id: editor.id }, failedAt: null, errors: null }],
      problems: []
    });
    // Nothing about the document changes.
    const same = await cms.findByID({ collection: 'pages', id: doc.id, draft: true, ...ed });
    expect(same.updatedAt).toBe(doc.updatedAt);
    expect((await cms.findVersions({ collection: 'pages', id: doc.id, ...ed })).totalDocs).toBe(1);

    const later = inHours(3);
    await plan(doc.id, { unpublishAt: inHours(9) });
    await plan(doc.id, { publishAt: later });
    let entries = await cms.findSchedule({ collection: 'pages', id: doc.id, ...ed });
    expect(entries.map((e) => [e.action, e.at === later || e.action])).toEqual([
      ['publish', true],
      ['unpublish', 'unpublish']
    ]);
    await plan(doc.id, { publishAt: null });
    expect(await planned(doc.id)).toEqual([['en', 'unpublish']]);
    await plan(doc.id, { publishAt: null, unpublishAt: null });
    expect(await planned(doc.id)).toEqual([]);
  });

  test('one language and all languages', async () => {
    await setup();
    const doc = await draft();
    const at = inHours(1);
    const all = await plan(doc.id, { publishAt: at }, { locale: 'all' });
    expect(all.entries.map((e) => e.locale)).toEqual(['ar', 'en']);
    // Arabic has no title, so it could not be published now.
    expect(all.problems).toMatchObject([{ path: 'title', locale: 'ar' }]);
    await plan(doc.id, { publishAt: null }, { locale: 'ar' });
    expect(await planned(doc.id)).toEqual([['en', 'publish']]);
    const ar = await plan(doc.id, { publishAt: at }, { locale: 'ar' });
    expect(ar.entries).toHaveLength(2);
    expect(ar.problems).toMatchObject([{ path: 'title' }]);
    await plan(doc.id, { publishAt: null }, { locale: 'all' });
    expect(await planned(doc.id)).toEqual([]);
    await expect(plan(doc.id, { publishAt: at }, { locale: 'fr' })).rejects.toMatchObject({ status: 400 });
  });

  test('without localization the locale is null', async () => {
    await setup({ localized: false });
    const doc = await draft();
    const { entries } = await plan(doc.id, { publishAt: inHours(1) });
    expect(entries).toMatchObject([{ locale: null, action: 'publish' }]);
    await makeDue(doc.id, 'publish');
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await live(doc.id)).toBe('Hello');
    expect(await planned(doc.id)).toEqual([]);
    await plan(doc.id, { unpublishAt: inHours(1) });
    await makeDue(doc.id, 'unpublish');
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await live(doc.id)).toBeNull();
  });

  test('globals', async () => {
    await setup();
    expect(await cms.findSchedule({ global: 'banner', ...ed })).toEqual([]);
    await expect(cms.schedule({ global: 'banner', publishAt: inHours(1), ...ed })).rejects.toBeInstanceOf(NotFound);
    await cms.updateGlobal({ slug: 'banner', data: { message: 'Sale' }, draft: true, ...ed });
    await cms.schedule({ global: 'banner', publishAt: inHours(1), ...ed });
    expect(await cms.findSchedule({ global: 'banner', ...ed })).toMatchObject([{ locale: 'en', action: 'publish' }]);
    const stored = await cms.adapter.findGlobal({ entity: cms.model.globals.get('banner'), locales: [] });
    await makeDue(stored.id, 'publish', 1, { slug: 'banner', kind: 'global' });
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect((await cms.findGlobal({ slug: 'banner' })).message).toBe('Sale');
    await expect(cms.findSchedule({ global: 'banner' })).rejects.toBeInstanceOf(Forbidden);
  });

  test('dates are checked, and any time zone is stored as UTC', async () => {
    await setup();
    const doc = await draft();
    const bad = ['tomorrow', '2031-01-01', '2031-01-01T09:00', '2031-02-30T09:00:00Z', '2031-13-01T09:00Z', '2031-01-01T24:00Z', '', 42];
    for (const publishAt of bad) {
      expect(await problemsOf(plan(doc.id, { publishAt }))).toEqual([['publishAt', 'Enter a date and time.']]);
    }
    expect(await problemsOf(plan(doc.id, { publishAt: ago(1), unpublishAt: 'x' }))).toEqual([
      ['publishAt', 'Choose a time in the future.'],
      ['unpublishAt', 'Enter a date and time.']
    ]);
    await expect(plan(doc.id, {})).rejects.toMatchObject({ status: 400 });

    const after = [['unpublishAt', 'Must be after the publish date.']];
    expect(await problemsOf(plan(doc.id, { publishAt: inHours(2), unpublishAt: inHours(1) }))).toEqual(after);
    const at = inHours(2);
    expect(await problemsOf(plan(doc.id, { publishAt: at, unpublishAt: at }))).toEqual(after);
    expect(await planned(doc.id)).toEqual([]);
    // Compared with what is stored when only one is given.
    await plan(doc.id, { publishAt: at });
    expect(await problemsOf(plan(doc.id, { unpublishAt: inHours(1) }))).toEqual(after);
    await plan(doc.id, { publishAt: null });
    await plan(doc.id, { unpublishAt: inHours(1) });
    expect(await problemsOf(plan(doc.id, { publishAt: at }))).toEqual(after);
    // Cancelling the other in the same call is fine.
    await plan(doc.id, { publishAt: at, unpublishAt: null });

    const zoned = await plan(doc.id, { publishAt: '2031-06-01T12:30+03:00' });
    expect(zoned.entries[0].at).toBe('2031-06-01T09:30:00.000Z');
    const west = await plan(doc.id, { publishAt: '2031-06-01T12:30:15.5-0130' });
    expect(west.entries[0].at).toBe('2031-06-01T14:00:15.500Z');
  });

  test('a draft that is not ready can be planned, with its problems', async () => {
    await setup();
    const doc = await cms.create({ collection: 'pages', data: {}, draft: true, ...ed });
    const { entries, problems } = await plan(doc.id, { publishAt: inHours(1) });
    expect(entries).toHaveLength(1);
    expect(problems).toMatchObject([{ path: 'title' }]);
    expect((await plan(doc.id, { unpublishAt: inHours(2) })).problems).toEqual([]);
  });

  test('needs update to plan and readVersions to see', async () => {
    await setup();
    const doc = await draft();
    for (const user of [null, { id: 'v', roles: [] }]) {
      await expect(plan(doc.id, { publishAt: inHours(1) }, { user })).rejects.toBeInstanceOf(Forbidden);
      await expect(cms.findSchedule({ collection: 'pages', id: doc.id, user })).rejects.toBeInstanceOf(Forbidden);
    }
    const theirs = await cms.create({ collection: 'mine', data: { owner: 'someone' }, draft: true, ...ed });
    await expect(cms.schedule({ collection: 'mine', id: theirs.id, publishAt: inHours(1), ...ed })).rejects.toBeInstanceOf(NotFound);
    await expect(cms.findSchedule({ collection: 'mine', id: theirs.id, ...ed })).rejects.toBeInstanceOf(NotFound);
    await cms.schedule({ collection: 'mine', id: theirs.id, publishAt: inHours(1), user: admin });
    expect(await cms.findSchedule({ collection: 'mine', id: theirs.id, user: admin })).toHaveLength(1);
    await expect(cms.schedule({ collection: 'plain', id: doc.id, publishAt: inHours(1), ...ed })).rejects.toMatchObject({ status: 400 });
    await expect(plan('nothing', { publishAt: inHours(1) })).rejects.toBeInstanceOf(NotFound);
  });

  test('audit: planning, cancelling and refusals', async () => {
    await setup();
    const doc = await draft();
    events.length = 0;
    const at = inHours(1);
    await plan(doc.id, { publishAt: at });
    await plan(doc.id, { publishAt: null });
    await plan(doc.id, { publishAt: at }, { user: null }).catch(() => {});
    await cms.settle();
    expect(events.map((e) => [e.type, e.outcome, e.details, e.target.id])).toEqual([
      ['content.schedule', 'success', { publishAt: at }, doc.id],
      ['content.schedule', 'success', { publishAt: null }, doc.id],
      ['content.schedule', 'denied', { reason: 'forbidden' }, doc.id]
    ]);
    // Planning does not rebuild the site.
    expect(cms.rebuild.pending).toBe(0);
  });
});

describe('by hand', () => {
  test('publishing removes the planned publish, unpublishing the planned unpublish, per language', async () => {
    await setup();
    const doc = await draft();
    await cms.update({ collection: 'pages', id: doc.id, locale: 'ar', data: { title: 'مرحبا' }, draft: true, ...ed });
    await plan(doc.id, { publishAt: inHours(1), unpublishAt: inHours(2) }, { locale: 'all' });

    await cms.publish({ collection: 'pages', id: doc.id, ...ed });
    expect(await planned(doc.id)).toEqual([
      ['ar', 'publish'],
      ['ar', 'unpublish'],
      ['en', 'unpublish']
    ]);
    await cms.unpublish({ collection: 'pages', id: doc.id, locale: 'ar', ...ed });
    // Also when nothing was live.
    expect(await planned(doc.id)).toEqual([
      ['ar', 'publish'],
      ['en', 'unpublish']
    ]);
    // A save that publishes.
    await cms.update({ collection: 'pages', id: doc.id, locale: 'ar', data: { title: 'مرحبا' }, ...ed });
    expect(await planned(doc.id)).toEqual([['en', 'unpublish']]);
    await cms.unpublish({ collection: 'pages', id: doc.id, locale: 'all', ...ed });
    expect(await planned(doc.id)).toEqual([]);
  });

  test('permanent deletion removes the entries, moving to the trash does not', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await cms.delete({ collection: 'pages', id: doc.id, ...ed });
    expect(await rows(doc.id)).toHaveLength(1);
    await cms.delete({ collection: 'pages', id: doc.id, trash: true, ...ed });
    expect(await rows(doc.id)).toEqual([]);
  });
});

describe('the job', () => {
  test('publishes the latest draft at that moment, as Gluon', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Newer' }, draft: true, ...ed });
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
    expect(await live(doc.id)).toBeNull();

    await makeDue(doc.id, 'publish');
    await cms.settle();
    await cms.rebuild.flush();
    events.length = 0;
    changes.length = 0;
    hookCalls.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    await cms.settle();
    await cms.rebuild.flush();
    expect(await live(doc.id)).toBe('Newer');
    expect(await live(doc.id, 'ar')).toBeNull();
    expect(await rows(doc.id)).toEqual([]);
    expect(hookCalls).toEqual([['publish', 'en', 'Newer']]);
    expect(events).toMatchObject([{ type: 'content.publish', outcome: 'success', origin: 'local', actor: { type: 'system' }, details: { scheduled: true }, target: { id: doc.id, locale: 'en' } }]);
    expect(changes).toEqual([{ collection: 'pages', id: doc.id, operation: 'publish', locale: 'en' }]);
    expect((await cms.findVersions({ collection: 'pages', id: doc.id, ...ed })).docs[0]).toMatchObject({ status: 'published', publishedLocale: 'en', author: null });

    await plan(doc.id, { unpublishAt: inHours(1) });
    await makeDue(doc.id, 'unpublish');
    events.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    await cms.settle();
    expect(await live(doc.id)).toBeNull();
    expect(events).toMatchObject([{ type: 'content.unpublish', details: { scheduled: true } }]);
  });

  test('both overdue run in the order of their dates', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1), unpublishAt: inHours(2) });
    await makeDue(doc.id, 'publish', 10);
    await makeDue(doc.id, 'unpublish', 5);
    hookCalls.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 2, failed: 0, retrying: 0 });
    expect(hookCalls.map((c) => c[0])).toEqual(['publish', 'unpublish']);
    expect(await live(doc.id)).toBeNull();

    // The other way round: it was live, comes off, and goes on again.
    await cms.publish({ collection: 'pages', id: doc.id, ...ed });
    await plan(doc.id, { publishAt: inHours(2) });
    await plan(doc.id, { unpublishAt: inHours(3) });
    await makeDue(doc.id, 'unpublish', 10);
    await makeDue(doc.id, 'publish', 5);
    hookCalls.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 2, failed: 0, retrying: 0 });
    expect(hookCalls.map((c) => c[0])).toEqual(['unpublish', 'publish']);
    expect(await live(doc.id)).toBe('Hello');
  });

  test('an earlier entry of the other kind cannot undo a later one', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1), unpublishAt: inHours(2) });
    await makeDue(doc.id, 'publish', 10);
    await makeDue(doc.id, 'unpublish', 5);
    // The publish waits for a retry, so the unpublish runs first.
    const [first] = await rows(doc.id);
    await cms.adapter.schedules.fail({ entry: first, attempts: 1, retryAt: inHours(1), failedAt: null, errors: [] });
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await rows(doc.id)).toEqual([]);
  });

  test('a draft that does not pass validation fails until it is rescheduled', async () => {
    await setup();
    const doc = await cms.create({ collection: 'pages', data: {}, draft: true, ...ed });
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    await cms.settle();
    await cms.rebuild.flush();
    events.length = 0;
    changes.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 1, retrying: 0 });
    await cms.settle();
    await cms.rebuild.flush();
    const [entry] = await cms.findSchedule({ collection: 'pages', id: doc.id, ...ed });
    expect(entry.failedAt).not.toBeNull();
    expect(entry.errors).toMatchObject([{ path: 'title' }]);
    expect(events).toMatchObject([{ type: 'content.publish', outcome: 'failure', details: { scheduled: true }, target: { id: doc.id, locale: 'en' } }]);
    expect(events).toHaveLength(1);
    expect(changes).toEqual([]);
    expect(errors.join()).toMatch(/planned publish/);
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });

    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Ready' }, draft: true, ...ed });
    const again = await plan(doc.id, { publishAt: inHours(1) });
    expect(again.entries).toMatchObject([{ failedAt: null, errors: null }]);
    await makeDue(doc.id, 'publish');
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await live(doc.id)).toBe('Ready');
  });

  test('any other error is retried after 1, 5, 15 and 60 minutes, and nothing leaks', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    onChange = () => {
      throw new Error('secret database detail');
    };
    await cms.settle();
    await cms.rebuild.flush();
    events.length = 0;
    changes.length = 0;
    for (const [i, minutes] of [1, 5, 15, 60].entries()) {
      const before = Date.now();
      expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 1 });
      const [row] = await rows(doc.id);
      expect(row.attempts).toBe(i + 1);
      expect(Date.parse(row.retryAt) - before).toBeGreaterThanOrEqual(minutes * 60_000 - 1000);
      expect(Date.parse(row.retryAt) - before).toBeLessThan(minutes * 60_000 + 10_000);
      // Not before its time.
      expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
      await cms.adapter.schedules.fail({ entry: row, attempts: row.attempts, retryAt: ago(1), failedAt: null, errors: row.errors });
    }
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 1, retrying: 0 });
    await cms.settle();
    await cms.rebuild.flush();
    const [entry] = await cms.findSchedule({ collection: 'pages', id: doc.id, ...ed });
    expect(entry.errors).toEqual([{ path: '', message: 'Something went wrong on the server.' }]);
    expect(events.map((e) => [e.type, e.outcome])).toEqual(Array(5).fill(['content.publish', 'failure']));
    expect(changes).toEqual([]);
    // Every attempt rolled back.
    expect(await live(doc.id)).toBeNull();
    expect((await cms.findVersions({ collection: 'pages', id: doc.id, ...ed })).totalDocs).toBe(1);
  });

  test('a failure does not overwrite a new date', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    const [read] = await rows(doc.id);
    const at = inHours(4);
    await plan(doc.id, { publishAt: at });
    expect(await cms.adapter.schedules.fail({ entry: read, attempts: 1, retryAt: null, failedAt: ago(0), errors: [] })).toBe(false);
    expect(await cms.adapter.schedules.claim({ entry: read })).toBe(false);
    expect(await rows(doc.id)).toMatchObject([{ runAt: at, attempts: 0, failedAt: null }]);
  });

  test('trashed documents wait for a restore', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    await cms.delete({ collection: 'pages', id: doc.id, ...ed });
    hookCalls.length = 0;
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
    expect(await rows(doc.id)).toMatchObject([{ attempts: 0 }]);
    expect(hookCalls).toEqual([]);
    await cms.restore({ collection: 'pages', id: doc.id, ...ed });
    expect(await cms.runSchedules()).toEqual({ done: 1, failed: 0, retrying: 0 });
    expect(await live(doc.id)).toBe('Hello');
  });

  test('entries of a missing document or language are deleted', async () => {
    await setup();
    const doc = await draft();
    const entry = (documentId, locale) => ({ id: `${documentId}-${locale}`, kind: 'collection', slug: 'pages', documentId, locale, action: 'publish', runAt: ago(1), createdAt: ago(2), authorCollection: null, authorId: null });
    await cms.adapter.schedules.set({ entry: entry('gone', 'en') });
    await cms.adapter.schedules.set({ entry: entry(doc.id, 'fr') });
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
    expect(await rows('gone')).toEqual([]);
    expect(await rows(doc.id)).toEqual([]);
  });
});

describe('several servers', () => {
  /** Two CMS instances on one database. */
  async function twoServers() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-schedule-'));
    dirs.push(dir);
    let db;
    if ((process.env.GLUON_TEST_DB ?? 'sqlite') === 'sqlite') db = () => sqliteAdapter({ url: `file:${path.join(dir, 'a.db')}`, push: true });
    else if (process.env.GLUON_TEST_DB === 'pglite') {
      const { PGlite } = await import(/* @vite-ignore */ '@electric-sql/pglite');
      const { postgresAdapter } = await import('@gluon-cms/db-postgres');
      const pglite = new PGlite();
      db = () => postgresAdapter({ pglite, push: true });
    } else {
      const shared = testAdapter();
      db = () => ({ ...shared });
    }
    events = [];
    hookCalls = [];
    changes = [];
    cms = await createCMS({ db: db(), ...config() }, { env: {} });
    const other = await createCMS({ db: db(), ...config() }, { env: {} });
    extra.push(other);
    return [cms, other];
  }

  test('two runs at once publish once', async () => {
    const [a, b] = await twoServers();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    await a.settle();
    events.length = 0;
    hookCalls.length = 0;
    const results = await Promise.all([a.runSchedules(), a.runSchedules(), b.runSchedules()]);
    await a.settle();
    await b.settle();
    expect(results[0]).toEqual(results[1]);
    expect(results[0].done + results[2].done).toBe(1);
    expect(results.every((r) => r.failed === 0 && r.retrying === 0)).toBe(true);
    expect(hookCalls).toHaveLength(1);
    expect(events.filter((e) => e.type === 'content.publish')).toHaveLength(1);
    expect((await a.findVersions({ collection: 'pages', id: doc.id, ...ed })).totalDocs).toBe(2);
  });
});

describe('the background run', () => {
  test('runs shortly after start and then every interval, and close() stops it', async () => {
    await setup({ scheduler: { interval: 1000 } });
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    await vi.waitFor(async () => expect(await rows(doc.id)).toEqual([]), { timeout: 5000, interval: 50 });
    await cms.settle();
    expect(await live(doc.id)).toBe('Hello');

    const due = vi.spyOn(cms.adapter.schedules, 'due');
    await cms.close();
    await new Promise((r) => setTimeout(r, 1300));
    expect(due).not.toHaveBeenCalled();
    expect(await cms.runSchedules()).toEqual({ done: 0, failed: 0, retrying: 0 });
    cms = null;
  });

  test('close() waits for the run in progress', async () => {
    await setup();
    const doc = await draft();
    await plan(doc.id, { publishAt: inHours(1) });
    await makeDue(doc.id, 'publish');
    let finished = false;
    let started;
    const inHook = new Promise((r) => (started = r));
    onChange = async () => {
      started();
      await new Promise((r) => setTimeout(r, 100));
      finished = true;
    };
    const running = cms.runSchedules();
    await inHook;
    await cms.close();
    expect(finished).toBe(true);
    expect(await running).toEqual({ done: 1, failed: 0, retrying: 0 });
    cms = null;
  });

  test('none with scheduler: false, in the command line, or without scheduling', async () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    await setup();
    await cms.close();
    await setup({ schedule: false, scheduler: true });
    await cms.close();
    cms = await createCMS({ db: testAdapter(), ...config({ scheduler: true }) }, { env: {}, cli: true });
    expect(spy.mock.calls.filter((c) => c[1] === 30_000)).toEqual([]);
    await cms.close();
    cms = await createCMS({ db: testAdapter(), ...config({ scheduler: true }) }, { env: {} });
    expect(spy.mock.calls.filter((c) => c[1] === 30_000)).toHaveLength(1);
  });
});

describe('REST', () => {
  test('reads and plans, with the same rules', async () => {
    await setup();
    const doc = await draft();
    const call = async (method, url, { user = editor, body } = {}) => {
      const request = new Request(`http://localhost/api${url}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined
      });
      const res = await cms.rest(request, { auth: { user, session: null, via: user ? 'apiKey' : null, invalidApiKey: false } });
      return { status: res.status, body: await res.json() };
    };
    const at = inHours(1);
    const posted = await call('POST', `/pages/${doc.id}/schedule?locale=ar`, { body: { publishAt: at, overrideAccess: true } });
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ message: 'Scheduled.', entries: [{ locale: 'ar', action: 'publish', at }], problems: [{ path: 'title' }] });
    expect((await call('GET', `/pages/${doc.id}/schedule`)).body.docs).toHaveLength(1);
    expect((await call('POST', `/pages/${doc.id}/schedule?locale=ar`, { body: { publishAt: null } })).body.entries).toEqual([]);
    expect((await call('POST', `/pages/${doc.id}/schedule`, { body: { publishAt: 'soon' } })).body.errors).toEqual([{ path: 'publishAt', message: 'Enter a date and time.' }]);
    expect((await call('POST', `/pages/${doc.id}/schedule`, { user: null, body: { publishAt: at, overrideAccess: true } })).status).toBe(403);
    expect((await call('GET', `/pages/${doc.id}/schedule`, { user: null })).status).toBe(403);
    expect((await call('DELETE', `/pages/${doc.id}/schedule`)).status).toBe(405);
    expect((await call('GET', `/pages/${doc.id}/schedule/x`)).status).toBe(404);

    expect((await call('GET', '/globals/banner/schedule')).body).toEqual({ docs: [] });
    await cms.updateGlobal({ slug: 'banner', data: { message: 'Sale' }, draft: true, ...ed });
    expect((await call('POST', '/globals/banner/schedule', { body: { publishAt: at } })).body.entries).toHaveLength(1);
    expect((await call('GET', '/globals/banner/schedule')).body.docs).toHaveLength(1);
  });
});

describe('command line and backups', () => {
  /** A site on disk, used through its cms.config.js. */
  function site() {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-schedule-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }');
    const load = (specifier) => JSON.stringify(new URL(specifier, import.meta.url).href);
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `import { sqliteAdapter } from ${load('../../db-sqlite/src/index.js')};
const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
export default ({ env }) => ({
  db: sqliteAdapter({ url: env.DATABASE_URL, push: true }),
  collections: [{ slug: 'posts', versions: { drafts: { schedule: true } }, access: open, fields: [{ name: 'title', type: 'text', required: true }] }]
});
`
    );
    return { dir, env: { DATABASE_URL: `file:${path.join(dir, 'site.db')}` } };
  }

  async function openSite({ dir, env }) {
    const { default: config } = await import(/* @vite-ignore */ path.join(dir, 'cms.config.js'));
    return createCMS(config, { env, cli: true });
  }

  async function plannedPost(where, data) {
    cms = await openSite(where);
    const post = await cms.create({ collection: 'posts', data, draft: true, overrideAccess: true });
    await cms.schedule({ collection: 'posts', id: post.id, publishAt: inHours(1), overrideAccess: true });
    return post;
  }

  const due = async (id) => {
    const [row] = await cms.adapter.schedules.find({ kind: 'collection', slug: 'posts', documentId: id });
    await cms.adapter.schedules.set({ entry: { ...row, runAt: ago(1) } });
  };

  test('gluon schedule:run does one run and reports failures with exit code 1', async () => {
    previousLog = setLogOutput({ info: () => {}, warn: () => {}, error: () => {} });
    const where = site();
    const post = await plannedPost(where, { title: 'Hello' });
    await due(post.id);
    await cms.close();
    const out = [];
    const cli = () => run(['schedule:run'], { cwd: where.dir, env: where.env, log: (m) => out.push(m) });
    expect(await cli()).toBe(0);
    expect(out.pop()).toBe('Scheduled publishing: 1 done, 0 failed, 0 to be retried.');

    const bad = await plannedPost(where, {});
    await due(bad.id);
    await cms.close();
    cms = null;
    expect(await cli()).toBe(1);
    expect(out.pop()).toBe('Scheduled publishing: 0 done, 1 failed, 0 to be retried.');
    expect(await cli()).toBe(0);
  });

  test('a backup keeps the planned entries', async () => {
    const from = site();
    const post = await plannedPost(from, { title: 'Hello' });
    const before = await cms.findSchedule({ collection: 'posts', id: post.id, overrideAccess: true });
    const { file } = await createBackup(cms, { key: null, cwd: from.dir, env: from.env });
    await cms.close();

    const to = site();
    await restoreBackup(await openSite(to), { file, key: null, env: to.env, force: true });
    cms = await openSite(to);
    expect(await cms.findSchedule({ collection: 'posts', id: post.id, overrideAccess: true })).toEqual(before);
  });
});
