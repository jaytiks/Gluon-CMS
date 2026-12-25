import { randomBytes } from 'node:crypto';
import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { anyone, testAdapter } from './fixtures.js';
import { ConfigError, createCMS } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { setLogOutput } from '../src/logging/logger.js';
import { BRIDGE_VERSION, bridgeState, installBridge, removeBridge } from '../src/refresh/bridge.js';

/** @type {any} */
let cms;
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
  removeBridge();
  setLogOutput(previousLog);
});

const open = { read: anyone, create: anyone, update: anyone, delete: anyone };
const MISSING = 'the site was not started with "gluon start"';
const OTHER = 'the site was built with a different version of gluon-cms: build it again';

/** @param {any} rebuild */
const site = (rebuild) => ({
  db: testAdapter(),
  rebuild,
  collections: [
    { slug: 'articles', versions: { drafts: true }, access: open, fields: [{ name: 'title', type: 'text' }] },
    { slug: 'notes', access: open, fields: [{ name: 'text', type: 'text' }] }
  ]
});

/** @param {any} [options] @param {any} [rebuild] */
async function make(options = {}, rebuild = { inApp: true }) {
  const config = site(rebuild);
  // Production needs these, and refuses push: the tables are pushed by hand (`production` below).
  if (options.env?.NODE_ENV === 'production') {
    Object.assign(config, { db: testAdapter({ push: false }), secret: randomBytes(32).toString('base64url'), serverURL: 'https://example.com' });
  }
  cms = await createCMS(config, { env: {}, ...options });
  return cms;
}

const production = { env: { NODE_ENV: 'production' }, checkMigrations: false };

/** A refresh that the test ends itself, or that fails while `failing` is set. */
function refresher({ held = false } = {}) {
  const r = {
    calls: 0,
    active: 0,
    most: 0,
    failing: false,
    /** @type {(() => void)[]} */
    waiting: [],
    release: () => r.waiting.shift()?.(),
    async refresh() {
      r.calls++;
      r.most = Math.max(r.most, ++r.active);
      if (held) await new Promise((resolve) => r.waiting.push(() => resolve(undefined)));
      r.active--;
      if (r.failing) throw new Error('page /a answered 500');
    }
  };
  return r;
}

const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
const advance = (ms) => vi.advanceTimersByTimeAsync(ms);
const note = () => cms.create({ collection: 'notes', data: { text: 'a' } });
const errors = () => logged.filter(([level]) => level === 'error');

describe('config', () => {
  const check = (rebuild) => {
    try {
      return sanitizeConfig(site(rebuild)).rebuild;
    } catch (e) {
      if (e instanceof ConfigError) return e.problems;
      throw e;
    }
  };

  test('inApp has its own delays', () => {
    expect(check({ inApp: true })).toMatchObject({ inApp: true, url: null, trigger: null, delay: 1000, maxDelay: 10_000 });
    expect(check({ inApp: true, delay: 20_000 })).toMatchObject({ delay: 20_000, maxDelay: 20_000 });
    expect(check({ url: 'https://x' })).toMatchObject({ inApp: false, delay: 10_000, maxDelay: 300_000 });
    expect(check({ inApp: false })).toBeNull();
  });

  test('reports bad values', () => {
    expect(check({ inApp: 'yes' }).join()).toMatch(/rebuild.inApp: must be true or false/);
    expect(check({ inApp: true, url: 'https://x' }).join()).toMatch(/rebuild: give only one of url, trigger and inApp\./);
    expect(check({ inApp: true, trigger: () => {} }).join()).toMatch(/give only one of url, trigger and inApp\./);
    expect(check({ url: 'https://x', trigger: () => {} }).join()).toMatch(/give either url or trigger, not both/);
    const problems = check({ inApp: true, method: 'PUT', headers: {}, body: 'x', timeout: 5 }).join();
    for (const key of ['method', 'headers', 'body', 'timeout']) {
      expect(problems).toContain(`rebuild.${key}: has no effect with inApp.`);
    }
  });
});

describe('the bridge', () => {
  test('is null when missing, of another version, or with a problem', () => {
    expect(bridgeState()).toEqual({ bridge: null, problem: MISSING });
    const bridge = installBridge({ refresh: async () => {} });
    expect(globalThis[Symbol.for('gluon.refresh')]).toBe(bridge);
    expect(bridge).toMatchObject({ version: 1, problem: null, run: null });
    expect(BRIDGE_VERSION).toBe(1);
    expect(bridgeState()).toEqual({ bridge, problem: null });
    bridge.problem = 'no good';
    expect(bridgeState()).toEqual({ bridge: null, problem: 'no good' });
    bridge.version = 2;
    expect(bridgeState()).toEqual({ bridge: null, problem: OTHER });
    removeBridge();
    expect(bridgeState().bridge).toBeNull();
  });
});

