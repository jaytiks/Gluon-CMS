import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { weakSecretReason, KNOWN_PLACEHOLDER_SECRETS } from '../src/config/production.js';
import { firstUserMode, sameSecret } from '../src/auth/setup.js';
import { createAdmin } from '../src/cli/create-admin.js';
import { run } from '../src/cli/index.js';
import { load } from '../src/admin/load.js';
import { actions } from '../src/admin/actions.js';
import { ConfigError, createCMS } from '../src/index.js';
import { authSiteConfig, makeCMS, PASSWORD } from './fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..', '..');
const fresh = () => randomBytes(32).toString('base64url');
const SECRET = fresh();
const SETUP_TOKEN = fresh();
const db = { init: async () => ({}) };
const base = (over = {}) => ({ db, collections: [], secret: SECRET, ...over });
const PROD = { NODE_ENV: 'production', ORIGIN: 'https://www.example.com' };

/** The problems a config produces, and any warnings. */
function check(config, env = PROD, options = {}) {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (m) => warnings.push(m);
  try {
    sanitizeConfig(config, { env, ...options });
    return { problems: [], warnings };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    return { problems: e.problems, warnings };
  } finally {
    console.warn = originalWarn;
  }
}
const problems = (...args) => check(...args).problems;

describe('production secrets', () => {
  test('random values pass', () => {
    for (let i = 0; i < 500; i++) {
      expect(weakSecretReason(randomBytes(32).toString('base64url'))).toBeNull();
      expect(weakSecretReason(randomBytes(32).toString('hex'))).toBeNull();
      expect(weakSecretReason(randomBytes(24).toString('base64'))).toBeNull();
    }
    expect(weakSecretReason('quilt marble Tundra 47 obey lantern; vivid 9 Saxophone')).toBeNull();
  });

  test('a random hex value with a short run in it passes', () => {
    // Hex has 16 characters, so about 1 in 10,000 random values has six in a row by chance.
    const rest = '7c1e9b04d2f85a3608e4b71d9f20c6a35be8174d0a92f6c3b1';
    for (const run of ['000000', 'ffffff', '123456', 'fedcba', '7777777', '3456789']) {
      expect([run, weakSecretReason(rest + run + '8d07e2b4')]).toEqual([run, null]);
      expect([run, weakSecretReason((rest + run + '8d07e2b4').toUpperCase())]).toEqual([run, null]);
    }
  });

  test('128 random bits in hex pass, also with little variety', () => {
    // Values like these are 1 in 900 of what `openssl rand -hex 16` makes.
    for (const value of ['67dd5d6747fd11955d49465a4b7f4556', '00770e80fbc07f50ece75f0f8e7fa7af']) {
      expect(weakSecretReason(value)).toBeNull();
      expect(weakSecretReason(value.toUpperCase())).toBeNull();
    }
    expect(weakSecretReason('abababcdcdababcdababcdcdcdababab')).toMatch(/different characters/);
    // Digits alone keep the stricter rules.
    expect(weakSecretReason('20261223202612242027010120270214')).not.toBeNull();
  });

  test('long or several runs in a hex value, and any run in other values, are refused', () => {
    const rest = '7c1e9b04d2f85a3608e4b71d9f20c6a35be8174d0a92f6c3b1';
    expect(weakSecretReason(rest + '0000000000')).toMatch(/repeats/);
    expect(weakSecretReason(rest + '0123456789')).toMatch(/consecutive/);
    expect(weakSecretReason('123456789012345678901234567890ab')).toMatch(/consecutive/);
    expect(weakSecretReason('000000' + rest + '111111')).toMatch(/repeats/);
    expect(weakSecretReason('000000' + rest + '123456')).toMatch(/repeats|consecutive/);
    expect(weakSecretReason('Zq8_vT3-mK0xWn5RbYc7tHgLs000000PdJe')).toMatch(/repeats/);
    expect(weakSecretReason('Zq8_vT3-mK0xWn5RbYc7tHgLs123456PdJe')).toMatch(/consecutive/);
  });

  test('weak, repeated and placeholder values are refused', () => {
    expect(weakSecretReason(undefined)).toMatch(/missing/);
    expect(weakSecretReason('short')).toMatch(/at least 32/);
    expect(weakSecretReason('x'.repeat(32))).toMatch(/repeats/);
    expect(weakSecretReason('abcdefghijklmnopqrstuvwxyz0123456789')).toMatch(/consecutive/);
    expect(weakSecretReason('abab'.repeat(10))).toMatch(/pattern/);
    expect(weakSecretReason('aAbB1-'.repeat(2) + 'aaBB11--'.repeat(3))).toMatch(/different characters/);
    expect(weakSecretReason('a1b2c3d4e5'.repeat(4))).toMatch(/pattern/);
    expect(weakSecretReason('aaaaa1aaaaa2aaaaa3aaaaa4aaaaa5aaaaa6aaaaa7aaaaa8aaaaa9')).toMatch(/predictable/);
    expect(weakSecretReason('my-super-secret-value-for-the-site-1')).toMatch(/placeholder.*secret/);
    expect(weakSecretReason('CHANGEME-ZJx81kQpL0vW2mNbYc7tRgHs')).toMatch(/placeholder/);
    for (const known of KNOWN_PLACEHOLDER_SECRETS) expect(weakSecretReason(known)).not.toBeNull();
  });

  test('every secret-like value published in the repository is refused', () => {
    /** @type {string[]} */
    const found = [];
    // .env.example files, commented-out lines included.
    for (const app of readdirSync(path.join(repo, 'apps'))) {
      let text = '';
      try {
        text = readFileSync(path.join(repo, 'apps', app, '.env.example'), 'utf8');
      } catch {
        continue;
      }
      for (const m of text.matchAll(/^#?\s*(GLUON_SECRET|GLUON_SETUP_TOKEN)=(.+)$/gm)) found.push(m[2].trim());
    }
    // The development fallback in the example's config: `secret: env.GLUON_SECRET ?? '…'`.
    const config = readFileSync(path.join(repo, 'apps/example/cms.config.js'), 'utf8');
    for (const m of config.matchAll(/secret:[^\n]*?'([^']{16,})'/g)) found.push(m[1]);
    // Test fixtures.
    const fixtures = readFileSync(path.join(here, 'fixtures.js'), 'utf8');
    for (const m of fixtures.matchAll(/TEST_SECRET = '([^']+)'/g)) found.push(m[1]);
    expect(found.length).toBeGreaterThanOrEqual(4);
    for (const value of found) expect([value, weakSecretReason(value)]).not.toEqual([value, null]);
  });

  test('sanitizeConfig refuses weak secrets and reused values, and says how to fix them', () => {
    expect(problems(base({ secret: 'x'.repeat(32) })).join()).toMatch(/secret: repeats.*randomBytes\(32\)/);
    expect(problems(base({ secret: 'example-dev-secret-not-for-production-0000' })).join()).toMatch(/secret: is a placeholder/);
    expect(problems(base(), { ...PROD, GLUON_SETUP_TOKEN: SECRET }).join()).toMatch(/GLUON_SETUP_TOKEN \(environment\): has the same value as secret/);
    expect(problems(base(), { ...PROD, GLUON_SETUP_TOKEN: 'replace-me-with-a-different-random-value-of-32-or-more-characters' }).join()).toMatch(/GLUON_SETUP_TOKEN/);
    expect(problems(base(), { ...PROD, GLUON_SETUP_TOKEN: SETUP_TOKEN })).toEqual([]);
    // Missing secret: one clear problem, not two.
    expect(problems(base({ secret: undefined }))).toEqual(['secret: is required in production and must be at least 32 characters long.']);
  });
});

describe('production configuration', () => {
  test('the public address must be set and use HTTPS', () => {
    expect(problems(base())).toEqual([]);
    expect(problems(base({ serverURL: 'https://www.example.com' }), { NODE_ENV: 'production' })).toEqual([]);
    expect(problems(base(), { NODE_ENV: 'production' }).join()).toMatch(/public address of the site is not set.*ORIGIN=https/);
    expect(problems(base({ serverURL: 'http://www.example.com' })).join()).toMatch(/serverURL: "http:\/\/www.example.com" uses plain HTTP.*GLUON_ALLOW_INSECURE_HTTP/);
    expect(problems(base(), { ...PROD, ORIGIN: 'http://localhost:3000' }).join()).toMatch(/ORIGIN \(environment\).*plain HTTP/);
    expect(problems(base({ serverURL: 'ftp://x.example' })).join()).toMatch(/must start with https/);
    expect(problems(base({ serverURL: 'not a url' })).join()).toMatch(/not a valid address/);
  });

  test('a plain-HTTP address needs the explicit opt-out, and warns', () => {
    const r = check(base(), { ...PROD, ORIGIN: 'http://localhost:4198', GLUON_ALLOW_INSECURE_HTTP: 'true' });
    expect(r.problems).toEqual([]);
    expect(r.warnings.join()).toMatch(/plain HTTP.*GLUON_ALLOW_INSECURE_HTTP/);
    expect(problems(base(), { ...PROD, ORIGIN: 'http://localhost:4198', GLUON_ALLOW_INSECURE_HTTP: 'no' })).not.toEqual([]);
  });

  test('development conveniences are refused: schema push, localhost and http CORS origins', () => {
    const pushing = { init: async () => ({}), options: { push: true } };
    expect(problems(base({ db: pushing })).join()).toMatch(/db.push: push is a development tool and is refused when NODE_ENV=production/);
    expect(problems(base({ cors: ['http://localhost:5173'] })).join()).toMatch(/cors\[0\]: .*development address/);
    expect(problems(base({ cors: ['http://app.example.com'] })).join()).toMatch(/cors\[0\]: .*must use https/);
    expect(problems(base({ cors: ['https://app.example.com'] }))).toEqual([]);
  });

  test('development, building and the CLI are not held to the server rules', () => {
    const weak = base({ secret: 'x'.repeat(32), serverURL: 'http://localhost:5173', cors: ['http://localhost:5173'], db: { init: db.init, options: { push: true } } });
    expect(problems(weak, {})).toEqual([]);
    expect(problems(weak, { NODE_ENV: 'development' })).toEqual([]);
    expect(problems(base({ secret: undefined }), { NODE_ENV: 'production' }, { building: true })).toEqual([]);
    // The CLI needs no public address, but still checks secrets and any address it is given.
    expect(problems(base(), { NODE_ENV: 'production' }, { cli: true })).toEqual([]);
    expect(problems(base({ secret: 'x'.repeat(32) }), { NODE_ENV: 'production' }, { cli: true })).not.toEqual([]);
  });
});

describe('the first administrator', () => {
  /** @type {any} */
  let cms;
  let dir = '';
  let n = 0;
  beforeEach(() => {
    dir = path.join(here, '.tmp', `prod-${process.pid}-${Date.now()}-${n++}`);
    mkdirSync(dir, { recursive: true });
  });
  afterEach(async () => {
    await cms?.close();
    cms = null;
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A CMS running as in production: the tables are made by a development instance first
   * (production refuses push), then the same database is opened with NODE_ENV=production.
   */
  async function production(env = {}) {
    const url = `file:${path.join(dir, 'site.db')}`;
    const { config } = authSiteConfig();
    const dev = await createCMS({ ...config, db: sqliteAdapter({ url, push: true }) }, { env: {} });
    await dev.close();
    cms = await createCMS({ ...config, secret: SECRET, db: sqliteAdapter({ url, migrationDir: path.join(dir, 'migrations') }) }, { env: { ...PROD, ...env } });
    return cms;
  }

  async function api(method, apiPath, { body, headers = {} } = {}) {
    const request = new Request(`https://www.example.com/api${apiPath}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(method === 'GET' ? {} : { origin: 'https://www.example.com' }), ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    const res = await cms.rest(request, { clientAddress: '10.0.0.1' });
    return { status: res.status, body: await res.json() };
  }

  const owner = { name: 'Owner', email: 'owner@example.com', password: PASSWORD };

  test('development is unchanged: whoever comes first creates the account', async () => {
    cms = await makeCMS(authSiteConfig().config);
    expect(firstUserMode(cms)).toBe('open');
    const res = await cms.registerFirstUser({ data: owner });
    expect(res.user.roles).toEqual(['admin', 'editor']);
  });

  test('production locks the web sign-up and explains what to do', async () => {
    await production();
    expect(await api('GET', '/users/first-register')).toEqual({ status: 200, body: { needed: true, mode: 'locked' } });
    const r = await api('POST', '/users/first-register', { body: owner });
    expect(r.status).toBe(403);
    expect(r.body.errors?.[0]?.message ?? r.body.message).toMatch(/gluon create-admin/);
    await expect(cms.registerFirstUser({ data: owner })).rejects.toThrow(/turned off in production/);
    expect(await cms.needsFirstUser()).toBe(true);
    // Trusted server code (a seed script) may still do it.
    await cms.registerFirstUser({ data: owner, overrideAccess: true });
    expect(await cms.needsFirstUser()).toBe(false);
  });

  test('production with GLUON_ALLOW_OPEN_FIRST_USER is open again', async () => {
    await production({ GLUON_ALLOW_OPEN_FIRST_USER: 'true' });
    expect((await api('POST', '/users/first-register', { body: owner })).status).toBe(201);
  });

  test('a setup token is checked in constant time and works once', async () => {
    await production({ GLUON_SETUP_TOKEN: SETUP_TOKEN });
    expect((await api('GET', '/users/first-register')).body.mode).toBe('token');
    expect((await api('POST', '/users/first-register', { body: owner })).status).toBe(403);
    expect((await api('POST', '/users/first-register', { body: { ...owner, setupToken: SETUP_TOKEN.slice(1) } })).status).toBe(403);
    expect((await api('POST', '/users/first-register', { body: owner, headers: { 'x-gluon-setup-token': 'nope' } })).status).toBe(403);
    const ok = await api('POST', '/users/first-register', { body: { ...owner, setupToken: SETUP_TOKEN } });
    expect(ok.status).toBe(201);
    expect(ok.body.user).not.toHaveProperty('setupToken');
    // Once an account exists the token is useless.
    const again = await api('POST', '/users/first-register', { body: { ...owner, email: 'eve@example.com' }, headers: { 'x-gluon-setup-token': SETUP_TOKEN } });
    expect(again.status).toBe(403);
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret('', '')).toBe(false);
  });

  test('the admin panel shows the locked screen, and the token form posts the token', async () => {
    await production({ GLUON_SETUP_TOKEN: SETUP_TOKEN });
    const event = async (form) => {
      const url = new URL('https://www.example.com/admin/create-first-user');
      const body = form ? new FormData() : undefined;
      for (const [k, v] of Object.entries(form ?? {})) body.set(k, v);
      const cookies = [];
      const e = {
        url,
        params: { path: 'create-first-user' },
        request: new Request(url, { method: form ? 'POST' : 'GET', headers: form ? { origin: url.origin } : {}, body }),
        locals: {},
        cookies: { set: (...a) => cookies.push(a) },
        getClientAddress: () => '10.0.0.7'
      };
      await cms.handle({ event: e, resolve: async () => new Response('ok') });
      return e;
    };
    expect((await load(await event())).setup).toBe('token');
    const data = JSON.stringify(owner);
    const wrong = await actions.firstUser(await event({ _data: data, confirm: PASSWORD, setupToken: 'wrong' }));
    expect(isActionFailure(wrong) && wrong.status).toBe(403);
    try {
      await actions.firstUser(await event({ _data: data, confirm: PASSWORD, setupToken: SETUP_TOKEN }));
      throw new Error('expected a redirect');
    } catch (err) {
      expect(isRedirect(err)).toBe(true);
    }
    expect(await cms.needsFirstUser()).toBe(false);

    await cms.close();
    cms = null;
    rmSync(path.join(dir, 'site.db'), { force: true });
    await production();
    expect((await load(await event())).setup).toBe('locked');
  });

  test('gluon create-admin: password from stdin, never from argv', async () => {
    await production();
    const out = [];
    const log = (m) => out.push(m);
    expect(await createAdmin(cms, { email: 'a@example.com', password: 'x' }, { log, stdin: PASSWORD })).toBe(1);
    expect(out.pop()).toMatch(/Never pass a password on the command line/);
    expect(await createAdmin(cms, {}, { log, stdin: PASSWORD })).toBe(1);
    expect(out.pop()).toMatch(/--email/);
    // Validation errors are reported plainly (here: the password is too short).
    expect(await createAdmin(cms, { email: 'ada@example.com', name: 'Ada' }, { log, stdin: 'short\n' })).toBe(1);
    expect(out.pop()).toMatch(/not created[\s\S]*password/);
    // A piped stream works; the trailing newline is not part of the password.
    expect(await createAdmin(cms, { email: 'ada@example.com', name: 'Ada' }, { log, stdin: Readable.from([`${PASSWORD}\n`]) })).toBe(0);
    expect(out.pop()).toMatch(/Created the administrator ada@example.com in "users" with roles: admin, editor/);
    const { user } = await cms.login({ collection: 'users', email: 'ada@example.com', password: PASSWORD });
    expect(user.roles).toEqual(['admin', 'editor']);
    // A second administrator only on request.
    expect(await createAdmin(cms, { email: 'bob@example.com', name: 'Bob' }, { log, stdin: PASSWORD })).toBe(1);
    expect(out.pop()).toMatch(/already has accounts.*--additional/);
    expect(await createAdmin(cms, { email: 'bob@example.com', name: 'Bob', additional: true }, { log, stdin: PASSWORD })).toBe(0);
  });

  test('gluon create-admin through the CLI entry point', async () => {
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `import { sqliteAdapter } from '@gluon-cms/db-sqlite';
export default ({ env }) => ({
  secret: env.GLUON_SECRET,
  db: sqliteAdapter({ url: env.DATABASE_URL, push: env.NODE_ENV !== 'production' }),
  collections: [{ slug: 'users', auth: { password: { hashCost: 16384 } }, fields: [{ name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'] }] }]
});
`
    );
    const out = [];
    const env = { DATABASE_URL: `file:${path.join(dir, 'cli.db')}`, GLUON_SECRET: SECRET };
    const cli = (args, extra = {}) => run(args, { cwd: dir, log: (m) => out.push(m), env: { ...env, ...extra }, stdin: PASSWORD });
    expect(await cli(['create-admin', '--email', 'root@example.com', '--password', 'hunter2hunter2'])).toBe(1);
    expect(out.pop()).toMatch(/Never pass a password/);
    expect(await cli(['create-admin', '--email', 'root@example.com'])).toBe(0);
    expect(out.pop()).toMatch(/Created the administrator root@example.com/);
    // In production the CLI still refuses a weak secret.
    await expect(cli(['create-admin', '--email', 'x@example.com', '--additional'], { NODE_ENV: 'production', GLUON_SECRET: 'x'.repeat(40) })).rejects.toThrow(/secret: repeats/);
  });
});
