import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { makeCMS, authSiteConfig, seedUser, PASSWORD, TEST_SECRET, siteConfig } from './fixtures.js';
import { ConfigError, Forbidden, Unauthorized, ValidationError } from '../src/index.js';
import { hashPassword, verifyPassword } from '../src/auth/crypto.js';
import { sanitizeConfig } from '../src/config/sanitize.js';

/** @type {any} */
let cms;
/** @type {any[]} */
let outbox;
afterEach(() => cms?.close());

const raw = (sql) => cms.adapter.query(sql);
const users = () => cms.model.collections.get('users');
const setCreds = (id, values) => cms.adapter.auth.setCredentials({ entity: users(), id, values });

async function setup(options) {
  const built = authSiteConfig(options);
  outbox = built.outbox;
  cms = await makeCMS(built.config);
}

describe('auth config', () => {
  const db = { init: async () => ({}) };
  const problems = (config) => {
    try {
      sanitizeConfig({ db, ...config });
      return [];
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      return e.problems;
    }
  };

  test('adds a required, unique email; reserves password; picks the admin user collection', () => {
    const c = sanitizeConfig({ db, collections: [{ slug: 'admins', auth: true, fields: [{ name: 'name', type: 'text' }] }] });
    const admins = c.collectionsBySlug.get('admins');
    expect(admins.fields.find((f) => f.name === 'email')).toMatchObject({ type: 'email', required: true, unique: true });
    expect(admins.auth).toMatchObject({ tokenExpiration: 604800, maxAge: 2592000, maxLoginAttempts: 5, lockTime: 600, apiKeys: true });
    expect(admins.auth.password).toEqual({ minLength: 12, maxLength: 256, hashCost: 131072 });
    expect(c.admin.user).toBe('admins');

    const p = problems({
      admin: { user: 'posts' },
      collections: [
        { slug: 'posts', fields: [{ name: 't', type: 'text' }] },
        { slug: 'members', auth: { tokenExpiration: 5, password: { hashCost: 1000, minLength: 4 }, bogus: 1 }, fields: [{ name: 'password', type: 'text' }] },
        { slug: 'staff', auth: true, fields: [{ name: 'email', type: 'text' }] }
      ]
    }).join('\n');
    expect(p).toMatch(/admin\.user: "posts" must be the slug of a collection with auth enabled/);
    expect(p).toMatch(/auth: unknown option "bogus"/);
    expect(p).toMatch(/auth\.tokenExpiration: must be a whole number of seconds ≥ 60/);
    expect(p).toMatch(/password\.hashCost: must be a power of two ≥ 16384/);
    expect(p).toMatch(/password\.minLength: must be a whole number ≥ 8/);
    expect(p).toMatch(/"password" is reserved in auth collections/);
    expect(p).toMatch(/"email" must be an email field/);
  });

  test('email, cors and rateLimit options are checked', () => {
    const p = problems({
      collections: [],
      email: { send: 'nope' },
      cors: ['https://ok.example', 'https://bad.example/path', '*'],
      rateLimit: { login: { max: 0, window: 60 }, store: {} }
    }).join('\n');
    expect(p).toMatch(/email\.send: must be a function/);
    expect(p).toMatch(/cors\[1\]/);
    expect(p).toMatch(/cors\[2\]/);
    expect(p).not.toMatch(/cors\[0\]/);
    expect(p).toMatch(/rateLimit\.login/);
    expect(p).toMatch(/rateLimit\.store/);
  });

  test('credential columns and session tables exist only with auth', async () => {
    await setup();
    const cols = (
      cms.adapter.dialect === 'postgres'
        ? await raw(`select column_name as name from information_schema.columns where table_schema = current_schema() and table_name = 'users'`)
        : await raw('PRAGMA table_info(users)')
    ).map((r) => r.name);
    expect(cols).toEqual(expect.arrayContaining(['password_hash', 'login_attempts', 'lock_until', 'reset_token_hash', 'reset_expires_at']));
    expect(await cms.adapter.listTables()).toEqual(expect.arrayContaining(['_gluon_sessions', '_gluon_api_keys']));
    const plain = await makeCMS(siteConfig());
    expect(await plain.adapter.listTables()).not.toContain('_gluon_sessions');
    await plain.close();
    expect(plain.adapter.auth).toBeNull();
    await plain.close();
  });
});

