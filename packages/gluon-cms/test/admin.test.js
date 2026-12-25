import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { makeCMS, authSiteConfig, seedUser, PASSWORD, isAdmin } from './fixtures.js';
import { load } from '../src/admin/load.js';
import { actions } from '../src/admin/actions.js';
import { getClientConfig } from '../src/admin/client-config.js';
import { fieldPermissions } from '../src/admin/permissions.js';
import { readListQuery } from '../src/admin/list-query.js';
import { parseAdminPath, safeRedirect, adminHref } from '../src/admin/shared/paths.js';
import { evaluateCondition } from '../src/admin/shared/conditions.js';
import { labelText, slugify } from '../src/admin/shared/labels.js';
import * as client from '../src/client.js';
import { installBridge, removeBridge } from '../src/refresh/bridge.js';
import { setLogOutput } from '../src/logging/logger.js';
import { setAdminLanguage, t } from '../src/ui/i18n.js';
import { messageAr } from '../src/ui/messages-ar.js';

/** @type {any} */
let cms;
/** @type {any[]} */
let outbox;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';

async function setup(options) {
  const built = authSiteConfig(options);
  outbox = built.outbox;
  cms = await makeCMS(built.config);
}

/**
 * A stand-in for SvelteKit's RequestEvent, run through `cms.handle` so `locals` is set the same
 * way as in an app.
 * @param {string} path  admin path after /admin/
 * @param {{ cookie?: string, form?: Record<string, string>, origin?: string | null, search?: string, headers?: Record<string, string> }} [o]
 */
async function event(path, o = {}) {
  const url = new URL(`${ORIGIN}/admin/${path}${o.search ?? ''}`);
  /** @type {Record<string, string>} */
  const headers = { ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  let body;
  if (o.form) {
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    if (origin) headers.origin = origin;
    body = new FormData();
    for (const [k, v] of Object.entries(o.form)) body.set(k, v);
  }
  const cookies = [];
  const e = {
    url,
    params: { path },
    request: new Request(url, { method: o.form ? 'POST' : 'GET', headers, body }),
    locals: /** @type {any} */ ({}),
    cookies: { set: (name, value, opts) => cookies.push({ name, value, opts }) },
    getClientAddress: () => '10.0.0.7',
    setCookies: cookies
  };
  await cms.handle({ event: e, resolve: async () => new Response('ok') });
  return e;
}

/** Run a function that may throw a SvelteKit redirect and return either its result or the redirect. */
async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isRedirect(err)) return { redirect: err.location, status: err.status };
    throw err;
  }
}

async function cookieFor(email, password = PASSWORD) {
  const { token } = await cms.login({ collection: 'users', email, password });
  return `gluon_session=${token}`;
}

async function admin() {
  await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' });
  return cookieFor('ada@example.com');
}

describe('admin paths', () => {
  test('views from URLs', () => {
    expect(parseAdminPath('')).toEqual({ view: 'dashboard' });
    expect(parseAdminPath('login')).toEqual({ view: 'login' });
    expect(parseAdminPath('reset/abc')).toEqual({ view: 'reset', token: 'abc' });
    expect(parseAdminPath('collections/posts')).toEqual({ view: 'list', collection: 'posts' });
    expect(parseAdminPath('collections/posts/create')).toEqual({ view: 'edit', collection: 'posts', id: null });
    expect(parseAdminPath('collections/posts/42')).toEqual({ view: 'edit', collection: 'posts', id: '42' });
    expect(parseAdminPath('globals/navigation')).toEqual({ view: 'global', global: 'navigation' });
    expect(parseAdminPath('collections/posts/1/2').view).toBe('notFound');
    expect(parseAdminPath('nope').view).toBe('notFound');
    expect(adminHref('/admin', 'collections', 'a b')).toBe('/admin/collections/a%20b');
  });

  test('redirects after sign-in stay inside the admin panel', () => {
    expect(safeRedirect('/admin/collections/posts?sort=title', '/admin')).toBe('/admin/collections/posts?sort=title');
    for (const bad of ['//evil.example/x', 'https://evil.example/', '/\\evil.example', '/site', '/administrator', '/admin/login', '/admin/reset/x', null, 42]) {
      expect(safeRedirect(bad, '/admin')).toBe('/admin');
    }
  });
});

