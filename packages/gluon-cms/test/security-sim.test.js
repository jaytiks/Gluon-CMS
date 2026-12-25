/**
 * Security attack simulation — fires real attacker-shaped HTTP requests through the actual
 * REST handler (cms.rest) and asserts the defenses hold. Not a permanent test; written for a
 * security audit. Run: npx vitest run test/security-sim.test.js
 */
import { describe, test, expect, afterEach } from 'vitest';
import { makeCMS, authSiteConfig, seedUser, PASSWORD } from './fixtures.js';
import { richTextToHTML } from '../src/richtext/render.js';

/** @type {any} */
let cms;
afterEach(() => cms?.close());

const ORIGIN = 'http://localhost:5173';

async function api(method, path, o = {}) {
  /** @type {Record<string,string>} */
  const headers = { ...(o.headers ?? {}) };
  if (o.body !== undefined && !o.raw) headers['content-type'] ??= 'application/json';
  if (o.cookie) headers.cookie = o.cookie;
  const origin = o.origin === undefined ? (method === 'GET' ? null : ORIGIN) : o.origin;
  if (origin) headers.origin = origin;
  const request = new Request(`${ORIGIN}/api${path}`, {
    method,
    headers,
    body: o.body === undefined ? undefined : o.raw ? o.body : typeof o.body === 'string' ? o.body : JSON.stringify(o.body)
  });
  const res = await cms.rest(request, { clientAddress: o.ip ?? '10.0.0.1' });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, headers: res.headers, body: json };
}

async function signIn(email, password = PASSWORD) {
  const res = await api('POST', '/users/login', { body: { email, password } });
  expect(res.status, `login ${email}`).toBe(200);
  return res.headers.get('set-cookie').split(';')[0];
}

async function setup(overrides) {
  const built = authSiteConfig(overrides);
  cms = await makeCMS(built.config);
  return built;
}

describe('ATTACK: privilege escalation', () => {
  test('editor cannot grant themselves admin via self-update (roles field access)', async () => {
    await setup();
    const editor = await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const res = await api('PATCH', `/users/${editor.id}`, { cookie, body: { roles: ['admin', 'editor'] } });
    // self-update of own doc is allowed, but the roles field write is denied → stays ['editor']
    const after = await cms.findByID({ collection: 'users', id: editor.id, overrideAccess: true });
    expect(after.roles).toEqual(['editor']);
  });

  test('editor cannot create an admin user (collection create = isAdmin)', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const res = await api('POST', '/users', { cookie, body: { name: 'x', email: 'x@x.com', roles: ['admin'], password: PASSWORD } });
    expect([401, 403]).toContain(res.status);
  });

  test('first-register refused once a user exists', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const res = await api('POST', '/users/first-register', { body: { name: 'hax', email: 'hax@x.com', password: PASSWORD } });
    expect([400, 403]).toContain(res.status);
  });
});

describe('ATTACK: mass assignment of system/managed fields', () => {
  test('cannot set id / createdAt via create', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const res = await api('POST', '/products', {
      cookie,
      body: { name: 'P', slug: 'p', id: 'attacker-chosen-id', createdAt: '1999-01-01T00:00:00.000Z' }
    });
    expect(res.status).toBe(201);
    expect(res.body.doc.id).not.toBe('attacker-chosen-id');
    expect(res.body.doc.createdAt).not.toBe('1999-01-01T00:00:00.000Z');
  });
});

describe('ATTACK: IDOR / access-filtered reads', () => {
  test('anonymous cannot read a draft product (publishedOrEditor)', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const created = await api('POST', '/products', { cookie, body: { name: 'Secret', slug: 'secret', status: 'draft' } });
    const id = created.body.doc.id;
    const anon = await api('GET', `/products/${id}`);
    expect(anon.status).toBe(404); // access filter hides it, reported as not found
    const list = await api('GET', '/products');
    expect(list.body.docs.find((d) => d.id === id)).toBeUndefined();
  });
});