describe('passwords', () => {
  beforeEach(() => setup());

  test('the production cost (scrypt N=2^17, 128 MiB) works on this runtime', async () => {
    const hash = await hashPassword(PASSWORD, 2 ** 17);
    expect(hash).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$/);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword('not the password', hash)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'garbage')).toBe(false);
  });

  test('create needs a password that meets the policy; errors come with the other field errors', async () => {
    const err = await cms.create({ collection: 'users', data: { email: 'x@example.com' }, overrideAccess: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors).toEqual(
      expect.arrayContaining([{ path: 'name', message: 'This field is required.' }, { path: 'password', message: 'This field is required.' }])
    );
    const short = await cms.create({ collection: 'users', data: { name: 'A', email: 'a@example.com', password: 'short' }, overrideAccess: true }).catch((e) => e);
    expect(short.errors).toEqual([{ path: 'password', message: 'Must be at least 12 characters.' }]);
  });

  test('the password is stored as a scrypt hash and never returned or queryable', async () => {
    const user = await seedUser(cms);
    expect(user).not.toHaveProperty('password');
    expect(Object.keys(user)).not.toEqual(expect.arrayContaining(['passwordHash']));
    const [row] = await raw(`select password_hash from users where id = '${user.id}'`);
    expect(row.password_hash).toMatch(/^\$scrypt\$n=16384,r=8,p=1\$[\w-]{22}\$[\w-]{86}$/);
    await expect(cms.find({ collection: 'users', where: { passwordHash: { exists: true } }, overrideAccess: true })).rejects.toThrow();
    await expect(cms.find({ collection: 'users', where: { password: { exists: true } }, overrideAccess: true })).rejects.toThrow();
  });

  test('update without a password leaves it unchanged', async () => {
    const user = await seedUser(cms);
    const [before] = await raw(`select password_hash from users where id = '${user.id}'`);
    await cms.update({ collection: 'users', id: user.id, data: { name: 'Sara B', password: '' }, overrideAccess: true });
    const [after] = await raw(`select password_hash from users where id = '${user.id}'`);
    expect(after.password_hash).toBe(before.password_hash);
  });
});

describe('login', () => {
  beforeEach(() => setup());

  test('succeeds with the right password, case-insensitive email', async () => {
    const user = await seedUser(cms);
    const result = await cms.login({ collection: 'users', email: '  SARA@Example.com ', password: PASSWORD });
    expect(result.user).toMatchObject({ id: user.id, email: 'sara@example.com', collection: 'users', roles: ['editor'] });
    expect(result.user).not.toHaveProperty('passwordHash');
    expect(result.token).toMatch(/^[\w-]{43}$/);
    expect(Date.parse(result.expiresAt) - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
  });

  test('wrong password and unknown email fail the same way', async () => {
    await seedUser(cms);
    const a = await cms.login({ collection: 'users', email: 'sara@example.com', password: 'wrong password!!' }).catch((e) => e);
    const b = await cms.login({ collection: 'users', email: 'nobody@example.com', password: PASSWORD }).catch((e) => e);
    const c = await cms.login({ collection: 'users', email: 'sara@example.com' }).catch((e) => e);
    for (const e of [a, b, c]) expect(e).toBeInstanceOf(Unauthorized);
    expect(new Set([a.message, b.message, c.message]).size).toBe(1);
  });

  test('locks the account after too many failures, even for the right password, until lockTime passes', async () => {
    const user = await seedUser(cms);
    for (let i = 0; i < 3; i++) await cms.login({ collection: 'users', email: 'sara@example.com', password: 'wrong password!!' }).catch(() => {});
    await expect(cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD })).rejects.toBeInstanceOf(Unauthorized);
    const [locked] = await raw(`select lock_until, login_attempts from users where id = '${user.id}'`);
    expect(Date.parse(String(locked.lock_until))).toBeGreaterThan(Date.now() + 50_000);
    // time passes
    await setCreds(user.id, { lockUntil: new Date(Date.now() - 1000).toISOString() });
    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const [after] = await raw(`select lock_until, login_attempts from users where id = '${user.id}'`);
    expect(after).toEqual({ lock_until: null, login_attempts: 0 });
  });

  test('a successful login resets the failure count', async () => {
    const user = await seedUser(cms);
    await cms.login({ collection: 'users', email: 'sara@example.com', password: 'wrong password!!' }).catch(() => {});
    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const [row] = await raw(`select login_attempts from users where id = '${user.id}'`);
    expect(row.login_attempts).toBe(0);
  });

  test('hashes with old parameters are upgraded on login', async () => {
    cms.close();
    await setup({ auth: { password: { hashCost: 2 ** 15 } } });
    const user = await seedUser(cms);
    await setCreds(user.id, { passwordHash: await hashPassword(PASSWORD, 2 ** 14) });
    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const [row] = await raw(`select password_hash from users where id = '${user.id}'`);
    expect(row.password_hash).toMatch(/^\$scrypt\$n=32768,/);
  });

  test('login is only for auth collections', async () => {
    await expect(cms.login({ collection: 'products', email: 'a', password: 'b' })).rejects.toThrow(/not an auth collection/);
  });
});