describe('admin helpers', () => {
  test('conditions', () => {
    const data = { kind: 'external', tags: ['a'], n: 0 };
    expect(evaluateCondition(undefined, data)).toBe(true);
    expect(evaluateCondition({ field: 'kind', equals: 'external' }, data)).toBe(true);
    expect(evaluateCondition({ field: 'kind', notEquals: 'external' }, data)).toBe(false);
    expect(evaluateCondition({ field: 'kind', in: ['internal', 'external'] }, data)).toBe(true);
    expect(evaluateCondition({ field: 'missing', exists: false }, data)).toBe(true);
    expect(evaluateCondition({ field: 'n', exists: true }, data)).toBe(true);
    expect(evaluateCondition({ or: [{ field: 'kind', equals: 'x' }, { field: 'n', equals: 0 }] }, data)).toBe(true);
    expect(evaluateCondition({ and: [{ field: 'kind', equals: 'external' }, { field: 'n', equals: 1 }] }, data)).toBe(false);
  });

  test('labels and slugs', () => {
    expect(labelText({ en: 'Water', ar: 'ماء' }, 'ar')).toBe('ماء');
    expect(labelText({ ar: 'ماء' }, 'en', 'fallback')).toBe('ماء');
    expect(labelText(undefined, 'en', 'fallback')).toBe('fallback');
    expect(slugify('  Café — Water & pH 7.5! ')).toBe('cafe-water-ph-7-5');
    expect(slugify('مياه')).toBe('');
    expect(slugify('a'.repeat(300))).toHaveLength(200);
  });

  test('the client entry point is browser-safe and shares the server validators', async () => {
    expect(Object.keys(client)).toEqual(expect.arrayContaining(['evaluateCondition', 'labelText', 'slugify', 'validateValue', 'validators', 'richTextToHTML', 'srcset']));
    // Follow every import from the client entry: none may reach Node built-ins or packages.
    const { readFile } = await import('node:fs/promises');
    const { dirname, resolve } = await import('node:path');
    const seen = new Set();
    const visit = async (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = await readFile(file, 'utf8');
      for (const [, spec] of source.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
        expect(spec.startsWith('.'), `${file} imports ${spec}`).toBe(true);
        await visit(resolve(dirname(file), spec));
      }
    };
    await visit(resolve(import.meta.dirname, '../src/client.js'));
    expect(seen.size).toBeGreaterThan(3);
    expect(client.validateValue({ type: 'number', name: 'n', max: 5 }, 9)).toMatch(/at most 5/);
  });
});

describe('client config', () => {
  test('carries what the panel needs and nothing executable', async () => {
    await setup();
    const c = getClientConfig(cms.config);
    expect(getClientConfig(cms.config)).toBe(c);
    expect(JSON.stringify(c)).not.toMatch(/function|=>/);
    const products = c.collections.find((x) => x.slug === 'products');
    expect(products.admin.useAsTitle).toBe('name');
    expect(products.admin.defaultColumns[0]).toBe('name');
    expect(products.admin.defaultColumns.at(-1)).toBe('updatedAt');
    expect(products.admin.pagination).toEqual({ defaultLimit: 25, limits: [10, 25, 50, 100] });
    const status = products.fields.find((f) => f.name === 'status');
    expect(status).toMatchObject({ type: 'select', defaultValue: 'draft' });
    expect(c.collections.find((x) => x.slug === 'users').auth.password.minLength).toBe(12);
    // A hidden field is not sent to the browser.
    expect(products.fields.some((f) => f.system)).toBe(true);
  });
});

