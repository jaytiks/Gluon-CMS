import { describe, test, expect, afterEach } from 'vitest';
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { createCMS } from '../src/index.js';
import { load } from '../src/admin/load.js';
import { actions } from '../src/admin/actions.js';
import { parseAdminPath, safeRedirect } from '../src/admin/shared/paths.js';
import { versionDiff } from '../src/admin/publication.js';
import { previewToken } from '../src/http/preview.js';
import { ADMIN_LANGUAGES, setAdminLanguage, t, tm } from '../src/ui/i18n.js';
import { ar } from '../src/ui/i18n-ar.js';
import { messageAr } from '../src/ui/messages-ar.js';
import { PASSWORD, TEST_SECRET, anyone, isEditor, para, testAdapter } from './fixtures.js';

/**
 * The admin panel's drafts, versions, live preview and language features, tested through the
 * same `load`, form actions and `handle` a SvelteKit app uses.
 */

/** @type {any} */
let cms;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';
const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));

async function setup() {
  cms = await createCMS({
    secret: TEST_SECRET,
    db: testAdapter(),
    localization: { locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }], defaultLocale: 'en' },
    collections: [
      {
        slug: 'users',
        auth: { password: { hashCost: 2 ** 14 } },
        access: { read: anyone, create: isAdmin, update: isAdmin, delete: isAdmin },
        fields: [
          { name: 'name', type: 'text' },
          { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor', 'viewer'] }
        ]
      },
      {
        slug: 'pages',
        versions: { drafts: true },
        admin: {
          livePreview: { url: ({ data, locale }) => `${locale === 'ar' ? '/ar' : ''}/pages/${data.slug}`, breakpoints: [{ label: 'Mobile', width: 375 }] }
        },
        access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
        fields: [
          { name: 'title', type: 'text', required: true, localized: true },
          { name: 'slug', type: 'text', required: true },
          { name: 'body', type: 'richText', localized: true },
          { name: 'items', type: 'array', fields: [{ name: 'label', type: 'text' }] }
        ]
      }
    ],
    globals: [{ slug: 'banner', versions: { drafts: true }, access: { read: anyone, update: isEditor }, fields: [{ name: 'message', type: 'text', localized: true }] }]
  });
  for (const [email, roles] of [
    ['ada@example.com', ['admin']],
    ['vic@example.com', ['viewer']]
  ]) {
    await cms.create({ collection: 'users', data: { email, roles, name: email.split('@')[0], password: PASSWORD }, overrideAccess: true });
  }
}

/** @param {string} email */
async function session(email) {
  const { token } = await cms.login({ collection: 'users', email, password: PASSWORD });
  return token;
}

/**
 * A stand-in RequestEvent run through `cms.handle`.
 * @param {string} pathname  full path, e.g. /admin/collections/pages
 * @param {{ cookies?: Record<string, string>, form?: Record<string, string>, html?: string }} [o]
 */
async function request(pathname, o = {}) {
  const url = new URL(`${ORIGIN}${pathname}`);
  const jar = { ...(o.cookies ?? {}) };
  /** @type {Record<string, string>} */
  const headers = {};
  const cookieHeader = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  if (cookieHeader) headers.cookie = cookieHeader;
  let body;
  if (o.form) {
    headers.origin = ORIGIN;
    body = new FormData();
    for (const [k, v] of Object.entries(o.form)) body.set(k, v);
  }
  /** @type {{ name: string, value: string, opts: any }[]} */
  const set = [];
  const e = {
    url,
    params: { path: pathname.replace(/^\/admin\/?/, '').split('?')[0] },
    request: new Request(url, { method: o.form ? 'POST' : 'GET', headers, body }),
    locals: /** @type {any} */ ({}),
    cookies: {
      get: (/** @type {string} */ name) => jar[name],
      set: (name, value, opts) => set.push({ name, value, opts }),
      delete: (name, opts) => set.push({ name, value: '', opts: { ...opts, maxAge: 0 } })
    },
    getClientAddress: () => '10.0.0.7',
    set
  };
  let html = null;
  const response = await cms.handle({
    event: e,
    resolve: async (_event, opts) => {
      html = opts?.transformPageChunk ? await opts.transformPageChunk({ html: o.html ?? '<html lang="%gluon.lang%" dir="%gluon.dir%">', done: true }) : null;
      return new Response('ok');
    }
  });
  return { event: e, response, html };
}

