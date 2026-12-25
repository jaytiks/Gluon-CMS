import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, authSiteConfig, seedUser, PASSWORD, para, isEditor as editorOnly } from './fixtures.js';
import { parseQuery } from '../src/http/query-string.js';
import * as route from '../src/sveltekit/rest.js';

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
 * Call the REST API like a browser on the same site would.
 * @param {string} method
 * @param {string} path  after /api
 * @param {{ body?: any, cookie?: string, headers?: Record<string, string>, origin?: string | null, ip?: string, base?: string }} [o]
 */
async function api(method, path, o = {}) {
  /** @type {Record<string, string>} */
  const headers = { ...(o.headers ?? {}) };
  if (o.body !== undefined) headers['content-type'] ??= 'application/json';
  if (o.cookie) headers.cookie = o.cookie;
  const origin = o.origin === undefined ? (method === 'GET' ? null : o.base ?? ORIGIN) : o.origin;
  if (origin) headers.origin = origin;
  const request = new Request(`${o.base ?? ORIGIN}/api${path}`, {
    method,
    headers,
    body: o.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body)
  });
  const res = await cms.rest(request, { clientAddress: o.ip ?? '10.0.0.1' });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

/** Sign in through the API and return the cookie header to send back. */
async function signIn(email = 'sara@example.com', password = PASSWORD) {
  const res = await api('POST', '/users/login', { body: { email, password } });
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie').split(';')[0];
}

describe('query strings', () => {
  const q = (s) => parseQuery(new URLSearchParams(s));

  test('bracket notation, arrays, repeated keys', () => {
    expect(q('where[or][0][slug][equals]=a&where[or][1][ph][greater_than]=7&depth=0')).toEqual({
      where: { or: [{ slug: { equals: 'a' } }, { ph: { greater_than: '7' } }] },
      depth: '0'
    });
    expect(q('where[sizes][in][]=330ml&where[sizes][in][]=1.5L')).toEqual({ where: { sizes: { in: ['330ml', '1.5L'] } } });
    expect(q('sort=-name&sort=slug')).toEqual({ sort: ['-name', 'slug'] });
    expect(Object.getPrototypeOf(q('a[b]=1').a)).toBe(Object.prototype);
  });

  test.each([
    ['__proto__[polluted]=1'],
    ['where[constructor][prototype][x]=1'],
    ['a[b]c=1'],
    [`${'a'}${'[x]'.repeat(10)}=1`],
    ['list[1000]=1']
  ])('refuses %s', (s) => {
    expect(() => q(s)).toThrow();
    expect(/** @type {any} */ ({}).polluted).toBeUndefined();
  });
});