describe('list query', () => {
  test('reads search, filters, sort and pagination from the URL', async () => {
    await setup();
    const entity = cms.model.collections.get('products').config;
    const clientCol = getClientConfig(cms.config).collections.find((x) => x.slug === 'products');
    const q = (s) => readListQuery(new URL(`${ORIGIN}/admin/collections/products?${s}`), entity, clientCol);

    const a = q('q=still&where[ph][greater_than]=7&where[range][equals]=still&sort=-ph&page=2&limit=50');
    expect(a).toMatchObject({ q: 'still', page: 2, limit: 50, sort: '-ph', error: null });
    expect(a.filters).toHaveLength(2);
    expect(a.where.and).toHaveLength(3);

    expect(q('page=-3&limit=7')).toMatchObject({ page: 1, limit: 25 });
    expect(q('sort=minerals').sort).not.toBe('minerals');
    // Only the flat AND form the filter editor can show; unknown fields are refused by find().
    expect(q('where[or][0][ph][equals]=1').error).toBe('Filters are not valid.');
    expect(q('where[ph][in][]=1').error).toBe('Filters are not valid.');
    expect(q(Array.from({ length: 21 }, (_, i) => `where[f${i}][equals]=1`).join('&')).error).toBe('Use at most 20 filters.');
  });
});

describe('field permissions', () => {
  test('per field and nested path, for create and update', async () => {
    await setup();
    const editor = await seedUser(cms, { roles: ['editor'] });
    const fields = cms.model.collections.get('users').config.fields;
    const p = await fieldPermissions(fields, { cms, user: { ...editor, collection: 'users' }, doc: null, operation: 'update' });
    expect(p.roles).toEqual({ read: true, write: false });
    expect(p.salary.read).toBe(false);
    // Only fields with their own access rules are listed; the rest follow the document.
    expect(p.name).toBeUndefined();
    const pa = await fieldPermissions(fields, { cms, user: { roles: ['admin'], collection: 'users' }, doc: null, operation: 'update' });
    expect(pa.roles.write).toBe(true);
    expect(isAdmin({ user: { roles: ['admin'] } })).toBe(true);
  });
});

describe('admin load', () => {
  test('an empty site sends everyone to create the first account', async () => {
    await setup();
    expect(await run(async () => load(await event('')))).toEqual({ redirect: '/admin/create-first-user', status: 303 });
    const first = await load(await event('create-first-user'));
    expect(first.view).toBe('firstUser');
    expect(first.gluon.user).toBeNull();
  });

  test('signed-out visitors go to the login page with a way back', async () => {
    await setup();
    await seedUser(cms);
    const r = await run(async () => load(await event('collections/products', { search: '?sort=name' })));
    expect(r.redirect).toBe(`/admin/login?redirect=${encodeURIComponent('/admin/collections/products?sort=name')}`);
    expect((await load(await event('login'))).view).toBe('login');
    expect((await run(async () => load(await event('create-first-user')))).redirect).toBe('/admin/login');
  });

  test('signed-in views, permissions and not-found', async () => {
    await setup();
    const cookie = await admin();
    const dash = await load(await event('', { cookie }));
    expect(dash.view).toBe('dashboard');
    expect(dash.gluon.user).toMatchObject({ email: 'ada@example.com', title: 'Ada' });
    expect(dash.gluon.permissions.collections.products).toEqual({ read: true, create: true, update: true, delete: true, readVersions: false });
    expect(dash.gluon.permissions.globals['site-settings']).toEqual({ read: true, update: true, readVersions: false });

    expect((await run(async () => load(await event('login', { cookie })))).redirect).toBe('/admin');
    expect((await load(await event('collections/nope', { cookie }))).view).toBe('notFound');
    expect((await load(await event('collections/products/does-not-exist', { cookie }))).view).toBe('notFound');

    await cms.create({ collection: 'products', data: { name: 'Still', slug: 'still', ph: 7.2 }, overrideAccess: true });
    const list = await load(await event('collections/products', { cookie, search: '?where[ph][greater_than]=7' }));
    expect(list.result.totalDocs).toBe(1);
    const bad = await load(await event('collections/products', { cookie, search: '?where[nope][equals]=1' }));
    expect(bad.result).toBeNull();
    expect(bad.error).toBeTruthy();
  });

  test('editors see only what access control allows', async () => {
    await setup();
    await seedUser(cms, { roles: ['editor'] });
    const cookie = await cookieFor('sara@example.com');
    const dash = await load(await event('', { cookie }));
    expect(dash.gluon.permissions.collections.users).toEqual({ read: true, create: false, update: true, delete: false, readVersions: false });
    expect(dash.gluon.permissions.globals['site-settings'].update).toBe(false);
    expect((await load(await event('collections/users/create', { cookie }))).view).toBe('noAccess');

    const ada = await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' });
    const other = await load(await event(`collections/users/${ada.id}`, { cookie }));
    expect(other.docPermissions).toEqual({ update: false, delete: false });
    expect(other.account).toBeNull();
  });

  test('a user the admin access rule refuses gets "no access"', async () => {
    await setup();
    cms.model.collections.get('users').config.access.admin = ({ user }) => isAdmin({ user });
    await seedUser(cms, { roles: ['editor'] });
    const cookie = await cookieFor('sara@example.com');
    expect((await load(await event('', { cookie }))).view).toBe('noAccess');
    const res = await actions.save(await event('collections/products/create', { cookie, form: { _data: '{"name":"x"}' } }));
    expect(isActionFailure(res) && res.status).toBe(403);
  });
});