async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isRedirect(err)) return { redirect: err.location, status: err.status };
    throw err;
  }
}

const adminCookie = async () => ({ gluon_session: await session('ada@example.com') });

describe('history URLs', () => {
  test('versions and a version, for documents and globals', () => {
    expect(parseAdminPath('collections/pages/1/versions')).toEqual({ view: 'versions', collection: 'pages', id: '1' });
    expect(parseAdminPath('collections/pages/1/versions/9')).toEqual({ view: 'version', collection: 'pages', id: '1', versionId: '9' });
    expect(parseAdminPath('globals/banner/versions')).toEqual({ view: 'versions', global: 'banner' });
    expect(parseAdminPath('globals/banner/versions/9')).toEqual({ view: 'version', global: 'banner', versionId: '9' });
    expect(parseAdminPath('collections/pages/create/versions').view).toBe('notFound');
  });

  test('the language switch may go back to the sign-in pages, nothing else changes', () => {
    expect(safeRedirect('/admin/login', '/admin')).toBe('/admin');
    expect(safeRedirect('/admin/login', '/admin', { allowPublic: true })).toBe('/admin/login');
    expect(safeRedirect('/admin/logout', '/admin', { allowPublic: true })).toBe('/admin');
    expect(safeRedirect('https://evil.example/', '/admin', { allowPublic: true })).toBe('/admin');
  });
});

