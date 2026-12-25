import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { isActionFailure } from '@sveltejs/kit';
import { createCMS } from '../src/index.js';
import { actions } from '../src/admin/actions.js';
import { load } from '../src/admin/load.js';
import { getClientConfig } from '../src/admin/client-config.js';
import { PASSWORD, TEST_SECRET, anyone, isAdmin, isEditor, testAdapter } from './fixtures.js';

/** The admin panel's scheduled publishing: what `load` returns and what the form actions do. */

/** @type {any} */
let cms;
/** @type {Record<string, any>} signed-in users by name */
let users;
afterEach(async () => {
  vi.restoreAllMocks();
  await cms?.close();
});

const ORIGIN = 'http://localhost:5173';
const writers = { read: anyone, create: isEditor, update: isEditor, delete: isEditor };
const scheduled = { drafts: { schedule: true } };
const fields = (localized) => [
  { name: 'title', type: 'text', localized },
  { name: 'body', type: 'text', required: true }
];
const SOON = '2031-01-01T09:00:00.000Z';
const LATER = '2031-02-01T09:00:00.000Z';

async function setup({ localized = true } = {}) {
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    scheduler: false,
    ...(localized
      ? {
          localization: {
            locales: [
              { code: 'en', label: 'English' },
              { code: 'ar', label: 'العربية' }
            ],
            defaultLocale: 'en'
          }
        }
      : {}),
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
        slug: 'pages',
        versions: scheduled,
        admin: { useAsTitle: 'title' },
        access: writers,
        fields: fields(localized)
      },
      { slug: 'posts', versions: { drafts: true }, access: writers, fields: fields(localized) },
      // Editors may edit, but not see drafts or history.
      {
        slug: 'news',
        versions: scheduled,
        access: { ...writers, readVersions: isAdmin },
        fields: fields(localized)
      },
      // Editors see only the history of documents titled "Open".
      {
        slug: 'mixed',
        versions: scheduled,
        access: {
          ...writers,
          readVersions: ({ user }) => (isAdmin({ user }) ? true : { body: { equals: 'Open' } })
        },
        fields: fields(localized)
      }
    ],
    globals: [
      {
        slug: 'banner',
        versions: scheduled,
        access: { read: anyone, update: isEditor },
        fields: fields(localized)
      },
      {
        slug: 'footer',
        versions: { drafts: true },
        access: { read: anyone, update: isEditor },
        fields: fields(localized)
      }
    ]
  });
  users = {};
  for (const [name, role] of [
    ['Ada', 'admin'],
    ['Eve', 'editor'],
    ['Vic', 'viewer']
  ]) {
    const email = `${name.toLowerCase()}@example.com`;
    const doc = await cms.create({
      collection: 'users',
      data: { email, name, roles: [role], password: PASSWORD },
      overrideAccess: true
    });
    const { token } = await cms.login({ collection: 'users', email, password: PASSWORD });
    users[name] = { ...doc, collection: 'users', cookie: `gluon_session=${token}` };
  }
}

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
    request: new Request(url, {
      method: form ? 'POST' : 'GET',
      headers: { cookie: users[name].cookie, origin: ORIGIN },
      body
    }),
    locals: /** @type {any} */ ({}),
    cookies: { set: () => {}, get: () => undefined, delete: () => {} },
    getClientAddress: () => '10.0.0.7'
  };
  await cms.handle({ event, resolve: async () => new Response('ok') });
  return event;
}

const view = async (name, path, query) =>
  /** @type {any} */ (await load(await request(name, path, { query })));
const run = async (action, name, path, form = {}) =>
  /** @type {any} */ (await actions[action](await request(name, path, { form })));
/** `?/save` with `_intent=schedule`, as the panel posts it. */
const plan = (
  name,
  path,
  data,
  { publishAt, unpublishAt, scope = 'one', locale = 'en', token, intent = 'schedule' } = {}
) =>
  run('save', name, path, {
    _data: JSON.stringify(data),
    _locale: locale,
    _intent: intent,
    _scope: scope,
    ...(publishAt === undefined ? {} : { _publishAt: publishAt }),
    ...(unpublishAt === undefined ? {} : { _unpublishAt: unpublishAt }),
    ...(token === undefined ? {} : { _updatedAt: token })
  });

const create = (collection, data, extra = {}) =>
  cms.create({ collection, data, user: users.Ada, locale: 'en', draft: true, ...extra });
const make = (collection = 'pages', data = { title: 'Page', body: 'Text' }) =>
  create(collection, data);
