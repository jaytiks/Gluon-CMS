import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { makeCMS, authSiteConfig, seedUser, PASSWORD, isAdmin, isEditor, anyone } from './fixtures.js';
import { ConfigError, Forbidden, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { AUDIT_COLLECTION, AUDIT_EVENT_TYPES } from '../src/audit/index.js';
import { setLogOutput } from '../src/logging/logger.js';
import { base32Decode, totp } from '../src/auth/totp.js';

// A configuration the production checks accept (see config/production.js).
const PROD_SECRET = 'Vb3q-Lk9_ZpX2mR7tW1yN8cJ4hF6dS0aE5gU';
const PROD_ENV = { NODE_ENV: 'production', ORIGIN: 'https://www.example.com' };

/** @type {any} */
let cms;
/** @type {any[]} */
let events;
/** @type {any[]} */
let outbox;
/** @type {any[]} */
let logged;
/** @type {any} */
let previousLog;

beforeEach(() => {
  logged = [];
  previousLog = setLogOutput({
    info: (...a) => logged.push(['info', ...a]),
    warn: (...a) => logged.push(['warn', ...a]),
    error: (...a) => logged.push(['error', ...a])
  });
});
afterEach(async () => {
  vi.useRealTimers();
  await cms?.close();
  cms = null;
  setLogOutput(previousLog);
});

const ORIGIN = 'https://example.com';

/** A drafts collection, for publish / unpublish / restore. */
const posts = {
  slug: 'posts',
  versions: { drafts: true },
  access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
  fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'secretNote', type: 'text' }
  ]
};

/**
 * The auth site config with the audit log recording into `events` (plus whatever `audit`
 * options are given).
 */
async function setup({ audit = {}, sinks = null, ...options } = {}) {
  events = [];
  const built = authSiteConfig(options);
  outbox = built.outbox;
  built.config.collections.push(posts);
  built.config.audit = { sinks: sinks ?? [(e) => void events.push(e)], ...audit };
  cms = await makeCMS(built.config);
  return cms;
}

const types = () => events.map((e) => e.type);
const ofType = (type) => events.filter((e) => e.type === type);
const settle = () => cms.settle();