describe('ATTACK: field-level read leakage', () => {
  test('non-admin never receives salary (field read access = isAdmin)', async () => {
    await setup();
    const ed = await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    await cms.update({ collection: 'users', id: ed.id, data: { salary: 999999 }, overrideAccess: true });
    const cookie = await signIn('ed@example.com');
    const me = await api('GET', `/users/${ed.id}`, { cookie });
    expect(me.body.salary).toBeUndefined();
  });

  test('cannot filter by a field you cannot read (where on salary)', async () => {
    await setup();
    const ed = await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const res = await api('GET', `/users?where[salary][greater_than]=0`, { cookie });
    expect(res.status).toBe(400); // QueryError: cannot query that field
  });
});

describe('ATTACK: SQL injection', () => {
  test('injection payloads in id/where/sort do not break out', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    await api('POST', '/products', { cookie, body: { name: 'Real', slug: 'real', status: 'published' } });

    const byId = await api('GET', `/products/${encodeURIComponent("' OR '1'='1")}`, { cookie });
    expect(byId.status).toBe(404);

    const whereInj = await api('GET', `/products?where[slug][equals]=${encodeURIComponent("' OR 1=1 --")}`, { cookie });
    expect(whereInj.status).toBe(200);
    expect(whereInj.body.docs.length).toBe(0); // no row matches the literal string

    const sortInj = await api('GET', `/products?sort=${encodeURIComponent('name; DROP TABLE products; --')}`, { cookie });
    expect(sortInj.status).toBe(400); // unknown sort field

    // DB still intact
    const still = await api('GET', '/products', { cookie });
    expect(still.status).toBe(200);
    expect(still.body.docs.length).toBeGreaterThan(0);
  });
});

describe('ATTACK: prototype pollution', () => {
  test('query string and JSON body cannot pollute Object.prototype', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const q = await api('GET', `/products?${encodeURIComponent('where[__proto__][polluted]')}=1`, { cookie });
    expect([400]).toContain(q.status);
    const body = await api('POST', '/products', { cookie, body: JSON.parse('{"name":"x","slug":"pp","__proto__":{"polluted":true}}') });
    expect(({}).polluted).toBeUndefined();
  });
});

describe('ATTACK: CSRF', () => {
  test('cross-origin cookie write is refused', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const res = await api('POST', '/products', { cookie, origin: 'https://evil.example', body: { name: 'x', slug: 'csrf' } });
    expect(res.status).toBe(403);
    const res2 = await api('POST', '/products', { cookie, origin: null, headers: { 'sec-fetch-site': 'cross-site' }, body: { name: 'x', slug: 'csrf2' } });
    expect(res2.status).toBe(403);
  });
});

describe('ATTACK: authentication bypass', () => {
  test('unauthenticated write to a logged-in-only operation is refused', async () => {
    await setup();
    const res = await api('POST', '/products', { body: { name: 'x', slug: 'noauth' } });
    expect([401, 403]).toContain(res.status);
  });

  test('forged/garbage session cookie is treated as anonymous', async () => {
    await setup();
    const res = await api('GET', '/users/me', { cookie: 'gluon_session=' + 'A'.repeat(43) });
    expect(res.body.user).toBeNull();
  });

  test('tampered API key authorization header is rejected', async () => {
    await setup();
    const res = await api('GET', '/users/me', { headers: { authorization: 'users API-Key gk_totallyfake' } });
    expect(res.status).toBe(401);
  });
});

describe('ATTACK: path traversal on file serving', () => {
  test('traversal and bad filenames never serve a file', async () => {
    await setup();
    // Single URL-encoded segments that reach serveFile() with a traversal filename.
    for (const name of ['..%2f..%2f..%2fetc%2fpasswd', '%2e%2e%2fsecret', '..%5c..%5cwin.ini', 'foo%00.png']) {
      const res = await api('GET', `/media/file/${name}`);
      expect(res.status, name).toBe(404);
      // Never a served file: no binary content-type, no content-length body.
      expect(res.headers.get('content-type') ?? '').toContain('application/json');
    }
  });
});