const summary = (entries) => entries.map((e) => `${e.locale} ${e.action} ${e.at}`).sort();

describe('client config', () => {
  beforeEach(() => setup());

  test('says where publishing can be scheduled', () => {
    const config = getClientConfig(cms.config);
    const of = (list, slug) => list.find((e) => e.slug === slug).versions;
    expect(of(config.collections, 'pages').drafts.schedule).toBe(true);
    expect(Boolean(of(config.collections, 'posts').drafts.schedule)).toBe(false);
    expect(of(config.collections, 'posts').drafts).toBe(true);
    expect(of(config.globals, 'banner').drafts.schedule).toBe(true);
    expect(of(config.globals, 'footer').drafts).toBe(true);
  });
});

describe('load', () => {
  beforeEach(() => setup());

  test('edit has the entries of every language, with who planned them', async () => {
    const doc = await make();
    expect((await view('Eve', `collections/pages/${doc.id}`)).schedule).toEqual([]);
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      publishAt: SOON,
      user: users.Eve
    });
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'ar',
      unpublishAt: LATER,
      user: users.Ada
    });
    const data = await view('Eve', `collections/pages/${doc.id}`);
    expect(data.schedule).toMatchObject([
      {
        locale: 'en',
        action: 'publish',
        at: SOON,
        authorName: 'Eve',
        failedAt: null,
        errors: null
      },
      { locale: 'ar', action: 'unpublish', at: LATER, authorName: 'Ada' }
    ]);
  });

  test('global has them too', async () => {
    // Never saved: nothing planned.
    expect((await view('Eve', 'globals/banner')).schedule).toEqual([]);
    await cms.updateGlobal({
      slug: 'banner',
      data: { body: 'Hi' },
      locale: 'en',
      draft: true,
      user: users.Ada
    });
    await cms.schedule({ global: 'banner', locale: 'en', publishAt: SOON, user: users.Ada });
    expect((await view('Eve', 'globals/banner')).schedule).toMatchObject([
      { action: 'publish', at: SOON, authorName: 'Ada' }
    ]);
  });

  test('is null without scheduling, which costs nothing, and without readVersions', async () => {
    const find = vi.spyOn(cms, 'findSchedule');
    const post = await make('posts');
    expect((await view('Ada', `collections/posts/${post.id}`)).schedule).toBeNull();
    expect((await view('Ada', 'collections/posts')).schedules).toEqual({});
    expect((await view('Ada', 'globals/footer')).schedule).toBeNull();
    // Published, or a user without readVersions could not open it.
    const news = await create('news', { title: 'News', body: 'Text' }, { draft: false });
    await cms.schedule({
      collection: 'news',
      id: news.id,
      locale: 'en',
      publishAt: SOON,
      user: users.Ada
    });
    expect((await view('Eve', `collections/news/${news.id}`)).schedule).toBeNull();
    expect((await view('Eve', 'collections/news')).schedules).toEqual({});
    expect(find).not.toHaveBeenCalled();
    expect((await view('Ada', `collections/news/${news.id}`)).schedule).toHaveLength(1);
  });

  test('list has the listed language of the documents on the page', async () => {
    const one = await make();
    const two = await make();
    const three = await make();
    await cms.schedule({
      collection: 'pages',
      id: one.id,
      locale: 'en',
      publishAt: SOON,
      unpublishAt: LATER,
      user: users.Ada
    });
    await cms.schedule({
      collection: 'pages',
      id: two.id,
      locale: 'ar',
      publishAt: LATER,
      user: users.Ada
    });
    const en = await view('Eve', 'collections/pages');
    expect(en.schedules).toEqual({
      [one.id]: { publishAt: SOON, unpublishAt: LATER, failed: false }
    });
    const ar = await view('Eve', 'collections/pages', '?locale=ar');
    expect(ar.schedules).toEqual({
      [two.id]: { publishAt: LATER, unpublishAt: null, failed: false }
    });
    expect((await view('Eve', 'collections/pages', '?q=nothing')).schedules).toEqual({});
    expect(three.id in en.schedules).toBe(false);
  });

  test('list says when an entry failed', async () => {
    const doc = await create('pages', { title: 'No body' });
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      publishAt: SOON,
      user: users.Ada
    });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(LATER) });
    try {
      await cms.runSchedules();
    } finally {
      vi.useRealTimers();
    }
    expect((await view('Ada', 'collections/pages')).schedules[doc.id]).toEqual({
      publishAt: SOON,
      unpublishAt: null,
      failed: true
    });
    const edit = await view('Ada', `collections/pages/${doc.id}`);
    expect(edit.schedule[0].failedAt).toBeTruthy();
    expect(edit.schedule[0].errors.length).toBeGreaterThan(0);
  });

  test('list follows a readVersions constraint', async () => {
    const open = await create('mixed', { title: 'a', body: 'Open' }, { draft: false });
    const closed = await create('mixed', { title: 'b', body: 'Closed' }, { draft: false });
    for (const doc of [open, closed])
      await cms.schedule({
        collection: 'mixed',
        id: doc.id,
        locale: 'en',
        publishAt: SOON,
        user: users.Ada
      });
    expect(Object.keys((await view('Eve', 'collections/mixed')).schedules)).toEqual([open.id]);
    expect(Object.keys((await view('Ada', 'collections/mixed')).schedules).sort()).toEqual(
      [open.id, closed.id].sort()
    );
    expect((await view('Eve', `collections/mixed/${open.id}`)).schedule).toHaveLength(1);
    // The edit view reads the latest draft, which the constraint keeps from Eve altogether.
    expect((await view('Eve', `collections/mixed/${closed.id}`)).view).toBe('notFound');
  });
});