/** Call the REST API like a browser on the same site. */
async function api(method, path, o = {}) {
  const headers = { 'user-agent': 'TestBrowser/1.0', ...(o.headers ?? {}) };
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== 'GET' && o.origin !== null) headers.origin = ORIGIN;
  const res = await cms.rest(
    new Request(`${ORIGIN}/api${path}`, { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }),
    { clientAddress: o.ip ?? '203.0.113.7' }
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

describe('audit config', () => {
  const db = { init: async () => ({}) };
  const problems = (audit, env = {}) => {
    try {
      sanitizeConfig({ db, audit }, { env });
      return [];
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return e.problems;
    }
  };

  test('on in production (console), off in development, unless configured', () => {
    expect(sanitizeConfig({ db, secret: PROD_SECRET }, { env: PROD_ENV }).audit).toMatchObject({
      enabled: true,
      sinks: [{ type: 'console' }]
    });
    expect(sanitizeConfig({ db }, { env: {} }).audit.enabled).toBe(false);
    expect(sanitizeConfig({ db, audit: true }, { env: {} }).audit.enabled).toBe(true);
    expect(sanitizeConfig({ db, secret: PROD_SECRET, audit: false }, { env: PROD_ENV }).audit.enabled).toBe(false);
    expect(sanitizeConfig({ db, audit: { sinks: ['database'] } }, { env: {} }).audit.sinks[0]).toMatchObject({ type: 'database', retentionDays: 365 });
  });

  test('bad options are reported', () => {
    const p = problems({ sinks: ['syslog', { type: 'database', retentionDays: -1, extra: 1 }, 'database'], bogus: 1, permissionFields: 'roles' }).join('\n');
    expect(p).toMatch(/audit: unknown option "bogus"/);
    expect(p).toMatch(/audit\.sinks\[0\]: must be "console", "database"/);
    expect(p).toMatch(/retentionDays: must be a whole number of days/);
    expect(p).toMatch(/audit\.sinks\[1\]: unknown option "extra"/);
    expect(p).toMatch(/database sink only once/);
    expect(p).toMatch(/permissionFields: must be an array/);
    expect(problems('yes').join()).toMatch(/audit: must be true, false or an object/);
  });

  test('the database sink adds a read-only system collection', () => {
    const c = sanitizeConfig({ db, audit: { sinks: ['database'] } }, { env: {} });
    const col = c.collectionsBySlug.get(AUDIT_COLLECTION);
    expect(col).toBeTruthy();
    expect(col.fields.map((f) => f.name)).toEqual(expect.arrayContaining(['timestamp', 'type', 'outcome', 'actorId', 'ip', 'changes', 'details']));
    expect(sanitizeConfig({ db }, { env: {} }).collectionsBySlug.has(AUDIT_COLLECTION)).toBe(false);
  });

  test('the catalogue has the documented event types', () => {
    expect(AUDIT_EVENT_TYPES).toEqual(
      expect.arrayContaining([
        'auth.login.success', 'auth.login.failure', 'auth.logout', 'auth.lockout',
        'auth.password.reset.requested', 'auth.password.reset.completed', 'auth.apikey.created', 'auth.apikey.revoked',
        'user.roles.changed', 'user.created', 'user.deleted',
        'content.create', 'content.update', 'content.delete', 'content.publish', 'content.unpublish'
      ])
    );
  });
});

describe('authentication events', () => {
  test('login success, failures, lockout and logout', async () => {
    await setup();
    const user = await seedUser(cms);
    events.length = 0;

    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD, userAgent: 'UA/1' });
    await expect(cms.login({ collection: 'users', email: 'nobody@example.com', password: PASSWORD })).rejects.toThrow();
    for (let i = 0; i < 3; i++) {
      await expect(cms.login({ collection: 'users', email: 'sara@example.com', password: 'wrong password!!' })).rejects.toThrow();
    }
    await expect(cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD })).rejects.toThrow();
    await cms.logout({ token });
    await settle();

    expect(types()).toEqual([
      'auth.login.success',
      'auth.login.failure',
      'auth.login.failure',
      'auth.login.failure',
      'auth.login.failure',
      'auth.lockout',
      'auth.login.failure',
      'auth.logout'
    ]);
    const [ok, unknown] = events;
    expect(ok).toMatchObject({
      outcome: 'success',
      origin: 'local',
      actor: { type: 'user', id: user.id, collection: 'users' },
      target: { collection: 'users', id: user.id, email: 'sara@example.com' },
      userAgent: 'UA/1'
    });
    expect(ok.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(ok.timestamp)).not.toBeNaN();
    // Unknown emails are not recorded (they may be a password typed in the wrong box).
    expect(unknown).toMatchObject({ outcome: 'failure', actor: { type: 'anonymous' }, target: { collection: 'users' }, details: { reason: 'unknown_account' } });
    expect(JSON.stringify(unknown)).not.toContain('nobody@example.com');
    expect(ofType('auth.lockout')[0]).toMatchObject({ outcome: 'failure', target: { id: user.id } });
    expect(events[6].details.reason).toBe('locked');
    expect(ofType('auth.logout')[0].actor).toMatchObject({ type: 'user', id: user.id });

    const all = JSON.stringify(events);
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain('wrong password');
    expect(all).not.toContain(token);
  });

  test('two-factor sign-in, enrolment, recovery codes, disable and admin reset', async () => {
    await setup();
    const user = { ...(await seedUser(cms)), collection: 'users' };
    const admin = { ...(await seedUser(cms, { email: 'admin@example.com', roles: ['admin'], name: 'Admin' })), collection: 'users' };
    const key = base32Decode((await cms.beginMfaSetup({ user })).secret);
    await cms.enableMfa({ user, code: totp(key) });
    const next = (steps = 1) => totp(key, { time: Date.now() + steps * 30_000 });
    events.length = 0;

    const first = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD, userAgent: 'UA/2' });
    expect(first.mfaRequired).toBe(true);
    const wrong = next(1) === '000000' ? '000001' : '000000';
    await expect(cms.verifyMfaLogin({ collection: 'users', token: first.mfaToken, code: wrong })).rejects.toThrow();
    const done = await cms.verifyMfaLogin({ collection: 'users', token: first.mfaToken, code: next(1), userAgent: 'UA/2' });
    // The code used to sign in is spent; a minute later the app shows a fresh one.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    const { recoveryCodes } = await cms.regenerateRecoveryCodes({ user, code: totp(key) });
    vi.useRealTimers();
    await cms.disableMfa({ user, password: PASSWORD, code: recoveryCodes[0] });
    const key2 = base32Decode((await cms.beginMfaSetup({ user })).secret);
    await cms.enableMfa({ user, code: totp(key2) });
    await cms.resetMfa({ collection: 'users', id: user.id, user: admin });
    await settle();

    expect(types().filter((t) => t.startsWith('auth.'))).toEqual([
      'auth.mfa.challenge',
      'auth.login.failure',
      'auth.login.success',
      'auth.mfa.recovery_codes.regenerated',
      'auth.mfa.disabled',
      'auth.mfa.enabled',
      'auth.mfa.reset'
    ]);
    expect(ofType('auth.mfa.challenge')[0]).toMatchObject({ outcome: 'success', target: { id: user.id }, userAgent: 'UA/2' });
    expect(ofType('auth.login.failure')[0].details).toMatchObject({ reason: 'invalid_code', step: 'mfa' });
    expect(ofType('auth.login.success')[0]).toMatchObject({ actor: { type: 'user', id: user.id }, details: { secondFactor: 'totp' } });
    expect(ofType('auth.mfa.reset')[0]).toMatchObject({ actor: { id: admin.id }, target: { id: String(user.id) } });
    const all = JSON.stringify(events);
    for (const secret of [first.mfaToken, done.token, ...recoveryCodes]) expect(all).not.toContain(secret);
  });

  test('password reset, first user, API keys, unlock and session revocation', async () => {
    await setup();
    const first = await cms.registerFirstUser({ data: { name: 'Ada', email: 'ada@example.com', password: PASSWORD } });
    await settle();
    // The first user gets every role: a permission grant, recorded as such.
    expect(types()).toEqual(['user.created', 'user.roles.changed', 'auth.first_user.registered']);
    expect(events[1].details.changes).toEqual([{ field: 'roles', from: null, to: ['admin', 'editor'] }]);
    expect(events[0]).toMatchObject({ actor: { type: 'system' }, target: { collection: 'users', id: first.user.id } });
    expect(events[0].changes).toEqual(expect.arrayContaining(['name', 'email', 'roles', 'password']));
    expect(events[2].actor).toMatchObject({ type: 'user', id: first.user.id });

    events.length = 0;
    await cms.forgotPassword({ collection: 'users', email: 'ada@example.com', origin: ORIGIN });
    await cms.forgotPassword({ collection: 'users', email: 'ghost@example.com', origin: ORIGIN });
    await settle();
    const link = outbox[0].text.match(/https:\/\/\S+/)[0];
    const resetToken = link.split('/reset/')[1];
    await expect(cms.resetPassword({ collection: 'users', token: 'x'.repeat(43), password: 'another long passphrase' })).rejects.toThrow();
    await cms.resetPassword({ collection: 'users', token: resetToken, password: 'another long passphrase' });
    await settle();
    expect(types()).toEqual(['auth.password.reset.requested', 'auth.password.reset.requested', 'auth.password.reset.failed', 'auth.password.reset.completed']);
    expect(events[0]).toMatchObject({ outcome: 'success', target: { id: first.user.id } });
    expect(events[1]).toMatchObject({ outcome: 'failure', details: { reason: 'unknown_account' } });
    expect(events[2].details.reason).toBe('invalid_token');
    expect(events[3]).toMatchObject({ outcome: 'success', actor: { id: first.user.id } });
    expect(JSON.stringify(events)).not.toContain(resetToken);

    events.length = 0;
    const user = { ...first.user, collection: 'users' };
    const created = await cms.createApiKey({ user, name: 'Build server' });
    await cms.revokeApiKey({ user, id: created.id });
    const other = await seedUser(cms);
    await cms.unlock({ collection: 'users', id: other.id, user });
    await cms.revokeSessions({ collection: 'users', id: other.id, user });
    await settle();
    expect(types()).toEqual(['auth.apikey.created', 'auth.apikey.revoked', 'user.created', 'user.roles.changed', 'auth.unlock', 'auth.sessions.revoked']);
    expect(events[0].details).toEqual({ apiKeyId: created.id, apiKeyName: 'Build server' });
    expect(events[4]).toMatchObject({ actor: { id: first.user.id }, target: { id: other.id } });
    expect(JSON.stringify(events)).not.toContain(created.key);
  });
});