describe('sessions', () => {
  beforeEach(() => setup());

  test('a token resolves to its user until logout', async () => {
    const user = await seedUser(cms);
    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const found = await cms.verifySession(token);
    expect(found.user).toMatchObject({ id: user.id, collection: 'users' });
    expect(found.refreshed).toBe(false);
    await cms.logout({ token });
    expect(await cms.verifySession(token)).toBeNull();
    expect(await cms.verifySession('not-a-real-token-but-long-enough')).toBeNull();
    expect(await cms.verifySession(undefined)).toBeNull();
  });

  test('tokens are stored as HMACs keyed with the secret, never as themselves', async () => {
    await seedUser(cms);
    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const rows = await raw('select token_hash from _gluon_sessions');
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(token);
    expect(rows[0].token_hash).not.toBe(createHash('sha256').update(token).digest('base64url'));
    expect(TEST_SECRET.length).toBeGreaterThanOrEqual(32);
  });

  test('sliding expiry: extended when less than half is left, never past the absolute maximum', async () => {
    await seedUser(cms);
    const { token, sessionId } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const soon = new Date(Date.now() + 3600_000).toISOString();
    await cms.adapter.auth.touchSession({ id: sessionId, values: { expiresAt: soon } });
    const refreshed = await cms.verifySession(token);
    expect(refreshed.refreshed).toBe(true);
    expect(Date.parse(refreshed.session.expiresAt)).toBeGreaterThan(Date.now() + 6.9 * 24 * 3600_000);

    // close to the absolute maximum: extended only up to it
    const cap = new Date(Date.now() + 2 * 3600_000).toISOString();
    await raw(`update _gluon_sessions set absolute_expires_at = '${cap}', expires_at = '${soon}'`);
    const capped = await cms.verifySession(token);
    expect(capped.session.expiresAt).toBe(cap);
  });

  test('expired sessions are refused and removed', async () => {
    await seedUser(cms);
    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await raw(`update _gluon_sessions set expires_at = '${new Date(Date.now() - 1000).toISOString()}'`);
    expect(await cms.verifySession(token)).toBeNull();
    expect(await raw('select id from _gluon_sessions')).toHaveLength(0);
  });

  test('changing a password ends the other sessions but keeps the one making the change', async () => {
    const user = await seedUser(cms);
    const a = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const b = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const me = (await cms.verifySession(a.token)).user;
    await cms.update({ collection: 'users', id: user.id, data: { password: 'a brand new passphrase' }, currentPassword: PASSWORD, user: me, session: { id: a.sessionId } });
    expect(await cms.verifySession(a.token)).not.toBeNull();
    expect(await cms.verifySession(b.token)).toBeNull();
    await expect(cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD })).rejects.toBeInstanceOf(Unauthorized);
    await cms.login({ collection: 'users', email: 'sara@example.com', password: 'a brand new passphrase' });
  });

  test('your own password and email address need your current password', async () => {
    const user = await seedUser(cms);
    const s = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const me = (await cms.verifySession(s.token)).user;
    const change = (data, currentPassword) => cms.update({ collection: 'users', id: user.id, data, currentPassword, user: me, session: { id: s.sessionId } });
    const refused = { errors: [{ path: 'currentPassword' }] };
    await expect(change({ password: 'a brand new passphrase' })).rejects.toMatchObject(refused);
    await expect(change({ password: 'a brand new passphrase' }, 'not my password')).rejects.toMatchObject(refused);
    await expect(change({ email: 'mallory@example.com' })).rejects.toMatchObject(refused);
    await expect(change({ email: null })).rejects.toThrow();
    // Nothing was changed, and the rest of the profile does not need it.
    await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await change({ name: 'Sara B', email: ' Sara@Example.com ', password: '' });
    expect((await change({ email: 'sara.b@example.com' }, PASSWORD)).email).toBe('sara.b@example.com');
    await change({ password: 'a brand new passphrase' }, PASSWORD);
    await cms.login({ collection: 'users', email: 'sara.b@example.com', password: 'a brand new passphrase' });
    // Trusted server code decides for itself.
    await cms.update({ collection: 'users', id: user.id, data: { password: PASSWORD }, overrideAccess: true });
  });

  test('an admin changing someone else’s password ends all of their sessions', async () => {
    const user = await seedUser(cms);
    const s = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.update({ collection: 'users', id: user.id, data: { password: 'set by the admin 123' }, user: { id: 'admin', roles: ['admin'], collection: 'users' } });
    expect(await cms.verifySession(s.token)).toBeNull();
  });

  test('deleting a user ends their sessions and keys', async () => {
    const user = await seedUser(cms);
    const s = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.createApiKey({ user: s.user, name: 'CI' });
    await cms.delete({ collection: 'users', id: user.id, overrideAccess: true });
    expect(await raw('select id from _gluon_sessions')).toHaveLength(0);
    expect(await raw('select id from _gluon_api_keys')).toHaveLength(0);
    expect(await cms.verifySession(s.token)).toBeNull();
  });
});