describe('admin actions', () => {
  test('login sets the cookie and redirects safely; a wrong password fails generically', async () => {
    await setup();
    await seedUser(cms);
    const ok = await event('login', { form: { email: 'sara@example.com', password: PASSWORD, redirect: '//evil.example' } });
    expect(await run(() => actions.login(ok))).toEqual({ redirect: '/admin', status: 303 });
    expect(ok.setCookies[0]).toMatchObject({ name: 'gluon_session', opts: { httpOnly: true, sameSite: 'lax', path: '/' } });

    const bad = await actions.login(await event('login', { form: { email: 'sara@example.com', password: 'nope nope nope' } }));
    expect(isActionFailure(bad) && bad.status).toBe(401);
    expect(bad.data).toMatchObject({ action: 'login', email: 'sara@example.com' });
  });

  test('cross-site posts are refused, even in development', async () => {
    await setup();
    await seedUser(cms);
    const r = await actions.login(await event('login', { form: { email: 'sara@example.com', password: PASSWORD }, origin: 'https://evil.example' }));
    expect(isActionFailure(r) && r.status).toBe(403);
    const r2 = await actions.login(
      await event('login', { form: { email: 'sara@example.com', password: PASSWORD }, origin: null, headers: { 'sec-fetch-site': 'cross-site' } })
    );
    expect(isActionFailure(r2) && r2.status).toBe(403);
  });

  test('first user: passwords must match, then the account is an admin session', async () => {
    await setup();
    const data = JSON.stringify({ name: 'Ada', email: 'ada@example.com', password: PASSWORD });
    const mismatch = await actions.firstUser(await event('create-first-user', { form: { _data: data, confirm: 'other' } }));
    expect(isActionFailure(mismatch) && mismatch.data.errors[0].path).toBe('confirm');
    const e = await event('create-first-user', { form: { _data: data, confirm: PASSWORD } });
    expect(await run(() => actions.firstUser(e))).toEqual({ redirect: '/admin', status: 303 });
    expect(e.setCookies).toHaveLength(1);
    expect(await cms.needsFirstUser()).toBe(false);
  });

  test('save creates, validates and updates through the Local API', async () => {
    await setup();
    const cookie = await admin();
    const bad = await actions.save(await event('collections/products/create', { cookie, form: { _data: JSON.stringify({ ph: 20 }) } }));
    expect(isActionFailure(bad) && bad.status).toBe(400);
    expect(bad.data.errors.map((e) => e.path).sort()).toEqual(['name', 'ph', 'slug']);

    const garbled = await actions.save(await event('collections/products/create', { cookie, form: { _data: '[1,2' } }));
    expect(isActionFailure(garbled) && garbled.status).toBe(400);

    const created = await actions.save(
      await event('collections/products/create', { cookie, form: { _data: JSON.stringify({ name: 'Still water', slug: 'still-water', ph: 7 }) } })
    );
    expect(created).toMatchObject({ saved: true, created: true, doc: { name: 'Still water', slug: 'still-water', status: 'draft' } });

    const ar = await actions.save(
      await event(`collections/products/${created.id}`, { cookie, form: { _data: JSON.stringify({ name: 'مياه' }), _locale: 'ar' } })
    );
    expect(ar.doc.name).toBe('مياه');
    expect((await cms.findByID({ collection: 'products', id: created.id, overrideAccess: true })).name).toBe('Still water');

    const global = await actions.save(await event('globals/site-settings', { cookie, form: { _data: JSON.stringify({ siteName: 'Gluon' }) } }));
    expect(global.doc.siteName).toBe('Gluon');
  });

  test('a signed-out save asks the editor to sign in again', async () => {
    await setup();
    await seedUser(cms);
    const r = await actions.save(await event('collections/products/create', { form: { _data: '{}' } }));
    expect(isActionFailure(r) && r.status).toBe(401);
    expect(r.data.signedOut).toBe(true);
  });

  test('delete, and deleting yourself signs you out', async () => {
    await setup();
    const cookie = await admin();
    const p = await cms.create({ collection: 'products', data: { name: 'Gone', slug: 'gone' }, overrideAccess: true });
    const r = await actions.delete(await event(`collections/products/${p.id}`, { cookie, form: {} }));
    expect(r).toMatchObject({ deleted: true, list: '/admin/collections/products' });

    const me = (await cms.find({ collection: 'users', where: { email: { equals: 'ada@example.com' } }, overrideAccess: true })).docs[0];
    const e = await event(`collections/users/${me.id}`, { cookie, form: {} });
    expect(await run(() => actions.delete(e))).toEqual({ redirect: '/admin/login', status: 303 });
    expect(e.setCookies[0].value).toBe('');
  });

  test('forgot and reset password', async () => {
    await setup();
    await seedUser(cms);
    const r = await actions.forgot(await event('forgot-password', { form: { email: 'sara@example.com' } }));
    expect(r).toEqual({ action: 'forgot', sent: true });
    const unknown = await actions.forgot(await event('forgot-password', { form: { email: 'nobody@example.com' } }));
    expect(unknown).toEqual({ action: 'forgot', sent: true });
    await cms.settle(); // the email is sent in the background
    expect(outbox).toHaveLength(1);
    const token = /\/admin\/reset\/([A-Za-z0-9_-]+)/.exec(outbox[0].text)[1];

    const mismatch = await actions.reset(await event(`reset/${token}`, { form: { password: 'a long new passphrase', confirm: 'x' } }));
    expect(isActionFailure(mismatch) && mismatch.status).toBe(400);
    const e = await event(`reset/${token}`, { form: { password: 'a long new passphrase', confirm: 'a long new passphrase' } });
    expect(await run(() => actions.reset(e))).toEqual({ redirect: '/admin', status: 303 });
    const again = await actions.reset(await event(`reset/${token}`, { form: { password: 'a long new passphrase', confirm: 'a long new passphrase' } }));
    expect(isActionFailure(again) && again.status).toBe(400);
  });

  test('unlock and sign out sessions need update access to the account', async () => {
    await setup();
    const cookie = await admin();
    const sara = await seedUser(cms);
    for (let i = 0; i < 3; i++) await cms.login({ collection: 'users', email: 'sara@example.com', password: 'wrong wrong wrong' }).catch(() => {});
    const adaUser = (await cms.find({ collection: 'users', where: { email: { equals: 'ada@example.com' } }, overrideAccess: true })).docs[0];
    const asAda = { ...adaUser, collection: 'users' };
    expect((await cms.lockStatus({ collection: 'users', id: sara.id, user: asAda })).locked).toBe(true);

    const adaSecond = await cookieFor('ada@example.com');
    const edit = await load(await event(`collections/users/${sara.id}`, { cookie }));
    expect(edit.account).toMatchObject({ locked: true, self: false });

    expect(await actions.unlock(await event(`collections/users/${sara.id}`, { cookie, form: {} }))).toEqual({ action: 'unlock', unlocked: true });
    expect((await cms.lockStatus({ collection: 'users', id: sara.id, user: asAda })).locked).toBe(false);

    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    expect(await actions.revokeSessions(await event(`collections/users/${sara.id}`, { cookie, form: {} }))).toEqual({
      action: 'revokeSessions',
      ended: 2
    });
    // On the account page, the current session stays and the others end.
    expect(await actions.revokeSessions(await event('account', { cookie: adaSecond, form: {} }))).toMatchObject({ ended: 1 });
    expect((await load(await event('', { cookie: adaSecond }))).view).toBe('dashboard');
    expect((await run(async () => load(await event('', { cookie })))).redirect).toMatch(/^\/admin\/login/);
  });

  test('API keys from the account page only, never with an API key', async () => {
    await setup({ auth: { apiKeys: true } });
    const cookie = await admin();
    const created = await actions.createApiKey(await event('account', { cookie, form: { name: 'Build' } }));
    expect(created.apiKey.key).toMatch(/^gk_/);
    const viaKey = await actions.createApiKey(
      await event('account', { headers: { authorization: `users API-Key ${created.apiKey.key}` }, form: { name: 'x' } })
    );
    expect(isActionFailure(viaKey) && viaKey.status).toBe(403);
    expect(await actions.revokeApiKey(await event('account', { cookie, form: { id: created.apiKey.id } }))).toEqual({
      action: 'revokeApiKey',
      revoked: true
    });
  });
});