describe('content and permission events', () => {
  test('create, update and delete record changed field names, never values', async () => {
    await setup();
    const admin = { id: 'admin-1', roles: ['admin'], collection: 'users' };
    const editor = { id: 'editor-1', roles: ['editor'] };
    const page = await cms.create({ collection: 'pages', data: { title: 'About', slug: 'about' }, user: editor });
    await cms.update({ collection: 'pages', id: page.id, data: { title: 'About us', slug: 'about' }, user: editor });
    await cms.update({ collection: 'pages', id: page.id, data: { title: 'About us' }, user: editor }); // no change
    await cms.updateGlobal({ slug: 'site-settings', data: { siteName: 'Acme', analyticsId: 'UA-SECRET-1' }, user: admin });
    await cms.delete({ collection: 'pages', id: page.id, user: editor });
    await settle();

    expect(types()).toEqual(['content.create', 'content.update', 'content.update', 'content.update', 'content.delete']);
    expect(events[0]).toMatchObject({ outcome: 'success', origin: 'local', actor: { type: 'user', id: 'editor-1' }, target: { collection: 'pages', id: page.id, locale: 'en' } });
    expect(events[0].changes).toEqual(['title', 'slug']);
    expect(events[1].changes).toEqual(['title']);
    expect(events[2].changes).toEqual([]);
    expect(events[3]).toMatchObject({ target: { global: 'site-settings' }, changes: ['siteName', 'analyticsId'] });
    expect(events[4]).toMatchObject({ target: { collection: 'pages', id: page.id }, changes: [] });
    const all = JSON.stringify(events);
    expect(all).not.toContain('About us');
    expect(all).not.toContain('UA-SECRET-1');
  });

  test('role changes are recorded with their values; password changes by name only', async () => {
    await setup();
    const user = await seedUser(cms, { roles: ['editor'] });
    events.length = 0;
    const admin = { id: 'admin-1', roles: ['admin'], collection: 'users' };
    await cms.update({ collection: 'users', id: user.id, data: { roles: ['admin', 'editor'], salary: 99999 }, user: admin });
    await cms.update({ collection: 'users', id: user.id, data: { password: 'a brand new passphrase' }, user: admin });
    await cms.delete({ collection: 'users', id: user.id, user: admin });
    await settle();

    expect(types()).toEqual(['user.updated', 'user.roles.changed', 'user.updated', 'user.password.changed', 'user.deleted']);
    expect(events[0].changes).toEqual(['roles', 'salary']);
    expect(events[1]).toMatchObject({
      actor: { id: 'admin-1' },
      target: { collection: 'users', id: user.id },
      changes: ['roles'],
      details: { changes: [{ field: 'roles', from: ['editor'], to: ['admin', 'editor'] }] }
    });
    expect(events[2].changes).toEqual(['password']);
    const all = JSON.stringify(events);
    expect(all).not.toContain('99999');
    expect(all).not.toContain('a brand new passphrase');
  });

  test('publish, unpublish and restore', async () => {
    await setup();
    const editor = { id: 'editor-1', roles: ['editor'] };
    const post = await cms.create({ collection: 'posts', data: { title: 'Draft' }, draft: true, user: editor });
    await cms.update({ collection: 'posts', id: post.id, data: { title: 'Autosaved' }, draft: true, autosave: true, user: editor });
    await cms.publish({ collection: 'posts', id: post.id, user: editor });
    await cms.unpublish({ collection: 'posts', id: post.id, user: editor });
    const { docs } = await cms.findVersions({ collection: 'posts', id: post.id, user: editor });
    await cms.restoreVersion({ collection: 'posts', id: docs[docs.length - 1].id, user: editor });
    await settle();
    // The autosave is not recorded: only deliberate saves are.
    expect(types()).toEqual(['content.create', 'content.publish', 'content.unpublish', 'content.restore']);
    expect(events[0].details).toEqual({ draft: true });
    expect(events[1]).toMatchObject({ target: { collection: 'posts', id: post.id } });
    expect(events[3].details.versionId).toBe(docs[docs.length - 1].id);
  });

  test('refused writes are recorded as denied', async () => {
    await setup();
    const editor = { id: 'editor-1', roles: ['editor'] };
    await expect(cms.updateGlobal({ slug: 'site-settings', data: { siteName: 'x' }, user: editor })).rejects.toThrow(Forbidden);
    await expect(cms.create({ collection: 'users', data: { name: 'Eve', email: 'eve@example.com', roles: ['admin'] }, user: editor })).rejects.toThrow(Forbidden);
    await expect(cms.create({ collection: 'pages', data: { title: 'x', slug: 'x' } })).rejects.toThrow();
    await settle();
    expect(events.map((e) => [e.type, e.outcome])).toEqual([
      ['content.update', 'denied'],
      ['user.created', 'denied'],
      ['content.create', 'denied']
    ]);
    expect(events[0]).toMatchObject({ actor: { id: 'editor-1' }, target: { global: 'site-settings' }, details: { reason: 'forbidden' } });
    expect(events[2].actor.type).toBe('anonymous');
  });

  test('writes rolled back with their transaction are not recorded', async () => {
    const built = authSiteConfig();
    events = [];
    built.config.audit = { sinks: [(e) => void events.push(e)] };
    const pages = built.config.collections.find((c) => c.slug === 'pages');
    pages.hooks = {
      beforeChange: [
        async ({ req, data }) => {
          if (data.slug !== 'boom') return;
          await req.cms.create({ collection: 'insights', data: { title: 'Side effect', slug: 'side' }, req, overrideAccess: true });
          throw new ValidationError([{ path: 'slug', message: 'no' }]);
        }
      ]
    };
    cms = await makeCMS(built.config);
    await expect(cms.create({ collection: 'pages', data: { title: 'x', slug: 'boom' }, overrideAccess: true })).rejects.toThrow(ValidationError);
    await settle();
    expect(events).toEqual([]);
    const { totalDocs } = await cms.count({ collection: 'insights', overrideAccess: true });
    expect(totalDocs).toBe(0);
  });
});

