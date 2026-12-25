import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { makeCMS, authSiteConfig, seedUser, PASSWORD } from './fixtures.js';
import { REDACTED, redact, redactHeaders, redactString, redactUrl } from '../src/logging/redact.js';
import { logger, setLogOutput } from '../src/logging/logger.js';
import { checkEmailDelivery, sendTestEmail } from '../src/email/delivery.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { run } from '../src/cli/index.js';

// A configuration the production checks accept (see config/production.js).
const PROD_SECRET = 'Vb3q-Lk9_ZpX2mR7tW1yN8cJ4hF6dS0aE5gU';
const PROD_ENV = { NODE_ENV: 'production', ORIGIN: 'https://www.example.com' };

/** @type {any[]} */
let logged;
/** @type {any} */
let previousLog;
/** @type {any} */
let cms;

beforeEach(() => {
  logged = [];
  previousLog = setLogOutput({
    info: (...a) => logged.push(['info', ...a]),
    warn: (...a) => logged.push(['warn', ...a]),
    error: (...a) => logged.push(['error', ...a])
  });
});
afterEach(async () => {
  await cms?.close();
  cms = null;
  setLogOutput(previousLog);
});

/** Everything written to the log, as one string (errors with message and stack). */
const logText = () =>
  logged
    .flat()
    .map((v) => (v instanceof Error ? `${v.message}\n${v.stack}` : typeof v === 'string' ? v : JSON.stringify(v)))
    .join('\n');

const token = () => randomBytes(32).toString('base64url');

describe('redact', () => {
  test('secret keys are removed at any depth, other values kept', () => {
    const out = redact({
      email: 'sara@example.com',
      password: 'hunter2hunter2',
      nested: { resetTokenHash: 'abc', apiKey: 'k', totpSecret: 'JBSWY3DPEHPK3PXP', tokenExpiration: 3600 },
      headers: { authorization: 'Bearer x', cookie: 'a=b' },
      roles: ['admin'],
      list: [{ sessionToken: 's' }],
      flag: true
    });
    expect(out).toEqual({
      email: 'sara@example.com',
      password: REDACTED,
      nested: { resetTokenHash: REDACTED, apiKey: REDACTED, totpSecret: REDACTED, tokenExpiration: 3600 },
      headers: { authorization: REDACTED, cookie: REDACTED },
      roles: ['admin'],
      list: [{ sessionToken: REDACTED }],
      flag: true
    });
  });

  test('strings: reset links, auth headers, API keys, cookies, query tokens, key=value pairs, JWTs, long tokens', () => {
    const t = token();
    const cases = [
      [`open https://example.com/admin/reset/${t} now`, 'open https://example.com/admin/reset/[REDACTED] now'],
      ['Authorization: Bearer abcdefghijklmnop', 'Authorization: [REDACTED] [REDACTED]'],
      ['header users API-Key gk_AbC123xyz', 'header users API-Key [REDACTED]'],
      ['key gk_AbC123xyz_-9', 'key gk_[REDACTED]'],
      [`cookie: theme=dark; __Host-gluon_session=${t}`, 'cookie: [REDACTED]; __Host-gluon_session=[REDACTED]'],
      ['https://x.test/cb?code=123&state=ok&access_token=zzz', 'https://x.test/cb?code=[REDACTED]&state=ok&access_token=[REDACTED]'],
      ['login failed password=hunter2 for sara', 'login failed password=[REDACTED] for sara'],
      ['{"password":"hunter2"}', '{"password":"[REDACTED]"}'],
      ['jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_nature-x', 'jwt [REDACTED]'],
      ['hash $scrypt$n=16384,r=8,p=1$c2FsdA$aGFzaA', 'hash [REDACTED]'],
      [`raw ${t} token`, 'raw [REDACTED] token'],
      ['hex 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08', 'hex [REDACTED]']
    ];
    for (const [input, expected] of cases) expect(redactString(input)).toBe(expected);
  });

  test('ids, slugs, paths and ordinary text are kept', () => {
    const keep = [
      'document 0190a3c2-7f3e-7b2a-9c1d-123456789abc was saved',
      'slug how-to-reset-your-password-in-2024',
      'at file:///srv/site/node_modules/drizzle-orm/sqlite-core/session.js:12:3',
      'The email or password is incorrect.',
      'https://example.com/products?page=2&sort=-createdAt'
    ];
    for (const s of keep) expect(redactString(s)).toBe(s);
  });

  test('URLs, Headers, Requests and Errors', () => {
    const t = token();
    expect(redactUrl(new URL(`https://example.com/admin/reset/${t}?token=${t}`))).toBe('https://example.com/admin/reset/[REDACTED]?token=[REDACTED]');
    const headers = new Headers({ authorization: 'users API-Key gk_x', cookie: 'gluon_session=y', 'user-agent': 'UA' });
    expect(redactHeaders(headers)).toEqual({ authorization: REDACTED, cookie: REDACTED, 'user-agent': 'UA' });
    const req = redact(new Request(`https://example.com/admin/reset/${t}`, { headers }));
    expect(JSON.stringify(req)).not.toContain(t);

    class ProviderError extends Error {}
    const err = Object.assign(new ProviderError(`send failed for https://example.com/admin/reset/${t}`, { cause: new Error(`token=${t}`) }), {
      code: 'E_SEND',
      apiKey: 'sk_live_123'
    });
    const safe = /** @type {any} */ (redact(err));
    expect(safe).toBeInstanceOf(ProviderError);
    expect(safe.message).toBe('send failed for https://example.com/admin/reset/[REDACTED]');
    expect(safe.stack).not.toContain(t);
    expect(safe.cause.message).toBe('token=[REDACTED]');
    expect(safe.code).toBe('E_SEND');
    expect(safe.apiKey).toBe(REDACTED);
    expect(err.message).toContain(t); // the original is untouched
  });

  test('cycles and odd values do not throw', () => {
    const a = /** @type {any} */ ({ name: 'a' });
    a.self = a;
    expect(redact(a)).toEqual({ name: 'a', self: '[Circular]' });
    expect(redact(null)).toBe(null);
    expect(redact(42)).toBe(42);
    expect(redact(new Uint8Array(3))).toBe('[Uint8Array]');
  });

  test('the logger redacts every argument', () => {
    const t = token();
    logger.error('failed:', new Error(`reset /admin/reset/${t}`), { password: 'x' });
    expect(logText()).not.toContain(t);
    expect(logged[0][3]).toEqual({ password: REDACTED });
  });
});

