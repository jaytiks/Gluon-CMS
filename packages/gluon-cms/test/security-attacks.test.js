/**
 * Attacks found by the security review of December 2026, each written as an attacker would send it.
 * security-sim.test.js holds the general ones.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { afterEach, describe, expect, test } from 'vitest';
import { anyone, isAdmin, makeCMS, memoryStorage, PASSWORD, tinyFile } from './fixtures.js';
import { verifyMfaLogin } from '../src/auth/mfa.js';
import { generateTotpSecret } from '../src/auth/totp.js';
import { isSafeHref } from '../src/richtext/schema.js';
import { memoryRateLimitStore } from '../src/auth/rate-limit.js';

/** @type {any} */
let cms;
/** @type {string | null} */
let dir = null;
afterEach(async () => {
  await cms?.settle?.();
  await cms?.close();
  cms = null;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

const ORIGIN = 'http://localhost:5173';
const editorOnly = ({ user }) => user?.collection === 'users';

async function setup(over = {}) {
  cms = await makeCMS({
    localization: { locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'Arabic' }], defaultLocale: 'en' },
    upload: { storage: memoryStorage() },
    rateLimit: { login: { max: 1000, window: 60 }, forgotPassword: { max: 1000, window: 60 }, resetPassword: { max: 1000, window: 60 } },
    ...over,
    collections: [
      {
        slug: 'users',
        auth: { password: { hashCost: 2 ** 14 }, maxLoginAttempts: 5, apiKeys: true, mfa: true },
        admin: { useAsTitle: 'name' },
        access: { read: editorOnly, create: isAdmin, update: ({ user }) => isAdmin({ user }) || (user ? { id: { equals: user.id } } : false), delete: isAdmin },
        fields: [{ name: 'name', type: 'text' }, { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'], access: { create: isAdmin, update: isAdmin } }]
      },
      {
        slug: 'pages',
        trash: true,
        search: true,
        versions: { drafts: true },
        admin: { useAsTitle: 'title' },
        access: { read: anyone, readVersions: editorOnly, create: editorOnly, update: editorOnly, delete: editorOnly },
        fields: [
          { name: 'title', type: 'text', localized: true, required: true },
          { name: 'code', type: 'text' },
          { name: 'secretNote', type: 'text', access: { read: editorOnly } },
          { name: 'parent', type: 'relationship', relationTo: 'pages' }
        ]
      },
      {
        slug: 'links',
        access: { read: anyone, create: editorOnly, update: editorOnly, delete: editorOnly },
        fields: [{ name: 'label', type: 'text' }, { name: 'page', type: 'relationship', relationTo: 'pages' }, { name: 'owner', type: 'relationship', relationTo: 'users' }]
      },
      {
        slug: 'messages',
        access: { read: editorOnly, create: anyone, update: editorOnly, delete: editorOnly },
        fields: [{ name: 'email', type: 'email', required: true }, { name: 'text', type: 'textarea' }]
      },
      {
        slug: 'media',
        upload: { maxFileSize: 8 * 1024 * 1024 },
        access: { read: anyone, create: editorOnly, update: editorOnly, delete: editorOnly },
        fields: [{ name: 'alt', type: 'text' }]
      },
      ...(over.collections ?? [])
    ]
  });
  return cms;
}

async function api(method, path, { body, cookie, headers = {}, ip = '10.0.0.1', origin = method === 'GET' ? null : ORIGIN } = {}) {
  const raw = typeof body === 'string' || body instanceof FormData || body instanceof ReadableStream;
  const request = new Request(`${ORIGIN}/api${path}`, {
    method,
    headers: { ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(origin ? { origin } : {}), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {})
  });
  const res = await cms.rest(request, { clientAddress: ip });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, body: json };
}
const user = (email = 'ada@example.com', roles = ['admin']) =>
  cms.create({ collection: 'users', data: { name: email.split('@')[0], email, roles, password: PASSWORD }, overrideAccess: true });
async function signIn(email = 'ada@example.com') {
  const res = await api('POST', '/users/login', { body: { email, password: PASSWORD } });
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie').split(';')[0];
}
const credentials = (id) => cms.adapter.auth.getCredentials({ entity: cms.model.collections.get('users'), id });
const staff = { overrideAccess: true };

describe('guessing passwords and codes', () => {
  test('guesses sent at the same moment all count toward the lockout', async () => {
    await setup();
    const ada = await user();
    await Promise.all(Array.from({ length: 12 }, (_, i) => api('POST', '/users/login', { body: { email: 'ada@example.com', password: `wrong-guess-${i}` } })));
    expect((await credentials(ada.id)).lockUntil).not.toBeNull();
    expect((await api('POST', '/users/login', { body: { email: 'ada@example.com', password: PASSWORD } })).status).toBe(401);
  });

  test('two-factor codes guessed at the same moment all count, too', async () => {
    await setup();
    const ada = await user();
    const { _internal } = await import('../src/auth/mfa.js');
    const entity = cms.model.collections.get('users');
    await cms.adapter.auth.setCredentials({
      entity,
      id: ada.id,
      values: { mfaSecret: _internal.encryptSecret(cms, entity, ada.id, generateTotpSecret()), mfaEnabledAt: new Date().toISOString(), mfaRecoveryCodes: '[]' }
    });
    const { body } = await api('POST', '/users/login', { body: { email: 'ada@example.com', password: PASSWORD } });
    expect(body.mfaRequired).toBe(true);
    await Promise.allSettled(Array.from({ length: 12 }, () => verifyMfaLogin(cms, { collection: 'users', token: body.mfaToken, code: 'aaaaaaaaaa' })));
    expect((await credentials(ada.id)).lockUntil).not.toBeNull();
  });

  test('a reset link works once, also when it is used twice at the same moment', async () => {
    const sent = [];
    await setup({ email: { from: 'a@example.com', send: async (m) => void sent.push(m) } });
    await user();
    await api('POST', '/users/forgot-password', { body: { email: 'ada@example.com' } });
    await cms.settle();
    const token = /reset\/([\w-]+)/.exec(sent[0].text)[1];
    const answers = await Promise.all(['first-new-password', 'second-new-password'].map((password) => api('POST', '/users/reset-password', { body: { token, password } })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
  });

  test('first administrators registered at the same moment: only one succeeds', async () => {
    // An in-memory SQLite database has one connection, so it cannot serve requests at the same time.
    if ((process.env.GLUON_TEST_DB ?? 'sqlite') === 'sqlite') {
      dir = await mkdtemp(join(tmpdir(), 'gluon-attacks-'));
      await setup({ db: sqliteAdapter({ url: `file:${join(dir, 'cms.db')}`, push: true }) });
    } else await setup();
    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, i) => api('POST', '/users/first-register', { body: { email: `a${i}@example.com`, name: 'x', password: PASSWORD } }))
    );
    expect(answers.filter((a) => a.status === 201)).toHaveLength(1);
    expect((await cms.count({ collection: 'users', ...staff })).totalDocs).toBe(1);
  });
});