describe('collections over REST', () => {
  /** @type {string} */
  let cookie;
  beforeEach(async () => {
    await setup();
    await seedUser(cms);
    cookie = await signIn();
  });

  test('create, read, update, delete with the signed-in user’s access', async () => {
    const created = await api('POST', '/products', { cookie, body: { name: 'Still', slug: 'still', status: 'published', ph: 7.2 } });
    expect(created.status).toBe(201);
    const id = created.body.doc.id;
    expect(created.body.doc).toMatchObject({ name: 'Still', ph: 7.2 });

    expect((await api('GET', `/products/${id}`)).body.slug).toBe('still');
    const patched = await api('PATCH', `/products/${id}`, { cookie, body: { ph: 7.4 } });
    expect(patched.body.doc.ph).toBe(7.4);
    expect((await api('DELETE', `/products/${id}`, { cookie })).body.doc.id).toBe(id);
    expect((await api('GET', `/products/${id}`, { cookie })).status).toBe(404);
  });

  test('visitors get only what access allows; writes need a user', async () => {
    await api('POST', '/products', { cookie, body: { name: 'Live', slug: 'live', status: 'published' } });
    await api('POST', '/products', { cookie, body: { name: 'Draft', slug: 'draft' } });
    const anon = await api('GET', '/products');
    expect(anon.body.docs.map((d) => d.slug)).toEqual(['live']);
    expect((await api('GET', '/products', { cookie })).body.totalDocs).toBe(2);
    const refused = await api('POST', '/products', { body: { name: 'X', slug: 'x' } });
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ errors: [{ message: expect.any(String) }] });
  });

  test('where, sort, limit, page, depth, select and locale from the query string', async () => {
    for (const [name, ph] of [['A', 6], ['B', 7], ['C', 8]]) {
      await api('POST', '/products', { cookie, body: { name, slug: name.toLowerCase(), status: 'published', ph } });
    }
    const r = await api('GET', '/products?where[ph][greater_than]=6.5&sort=-ph&limit=1&page=2&select[slug]=true');
    expect(r.body).toMatchObject({ totalDocs: 2, page: 2, limit: 1, hasPrevPage: true });
    expect(r.body.docs).toEqual([{ id: expect.any(String), slug: 'b' }]);
    const json = await api('GET', `/products?where=${encodeURIComponent(JSON.stringify({ slug: { in: ['a', 'c'] } }))}&sort=slug`);
    expect(json.body.docs.map((d) => d.slug)).toEqual(['a', 'c']);
    expect((await api('GET', '/products/count?where[ph][less_than]=8')).body).toEqual({ totalDocs: 2 });

    const id = (await api('GET', '/products?where[slug][equals]=a')).body.docs[0].id;
    await api('PATCH', `/products/${id}?locale=ar`, { cookie, body: { name: 'أ' } });
    expect((await api('GET', `/products/${id}?locale=ar`)).body.name).toBe('أ');
    expect((await api('GET', `/products/${id}?locale=fr`)).status).toBe(400);
  });

  test('limit is capped at 100', async () => {
    expect((await api('GET', '/products?limit=5000')).body.limit).toBe(100);
    expect((await api('GET', '/products?limit=0')).body.limit).toBe(100);
    expect((await api('GET', '/products?limit=-1')).status).toBe(400);
  });

  test('validation errors list each field', async () => {
    const r = await api('POST', '/insights', { cookie, body: { slug: 'Not A Slug', body: para('x') } });
    expect(r.status).toBe(400);
    expect(r.body.errors).toEqual(
      expect.arrayContaining([
        { path: 'title', message: 'This field is required.' },
        { path: 'slug', message: expect.stringMatching(/lowercase/) }
      ])
    );
  });

  test('globals', async () => {
    expect((await api('GET', '/globals/site-settings')).body.siteName).toBe('Example Co.');
    expect((await api('POST', '/globals/navigation', { cookie, body: { items: [{ label: 'Home' }] } })).body.result.items[0].label).toBe('Home');
    expect((await api('GET', '/globals/nope')).status).toBe(404);
  });

  test('bad requests', async () => {
    expect((await api('GET', '/nope')).status).toBe(404);
    expect((await api('GET', '/products/a/b')).status).toBe(404);
    const put = await api('PUT', '/products', { cookie, body: {} });
    expect(put.status).toBe(405);
    expect(put.headers.get('allow')).toBe('GET, POST');
    expect((await api('POST', '/products', { cookie, body: 'name=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status).toBe(415);
    expect((await api('POST', '/products', { cookie, body: '{bad json' })).status).toBe(400);
    expect((await api('POST', '/products', { cookie, body: '[1,2]' })).status).toBe(400);
    expect((await api('GET', '/products?where[ph][bogus]=1')).status).toBe(400);
  });

  test('security headers; authenticated responses are never cached', async () => {
    const anon = await api('GET', '/products');
    expect(anon.headers.get('x-content-type-options')).toBe('nosniff');
    expect(anon.headers.get('cache-control')).toBe('no-cache');
    expect(anon.headers.get('vary')).toMatch(/Cookie, Authorization/);
    expect((await api('GET', '/products', { cookie })).headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('auth over REST', () => {
  beforeEach(async () => {
    await setup({ rateLimit: { login: { max: 3, window: 60 } } });
    await seedUser(cms);
  });

  test('login sets an HttpOnly, SameSite=Lax cookie; me and logout', async () => {
    const res = await api('POST', '/users/login', { body: { email: 'sara@example.com', password: PASSWORD } });
    expect(res.body.user).toMatchObject({ email: 'sara@example.com', collection: 'users' });
    expect(res.body).not.toHaveProperty('token');
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toMatch(/^gluon_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=604\d{3}$/);
    const cookie = setCookie.split(';')[0];

    const me = await api('GET', '/users/me', { cookie });
    expect(me.body.user).toMatchObject({ email: 'sara@example.com', collection: 'users' });
    expect(me.body.expiresAt).toEqual(expect.any(String));
    expect((await api('GET', '/users/me')).body).toEqual({ user: null });

    const out = await api('POST', '/users/logout', { cookie });
    expect(out.headers.get('set-cookie')).toMatch(/^gluon_session=; .*Max-Age=0/);
    expect((await api('GET', '/users/me', { cookie })).body).toEqual({ user: null });
  });

  test('over HTTPS the cookie is __Host- prefixed and Secure', async () => {
    const res = await api('POST', '/users/login', { base: 'https://cms.example.com', body: { email: 'sara@example.com', password: PASSWORD } });
    expect(res.headers.get('set-cookie')).toMatch(/^__Host-gluon_session=[\w-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  });

  test('wrong password is 401; too many attempts from one address is 429', async () => {
    const bad = { body: { email: 'sara@example.com', password: 'wrong password!!' } };
    expect((await api('POST', '/users/login', bad)).status).toBe(401);
    await api('POST', '/users/login', bad);
    await api('POST', '/users/login', bad);
    const limited = await api('POST', '/users/login', bad);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    // another address trying another account is not affected by this limit...
    const other = { body: { email: 'nobody@example.com', password: 'wrong password!!' } };
    expect((await api('POST', '/users/login', { ...other, ip: '10.0.0.2' })).status).toBe(401);
    // ...but moving to another address does not reset the count for this account
    expect((await api('POST', '/users/login', { ...bad, ip: '10.0.0.3' })).status).toBe(429);
  });

  test('cookie-authenticated writes from another site are refused (CSRF)', async () => {
    const cookie = await signIn();
    const body = { name: 'X', slug: 'x' };
    expect((await api('POST', '/products', { cookie, body, origin: 'https://evil.example' })).status).toBe(403);
    expect((await api('POST', '/products', { cookie, body, origin: null, headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await api('POST', '/users/login', { body: { email: 'a', password: 'b' }, origin: 'https://evil.example' })).status).toBe(403);
    // same site, and clients that send no Origin (they cannot hold a visitor's cookie)
    expect((await api('POST', '/products', { cookie, body })).status).toBe(201);
    expect((await api('POST', '/products', { cookie, body: { name: 'Y', slug: 'y' }, origin: null })).status).toBe(201);
  });

  test('forgot and reset password', async () => {
    const forgot = await api('POST', '/users/forgot-password', { body: { email: 'sara@example.com' } });
    expect(forgot.body.message).toMatch(/If an account exists/);
    const unknown = await api('POST', '/users/forgot-password', { body: { email: 'nobody@example.com' } });
    expect(unknown.body).toEqual(forgot.body);
    await cms.settle();
    expect(outbox).toHaveLength(1);
    const token = /\/admin\/reset\/([\w-]+)/.exec(outbox[0].text)[1];
    expect(outbox[0].text).toContain(`${ORIGIN}/admin/reset/`);

    const reset = await api('POST', '/users/reset-password', { body: { token, password: 'my new long password' } });
    expect(reset.status).toBe(200);
    const cookie = reset.headers.get('set-cookie').split(';')[0];
    expect((await api('GET', '/users/me', { cookie })).body.user.email).toBe('sara@example.com');
    expect((await api('POST', '/users/reset-password', { body: { token, password: 'my new long password' } })).status).toBe(400);
  });

  test('API keys: managed from a session, used in the Authorization header', async () => {
    const cookie = await signIn();
    const created = await api('POST', '/users/api-keys', { cookie, body: { name: 'Build server' } });
    expect(created.status).toBe(201);
    const key = created.body.key;
    expect((await api('GET', '/users/api-keys', { cookie })).body.docs).toHaveLength(1);

    const auth = { authorization: `users API-Key ${key}` };
    // an editor (via the key) sees drafts, from any origin, with no cookie
    await api('POST', '/products', { headers: auth, body: { name: 'Draft', slug: 'draft' }, origin: 'https://build.example' });
    expect((await api('GET', '/products', { headers: auth })).body.totalDocs).toBe(1);
    expect((await api('GET', '/products')).body.totalDocs).toBe(0);
    // a key cannot manage keys
    expect((await api('GET', '/users/api-keys', { headers: auth })).status).toBe(401);
    expect((await api('GET', '/products', { headers: { authorization: 'users API-Key gk_wrong' } })).status).toBe(401);

    expect((await api('DELETE', `/users/api-keys/${created.body.id}`, { cookie })).status).toBe(200);
    expect((await api('GET', '/products', { headers: auth })).status).toBe(401);
  });

  test('first-register works once, only on the admin user collection', async () => {
    cms.close();
    await setup();
    expect((await api('GET', '/users/first-register')).body).toEqual({ needed: true, mode: 'open' });
    const r = await api('POST', '/users/first-register', { body: { name: 'Owner', email: 'owner@example.com', password: PASSWORD } });
    expect(r.status).toBe(201);
    expect(r.body.user.roles).toEqual(['admin', 'editor']);
    expect(r.headers.get('set-cookie')).toMatch(/^gluon_session=/);
    expect((await api('GET', '/users/first-register')).body).toEqual({ needed: false, mode: 'open' });
    expect((await api('POST', '/users/first-register', { body: { name: 'Eve', email: 'eve@example.com', password: PASSWORD } })).status).toBe(403);
  });

  test('CORS only for configured origins, and never with cookies', async () => {
    cms.close();
    await setup({ cors: ['https://app.example'] });
    const pre = await api('OPTIONS', '/products', { origin: 'https://app.example' });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(pre.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type');
    expect(pre.headers.get('access-control-allow-credentials')).toBeNull();
    expect((await api('OPTIONS', '/products', { origin: 'https://other.example' })).headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('SvelteKit integration', () => {
  beforeEach(async () => {
    await setup();
    await seedUser(cms);
  });

  /** A minimal stand-in for SvelteKit's RequestEvent. */
  function event(path, { cookie, method = 'GET' } = {}) {
    const url = new URL(`${ORIGIN}${path}`);
    const set = [];
    return {
      url,
      request: new Request(url, { method, headers: cookie ? { cookie } : {} }),
      locals: /** @type {any} */ ({}),
      cookies: { set: (name, value, opts) => set.push({ name, value, opts }) },
      getClientAddress: () => '10.0.0.9',
      set
    };
  }

  test('handle sets locals.user and a Local API acting as that user', async () => {
    const cookie = await signIn();
    await cms.create({ collection: 'products', data: { name: 'Draft', slug: 'draft' }, overrideAccess: true });
    const e = event('/', { cookie });
    await cms.handle({ event: e, resolve: async () => new Response('ok') });
    expect(e.locals.user).toMatchObject({ email: 'sara@example.com', collection: 'users' });
    expect((await e.locals.cms.find({ collection: 'products' })).totalDocs).toBe(1);
    expect((await e.locals.cms.find({ collection: 'products', user: null })).totalDocs).toBe(0);

    const anon = event('/');
    await cms.handle({ event: anon, resolve: async () => new Response('ok') });
    expect(anon.locals.user).toBeNull();
    expect((await anon.locals.cms.find({ collection: 'products' })).totalDocs).toBe(0);
  });

  test('handle re-sends the cookie when the session was extended', async () => {
    const res = await api('POST', '/users/login', { body: { email: 'sara@example.com', password: PASSWORD } });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    await cms.adapter.query(`update _gluon_sessions set expires_at = '${new Date(Date.now() + 60_000).toISOString()}'`);
    const e = event('/', { cookie });
    await cms.handle({ event: e, resolve: async () => new Response('ok') });
    expect(e.set).toHaveLength(1);
    expect(e.set[0]).toMatchObject({ name: 'gluon_session', value: cookie.split('=')[1], opts: { path: '/', httpOnly: true, sameSite: 'lax', secure: false } });
    expect(e.set[0].opts.maxAge).toBeGreaterThan(6 * 24 * 3600);
  });

  test('admin and API responses get security headers; site pages are left alone', async () => {
    const admin = await cms.handle({ event: event('/admin/collections/pages'), resolve: async () => new Response('ok') });
    expect(admin.headers.get('x-frame-options')).toBe('DENY');
    expect(admin.headers.get('content-security-policy')).toContain("frame-ancestors 'none'; object-src 'none'");
    expect(admin.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(admin.headers.get('cache-control')).toBe('private, no-store');
    const site = await cms.handle({ event: event('/about'), resolve: async () => new Response('ok') });
    expect(site.headers.get('x-frame-options')).toBeNull();
    const adminish = await cms.handle({ event: event('/administrator'), resolve: async () => new Response('ok') });
    expect(adminish.headers.get('x-frame-options')).toBeNull();
  });

  test('the route handlers use what handle prepared, and explain when it is missing', async () => {
    const cookie = await signIn();
    const e = event('/api/users/me', { cookie });
    await cms.handle({ event: e, resolve: async () => new Response('ok') });
    const res = await route.GET(e);
    expect((await res.json()).user.email).toBe('sara@example.com');
    await expect(route.GET(event('/api/products'))).rejects.toThrow(/Add cms.handle to src\/hooks.server.js/);
  });
});

describe('drafts and versions over REST', () => {
  test('draft reads, publishing per locale, history and restore', async () => {
    const built = authSiteConfig();
    outbox = built.outbox;
    built.config.collections.push({
      slug: 'notices',
      versions: { drafts: true },
      access: { read: () => true, create: editorOnly, update: editorOnly, delete: editorOnly },
      fields: [{ name: 'title', type: 'text', required: true, localized: true }]
    });
    built.config.globals = [
      ...(built.config.globals ?? []),
      { slug: 'ticker', versions: { drafts: true }, access: { read: () => true, update: editorOnly }, fields: [{ name: 'text', type: 'text' }] }
    ];
    cms = await makeCMS(built.config);
    await seedUser(cms);
    const cookie = await signIn();

    const created = await api('POST', '/notices?draft=true', { cookie, body: {} });
    expect(created.status).toBe(201);
    const id = created.body.doc.id;
    expect(created.body.doc._status).toBe('draft');

    expect((await api('GET', `/notices/${id}`)).status).toBe(404);
    expect((await api('GET', '/notices?draft=true')).status).toBe(403);
    expect((await api('GET', '/notices?draft=maybe', { cookie })).status).toBe(400);
    expect((await api('GET', '/notices/count?draft=true', { cookie })).body.totalDocs).toBe(1);

    const invalid = await api('POST', `/notices/${id}/publish`, { cookie });
    expect(invalid.status).toBe(400);
    expect(invalid.body.errors).toEqual([{ path: 'title', message: 'This field is required.' }]);

    await api('PATCH', `/notices/${id}?draft=true&autosave=true`, { cookie, body: { title: 'Hello' } });
    const published = await api('POST', `/notices/${id}/publish?locale=en`, { cookie });
    expect(published.body.message).toBe('Published.');
    expect((await api('GET', `/notices/${id}`)).body.title).toBe('Hello');
    expect((await api('GET', `/notices/${id}?locale=ar`)).status).toBe(404);

    const versions = await api('GET', `/notices/${id}/versions`, { cookie });
    expect(versions.body.docs.map((v) => v.status)).toEqual(['published', 'draft', 'draft']);
    const oldest = versions.body.docs[2].id;
    expect((await api('GET', `/notices/versions/${oldest}`, { cookie })).body.version.title).toBeNull();
    expect((await api('GET', `/notices/${id}/versions`)).status).toBe(403);

    const restored = await api('POST', `/notices/versions/${versions.body.docs[1].id}/restore`, { cookie });
    expect(restored.body.doc.title).toBe('Hello');
    expect((await api('POST', `/notices/${id}/unpublish?locale=all`, { cookie })).body.message).toBe('Unpublished.');
    expect((await api('GET', `/notices/${id}`)).status).toBe(404);
    expect((await api('DELETE', `/notices/${id}/publish`, { cookie })).status).toBe(405);
    expect((await api('GET', `/notices/${id}/versions/x`, { cookie })).status).toBe(404);

    await api('POST', '/globals/ticker?draft=true', { cookie, body: { text: 'Soon' } });
    expect((await api('GET', '/globals/ticker')).body.text).toBeNull();
    await api('POST', '/globals/ticker/publish?locale=all', { cookie });
    expect((await api('GET', '/globals/ticker')).body.text).toBe('Soon');
    const gv = await api('GET', '/globals/ticker/versions', { cookie });
    expect(gv.body.totalDocs).toBe(2);
  });
});