describe('admin: rebuild site button', () => {
  async function rebuildSetup(rebuild = {}) {
    /** @type {any[]} */
    const batches = [];
    /** @type {any[]} */
    const events = [];
    await setup({
      rebuild: { trigger: async (batch) => void batches.push(batch), delay: 60_000, ...rebuild },
      audit: { sinks: [(e) => void events.push(e)] }
    });
    return { batches, events };
  }

  test('an editor requests a rebuild from the dashboard; it is audited', async () => {
    const { batches, events } = await rebuildSetup();
    await seedUser(cms);
    const cookie = await cookieFor('sara@example.com');
    expect((await load(await event('', { cookie }))).rebuild).toEqual({ pending: 0, busy: false, last: null });

    // Run inside the request, as SvelteKit does, so the audit event gets the request's context.
    const e = await event('', { cookie, form: {} });
    let result;
    await cms.handle({ event: e, resolve: async () => ((result = await actions.rebuild(e)), new Response('ok')) });
    expect(result).toEqual({ action: 'rebuild', requested: true });
    expect(batches).toEqual([{ reason: 'manual', count: 0, changes: [] }]);
    const audit = events.find((e) => e.type === 'site.rebuild');
    expect(audit).toMatchObject({ outcome: 'success', origin: 'admin', actor: { type: 'user' } });

    const after = (await load(await event('', { cookie }))).rebuild;
    expect(after.last).toMatchObject({ reason: 'manual', ok: true });
  });

  test('refused without update access to content, or when rebuild.access says no', async () => {
    const { batches } = await rebuildSetup();
    await seedUser(cms, { email: 'viewer@example.com', roles: [] });
    const viewer = await cookieFor('viewer@example.com');
    expect((await load(await event('', { cookie: viewer }))).rebuild).toBeNull();
    const refused = await actions.rebuild(await event('', { cookie: viewer, form: {} }));
    expect(isActionFailure(refused) && refused.status).toBe(403);
    expect(batches).toHaveLength(0);

    await cms.close();
    await rebuildSetup({ access: ({ user }) => isAdmin({ user }) });
    await seedUser(cms);
    const editor = await cookieFor('sara@example.com');
    expect((await load(await event('', { cookie: editor }))).rebuild).toBeNull();
    expect(isActionFailure(await actions.rebuild(await event('', { cookie: editor, form: {} })))).toBe(true);
    const cookie = await admin();
    expect(await actions.rebuild(await event('', { cookie, form: {} }))).toEqual({ action: 'rebuild', requested: true });
  });

  test('a failed trigger is reported; without rebuild config there is no button', async () => {
    const { events } = await rebuildSetup({
      trigger: async () => {
        throw new Error('build server down');
      }
    });
    const cookie = await admin();
    const failed = await actions.rebuild(await event('', { cookie, form: {} }));
    expect(isActionFailure(failed) && failed.status).toBe(502);
    expect(events.find((e) => e.type === 'site.rebuild')).toMatchObject({ outcome: 'failure' });
    expect((await load(await event('', { cookie }))).rebuild.last).toMatchObject({ ok: false });

    await cms.close();
    await setup();
    const again = await admin();
    expect((await load(await event('', { cookie: again }))).rebuild).toBeNull();
    const off = await actions.rebuild(await event('', { cookie: again, form: {} }));
    expect(isActionFailure(off) && off.status).toBe(404);
  });
});