describe('?/save with _intent=schedule', () => {
  beforeEach(() => setup());

  test('saves the draft and schedules one language', async () => {
    const doc = await make();
    const result = await plan(
      'Eve',
      `collections/pages/${doc.id}`,
      { title: 'New', body: 'Text' },
      { publishAt: SOON, token: doc.updatedAt }
    );
    expect(result).toMatchObject({ action: 'save', saved: true, intent: 'schedule', problems: [] });
    expect(result.doc.title).toBe('New');
    expect(result.publication.statuses).toEqual({ en: 'draft', ar: 'draft' });
    expect(summary(result.schedule)).toEqual([`en publish ${SOON}`]);
    expect(result.schedule[0].authorName).toBe('Eve');
    // Scheduling does not change the document.
    const stored = await cms.findByID({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      draft: true,
      user: users.Ada
    });
    expect(stored.updatedAt).toBe(result.doc.updatedAt);
  });

  test('schedules all languages of a global', async () => {
    const result = await plan(
      'Eve',
      'globals/banner',
      { title: 'T', body: 'Text' },
      { publishAt: SOON, unpublishAt: LATER, scope: 'all', token: '' }
    );
    expect(result.saved).toBe(true);
    expect(summary(result.schedule)).toEqual([
      `ar publish ${SOON}`,
      `ar unpublish ${LATER}`,
      `en publish ${SOON}`,
      `en unpublish ${LATER}`
    ]);
  });

  test('a new document is saved and scheduled', async () => {
    const result = await plan(
      'Eve',
      'collections/pages/create',
      { title: 'New', body: 'Text' },
      { publishAt: SOON }
    );
    expect(result).toMatchObject({ saved: true, created: true, intent: 'schedule' });
    expect(result.id).toBe(result.doc.id);
    expect(summary(result.schedule)).toEqual([`en publish ${SOON}`]);
  });

  test('an empty field cancels, a missing one is left alone', async () => {
    const doc = await make();
    const path = `collections/pages/${doc.id}`;
    await plan('Ada', path, { body: 'Text' }, { publishAt: SOON, unpublishAt: LATER });
    const one = await plan('Ada', path, { body: 'Text' }, { publishAt: '' });
    expect(summary(one.schedule)).toEqual([`en unpublish ${LATER}`]);
    const none = await plan('Ada', path, { body: 'Text' }, { unpublishAt: '' });
    expect(none.schedule).toEqual([]);
  });

  test('passes on what would stop publishing', async () => {
    const doc = await create('pages', { title: 'No body' });
    const result = await plan(
      'Ada',
      `collections/pages/${doc.id}`,
      { title: 'Still' },
      { publishAt: SOON }
    );
    expect(result.saved).toBe(true);
    expect(result.problems.map((p) => p.path)).toEqual(['body']);
    expect(result.schedule).toHaveLength(1);
  });

  test.each([
    ['publishAt', { publishAt: '2001-01-01T00:00:00.000Z' }, 'Choose a time in the future.'],
    ['publishAt', { publishAt: 'tomorrow' }, 'Enter a date and time.'],
    ['unpublishAt', { publishAt: LATER, unpublishAt: SOON }, 'Must be after the publish date.']
  ])('a wrong %s keeps the saved draft', async (path, dates, message) => {
    const doc = await make();
    const result = await plan(
      'Eve',
      `collections/pages/${doc.id}`,
      { title: 'New', body: 'Text' },
      { ...dates, token: doc.updatedAt }
    );
    expect(isActionFailure(result)).toBe(true);
    expect(result.status).toBe(400);
    expect(result.data).toMatchObject({
      action: 'save',
      saved: true,
      intent: 'schedule',
      schedule: [],
      errors: [{ path, message }]
    });
    expect(result.data.doc.title).toBe('New');
    expect(result.data.publication.statuses.en).toBe('draft');
    // The returned state saves again without a false conflict.
    const again = await plan(
      'Eve',
      `collections/pages/${doc.id}`,
      { body: 'Text' },
      { publishAt: SOON, token: result.data.doc.updatedAt }
    );
    expect(again.saved).toBe(true);
  });

  test('without any date the draft is saved and the refusal says so', async () => {
    const doc = await make();
    const result = await plan('Eve', `collections/pages/${doc.id}`, { title: 'New', body: 'Text' });
    expect(result.status).toBe(400);
    expect(result.data).toMatchObject({ saved: true, doc: { title: 'New' } });
  });

  test('is refused before saving where there is no scheduling', async () => {
    const post = await make('posts');
    const result = await plan(
      'Ada',
      `collections/posts/${post.id}`,
      { title: 'Changed', body: 'Text' },
      { publishAt: SOON }
    );
    expect(result.status).toBe(400);
    expect(result.data.saved).toBeUndefined();
    const stored = await cms.findByID({
      collection: 'posts',
      id: post.id,
      locale: 'en',
      draft: true,
      user: users.Ada
    });
    expect(stored.title).toBe('Page');
  });

  test('needs the update right', async () => {
    const doc = await make();
    const result = await plan(
      'Vic',
      `collections/pages/${doc.id}`,
      { body: 'Text' },
      { publishAt: SOON }
    );
    expect(result.status).toBe(403);
    expect(await cms.findSchedule({ collection: 'pages', id: doc.id, user: users.Ada })).toEqual(
      []
    );
  });

  test('without readVersions schedules but shows no entries', async () => {
    const doc = await make('news');
    const result = await plan(
      'Eve',
      `collections/news/${doc.id}`,
      { body: 'Text' },
      { publishAt: SOON }
    );
    expect(result).toMatchObject({ saved: true, schedule: null });
    expect(
      await cms.findSchedule({ collection: 'news', id: doc.id, user: users.Ada })
    ).toHaveLength(1);
  });

  test('a conflict schedules nothing and returns what is planned', async () => {
    const doc = await make();
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      unpublishAt: LATER,
      user: users.Ada
    });
    await cms.update({
      collection: 'pages',
      id: doc.id,
      data: { title: 'Theirs' },
      locale: 'en',
      draft: true,
      user: users.Ada
    });
    const result = await plan(
      'Eve',
      `collections/pages/${doc.id}`,
      { title: 'Mine', body: 'Text' },
      { publishAt: SOON, token: doc.updatedAt }
    );
    expect(result.status).toBe(409);
    expect(result.data.intent).toBe('schedule');
    expect(summary(result.data.conflict.schedule)).toEqual([`en unpublish ${LATER}`]);
    expect(
      await cms.findSchedule({ collection: 'pages', id: doc.id, user: users.Ada })
    ).toHaveLength(1);
  });
});