describe('drafts in the admin panel', () => {
  test('save draft, publish one language, publish all, unpublish', async () => {
    await setup();
    const cookies = await adminCookie();
    const save = async (path, data, intent, locale = 'en') => {
      const { event } = await request(`/admin/${path}`, { cookies, form: { _data: JSON.stringify(data), _locale: locale, _intent: intent } });
      return actions.save(event);
    };

    const created = await save('collections/pages/create', { title: 'About', slug: 'about' }, 'draft');
    expect(created.created).toBe(true);
    expect(created.publication.statuses).toEqual({ en: 'draft', ar: 'draft' });
    const id = created.id;
    expect((await cms.find({ collection: 'pages' })).totalDocs).toBe(0);

    const published = await save(`collections/pages/${id}`, { title: 'About', slug: 'about' }, 'publish');
    expect(published.publication.statuses).toEqual({ en: 'published', ar: 'draft' });

    const changed = await save(`collections/pages/${id}`, { title: 'About us', slug: 'about' }, 'draft');
    expect(changed.publication.statuses.en).toBe('changed');
    expect(changed.publication.sharedChanged).toEqual([]);
    const shared = await save(`collections/pages/${id}`, { title: 'About us', slug: 'about-us' }, 'draft');
    expect(shared.publication.sharedChanged).toEqual(['slug']);

    // Publishing every language: Arabic has no title, so the draft is saved but nothing is published.
    const all = await save(`collections/pages/${id}`, { title: 'About us', slug: 'about-us' }, 'publishAll');
    expect(isActionFailure(all)).toBe(true);
    expect(all.data.saved).toBe(true);
    expect(all.data.errors).toEqual([expect.objectContaining({ path: 'title', locale: 'ar' })]);
    expect((await cms.findByID({ collection: 'pages', id })).title).toBe('About');

    await save(`collections/pages/${id}`, { title: 'حول', slug: 'about-us' }, 'draft', 'ar');
    const allOk = await save(`collections/pages/${id}`, { title: 'About us', slug: 'about-us' }, 'publishAll');
    expect(allOk.publication.statuses).toEqual({ en: 'published', ar: 'published' });

    const { event } = await request(`/admin/collections/pages/${id}`, { cookies, form: { _locale: 'ar', _scope: 'one' } });
    const un = await actions.unpublish(event);
    expect(un.publication.statuses).toEqual({ en: 'published', ar: 'draft' });
    const { event: all2 } = await request(`/admin/collections/pages/${id}`, { cookies, form: { _locale: 'en', _scope: 'all' } });
    expect((await actions.unpublish(all2)).publication.statuses).toEqual({ en: 'draft', ar: 'draft' });
  });

  test('the edit view loads the latest draft with its status, history link and preview', async () => {
    await setup();
    const doc = await cms.create({ collection: 'pages', data: { title: 'Live', slug: 'live' }, overrideAccess: true });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Next' }, draft: true, overrideAccess: true });

    const { event } = await request(`/admin/collections/pages/${doc.id}?locale=ar`, { cookies: await adminCookie() });
    const data = await load(event);
    expect(data.doc.title).toBe(null);
    const en = await load((await request(`/admin/collections/pages/${doc.id}`, { cookies: await adminCookie() })).event);
    expect(en.doc.title).toBe('Next');
    expect(en.publication.statuses).toEqual({ en: 'changed', ar: 'draft' });
    expect(en.canReadVersions).toBe(true);
    expect(en.preview).toEqual({ url: '/pages/live', breakpoints: [{ label: 'Mobile', width: 375 }], interval: 800 });
    expect(data.preview.url).toBe('/ar/pages/live');
    expect(en.gluon.config.collections.find((c) => c.slug === 'pages').versions).toEqual({ drafts: true, autosave: null, livePreview: true });

    // A user who may read but not update sees what is published, without drafts or history.
    const viewer = await load((await request(`/admin/collections/pages/${doc.id}`, { cookies: { gluon_session: await session('vic@example.com') } })).event);
    expect(viewer.doc.title).toBe('Live');
    expect(viewer.publication).toBe(null);
    expect(viewer.canReadVersions).toBe(false);
    const history = await load((await request(`/admin/collections/pages/${doc.id}/versions`, { cookies: { gluon_session: await session('vic@example.com') } })).event);
    expect(history.view).toBe('noAccess');
  });

  test('the list shows drafts with their status and filters by it', async () => {
    await setup();
    await cms.create({ collection: 'pages', data: { title: 'Draft', slug: 'd' }, draft: true, overrideAccess: true });
    await cms.create({ collection: 'pages', data: { title: 'Live', slug: 'l' }, overrideAccess: true });
    const cookies = await adminCookie();
    const list = await load((await request('/admin/collections/pages', { cookies })).event);
    expect(list.result.docs.map((d) => [d.title, d._status]).sort()).toEqual([
      ['Draft', 'draft'],
      ['Live', 'published']
    ]);
    const drafts = await load((await request('/admin/collections/pages?where[_status][equals]=draft', { cookies })).event);
    expect(drafts.result.docs.map((d) => d.title)).toEqual(['Draft']);
  });
});

describe('version history', () => {
  test('lists versions, compares one with the current draft and restores it', async () => {
    await setup();
    const cookies = await adminCookie();
    const doc = await cms.create({ collection: 'pages', data: { title: 'One', slug: 'one', items: [{ label: 'a' }] }, overrideAccess: true });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Two', items: [{ label: 'b' }], body: para('Hello') }, draft: true, overrideAccess: true });

    const list = await load((await request(`/admin/collections/pages/${doc.id}/versions`, { cookies })).event);
    expect(list.view).toBe('versions');
    expect(list.result.docs.map((v) => v.status)).toEqual(['draft', 'published']);
    expect(Object.values(list.authors)).toEqual([]);
    const first = list.result.docs[1];

    const view = await load((await request(`/admin/collections/pages/${doc.id}/versions/${first.id}`, { cookies })).event);
    expect(view.view).toBe('version');
    expect(view.diff).toEqual([
      { path: 'title', before: { text: 'One' }, after: { text: 'Two' }, edited: false },
      { path: 'body', before: { text: '' }, after: { text: 'Hello' }, edited: false },
      { path: 'items', before: { rows: 1 }, after: { rows: 1 }, edited: true }
    ]);
    expect(view.canRestore).toBe(true);

    // A version id with another document's id in the URL is not found.
    const other = await cms.create({ collection: 'pages', data: { title: 'Other', slug: 'other' }, overrideAccess: true });
    expect((await load((await request(`/admin/collections/pages/${other.id}/versions/${first.id}`, { cookies })).event)).view).toBe('notFound');
    const wrong = await actions.restore((await request(`/admin/collections/pages/${other.id}/versions/${first.id}`, { cookies, form: {} })).event);
    expect(isActionFailure(wrong)).toBe(true);

    const restored = await actions.restore((await request(`/admin/collections/pages/${doc.id}/versions/${first.id}`, { cookies, form: {} })).event);
    expect(restored).toEqual({ action: 'restore', restored: true, href: `/admin/collections/pages/${doc.id}` });
    expect((await cms.findByID({ collection: 'pages', id: doc.id, draft: true, overrideAccess: true })).title).toBe('One');
  });

  test('the diff skips fields that did not change and names linked documents', () => {
    const fields = [
      { name: 'a', type: 'text' },
      { name: 'g', type: 'group', fields: [{ name: 'x', type: 'number' }] },
      { name: 'ref', type: 'relationship', relationTo: 'tags' },
      { name: 'secret', type: 'text', hidden: true }
    ];
    const titles = { 't1': 'Water', 't2': 'Salt' };
    const diff = versionDiff(fields, { a: 'same', g: { x: 1 }, ref: 't1', secret: 'a' }, { a: 'same', g: { x: 2 }, ref: 't2', secret: 'b' }, (_s, id) => titles[id] ?? null);
    expect(diff).toEqual([
      { path: 'g.x', before: { text: '1' }, after: { text: '2' }, edited: false },
      { path: 'ref', before: { text: 'Water' }, after: { text: 'Salt' }, edited: false }
    ]);
  });
});