describe('admin: update site button (rebuild.inApp)', () => {
  const FAILED = 'The site could not be updated. Visitors still see the previous version, and it will be tried again automatically.';
  const UNAVAILABLE = 'This server cannot update the site\'s pages. Start the site with "gluon start" and check the server log.';

  /** @type {any} */
  let previousLog;
  beforeEach(() => {
    previousLog = setLogOutput({ info: () => {}, warn: () => {}, error: () => {} });
  });
  afterEach(() => {
    removeBridge();
    setLogOutput(previousLog);
    setAdminLanguage('en');
  });

  /** @param {(() => Promise<void>) | null} refresh  null: "gluon start" found it cannot refresh */
  async function updateSetup(refresh) {
    /** @type {any[]} */
    const events = [];
    const bridge = installBridge({ refresh: refresh ?? (async () => {}) });
    if (!refresh) bridge.problem = 'there are no built pages';
    await setup({ rebuild: { inApp: true }, audit: { sinks: [(e) => void events.push(e)] } });
    await seedUser(cms);
    return { events, cookie: await cookieFor('sara@example.com') };
  }

  /** Run inside the request, as SvelteKit does. */
  async function update(cookie) {
    const e = await event('', { cookie, form: {} });
    let result;
    await cms.handle({ event: e, resolve: async () => ((result = await actions.rebuild(e)), new Response('ok')) });
    return /** @type {any} */ (result);
  }

  const panel = async (cookie) => (await load(await event('', { cookie }))).rebuild;

  test('an editor updates the site from the dashboard; it is audited', async () => {
    let calls = 0;
    const { events, cookie } = await updateSetup(async () => void calls++);
    expect(await panel(cookie)).toEqual({ pending: 0, busy: false, last: null, inApp: true, connected: true });

    expect(await update(cookie)).toEqual({ action: 'rebuild', requested: true });
    expect(calls).toBe(1);
    expect(events.find((e) => e.type === 'site.rebuild')).toMatchObject({ outcome: 'success', origin: 'admin', actor: { type: 'user' } });
    expect((await panel(cookie)).last).toMatchObject({ reason: 'manual', ok: true });
  });

  test('a failed update is reported in the words of this mode', async () => {
    const { events, cookie } = await updateSetup(async () => {
      throw new Error('page /a answered 500');
    });
    const failed = await update(cookie);
    expect(isActionFailure(failed) && failed.status).toBe(502);
    expect(failed.data).toEqual({ action: 'rebuild', message: FAILED });
    expect(events.find((e) => e.type === 'site.rebuild')).toMatchObject({ outcome: 'failure' });
    expect((await panel(cookie)).last).toMatchObject({ ok: false });
  });

  test('a server that cannot refresh says so and does not try', async () => {
    const { events, cookie } = await updateSetup(null);
    expect(await panel(cookie)).toEqual({ pending: 0, busy: false, last: null, inApp: true, connected: false });

    const refused = await update(cookie);
    expect(isActionFailure(refused) && refused.status).toBe(409);
    expect(refused.data).toEqual({ action: 'rebuild', message: UNAVAILABLE });
    expect(events.find((e) => e.type === 'site.rebuild')).toBeUndefined();
  });

  test('the texts exist in English and Arabic', () => {
    const keys = ['updateSite', 'updateIntro', 'updatingSite', 'updateDone', 'updatePending', 'updateLast', 'updateLastFailed', 'updateUnavailable'];
    for (const language of ['en', 'ar']) {
      setAdminLanguage(language);
      // t() answers with the key itself when a text is missing.
      for (const key of keys) expect(t(key)).not.toBe(key);
    }
    for (const key of keys) {
      setAdminLanguage('en');
      const english = t(key);
      setAdminLanguage('ar');
      expect(t(key)).not.toBe(english);
    }
    expect(t('updateUnavailable')).toContain('gluon start');
    expect(messageAr(FAILED)).toBe('تعذر تحديث الموقع. ما زال الزوار يرون النسخة السابقة، وستُعاد المحاولة تلقائيًا.');
    setAdminLanguage('en');
    const unavailable = messageAr(UNAVAILABLE);
    setAdminLanguage('ar');
    expect(unavailable).toBe(t('updateUnavailable').replace(/[\u2068\u2069]/g, ''));
  });
});