describe('refresh after content changes', () => {
  test('a change refreshes once, after the delay', async () => {
    const r = refresher();
    installBridge(r);
    await make();
    expect(cms.rebuild).toMatchObject({ enabled: true, inApp: true, connected: true });
    fakeTimers();
    await cms.create({ collection: 'articles', data: { title: 'Draft' }, draft: true });
    expect(cms.rebuild.pending).toBe(0);
    await note();
    await note();
    await advance(999);
    expect(r.calls).toBe(0);
    await advance(1);
    await cms.settle();
    expect(r.calls).toBe(1);
    expect(cms.rebuild.last).toEqual({ at: expect.any(String), reason: 'content', count: 2, ok: true });
    expect(logged).toContainEqual(['info', 'Gluon: static pages updated (2 change(s)).']);
  });

  test('a change during a refresh starts another afterwards', async () => {
    const r = refresher({ held: true });
    const bridge = installBridge(r);
    await make();
    fakeTimers();
    await note();
    await advance(1000);
    await note();
    const button = cms.rebuild.now();
    const start = bridge.run?.();
    await advance(60_000);
    expect(r.calls).toBe(1);
    while (r.calls < 3 || r.active) {
      r.release();
      await advance(1000);
    }
    expect(await Promise.all([button, start])).toEqual([true, true]);
    expect(r.most).toBe(1);
  });

  // Without the button or `run`, only the queued change can start the second one.
  test('the change alone starts the next refresh', async () => {
    const r = refresher({ held: true });
    installBridge(r);
    await make();
    fakeTimers();
    await note();
    await advance(1000);
    await note();
    r.release();
    await advance(1000);
    expect(r.calls).toBe(2);
    r.release();
    await cms.settle();
    expect(cms.rebuild.last).toEqual({ at: expect.any(String), reason: 'content', count: 1, ok: true });
  });

  test('retries after 10 s, 30 s, 60 s, then every 5 min, until one succeeds', async () => {
    const r = refresher();
    r.failing = true;
    installBridge(r);
    const failed = [];
    await make({}, { inApp: true, onError: (err, batch) => failed.push(batch.reason) });
    fakeTimers();
    await note();
    await advance(1000);
    expect(r.calls).toBe(1);
    expect(logged).toContainEqual(['error', 'Gluon: updating the static pages failed:', expect.anything()]);

    let calls = 1;
    for (const ms of [10_000, 30_000, 60_000, 300_000, 300_000]) {
      await advance(ms - 1);
      expect(r.calls).toBe(calls);
      await advance(1);
      expect(r.calls).toBe(++calls);
    }
    expect(failed).toEqual(['content', 'retry', 'retry', 'retry', 'retry', 'retry']);
    expect(cms.rebuild.failures).toBe(6);

    r.failing = false;
    await advance(300_000);
    expect(cms.rebuild.last).toMatchObject({ reason: 'retry', count: 0, ok: true });
    expect(logged).toContainEqual(['info', 'Gluon: static pages updated (retry).']);
    await advance(900_000);
    expect(r.calls).toBe(calls + 1);

    r.failing = true;
    await cms.rebuild.now();
    await advance(9999);
    expect(r.calls).toBe(calls + 2);
    await advance(1);
    expect(r.calls).toBe(calls + 3);
  });

  test('a change or the button does not wait for the retry', async () => {
    const r = refresher();
    r.failing = true;
    installBridge(r);
    await make();
    fakeTimers();
    expect(await cms.rebuild.now()).toBe(false);
    await note();
    await advance(1000);
    expect(r.calls).toBe(2);
    // The second failure waits 30 s; the first retry, due at 10 s, is gone.
    await advance(29_999);
    expect(r.calls).toBe(2);
    r.failing = false;
    expect(await cms.rebuild.now()).toBe(true);
    expect(logged).toContainEqual(['info', 'Gluon: static pages updated (manually).']);
    await advance(600_000);
    expect(r.calls).toBe(3);
  });

  test('bridge.run refreshes with reason start', async () => {
    const r = refresher();
    const bridge = installBridge(r);
    await make();
    expect(await bridge.run?.()).toBe(true);
    expect(r.calls).toBe(1);
    expect(cms.rebuild.last).toMatchObject({ reason: 'start', count: 0, ok: true });
    expect(logged).toContainEqual(['info', 'Gluon: static pages updated (at start).']);
    r.failing = true;
    expect(await bridge.run?.()).toBe(false);
  });
});