describe('publishing by hand', () => {
  beforeEach(() => setup());

  test('publish and unpublish return what is still planned', async () => {
    const doc = await make();
    const path = `collections/pages/${doc.id}`;
    await plan(
      'Ada',
      path,
      { body: 'Text' },
      { publishAt: SOON, unpublishAt: LATER, scope: 'all' }
    );
    const published = await plan('Ada', path, { body: 'Text' }, { intent: 'publish' });
    expect(published.publication.statuses.en).toBe('published');
    expect(summary(published.schedule)).toEqual([
      `ar publish ${SOON}`,
      `ar unpublish ${LATER}`,
      `en unpublish ${LATER}`
    ]);
    const unpublished = await run('unpublish', 'Ada', path, { _locale: 'en' });
    expect(unpublished.publication.statuses.en).toBe('draft');
    expect(summary(unpublished.schedule)).toEqual([`ar publish ${SOON}`, `ar unpublish ${LATER}`]);
    const all = await plan('Ada', path, { body: 'Text' }, { intent: 'publishAll' });
    expect(summary(all.schedule)).toEqual([`ar unpublish ${LATER}`]);
  });

  test('a refused publish returns the schedule too', async () => {
    const doc = await create('pages', { title: 'No body' });
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      publishAt: SOON,
      user: users.Ada
    });
    const result = await plan(
      'Ada',
      `collections/pages/${doc.id}`,
      { title: 'x' },
      { intent: 'publishAll' }
    );
    expect(result.status).toBe(400);
    expect(result.data.schedule).toHaveLength(1);
  });

  test('without scheduling the schedule is null', async () => {
    const post = await make('posts');
    const result = await plan(
      'Ada',
      `collections/posts/${post.id}`,
      { body: 'Text' },
      { intent: 'publish' }
    );
    expect(result.schedule).toBeNull();
    expect(
      (await run('unpublish', 'Ada', `collections/posts/${post.id}`, { _locale: 'en' })).schedule
    ).toBeNull();
  });

  test('the global unpublish returns it', async () => {
    await plan(
      'Ada',
      'globals/banner',
      { body: 'Text' },
      { publishAt: SOON, unpublishAt: LATER, token: '' }
    );
    const result = await run('unpublish', 'Ada', 'globals/banner', { _scope: 'all' });
    expect(summary(result.schedule)).toEqual([`en publish ${SOON}`]);
  });
});