describe('reading what is not public', () => {
  test('a filter across a relationship does not see drafts, trash or unpublished languages', async () => {
    await setup();
    const draft = await cms.create({ collection: 'pages', data: { title: 'Merger with Acme', code: 'merger' }, draft: true, ...staff });
    const live = await cms.create({ collection: 'pages', data: { title: 'Public', code: 'public' }, ...staff });
    await cms.update({ collection: 'pages', id: live.id, data: { title: 'Secret new title', code: 'renamed' }, draft: true, ...staff });
    const gone = await cms.create({ collection: 'pages', data: { title: 'Withdrawn', code: 'withdrawn' }, ...staff });
    for (const p of [draft, live, gone]) await cms.create({ collection: 'links', data: { label: 'x', page: p.id }, ...staff });
    await cms.delete({ collection: 'pages', id: gone.id, ...staff });
    const count = async (query) => (await api('GET', `/links?${query}`)).body.totalDocs;
    expect(await count('where[page.title][like]=Merger')).toBe(0);
    expect(await count('where[page.code][equals]=merger')).toBe(0);
    expect(await count('where[page.title][like]=Secret')).toBe(0);
    expect(await count('where[page.code][equals]=renamed')).toBe(0);
    expect(await count('where[page.code][equals]=withdrawn')).toBe(0);
    expect(await count('where[page.code][equals]=public')).toBe(1);
    expect(await count('where[page.title][like]=Public')).toBe(1);
    expect(await count('locale=ar&where[page.title][like]=Public')).toBe(0);
  });

  test('a filter cannot reach unreadable fields or collections across a relationship', async () => {
    await setup();
    for (const path of ['page.secretNote', 'page.parent.secretNote', 'owner.email', 'owner.roles', 'owner.passwordHash', 'page._status', 'owner.password_hash']) {
      const res = await api('GET', `/links?where[${path}][exists]=true`);
      expect([path, res.status]).toEqual([path, 400]);
    }
    for (const sort of ['secretNote', '-secretNote', 'passwordHash']) expect([sort, (await api('GET', `/pages?sort=${sort}`)).status]).toEqual([sort, 400]);
  });

  test('drafts, versions, schedules, the trash and other people stay closed to visitors', async () => {
    await setup();
    const page = await cms.create({ collection: 'pages', data: { title: 'Draft' }, draft: true, ...staff });
    for (const path of ['/pages?draft=true', '/pages?trash=true', '/pages/count?draft=true', `/pages/${page.id}`, `/pages/${page.id}/versions`, `/pages/${page.id}?draft=true`, '/users', '/users/api-keys', '/users/mfa', '/messages', '/messages/count'])
      expect([path, (await api('GET', path)).status >= 400]).toEqual([path, true]);
    expect((await api('GET', '/search?q=draft&draft=true')).body.docs).toEqual([]);
  });
});