describe('request context: origin, address, user agent, API keys', () => {
  test('REST requests are recorded with origin rest, the client address and user agent', async () => {
    await setup();
    const user = await seedUser(cms, { roles: ['editor'] });
    events.length = 0;
    const login = await api('POST', '/users/login', { body: { email: 'sara@example.com', password: PASSWORD } });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const created = await api('POST', '/pages', { cookie, body: { title: 'Hello', slug: 'hello' } });
    expect(created.status).toBe(201);
    await settle();
    expect(types()).toEqual(['auth.login.success', 'content.create']);
    for (const e of events) {
      expect(e).toMatchObject({ origin: 'rest', ip: '203.0.113.7', userAgent: 'TestBrowser/1.0', actor: { type: 'user', id: user.id } });
    }
  });

  test('API key requests name the key; invalid keys are recorded', async () => {
    await setup();
    const user = await seedUser(cms, { roles: ['editor'] });
    const { key, id: keyId } = await cms.createApiKey({ user: { ...user, collection: 'users' }, name: 'CI' });
    events.length = 0;
    const res = await api('POST', '/pages', { origin: null, headers: { authorization: `users API-Key ${key}` }, body: { title: 'From CI', slug: 'ci' } });
    expect(res.status).toBe(201);
    const bad = await api('GET', '/pages', { headers: { authorization: 'users API-Key gk_notarealkey' } });
    expect(bad.status).toBe(401);
    await settle();
    expect(types()).toEqual(['content.create', 'auth.apikey.invalid']);
    expect(events[0].actor).toEqual({ type: 'apiKey', id: user.id, collection: 'users', apiKeyId: keyId });
    expect(events[1]).toMatchObject({ outcome: 'failure', ip: '203.0.113.7', actor: { type: 'anonymous' } });
    expect(JSON.stringify(events)).not.toContain(key);
    expect(JSON.stringify(events)).not.toContain('gk_notarealkey');
  });

  test('cms.handle marks admin requests and keeps the client address', async () => {
    await setup();
    const user = await seedUser(cms, { roles: ['editor'] });
    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    events.length = 0;
    const event = (path) => {
      const url = new URL(`${ORIGIN}${path}`);
      return {
        url,
        request: new Request(url, { headers: { cookie: `__Host-gluon_session=${token}`, 'user-agent': 'AdminBrowser' } }),
        locals: /** @type {any} */ ({}),
        cookies: { set: () => {} },
        getClientAddress: () => '198.51.100.4'
      };
    };
    // Writes made while SvelteKit resolves the request (form actions, load functions).
    const resolveWith = (title) => async (e) => {
      await e.locals.cms.create({ collection: 'pages', data: { title, slug: title } });
      return new Response('ok');
    };
    await cms.handle({ event: event('/admin/collections/pages/create'), resolve: resolveWith('a') });
    await cms.handle({ event: event('/contact'), resolve: resolveWith('b') });
    await cms.create({ collection: 'pages', data: { title: 'c', slug: 'c' }, overrideAccess: true });
    await settle();
    expect(events.map((e) => [e.origin, e.ip, e.actor.type])).toEqual([
      ['admin', '198.51.100.4', 'user'],
      ['local', '198.51.100.4', 'user'],
      ['local', null, 'system']
    ]);
    expect(events[0]).toMatchObject({ userAgent: 'AdminBrowser', actor: { id: user.id } });
  });
});