describe('?/unschedule', () => {
  beforeEach(() => setup());

  test.each([
    ['publish', [`ar publish ${SOON}`, `ar unpublish ${LATER}`, `en unpublish ${LATER}`]],
    ['unpublish', [`ar publish ${SOON}`, `ar unpublish ${LATER}`, `en publish ${SOON}`]],
    ['both', [`ar publish ${SOON}`, `ar unpublish ${LATER}`]]
  ])('_kind=%s cancels in one language', async (kind, left) => {
    const doc = await make();
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'all',
      publishAt: SOON,
      unpublishAt: LATER,
      user: users.Ada
    });
    const result = await run('unschedule', 'Eve', `collections/pages/${doc.id}`, {
      _kind: kind,
      _scope: 'one',
      _locale: 'en'
    });
    expect(Object.keys(result).sort()).toEqual(['action', 'schedule']);
    expect(result.action).toBe('unschedule');
    expect(summary(result.schedule)).toEqual(left);
  });

  test('every language of a global', async () => {
    await plan(
      'Ada',
      'globals/banner',
      { body: 'Text' },
      { publishAt: SOON, scope: 'all', token: '' }
    );
    const result = await run('unschedule', 'Eve', 'globals/banner', {
      _kind: 'both',
      _scope: 'all'
    });
    expect(result.schedule).toEqual([]);
  });

  test('is refused without the right, a known kind or scheduling', async () => {
    const doc = await make();
    await cms.schedule({
      collection: 'pages',
      id: doc.id,
      locale: 'en',
      publishAt: SOON,
      user: users.Ada
    });
    const path = `collections/pages/${doc.id}`;
    expect((await run('unschedule', 'Vic', path, { _kind: 'both' })).status).toBe(403);
    expect((await run('unschedule', 'Ada', path, { _kind: 'all' })).status).toBe(400);
    expect(
      (await run('unschedule', 'Ada', 'collections/pages/create', { _kind: 'both' })).status
    ).toBe(404);
    const post = await make('posts');
    expect(
      (await run('unschedule', 'Ada', `collections/posts/${post.id}`, { _kind: 'both' })).status
    ).toBe(400);
    expect(
      await cms.findSchedule({ collection: 'pages', id: doc.id, user: users.Ada })
    ).toHaveLength(1);
  });
});

describe('a site without localization', () => {
  beforeEach(() => setup({ localized: false }));

  test('plans, lists and cancels with a null locale', async () => {
    const doc = await make();
    const path = `collections/pages/${doc.id}`;
    const result = await plan('Eve', path, { body: 'Text' }, { publishAt: SOON, locale: '' });
    expect(result.schedule).toMatchObject([
      { locale: null, action: 'publish', at: SOON, authorName: 'Eve' }
    ]);
    expect(result.publication.statuses).toEqual({ '*': 'draft' });
    expect((await view('Eve', 'collections/pages')).schedules).toEqual({
      [doc.id]: { publishAt: SOON, unpublishAt: null, failed: false }
    });
    const all = await plan(
      'Eve',
      path,
      { body: 'Text' },
      { unpublishAt: LATER, scope: 'all', locale: '' }
    );
    expect(summary(all.schedule)).toEqual([`null publish ${SOON}`, `null unpublish ${LATER}`]);
    expect(
      (await run('unschedule', 'Eve', path, { _kind: 'both', _scope: 'all' })).schedule
    ).toEqual([]);
  });
});