describe('password reset', () => {
  beforeEach(() => setup());

  const linkToken = (message) => /\/admin\/reset\/([\w-]+)/.exec(message.text)[1];

  test('unknown emails get the same answer and no email', async () => {
    await cms.forgotPassword({ collection: 'users', email: 'nobody@example.com', origin: 'https://site.example' });
    await cms.settle();
    expect(outbox).toEqual([]);
  });

  test('sends a link, which signs the user in once with a new password and ends old sessions', async () => {
    const user = await seedUser(cms);
    const old = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.forgotPassword({ collection: 'users', email: 'SARA@example.com', origin: 'https://site.example' });
    await cms.settle();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'sara@example.com', from: 'cms@example.com', subject: 'Reset your password' });
    expect(outbox[0].text).toMatch(/https:\/\/site\.example\/admin\/reset\/[\w-]{43}/);
    expect(outbox[0].text).toMatch(/within 60 minutes/);
    const token = linkToken(outbox[0]);
    const [row] = await raw(`select reset_token_hash from users where id = '${user.id}'`);
    expect(row.reset_token_hash).not.toBe(token);

    const weak = await cms.resetPassword({ collection: 'users', token, password: 'short' }).catch((e) => e);
    expect(weak.errors).toEqual([{ path: 'password', message: 'Must be at least 12 characters.' }]);

    const result = await cms.resetPassword({ collection: 'users', token, password: 'my new long password' });
    expect(result.user.id).toBe(user.id);
    expect(await cms.verifySession(result.token)).not.toBeNull();
    expect(await cms.verifySession(old.token)).toBeNull();
    await expect(cms.resetPassword({ collection: 'users', token, password: 'another long password' })).rejects.toThrow(/invalid or has expired/);
    await cms.login({ collection: 'users', email: 'sara@example.com', password: 'my new long password' });
  });

  test('expired links are refused; a reset also unlocks the account', async () => {
    const user = await seedUser(cms);
    await setCreds(user.id, { lockUntil: new Date(Date.now() + 600_000).toISOString() });
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com' });
    await cms.settle();
    const token = linkToken(outbox[0]);
    await setCreds(user.id, { resetExpiresAt: new Date(Date.now() - 1).toISOString() });
    await expect(cms.resetPassword({ collection: 'users', token, password: 'my new long password' })).rejects.toThrow(/expired/);

    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com' });
    await cms.settle();
    await cms.resetPassword({ collection: 'users', token: linkToken(outbox[1]), password: 'my new long password' });
    await cms.login({ collection: 'users', email: 'sara@example.com', password: 'my new long password' });
  });

  test('custom email content and serverURL', async () => {
    cms.close();
    await setup({
      serverURL: 'https://cms.example.com',
      auth: { forgotPassword: { expiration: 600, generateEmail: ({ url, user, locale }) => ({ subject: `Hi ${user.name} (${locale})`, text: url }) } }
    });
    await seedUser(cms);
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com', origin: 'https://ignored.example', locale: 'ar' });
    await cms.settle();
    expect(outbox[0].subject).toBe('Hi Sara (ar)');
    expect(outbox[0].text).toMatch(/^https:\/\/cms\.example\.com\/admin\/reset\//);
  });

  test('without email configured, development prints the link', async () => {
    cms.close();
    await setup({ email: undefined });
    await seedUser(cms);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com' });
    await cms.settle();
    expect(info.mock.calls[0][0]).toMatch(/password reset link for sara@example\.com: \/admin\/reset\//);
    info.mockRestore();
  });

  test('without email configured, development prints a custom email, which may link elsewhere', async () => {
    cms.close();
    await setup({ email: undefined, auth: { forgotPassword: { generateEmail: ({ token }) => ({ subject: 'Reset', text: `/reset-password#${token}` }) } } });
    await seedUser(cms);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com' });
    await cms.settle();
    expect(info.mock.calls[0][0]).toMatch(/password reset link for sara@example\.com: \/reset-password#[\w-]{43}$/);
    info.mockRestore();
  });
});

describe('first user', () => {
  beforeEach(() => setup());

  test('only while the admin user collection is empty; gets every role', async () => {
    expect(await cms.needsFirstUser()).toBe(true);
    const result = await cms.registerFirstUser({ data: { name: 'Owner', email: 'owner@example.com', password: PASSWORD, roles: [] } });
    expect(result.user.roles).toEqual(['admin', 'editor']);
    expect(await cms.verifySession(result.token)).not.toBeNull();
    expect(await cms.needsFirstUser()).toBe(false);
    await expect(cms.registerFirstUser({ data: { name: 'Eve', email: 'eve@example.com', password: PASSWORD } })).rejects.toBeInstanceOf(Forbidden);
  });

  test('validation still applies', async () => {
    const err = await cms.registerFirstUser({ data: { email: 'owner@example.com', password: 'short' } }).catch((e) => e);
    expect(err.errors.map((e) => e.path).sort()).toEqual(['name', 'password']);
    expect(await cms.needsFirstUser()).toBe(true);
  });
});

describe('API keys', () => {
  beforeEach(() => setup());

  test('created once, listed without the key, resolve to the user, revocable', async () => {
    await seedUser(cms);
    const { user } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const created = await cms.createApiKey({ user, name: 'Website build' });
    expect(created.key).toMatch(/^gk_[\w-]{43}$/);
    const list = await cms.listApiKeys({ user });
    expect(list).toEqual([{ id: created.id, prefix: created.key.slice(0, 9), name: 'Website build', collection: 'users', userId: user.id, createdAt: created.createdAt, lastUsedAt: null }]);
    expect(JSON.stringify(await raw('select * from _gluon_api_keys'))).not.toContain(created.key);

    const request = new Request('http://localhost/api/products', { headers: { authorization: `users API-Key ${created.key}` } });
    expect((await cms.authenticate(request)).user).toMatchObject({ id: user.id, collection: 'users' });
    const wrongCollection = new Request('http://localhost/', { headers: { authorization: `admins API-Key ${created.key}` } });
    expect((await cms.authenticate(wrongCollection)).invalidApiKey).toBe(true);

    await cms.revokeApiKey({ user, id: created.id });
    expect((await cms.authenticate(request)).invalidApiKey).toBe(true);
    await expect(cms.revokeApiKey({ user, id: created.id })).rejects.toThrow(/not found/);
  });

  test('need a signed-in user and a name; can be turned off', async () => {
    await expect(cms.createApiKey({ user: null, name: 'x' })).rejects.toBeInstanceOf(Unauthorized);
    await seedUser(cms);
    const { user } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await expect(cms.createApiKey({ user, name: ' ' })).rejects.toBeInstanceOf(ValidationError);
    cms.close();
    await setup({ auth: { apiKeys: false } });
    await seedUser(cms);
    const again = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await expect(cms.createApiKey({ user: again.user, name: 'x' })).rejects.toBeInstanceOf(Forbidden);
  });
});