describe('without a usable bridge', () => {
  const unusable = [
    ['missing', MISSING, () => {}],
    ['another version', OTHER, () => (installBridge(refresher()).version = 2)]
  ];
  for (const [name, problem, install] of /** @type {[string, string, () => void][]} */ (unusable)) {
    test(`not connected in production: ${name}`, async () => {
      install();
      const failed = [];
      await make(production, { inApp: true, onError: (e) => failed.push(e) });
      await cms.adapter.push({});
      await note();
      await note();
      expect(await cms.rebuild.now()).toBe(false);
      expect(cms.rebuild).toMatchObject({ enabled: true, connected: false, pending: 0, failures: 0, last: null });
      expect(logged.filter(([level]) => level === 'warn')).toEqual([
        ['warn', `Gluon: config.rebuild.inApp is on, but ${problem}, so content changes made here do not update the static pages.`]
      ]);
      expect(errors()).toEqual([]);
      expect(failed).toEqual([]);
    });
  }

  test('a problem found after the CMS was created disconnects it', async () => {
    const r = refresher();
    const bridge = installBridge(r);
    await make();
    await note();
    bridge.problem = 'the build does not fit';
    expect(cms.rebuild.connected).toBe(false);
    await cms.rebuild.flush();
    expect(await cms.rebuild.now()).toBe(false);
    await note();
    expect(cms.rebuild.pending).toBe(0);
    expect(r.calls).toBe(0);
    expect(errors()).toEqual([]);
  });

  test('another version outside production warns too', async () => {
    installBridge(refresher()).version = 2;
    await make();
    expect(cms.rebuild).toMatchObject({ enabled: true, connected: false });
    expect(logged.filter(([level]) => level === 'warn')).toHaveLength(1);
  });

  test('off in development, builds and the CLI', async () => {
    await make();
    expect(cms.rebuild).toMatchObject({ enabled: false, connected: false });
    await cms.close();
    installBridge(refresher());
    for (const options of [{ building: true }, { cli: true }]) {
      await make(options);
      expect(cms.rebuild.enabled).toBe(false);
      await cms.close();
    }
    removeBridge();
    await make({ ...production, cli: true });
    expect(cms.rebuild.enabled).toBe(false);
    expect(logged.filter(([level]) => level === 'warn')).toEqual([]);
  });

  test('inApp: false leaves the warning about a missing deploy hook', async () => {
    await make(production, { inApp: false, url: undefined });
    expect(cms.rebuild.enabled).toBe(false);
    expect(logged.filter(([level]) => level === 'warn')).toEqual([['warn', expect.stringContaining('has no url or trigger')]]);
  });

  test('url and trigger are always connected', async () => {
    await make({}, { trigger: () => {} });
    expect(cms.rebuild).toMatchObject({ inApp: false, connected: true });
  });
});

describe('close()', () => {
  test('starts no refresh, and cancels the waiting change and retry', async () => {
    const r = refresher();
    r.failing = true;
    installBridge(r);
    await make();
    fakeTimers();
    await cms.rebuild.now();
    await note();
    await cms.close();
    expect(cms.rebuild.pending).toBe(0);
    await advance(600_000);
    expect(r.calls).toBe(1);
    cms = null;
  });

  test('waits for a running refresh, and starts none for those waiting on it', async () => {
    const r = refresher({ held: true });
    const bridge = installBridge(r);
    await make();
    fakeTimers();
    const first = bridge.run?.();
    const button = cms.rebuild.now();
    await note();
    let closed = false;
    const closing = cms.close().then(() => (closed = true));
    await advance(1000);
    expect(closed).toBe(false);
    r.release();
    await closing;
    expect(await Promise.all([first, button])).toEqual([true, false]);
    await advance(600_000);
    expect(r.calls).toBe(1);
    cms = null;
  });
});

describe('a refresh given up because the server is closing', () => {
  test('is not logged, retried or reported', async () => {
    let calls = 0;
    installBridge({
      refresh: async () => {
        calls++;
        throw Object.assign(new Error('the server is closing'), { gluonCode: 'closing' });
      }
    });
    const failed = [];
    await make({}, { inApp: true, onError: (e) => failed.push(e) });
    fakeTimers();
    await note();
    await advance(600_000);
    expect(calls).toBe(1);
    expect(cms.rebuild).toMatchObject({ failures: 0, last: null });
    expect(errors()).toEqual([]);
    expect(failed).toEqual([]);
  });
});

describe('cms.handle marks the route', () => {
  /** @param {any} platform @param {string | null} [id] */
  const event = (platform, id = '/[slug]') => ({
    request: new Request('http://localhost/a'),
    url: new URL('http://localhost/a'),
    route: { id },
    locals: /** @type {any} */ ({}),
    cookies: { set() {} },
    platform
  });
  const resolve = () => vi.fn(async () => new Response('page'));

  test('writes the route id, and refuses routes outside `only`', async () => {
    await make();
    const marker = /** @type {any} */ ({});
    await cms.handle({ event: event({ gluonRefresh: marker }), resolve: resolve() });
    expect(marker.routeId).toBe('/[slug]');
    await cms.handle({ event: event({ gluonRefresh: marker }, null), resolve: resolve() });
    expect(marker.routeId).toBeNull();

    const inside = resolve();
    await cms.handle({ event: event({ gluonRefresh: { only: new Set(['/[slug]']) } }), resolve: inside });
    expect(inside).toHaveBeenCalled();

    const outside = resolve();
    const refused = event({ gluonRefresh: { only: new Set(['/']) } });
    const response = await cms.handle({ event: refused, resolve: outside });
    expect(response.status).toBe(404);
    expect(outside).not.toHaveBeenCalled();
    expect(refused.locals).toEqual({});
  });

  test('changes nothing without a marker', async () => {
    await make();
    for (const platform of [undefined, { req: {} }]) {
      const next = resolve();
      const response = await cms.handle({ event: event(platform), resolve: next });
      expect(response.status).toBe(200);
    }
  });
});