describe('ATTACK: malicious upload', () => {
  test('SVG is rejected by default mime allowlist', async () => {
    await setup();
    const ed = await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const form = new FormData();
    form.set('_payload', JSON.stringify({ alt: 'x' }));
    form.set('file', new Blob([svg], { type: 'image/svg+xml' }), 'x.svg');
    const request = new Request(`${ORIGIN}/api/media`, { method: 'POST', headers: { origin: ORIGIN, cookie }, body: form });
    const res = await cms.rest(request, { clientAddress: '10.0.0.1' });
    expect(res.status).toBe(400);
  });

  test('HTML disguised as .png is rejected (content sniffing)', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const form = new FormData();
    form.set('_payload', JSON.stringify({ alt: 'x' }));
    form.set('file', new Blob(['<html><script>alert(1)</script></html>'], { type: 'image/png' }), 'evil.png');
    const request = new Request(`${ORIGIN}/api/media`, { method: 'POST', headers: { origin: ORIGIN, cookie }, body: form });
    const res = await cms.rest(request, { clientAddress: '10.0.0.1' });
    expect(res.status).toBe(400);
  });
});

describe('ATTACK: stored XSS via rich text', () => {
  test('script/img payloads are escaped and javascript: links dropped on render', async () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '<script>alert(1)</script><img src=x onerror=alert(1)>' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'ok', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }] }
      ]
    };
    const html = richTextToHTML(doc);
    // No live/injected tags: the only tags are the renderer's own allowlist (<p>, <a>).
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i); // the payload <img> is escaped to inert text, not a tag
    // No javascript: inside any href attribute (escaped text may still contain the word).
    expect(html).not.toMatch(/href="[^"]*javascript:/i);
    expect(html).toContain('&lt;script&gt;'); // payload rendered as inert, escaped text
    expect(html).toContain('href="https://example.com"'); // the one safe link survives
  });
});

describe('ATTACK: resource exhaustion & limits', () => {
  test('oversized JSON body is refused with 413', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const big = 'x'.repeat(1024 * 1024 + 100);
    const res = await api('POST', '/products', { cookie, body: { name: big, slug: 'big' } });
    expect(res.status).toBe(413);
  });
});

describe('ATTACK: brute force & enumeration', () => {
  test('login is rate limited per IP', async () => {
    await setup({ auth: { maxLoginAttempts: 999 } });
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const res = await api('POST', '/users/login', { body: { email: 'ed@example.com', password: 'wrong' }, ip: '9.9.9.9' });
      if (res.status === 429) { got429 = true; break; }
    }
    expect(got429).toBe(true);
  });

  test('unknown vs known email give the same failure message', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const unknown = await api('POST', '/users/login', { body: { email: 'nobody@x.com', password: 'wrong' }, ip: '1.1.1.1' });
    const known = await api('POST', '/users/login', { body: { email: 'ed@example.com', password: 'wrong' }, ip: '2.2.2.2' });
    expect(unknown.status).toBe(401);
    expect(known.status).toBe(401);
    expect(unknown.body.errors[0].message).toBe(known.body.errors[0].message);
  });

  test('password reset rejects short/invalid tokens; forgot-password never reveals accounts', async () => {
    await setup();
    await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const bad = await api('POST', '/users/reset-password', { body: { token: 'short', password: PASSWORD }, ip: '3.3.3.3' });
    expect(bad.status).toBe(400);
    const f1 = await api('POST', '/users/forgot-password', { body: { email: 'ed@example.com' }, ip: '4.4.4.4' });
    const f2 = await api('POST', '/users/forgot-password', { body: { email: 'ghost@x.com' }, ip: '5.5.5.5' });
    expect(f1.body.message).toBe(f2.body.message);
  });
});

describe('ATTACK: API key management scope', () => {
  test('API keys cannot be managed with an API key (cookie session only)', async () => {
    const built = authSiteConfig({ auth: { apiKeys: true } });
    cms = await makeCMS(built.config);
    const ed = await seedUser(cms, { email: 'ed@example.com', roles: ['editor'] });
    const cookie = await signIn('ed@example.com');
    const created = await api('POST', '/users/api-keys', { cookie, body: { name: 'k' } });
    expect(created.status).toBe(201);
    const key = created.body.key;
    // Using the key to list keys must be refused.
    const viaKey = await api('GET', '/users/api-keys', { headers: { authorization: `users API-Key ${key}` } });
    expect(viaKey.status).toBe(401);
  });
});