describe('password reset email and logs', () => {
  test('development without email: the link is printed, nothing else leaks', async () => {
    const built = authSiteConfig();
    delete built.config.email;
    cms = await makeCMS(built.config);
    await seedUser(cms);
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com', origin: 'http://localhost:5173' });
    await cms.settle();
    expect(logged).toHaveLength(1);
    expect(logged[0][0]).toBe('info');
    expect(logged[0][1]).toMatch(/^Gluon \(development\): password reset link for sara@example\.com: http:\/\/localhost:5173\/admin\/reset\/[\w-]{43}$/);
  });

  test('production without email: an error, never the link', async () => {
    const built = authSiteConfig();
    delete built.config.email;
    cms = await makeCMS(built.config);
    cms.env = { NODE_ENV: 'production' }; // the reset path reads the environment when sending
    await seedUser(cms);
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com', origin: 'https://example.com' });
    await cms.settle();
    expect(logged.map((l) => l[0])).toEqual(['error']);
    expect(logText()).toMatch(/no email is configured/);
    expect(logText()).not.toMatch(/\/reset\//);
  });

  test('a provider error that echoes the message is logged with the link removed', async () => {
    const built = authSiteConfig();
    built.config.email = {
      from: 'cms@example.com',
      send: async (message) => {
        throw new Error(`Provider rejected: ${message.text}`);
      }
    };
    cms = await makeCMS(built.config);
    await seedUser(cms);
    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com', origin: 'https://example.com' });
    await cms.settle();
    expect(logged[0][1]).toBe('Gluon: sending the password reset email failed:');
    expect(logText()).toContain('/admin/reset/[REDACTED]');
    expect(logText()).not.toMatch(/\/reset\/(?!\[REDACTED\])/);
  });

  test('REST 500 errors are logged redacted', async () => {
    const built = authSiteConfig();
    const pages = built.config.collections.find((c) => c.slug === 'pages');
    const secret = token();
    pages.hooks = { beforeChange: [() => { throw new Error(`database said: token=${secret}`); }] };
    cms = await makeCMS(built.config);
    await seedUser(cms, { roles: ['editor'] });
    const { token: session } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const res = await cms.rest(
      new Request('https://example.com/api/pages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://example.com', cookie: `__Host-gluon_session=${session}` },
        body: JSON.stringify({ title: 'x', slug: 'x' })
      })
    );
    expect(res.status).toBe(500);
    expect(logText()).toContain('token=[REDACTED]');
    expect(logText()).not.toContain(secret);
  });
});

