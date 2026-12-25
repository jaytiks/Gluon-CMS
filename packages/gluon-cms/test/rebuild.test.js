import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { anyone, authSiteConfig, makeCMS, testAdapter } from './fixtures.js';
import { ConfigError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { setLogOutput } from '../src/logging/logger.js';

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
  vi.unstubAllGlobals();
  await cms?.close();
  cms = null;
  setLogOutput(previousLog);
});

const open = { read: anyone, create: anyone, update: anyone, delete: anyone };

/** A site with a drafts collection, a plain collection and a global. */
function site(rebuild) {
  return {
    rebuild,
    collections: [
      { slug: 'articles', versions: { drafts: true }, access: open, fields: [{ name: 'title', type: 'text', required: true }] },
      { slug: 'notes', access: open, fields: [{ name: 'text', type: 'text' }] }
    ],
    globals: [{ slug: 'footer', access: { read: anyone, update: anyone }, fields: [{ name: 'text', type: 'text' }] }]
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** A delay no test waits for: rebuilds are sent with flush(). */
const LONG = 60_000;

describe('rebuild after content changes', () => {
  test('changes close together make one rebuild; draft saves make none', async () => {
    const batches = [];
    cms = await makeCMS(site({ trigger: (b) => batches.push(b), delay: LONG }));

    const draft = await cms.create({ collection: 'articles', data: { title: 'Draft' }, draft: true });
    await cms.update({ collection: 'articles', id: draft.id, data: { title: 'Still a draft' }, draft: true });
    expect(cms.rebuild.pending).toBe(0);

    const note = await cms.create({ collection: 'notes', data: { text: 'a' } });
    await cms.publish({ collection: 'articles', id: draft.id });
    await cms.updateGlobal({ slug: 'footer', data: { text: '©' } });
    expect(cms.rebuild.pending).toBe(3);
    await cms.rebuild.flush();
    expect(batches).toEqual([
      {
        reason: 'content',
        count: 3,
        changes: [
          { collection: 'notes', id: note.id, operation: 'create', locale: null },
          { collection: 'articles', id: draft.id, operation: 'publish', locale: null },
          { global: 'footer', id: expect.any(String), operation: 'update', locale: null }
        ]
      }
    ]);

    await cms.unpublish({ collection: 'articles', id: draft.id });
    await cms.delete({ collection: 'notes', id: note.id });
    await cms.rebuild.flush();
    expect(batches[1].changes.map((c) => c.operation)).toEqual(['unpublish', 'delete']);
    expect(logged.some(([level, msg]) => level === 'info' && /rebuild requested \(2 change/.test(msg))).toBe(true);
  });

  test('only the listed collections and globals; a refused write triggers nothing', async () => {
    const batches = [];
    cms = await makeCMS(site({ trigger: (b) => batches.push(b), delay: LONG, collections: ['articles'], globals: [] }));
    await cms.create({ collection: 'notes', data: { text: 'a' } });
    await cms.updateGlobal({ slug: 'footer', data: { text: 'x' } });
    await expect(cms.create({ collection: 'articles', data: {} })).rejects.toThrow();
    expect(cms.rebuild.pending).toBe(0);
    await cms.rebuild.flush();
    expect(batches).toEqual([]);
  });

  test('maxDelay caps the wait while changes keep coming; close() sends what is pending', async () => {
    const batches = [];
    cms = await makeCMS(site({ trigger: (b) => batches.push(b), delay: 60, maxDelay: 90 }));
    for (let i = 0; i < 6; i++) {
      await cms.create({ collection: 'notes', data: { text: String(i) } });
      await wait(25);
    }
    await cms.settle();
    // Without maxDelay nothing would be sent yet: each change came sooner than `delay`.
    expect(batches.length).toBeGreaterThanOrEqual(1);
    expect(cms.rebuild.pending).toBeGreaterThan(0);
    await cms.close();
    expect(cms.rebuild.pending).toBe(0);
    expect(batches.reduce((n, b) => n + b.count, 0)).toBe(6);
    cms = null;
  });

  test('calls a deploy hook URL, and reports a failure without logging the URL', async () => {
    const url = 'https://api.example.com/deploy/hooks/very-secret-hook-id';
    const calls = [];
    let status = 200;
    vi.stubGlobal('fetch', async (u, init) => {
      calls.push({ u, init });
      return new Response(null, { status });
    });
    const errors = [];
    cms = await makeCMS(
      site({
        url,
        delay: LONG,
        headers: { authorization: 'Bearer t' },
        body: ({ count }) => ({ event_type: 'content', client_payload: { count } }),
        onError: (err, batch) => errors.push([err.message, batch.count])
      })
    );
    await cms.create({ collection: 'notes', data: { text: 'a' } });
    await cms.rebuild.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].u).toBe(url);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ 'content-type': 'application/json', authorization: 'Bearer t' });
    expect(JSON.parse(calls[0].init.body)).toEqual({ event_type: 'content', client_payload: { count: 1 } });

    status = 500;
    expect(await cms.rebuild.now()).toBe(false);
    expect(cms.rebuild.failures).toBe(1);
    expect(errors).toEqual([['the deploy hook answered 500', 0]]);
    expect(JSON.stringify(logged)).not.toContain('very-secret-hook-id');
  });
});

describe('rebuild config', () => {
  const check = (rebuild, base = site(rebuild)) => {
    try {
      return sanitizeConfig({ db: testAdapter(), ...base, rebuild }).rebuild;
    } catch (e) {
      if (e instanceof ConfigError) return e.problems;
      throw e;
    }
  };

  test('is off without a url or trigger, so an unset env variable turns it off', () => {
    expect(check(undefined)).toBeNull();
    expect(check({ url: undefined, delay: 1000 })).toBeNull();
    expect(check({ url: '' })).toBeNull();
  });

  test('skips auth collections by default', () => {
    const { config } = authSiteConfig();
    const rebuild = check({ url: 'https://hooks.example.com/x' }, config);
    expect(rebuild.collections.has('users')).toBe(false);
    expect(rebuild.collections.has('pages')).toBe(true);
    expect([...rebuild.globals]).toEqual(config.globals.map((g) => g.slug));
  });

  test('reports bad values', () => {
    expect(check('yes').join()).toMatch(/rebuild: must be an object/);
    expect(check({ url: 'ftp://x' }).join()).toMatch(/rebuild.url: must be an http/);
    expect(check({ url: 'https://x', trigger: () => {} }).join()).toMatch(/either url or trigger/);
    expect(check({ url: 'https://x', delay: -1 }).join()).toMatch(/rebuild.delay/);
    expect(check({ url: 'https://x', delay: 1000, maxDelay: 10 }).join()).toMatch(/rebuild.maxDelay/);
    expect(check({ url: 'https://x', collections: ['nope'] }).join()).toMatch(/"nope" is not a collection/);
    expect(check({ url: 'https://x', hook: 1 }).join()).toMatch(/rebuild.hook: unknown option/);
  });
});

test('now() calls made while one is in flight share its request', async () => {
  let release = () => {};
  const batches = [];
  cms = await makeCMS(
    site({
      trigger: (batch) => {
        batches.push(batch);
        return new Promise((r) => (release = r));
      }
    })
  );
  const a = cms.rebuild.now();
  const b = cms.rebuild.now();
  await new Promise((r) => setTimeout(r, 0));
  expect(cms.rebuild.busy).toBe(true);
  release();
  expect(await Promise.all([a, b])).toEqual([true, true]);
  expect(batches).toHaveLength(1);
  expect(cms.rebuild.busy).toBe(false);
});