describe('sinks', () => {
  test('a failing sink never breaks the request and is reported', async () => {
    const reported = [];
    const good = [];
    await setup({
      sinks: [
        () => {
          throw new Error('sink down: token=abc123secret');
        },
        async () => {
          throw new Error('async sink down');
        },
        (e) => void good.push(e)
      ],
      audit: { onError: (err, info) => reported.push([err.message, info.sink, info.event?.type]) }
    });
    const doc = await cms.create({ collection: 'pages', data: { title: 'x', slug: 'x' }, overrideAccess: true });
    await settle();
    expect(doc.id).toBeTruthy();
    expect(good.map((e) => e.type)).toEqual(['content.create']);
    expect(reported).toEqual([
      ['sink down: token=abc123secret', 'function', 'content.create'],
      ['async sink down', 'function', 'content.create']
    ]);
    expect(cms.audit.failures).toBe(2);
    const errors = logged.filter((l) => l[0] === 'error');
    expect(errors).toHaveLength(2);
    expect(errors[0][1]).toMatch(/audit log sink "function" failed to record content.create/);
    // The server log is redacted.
    expect(String(errors[0][2].message)).toBe('sink down: token=[REDACTED]');
  });

  test('the console sink writes one JSON line per event', async () => {
    const lines = [];
    await setup({ sinks: [{ type: 'console', write: (line) => lines.push(line) }] });
    await cms.create({ collection: 'pages', data: { title: 'x', slug: 'x' }, overrideAccess: true });
    await settle();
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]);
    expect(parsed).toMatchObject({ log: 'gluon.audit', type: 'content.create', outcome: 'success', actor: { type: 'system' } });
  });

  test('the database sink stores events, readable only by admins, append-only, with retention', async () => {
    await setup({ sinks: ['database', (e) => void events.push(e)] });
    const admin = { id: 'admin-1', roles: ['admin'], collection: 'users' };
    const editor = { id: 'editor-1', roles: ['editor'], collection: 'users' };
    await cms.create({ collection: 'pages', data: { title: 'x', slug: 'x' }, user: editor });
    await cms.login({ collection: 'users', email: 'nobody@example.com', password: PASSWORD }).catch(() => {});
    await settle();

    const { docs } = await cms.find({ collection: AUDIT_COLLECTION, user: admin, sort: 'timestamp' });
    expect(docs.map((d) => d.type)).toEqual(['content.create', 'auth.login.failure']);
    expect(docs[0]).toMatchObject({ outcome: 'success', origin: 'local', actorType: 'user', actorId: 'editor-1', targetCollection: 'pages', changes: 'title, slug' });
    expect(JSON.parse(docs[1].details)).toEqual({ reason: 'unknown_account' });

    await expect(cms.find({ collection: AUDIT_COLLECTION, user: editor })).rejects.toThrow(Forbidden);
    await expect(cms.create({ collection: AUDIT_COLLECTION, data: { timestamp: new Date().toISOString(), type: 'fake', outcome: 'success' }, user: admin })).rejects.toThrow(Forbidden);
    await expect(cms.update({ collection: AUDIT_COLLECTION, id: docs[0].id, data: { type: 'x' }, user: admin })).rejects.toThrow(Forbidden);
    await expect(cms.delete({ collection: AUDIT_COLLECTION, id: docs[0].id, user: admin })).rejects.toThrow(Forbidden);
    await settle();
    // The tampering attempts are themselves recorded.
    expect(events.slice(-3).map((e) => [e.type, e.outcome, e.target.collection])).toEqual([
      ['content.create', 'denied', AUDIT_COLLECTION],
      ['content.update', 'denied', AUDIT_COLLECTION],
      ['content.delete', 'denied', AUDIT_COLLECTION]
    ]);

    // Retention: events older than retentionDays are purged.
    await cms.adapter.query(`UPDATE gluon_audit_log SET timestamp = '2000-01-01T00:00:00.000Z' WHERE id = '${docs[0].id}'`);
    expect(await cms.audit.purge()).toBe(1);
    const after = await cms.find({ collection: AUDIT_COLLECTION, user: admin, limit: 0 });
    expect(after.docs.map((d) => d.id)).not.toContain(docs[0].id);
  });

  test('disabled: nothing is recorded', async () => {
    await setup({ audit: { enabled: false } });
    await cms.create({ collection: 'pages', data: { title: 'x', slug: 'x' }, overrideAccess: true });
    await settle();
    expect(events).toEqual([]);
    expect(cms.audit.enabled).toBe(false);
  });
});