describe('live preview', () => {
  test('the preview cookie shows drafts to the signed-in editor only', async () => {
    await setup();
    const doc = await cms.create({ collection: 'pages', data: { title: 'Live', slug: 'live' }, overrideAccess: true });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'Draft title' }, draft: true, overrideAccess: true });
    const cookies = await adminCookie();

    const { event } = await request(`/admin/collections/pages/${doc.id}`, { cookies, form: {} });
    expect(await actions.preview(event)).toEqual({ action: 'preview', on: true });
    const set = event.set.find((c) => c.name === 'gluon_preview');
    expect(set.opts).toMatchObject({ httpOnly: true, sameSite: 'strict', path: '/', maxAge: 3600 });

    const page = await request('/pages/live', { cookies: { ...cookies, gluon_preview: set.value } });
    expect(page.event.locals.preview).toBe(true);
    expect((await page.event.locals.cms.find({ collection: 'pages' })).docs[0].title).toBe('Draft title');
    expect(page.response.headers.get('cache-control')).toBe('private, no-store');
    expect(page.response.headers.get('content-security-policy')).toBe("frame-ancestors 'self'");

    // The cookie alone, or with another session, shows what is published.
    const alone = await request('/pages/live', { cookies: { gluon_preview: set.value } });
    expect(alone.event.locals.preview).toBe(false);
    expect((await alone.event.locals.cms.find({ collection: 'pages' })).docs[0].title).toBe('Live');
    const other = await request('/pages/live', { cookies: { gluon_session: await session('vic@example.com'), gluon_preview: set.value } });
    expect(other.event.locals.preview).toBe(false);

    // A user without readVersions in preview mode quietly gets the published content.
    const tokenForViewer = await session('vic@example.com');
    const viewer = await request('/pages/live', { cookies: { gluon_session: tokenForViewer } });
    const previewViewer = await request('/pages/live', {
      cookies: { gluon_session: tokenForViewer, gluon_preview: previewToken(cms, (await sessionId(viewer.event))) }
    });
    expect(previewViewer.event.locals.preview).toBe(true);
    expect((await previewViewer.event.locals.cms.find({ collection: 'pages' })).docs[0].title).toBe('Live');

    const { event: end } = await request(`/admin/collections/pages/${doc.id}`, { cookies, form: {} });
    await actions.endPreview(end);
    expect(end.set.find((c) => c.name === 'gluon_preview').opts.maxAge).toBe(0);
  });
});

/** The session id behind a request (as the handle saw it). */
async function sessionId(event) {
  const { authenticate } = await import('../src/http/authenticate.js');
  const auth = await authenticate(cms, event.request);
  return auth.session.id;
}

