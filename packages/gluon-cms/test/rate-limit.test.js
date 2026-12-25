import { describe, test, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { createCMS, ConfigError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { createRateLimiter, memoryRateLimitStore } from '../src/auth/rate-limit.js';
import { sanitizeRateLimit } from '../src/auth/rate-limit-config.js';
import {
  createAddressResolver,
  inRange,
  networkOf,
  normalizeIP,
  parseIP,
  parseRange,
  pickClientAddress,
  sanitizeTrustedProxies
} from '../src/http/client-address.js';
import * as route from '../src/sveltekit/rest.js';
import { makeCMS, authSiteConfig, seedUser, TEST_SECRET } from './fixtures.js';

const ORIGIN = 'http://localhost:5173';

/** A sanitized rateLimit config with overrides. */
const rules = (input = {}) => {
  const problems = [];
  const out = sanitizeRateLimit(input, (w, m) => problems.push(`${w}: ${m}`));
  if (problems.length) throw new Error(problems.join('\n'));
  return out;
};

const trust = (input) => {
  const problems = [];
  const out = sanitizeTrustedProxies(input, (w, m) => problems.push(`${w}: ${m}`));
  return { out, problems };
};

/** A minimal SvelteKit RequestEvent. */
function event({ peer = '203.0.113.9', xff, socket = true, path: p = '/api/users/login', method = 'GET', body } = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (xff !== undefined) headers['x-forwarded-for'] = xff;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers.origin = ORIGIN;
  }
  return {
    url: new URL(`${ORIGIN}${p}`),
    request: new Request(`${ORIGIN}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    locals: /** @type {any} */ ({}),
    platform: socket ? { req: { socket: { remoteAddress: peer } } } : undefined,
    // adapter-node with ADDRESS_HEADER unset returns the socket address here
    getClientAddress: () => peer
  };
}

describe('IP parsing', () => {
  test('IPv4, IPv6, mapped IPv4, ports, brackets and zones', () => {
    expect(normalizeIP('192.0.2.1')).toBe('192.0.2.1');
    expect(normalizeIP(' 192.0.2.1:8080 ')).toBe('192.0.2.1');
    expect(normalizeIP('::ffff:192.0.2.1')).toBe('192.0.2.1');
    expect(normalizeIP('::ffff:c000:201')).toBe('192.0.2.1');
    expect(normalizeIP('2001:DB8::1')).toBe('2001:db8:0:0:0:0:0:1');
    expect(normalizeIP('[2001:db8::1]:443')).toBe('2001:db8:0:0:0:0:0:1');
    expect(normalizeIP('fe80::1%eth0')).toBe('fe80:0:0:0:0:0:0:1');
    expect(normalizeIP('::')).toBe('0:0:0:0:0:0:0:0');
    expect(normalizeIP('64:ff9b::192.0.2.1')).toBe('64:ff9b:0:0:0:0:c000:201');
    for (const bad of ['', 'unknown', '256.1.1.1', '1.2.3', '01.2.3.4', '1::2::3', '1:2:3:4:5:6:7:8:9', 'gggg::1', null, 42, '1.2.3.4, 5.6.7.8']) {
      expect(parseIP(bad)).toBeNull();
    }
  });

  test('CIDR ranges and matching', () => {
    const r = parseRange('10.0.0.0/8');
    expect(inRange(parseIP('10.200.3.4'), r)).toBe(true);
    expect(inRange(parseIP('11.0.0.1'), r)).toBe(false);
    expect(inRange(parseIP('::ffff:10.1.1.1'), r)).toBe(true);
    const odd = parseRange('172.16.0.0/12');
    expect(inRange(parseIP('172.31.255.255'), odd)).toBe(true);
    expect(inRange(parseIP('172.32.0.0'), odd)).toBe(false);
    const v6 = parseRange('2001:db8:abcd::/48');
    expect(inRange(parseIP('2001:db8:abcd:12::1'), v6)).toBe(true);
    expect(inRange(parseIP('2001:db8:abce::1'), v6)).toBe(false);
    expect(inRange(parseIP('10.0.0.1'), v6)).toBe(false);
    expect(inRange(parseIP('192.0.2.7'), parseRange('192.0.2.7'))).toBe(true);
    expect(inRange(parseIP('192.0.2.8'), parseRange('192.0.2.7'))).toBe(false);
    expect(inRange(parseIP('0.0.0.1'), parseRange('0.0.0.0/0'))).toBe(true);
    for (const bad of ['10.0.0.0/33', '2001:db8::/129', '10.0.0.0/8/1', '1.2.3.4:80', '[::1]', 'nope/8', '10.0.0.0/x']) {
      expect(parseRange(bad)).toBeNull();
    }
  });

  test('networks are /24 for IPv4 and /64 for IPv6', () => {
    expect(networkOf('198.51.100.77')).toBe('198.51.100.0/24');
    expect(networkOf('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2:0:0:0:0/64');
    expect(networkOf('garbage')).toBeNull();
  });
});

describe('trustedProxies', () => {
  test('config is checked', () => {
    expect(trust(undefined).out).toBeNull();
    expect(trust(2).out).toEqual({ hops: 2 });
    expect(trust(['loopback', '10.0.0.0/8', '2001:db8::/32']).problems).toEqual([]);
    expect(trust(0).problems[0]).toMatch(/^trustedProxies: as a number/);
    expect(trust([]).problems[0]).toMatch(/^trustedProxies:/);
    expect(trust(['10.0.0.0/8', 'proxy.internal']).problems).toEqual([expect.stringMatching(/^trustedProxies\[1\]: "proxy.internal"/)]);
    const db = sqliteAdapter({ url: ':memory:' });
    expect(() => sanitizeConfig({ db, trustedProxies: ['*'] })).toThrow(ConfigError);
    expect(sanitizeConfig({ db, trustedProxies: 'private' }).trustedProxies.ranges.length).toBeGreaterThan(0);
  });

  test('without trustedProxies, getClientAddress is used as it is (and ignores X-Forwarded-For)', () => {
    const resolve = createAddressResolver(null);
    expect(resolve(event({ peer: '203.0.113.9', xff: '1.1.1.1' }))).toBe('203.0.113.9');
    expect(resolve({ getClientAddress: () => { throw new Error('prerendering'); } })).toBeNull();
  });

  test('a made-up X-Forwarded-For from an untrusted peer is ignored', () => {
    const resolve = createAddressResolver(trust(['10.0.0.0/8']).out);
    expect(resolve(event({ peer: '203.0.113.9', xff: '1.2.3.4' }))).toBe('203.0.113.9');
  });

  test('the first untrusted hop from the right is the client, whatever the visitor prepends', () => {
    const resolve = createAddressResolver(trust(['10.0.0.0/8', 'loopback']).out);
    // visitor sent "X-Forwarded-For: 6.6.6.6"; the proxy appended the real address
    expect(resolve(event({ peer: '10.0.0.2', xff: '6.6.6.6, 198.51.100.4' }))).toBe('198.51.100.4');
    // two trusted proxies in a row
    expect(resolve(event({ peer: '127.0.0.1', xff: '6.6.6.6, 198.51.100.4, 10.1.2.3' }))).toBe('198.51.100.4');
    // IPv6 client, IPv4-mapped peer
    expect(resolve(event({ peer: '::ffff:10.0.0.2', xff: '2001:db8::5' }))).toBe('2001:db8:0:0:0:0:0:5');
    // everything trusted: the leftmost address
    expect(resolve(event({ peer: '10.0.0.2', xff: '10.9.9.9' }))).toBe('10.9.9.9');
    // no header: the trusted proxy itself
    expect(resolve(event({ peer: '10.0.0.2' }))).toBe('10.0.0.2');
    // a garbled hop where the client should be: unknown, not whatever is left of it
    expect(resolve(event({ peer: '10.0.0.2', xff: '6.6.6.6, not-an-ip' }))).toBeNull();
  });

  test('the socket address is preferred over getClientAddress (which ADDRESS_HEADER may have set)', () => {
    const resolve = createAddressResolver(trust(['10.0.0.0/8']).out);
    const e = event({ peer: '10.0.0.2', xff: '198.51.100.4' });
    e.getClientAddress = () => '6.6.6.6';
    expect(resolve(e)).toBe('198.51.100.4');
    // other adapters: getClientAddress stands in for the peer
    expect(resolve(event({ peer: '203.0.113.9', xff: '1.2.3.4', socket: false }))).toBe('203.0.113.9');
  });

  test('a hop count takes that many proxies from the right, like adapter-node XFF_DEPTH', () => {
    const resolve = createAddressResolver(trust(1).out);
    expect(resolve(event({ peer: '10.0.0.2', xff: '6.6.6.6, 198.51.100.4' }))).toBe('198.51.100.4');
    const two = createAddressResolver(trust(2).out);
    expect(two(event({ peer: '10.0.0.2', xff: '6.6.6.6, 198.51.100.4, 10.0.0.9' }))).toBe('198.51.100.4');
    // fewer hops than proxies: the request skipped the proxies, the address is unknown
    expect(two(event({ peer: '198.51.100.4' }))).toBeNull();
    expect(pickClientAddress(['x', '10.0.0.1'], { hops: 1 })).toBeNull();
  });
});

describe('rate limiter', () => {
  afterEach(() => vi.restoreAllMocks());

  test('options are checked', () => {
    const problems = [];
    sanitizeRateLimit({ store: 'redis', unknownAddress: 'allow', perNetwork: 0, perAccount: 'yes', extra: 1 }, (w, m) => problems.push(`${w}: ${m}`));
    const p = problems.join('\n');
    expect(p).toMatch(/rateLimit\.store/);
    expect(p).toMatch(/rateLimit\.unknownAddress/);
    expect(p).toMatch(/rateLimit\.perNetwork/);
    expect(p).toMatch(/rateLimit\.perAccount/);
    expect(p).toMatch(/rateLimit: unknown option "extra"/);
    expect(rules()).toMatchObject({ store: 'memory', storeExplicit: false, unknownAddress: 'shared', perNetwork: 5, perAccount: true });
  });

  test('an unknown client address does not fail open: one shared bucket, and a one-time warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const limiter = createRateLimiter(rules({ login: { max: 2, window: 60 } }));
    expect(await limiter.check('login', null)).toEqual({ ok: true });
    expect(await limiter.check('login', undefined)).toEqual({ ok: true });
    expect(await limiter.check('login', 'garbage')).toEqual({ ok: false, retryAfter: 60 });
    expect(warn.mock.calls.filter(([m]) => /no usable client address/.test(m))).toHaveLength(1);
    // a known address has its own bucket
    expect(await limiter.check('login', '198.51.100.1')).toEqual({ ok: true });
  });

  test('unknownAddress: "block" refuses requests without an address', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const limiter = createRateLimiter(rules({ unknownAddress: 'block' }));
    expect(await limiter.check('login', null)).toEqual({ ok: false, retryAfter: 60 });
    expect(await limiter.check('login', '198.51.100.1')).toEqual({ ok: true });
  });

  test('an address is limited in all its spellings', async () => {
    const limiter = createRateLimiter(rules({ login: { max: 2, window: 60 }, perNetwork: false }));
    await limiter.check('login', '2001:db8::1');
    await limiter.check('login', '2001:0db8:0:0::1');
    expect((await limiter.check('login', '[2001:db8::1]:5000')).ok).toBe(false);
  });

  test('rotating addresses within one /24 or /64 is limited per network', async () => {
    const limiter = createRateLimiter(rules({ login: { max: 2, window: 60 }, perNetwork: 3 }));
    const results = [];
    for (let i = 1; i <= 8; i++) results.push((await limiter.check('login', `198.51.100.${i}`)).ok);
    expect(results).toEqual([true, true, true, true, true, true, false, false]);
    expect((await limiter.check('login', '198.51.101.1')).ok).toBe(true);
    for (let i = 1; i <= 6; i++) await limiter.check('login', `2001:db8:1:2::${i.toString(16)}`);
    expect((await limiter.check('login', '2001:db8:1:2:ffff::1')).ok).toBe(false);
    expect((await limiter.check('login', '2001:db8:1:3::1')).ok).toBe(true);
  });

  test('spreading attempts on one account over many networks is limited per account', async () => {
    const limiter = createRateLimiter(rules({ login: { max: 3, window: 60 } }), { secret: TEST_SECRET });
    const results = [];
    for (let i = 1; i <= 5; i++) results.push((await limiter.check('login', `${i}.1.1.1`, { account: i % 2 ? 'Sara@Example.com' : ' sara@example.com ' })).ok);
    expect(results).toEqual([true, true, true, false, false]);
    expect((await limiter.check('login', '9.1.1.1', { account: 'ed@example.com' })).ok).toBe(true);
    // the email itself is never a key in the store
    const keys = [];
    const spy = createRateLimiter(rules(), { secret: TEST_SECRET });
    spy.store.hit = async (key) => (keys.push(key), 1);
    await spy.check('forgotPassword', '9.1.1.1', { account: 'sara@example.com' });
    expect(keys.join(' ')).not.toMatch(/sara/);
    expect(keys).toEqual(['forgotPassword:ip:9.1.1.1', 'forgotPassword:net:9.1.1.0/24', expect.stringMatching(/^forgotPassword:account:[\w-]{32}$/)]);
  });

  test('memory store: spraying made-up addresses does not evict a hammered key', async () => {
    const store = memoryRateLimitStore({ maxKeys: 100 });
    for (let i = 0; i < 5; i++) await store.hit('login:ip:198.51.100.1', 60);
    for (let i = 0; i < 1000; i++) await store.hit(`login:ip:spray-${i}`, 60);
    expect(store.size).toBeLessThanOrEqual(100);
    expect(await store.hit('login:ip:198.51.100.1', 60)).toBe(6);
  });

  test('memory store: expired keys are dropped first and by cleanup()', async () => {
    vi.useFakeTimers();
    try {
      const store = memoryRateLimitStore({ maxKeys: 10 });
      for (let i = 0; i < 10; i++) await store.hit(`old-${i}`, 1);
      vi.advanceTimersByTime(2000);
      await store.hit('hot', 60);
      await store.hit('hot', 60);
      expect(store.size).toBe(1);
      await store.hit('short', 1);
      vi.advanceTimersByTime(2000);
      await store.cleanup();
      expect(store.size).toBe(1);
      expect(await store.hit('hot', 60)).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test('production with Postgres warns about a per-process memory store unless it was chosen', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    createRateLimiter(rules({ store: 'memory' }), { production: true, adapterName: 'postgres' });
    createRateLimiter(rules(), { production: true, adapterName: 'sqlite' });
    createRateLimiter(rules(), { production: false, adapterName: 'postgres' });
    expect(warn).not.toHaveBeenCalled();
    createRateLimiter(rules(), { production: true, adapterName: 'postgres' });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/counted in memory, per server process/));
  });

  test('a custom store receives every bucket', async () => {
    const seen = [];
    const store = { hit: async (key, w) => (seen.push([key, w]), 1) };
    const limiter = createRateLimiter(rules({ store }));
    await limiter.check('resetPassword', '203.0.113.5');
    expect(seen).toEqual([
      ['resetPassword:ip:203.0.113.5', 900],
      ['resetPassword:net:203.0.113.0/24', 900]
    ]);
  });
});

describe('database rate limit store', () => {
  /** @type {any} */
  let cms;
  afterEach(() => cms?.close());

  async function setup(rateLimit = {}) {
    const { config } = authSiteConfig({ rateLimit: { store: 'database', ...rateLimit } });
    cms = await makeCMS(config);
    return cms;
  }

  test('the table exists only with store: "database"', async () => {
    await setup();
    expect(await cms.adapter.listTables()).toContain('_gluon_rate_limits');
    expect(cms.adapter.rateLimits).toBeTruthy();
    const plain = await makeCMS(authSiteConfig().config);
    expect(await plain.adapter.listTables()).not.toContain('_gluon_rate_limits');
    expect(plain.adapter.rateLimits).toBeNull();
    await plain.close();
  });

  test('hits are counted atomically, even all at once', async () => {
    await setup();
    const store = cms.adapter.rateLimits;
    const counts = await Promise.all(Array.from({ length: 25 }, () => store.hit('k', 60)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(await store.hit('other', 60)).toBe(1);
  });

  test('a window ends, then the count starts again; cleanup() deletes expired rows', async () => {
    await setup();
    const store = cms.adapter.rateLimits;
    await store.hit('k', 60);
    await store.hit('k', 60);
    await store.hit('gone', 60);
    await cms.adapter.query(`update _gluon_rate_limits set reset_at = ${Date.now() - 1}`);
    expect(await store.hit('k', 60)).toBe(1);
    await store.cleanup();
    const rows = await cms.adapter.query('select key from _gluon_rate_limits');
    expect(rows.map((r) => r.key)).toEqual(['k']);
  });

  test('expired rows are cleaned up now and then while hitting', async () => {
    await setup();
    const { createRateLimitStore } = await import('../../drizzle/src/index.js');
    const store = createRateLimitStore({ db: cms.adapter.drizzle, schema: cms.adapter.schema, cleanupEvery: -1 });
    await store.hit('old', 60);
    await store.settle();
    await cms.adapter.query(`update _gluon_rate_limits set reset_at = ${Date.now() - 1}`);
    await store.hit('new', 60);
    await store.settle();
    expect((await cms.adapter.query('select key from _gluon_rate_limits')).map((r) => r.key)).toEqual(['new']);
  });

  test('login over REST is limited through the database store', async () => {
    await setup({ login: { max: 2, window: 60 } });
    await seedUser(cms);
    const login = (ip) =>
      cms.rest(
        new Request(`${ORIGIN}/api/users/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({ email: 'nobody@example.com', password: 'wrong password!!' })
        }),
        { clientAddress: ip }
      );
    expect((await login('198.51.100.1')).status).toBe(401);
    expect((await login('198.51.100.1')).status).toBe(401);
    expect((await login('198.51.100.1')).status).toBe(429);
    const keys = (await cms.adapter.query('select key from _gluon_rate_limits')).map((r) => String(r.key));
    expect(keys).toEqual(expect.arrayContaining(['login:ip:198.51.100.1', 'login:net:198.51.100.0/24']));
    expect(keys.join(' ')).not.toMatch(/nobody/);
  });

  test('two servers on one database share the counts', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gluon-rl-'));
    const url = `file:${path.join(dir, 'shared.db')}`;
    const make = () => {
      const { config } = authSiteConfig({ rateLimit: { store: 'database', login: { max: 3, window: 60 } } });
      return createCMS({ ...config, db: sqliteAdapter({ url, push: true }) }, { env: {} });
    };
    const a = await make();
    const b = await make();
    try {
      const results = [];
      for (const server of [a, b, a, b]) results.push((await server.rateLimiter.check('login', '198.51.100.1')).ok);
      expect(results).toEqual([true, true, true, false]);
    } finally {
      await a.close();
      await b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('client address through the SvelteKit routes', () => {
  /** @type {any} */
  let cms;
  afterEach(() => cms?.close());

  test('the REST route limits by the address trustedProxies gives, not by X-Forwarded-For', async () => {
    const { config } = authSiteConfig({ trustedProxies: ['10.0.0.0/8'], rateLimit: { login: { max: 2, window: 60 }, perAccount: false } });
    cms = await makeCMS(config);
    const post = async (xff) => {
      const e = event({ peer: '10.0.0.2', xff, method: 'POST', body: { email: 'nobody@example.com', password: 'wrong password!!' } });
      e.locals.gluon = { cms, auth: { user: null, session: null, via: null } };
      return (await route.POST(e)).status;
    };
    // the attacker changes the header on every attempt; the proxy appends their real address
    expect(await post('1.1.1.1, 198.51.100.4')).toBe(401);
    expect(await post('2.2.2.2, 198.51.100.4')).toBe(401);
    expect(await post('3.3.3.3, 198.51.100.4')).toBe(429);
    expect(await post('198.51.100.5')).toBe(401);
    expect(cms.clientAddress(event({ peer: '10.0.0.2', xff: '6.6.6.6, 198.51.100.4' }))).toBe('198.51.100.4');
  });
});