describe('email configuration checks', () => {
  const db = { init: async () => ({}) };
  const config = (extra = {}) =>
    sanitizeConfig({ db, secret: PROD_SECRET, collections: [{ slug: 'users', auth: true, fields: [] }], ...extra }, { env: PROD_ENV });

  test('production startup warns loudly when accounts exist but email is not configured', () => {
    expect(checkEmailDelivery(config(), { NODE_ENV: 'production' })).toBe(true);
    expect(logged[0][0]).toBe('warn');
    expect(logged[0][1]).toMatch(/NO EMAIL IS CONFIGURED/);
    expect(logged[0][1]).toMatch(/"users"/);
    expect(logged[0][1]).toMatch(/gluon email:test/);

    logged.length = 0;
    expect(checkEmailDelivery(config({ email: { send: async () => {} } }), { NODE_ENV: 'production' })).toBe(false);
    expect(checkEmailDelivery(config(), {})).toBe(false);
    expect(checkEmailDelivery(sanitizeConfig({ db }, { env: {} }), { NODE_ENV: 'production' })).toBe(false);
    expect(logged).toEqual([]);
  });

  test('sendTestEmail reports success and failure clearly', async () => {
    const sent = [];
    const ok = await sendTestEmail(config({ email: { from: 'cms@example.com', send: async (m) => void sent.push(m) } }), { to: 'me@example.com' });
    expect(ok).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ to: 'me@example.com', from: 'cms@example.com', subject: 'Gluon CMS test email' });

    const failing = config({ email: { send: async () => { throw new Error('535 auth failed (password=hunter2)'); } } });
    expect(await sendTestEmail(failing, { to: 'me@example.com' })).toEqual({ ok: false, error: '535 auth failed (password=[REDACTED]' }); // the value runs to the next space: better too much than too little
    expect(await sendTestEmail(config(), { to: 'me@example.com' })).toMatchObject({ ok: false, error: expect.stringMatching(/No email is configured/) });
    expect(await sendTestEmail(failing, { to: 'not-an-address' })).toMatchObject({ ok: false, error: expect.stringMatching(/valid address/) });
  });

  test('gluon email:test', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gluon-email-'));
    try {
      writeFileSync(
        path.join(dir, 'cms.config.js'),
        `export default ({ env }) => ({
  db: { init: async () => { throw new Error('email:test must not open the database'); } },
  email: env.NO_EMAIL ? undefined : {
    from: 'cms@example.com',
    send: async (m) => {
      if (m.to === 'fail@example.com') throw new Error('550 mailbox unavailable, api_key=abc');
      (globalThis.__gluonTestOutbox ??= []).push(m);
    }
  }
});
`
      );
      const out = [];
      const cli = (args, env = {}) => run(args, { cwd: dir, log: (m) => out.push(m), env });
      expect(await cli(['email:test', '--to', 'me@example.com'])).toBe(0);
      expect(out.join('\n')).toMatch(/✓ Sent in \d+ ms/);
      expect(/** @type {any} */ (globalThis).__gluonTestOutbox.at(-1)).toMatchObject({ to: 'me@example.com', subject: 'Gluon CMS test email' });

      out.length = 0;
      expect(await cli(['email:test', '--to', 'fail@example.com'])).toBe(1);
      expect(out.join('\n')).toMatch(/✗ The test email could not be sent: 550 mailbox unavailable, api_key=\[REDACTED\]/);

      out.length = 0;
      expect(await cli(['email:test', '--to', 'me@example.com'], { NO_EMAIL: '1' })).toBe(1);
      expect(out.join('\n')).toMatch(/No email is configured/);

      out.length = 0;
      expect(await cli(['email:test'])).toBe(1);
      expect(out.join('\n')).toMatch(/Usage: gluon email:test --to/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      delete (/** @type {any} */ (globalThis).__gluonTestOutbox);
    }
  });
});