describe('languages', () => {
  test('the interface language comes from a cookie, set by the language action', async () => {
    await setup();
    const { event } = await request('/admin/login', { form: { lang: 'ar', redirect: '/admin/login' } });
    const result = await run(() => actions.language(event));
    expect(result).toEqual({ redirect: '/admin/login', status: 303 });
    expect(event.set[0]).toMatchObject({ name: 'gluon_admin_lang', value: 'ar', opts: { path: '/admin', httpOnly: true } });
    const bad = await actions.language((await request('/admin/login', { form: { lang: 'fr' } })).event);
    expect(isActionFailure(bad)).toBe(true);

    const page = await request('/admin/login', { cookies: { gluon_admin_lang: 'ar' } });
    expect(page.html).toBe('<html lang="ar" dir="rtl">');
    expect((await load(page.event)).gluon.lang).toBe('ar');
    const english = await request('/admin/login');
    expect(english.html).toBe('<html lang="en" dir="ltr">');
    expect((await load(english.event)).gluon.lang).toBe('en');
  });

  test('site pages take their locale from the URL and read in it by default', async () => {
    await setup();
    const doc = await cms.create({ collection: 'pages', data: { title: 'Hello', slug: 'hello' }, overrideAccess: true });
    await cms.update({ collection: 'pages', id: doc.id, data: { title: 'مرحبا' }, locale: 'ar', overrideAccess: true });

    const arabic = await request('/ar/pages/hello');
    expect(arabic.event.locals.locale).toBe('ar');
    expect(arabic.html).toBe('<html lang="ar" dir="rtl">');
    expect((await arabic.event.locals.cms.find({ collection: 'pages' })).docs[0].title).toBe('مرحبا');
    expect((await arabic.event.locals.cms.find({ collection: 'pages', locale: 'en' })).docs[0].title).toBe('Hello');

    const english = await request('/pages/hello');
    expect(english.event.locals.locale).toBe('en');
    expect(english.html).toBe('<html lang="en" dir="ltr">');
    expect((await english.event.locals.cms.find({ collection: 'pages' })).docs[0].title).toBe('Hello');

    const api = await request('/api/pages');
    expect(api.event.locals.locale).toBe(null);
  });

  test('admin.language must be a language the panel is translated into', async () => {
    await expect(createCMS({ db: testAdapter(), admin: { language: 'fr' }, collections: [] })).rejects.toThrow(/admin\.language/);
  });

  test('every interface text has an Arabic translation', async () => {
    setAdminLanguage('en');
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/ui/i18n.js', import.meta.url), 'utf8');
    const keys = [...src.slice(src.indexOf('const en = {'), src.indexOf('\n};')).matchAll(/^  (\w+):/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(250);
    expect(keys.filter((k) => !(k in ar))).toEqual([]);
    expect(Object.keys(ar).filter((k) => !keys.includes(k))).toEqual([]);
    expect(Object.values(ar).filter((v) => /[٠-٩]/.test(v))).toEqual([]);
  });

  test('t() and messages in Arabic', () => {
    try {
      setAdminLanguage('ar');
      expect(t('save')).toBe('حفظ');
      // English values are isolated so they do not mix with the Arabic around them.
      expect(t('createX', { x: 'Page' })).toBe('إنشاء \u2068Page\u2069');
      expect(t('createX', { x: 'صفحة' })).toBe('إنشاء صفحة');
      expect(tm('This field is required.')).toBe('هذا الحقل مطلوب.');
      expect(tm('Must be at least 3 characters.')).toBe('الحد الأدنى لعدد الأحرف: 3.');
      expect(tm('"x" is not one of the options.')).toBe('«x» ليس من الخيارات المتاحة.');
      expect(tm('A message from a site hook.')).toBe('A message from a site hook.');
      expect(messageAr('Too many attempts. Try again in 1 minute.')).toContain('1');
      setAdminLanguage('fr');
      expect(t('save')).toBe('Save');
      expect(tm('This field is required.')).toBe('This field is required.');
      expect(ADMIN_LANGUAGES.map((l) => l.code)).toEqual(['en', 'ar']);
    } finally {
      setAdminLanguage('en');
    }
  });
});