describe('exhausting the server', () => {
  test('a hostile email address does not freeze the validator', async () => {
    await setup();
    const started = performance.now();
    const res = await api('POST', '/messages', { body: { email: `a@${'.'.repeat(60_000)}@`, text: 'x' } });
    expect(res.status).toBe(400);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test('a body without a length is cut off at the limit', async () => {
    await setup();
    let sent = 0;
    const chunk = new TextEncoder().encode(' '.repeat(64 * 1024));
    const body = new ReadableStream({
      pull(c) {
        if (sent >= 20 * 1024 * 1024) return c.close();
        sent += chunk.length;
        c.enqueue(chunk);
      }
    });
    expect((await api('POST', '/messages', { body })).status).toBe(413);
    expect(sent).toBeLessThan(2 * 1024 * 1024);
  });

  test('an upload by somebody who may not upload is refused before it is read', async () => {
    await setup();
    let sent = 0;
    const chunk = new Uint8Array(64 * 1024);
    const body = () => {
      sent = 0;
      return new ReadableStream({
        pull(c) {
          if (sent >= 6 * 1024 * 1024) return c.close();
          sent += chunk.length;
          c.enqueue(chunk);
        }
      });
    };
    const headers = { 'content-type': 'multipart/form-data; boundary=x' };
    expect((await api('POST', '/media', { body: body(), headers })).status).toBe(403);
    expect(sent).toBeLessThan(1024 * 1024);
    const doc = await cms.create({ collection: 'media', data: {}, file: tinyFile(), ...staff });
    expect((await api('PATCH', `/media/${doc.id}`, { body: body(), headers })).status).toBe(403);
    expect(sent).toBeLessThan(1024 * 1024);
  });

  test('a hammered rate limit key costs the same at every hit', async () => {
    const store = memoryRateLimitStore();
    for (let i = 0; i < 20_000; i++) await store.hit('k', 60, 10);
    const started = performance.now();
    for (let i = 0; i < 2000; i++) expect(await store.hit('k', 60, 10)).toBeGreaterThan(10);
    expect(performance.now() - started).toBeLessThan(150);
  });

  test('made-up API keys do not fill the audit log', async () => {
    await setup({ audit: { sinks: ['database'] } });
    for (let i = 0; i < 60; i++) await api('GET', '/pages', { headers: { authorization: `users API-Key gk_${i}${'x'.repeat(40)}` } });
    await cms.settle();
    const { totalDocs } = await cms.count({ collection: 'gluon-audit-log', where: { type: { equals: 'auth.apikey.invalid' } }, ...staff });
    expect(totalDocs).toBeGreaterThan(0);
    expect(totalDocs).toBeLessThanOrEqual(20);
  });

  test('deep, wide and absurd queries get an answer, not a crash', async () => {
    await setup();
    let deep = '{"code":{"equals":"x"}}';
    for (let i = 0; i < 3000; i++) deep = `{"and":[${deep}]}`;
    const wide = JSON.stringify({ or: Array.from({ length: 5000 }, () => ({ code: { equals: 'x' } })) });
    const list = Array.from({ length: 40_000 }, (_, i) => i).join(',');
    const queries = [`where=${deep}`, `where=${wide}`, `where[code][in]=${list}`, 'page=9007199254740991&limit=100', 'page=99999999999999999999', 'limit=1e3', 'depth=99999', 'where[code][equals]=%00', 'where[code][like]=%00', 'locale=__proto__', 'select[__proto__][x]=true', 'where[constructor][equals]=x'];
    for (const q of queries) expect([q.slice(0, 40), (await api('GET', `/pages?${q}`)).status]).toEqual([q.slice(0, 40), expect.toSatisfy((s) => s === 200 || s === 400)]);
    let nested = '1';
    nested = '['.repeat(100_000) + nested + ']'.repeat(100_000);
    expect((await api('POST', '/messages', { body: `{"email":"a@example.com","text":${nested}}` })).status).toBe(400);
  });
});

describe('passwords checked at the same moment', () => {
  test('a flood is refused instead of queued without end', async () => {
    const { hashPassword } = await import('../src/auth/crypto.js');
    const results = await Promise.allSettled(Array.from({ length: 300 }, () => hashPassword('x', 2 ** 14)));
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(300 - 104);
    expect(refused[0].reason.status).toBe(429);
    await expect(hashPassword('x', 2 ** 14)).resolves.toMatch(/^\$scrypt/);
  });
});

describe('staying in after a break-in', () => {
  test('a leaked API key cannot take over the sign-in of its owner', async () => {
    await setup();
    const ada = await user();
    const eve = await user('eve@example.com', ['editor']);
    const { body } = await api('POST', '/users/api-keys', { cookie: await signIn(), body: { name: 'sync' } });
    const headers = { authorization: `users API-Key ${body.key}` };
    expect((await api('PATCH', `/users/${ada.id}`, { headers, body: { password: 'taken-over-by-key' } })).status).toBe(403);
    expect((await api('PATCH', `/users/${ada.id}`, { headers, body: { email: 'mallory@example.com' } })).status).toBe(403);
    expect((await api('PATCH', `/users/${ada.id}`, { headers, body: { name: 'Ada L' } })).status).toBe(200);
    expect((await api('PATCH', `/users/${eve.id}`, { headers, body: { password: 'set-by-the-admin' } })).status).toBe(200);
  });
});

describe('a stolen session', () => {
  test('cannot take the account over, or guess the password without end', async () => {
    await setup();
    const ada = await user();
    const cookie = await signIn();
    const patch = (body) => api('PATCH', `/users/${ada.id}`, { cookie, body });
    const refused = await patch({ password: 'taken-over-by-thief' });
    expect([refused.status, refused.body.errors[0].path]).toEqual([400, 'currentPassword']);
    expect((await patch({ email: 'mallory@example.com' })).status).toBe(400);
    await Promise.all(Array.from({ length: 8 }, (_, i) => patch({ password: 'taken-over-by-thief', currentPassword: `guess-${i}` })));
    // Locked by now: even the right one does not work.
    expect((await patch({ password: 'taken-over-by-thief', currentPassword: PASSWORD })).status).toBe(400);
    await cms.unlock({ collection: 'users', id: ada.id, user: { ...ada, collection: 'users' } });
    const { status, body } = await patch({ password: 'my-own-new-password', currentPassword: PASSWORD });
    expect(status).toBe(200);
    expect(JSON.stringify(body)).not.toContain('currentPassword');
  });
});

describe('links and pages', () => {
  test('a link that browsers read as another site is not a path on this one', () => {
    for (const href of ['//evil.example', '/\\evil.example', '\\\\evil.example', '\\/evil.example', 'java\tscript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x'])
      expect([href, isSafeHref(href)]).toEqual([href, false]);
    for (const href of ['/a', 'a/b', '#x', '?q=1', 'https://example.com', 'mailto:a@example.com', '/a\\b']) expect([href, isSafeHref(href)]).toEqual([href, true]);
  });
});
