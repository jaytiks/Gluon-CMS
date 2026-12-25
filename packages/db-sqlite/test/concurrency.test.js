import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createCMS } from '../../gluon-cms/src/index.js';
import { sqliteAdapter } from '../src/index.js';

// Writes that arrive together, on a real file: in-memory databases have one connection and never
// meet SQLite's write lock.

/** @type {string} */
let dir;
/** @type {any[]} */
let open;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'gluon-sqlite-'));
  open = [];
});
afterEach(async () => {
  for (const cms of open) await cms.close();
  rmSync(dir, { recursive: true, force: true });
});

/** @param {{ hooks?: any, busyTimeout?: number, push?: boolean, config?: Record<string, any> }} [options] */
async function site({ hooks, busyTimeout, push = true, config = {} } = {}) {
  const cms = await createCMS(
    /** @type {any} */ ({
      secret: 'x'.repeat(40),
      db: sqliteAdapter({ url: `file:${path.join(dir, 'cms.db')}`, push, busyTimeout }),
      collections: [
        { slug: 'notes', hooks, fields: [{ name: 'title', type: 'text' }] },
        { slug: 'logs', fields: [{ name: 'title', type: 'text' }] },
        ...(config.collections ?? [])
      ],
      ...(config.rateLimit ? { rateLimit: config.rateLimit } : {})
    }),
    { env: {} }
  );
  open.push(cms);
  return cms;
}

const create = (cms, title, args = {}) => cms.create({ collection: 'notes', data: { title }, overrideAccess: true, ...args });
const count = async (cms, collection = 'notes') => (await cms.count({ collection, overrideAccess: true })).totalDocs;
const range = (n) => Array.from({ length: n }, (_, i) => i);

/** Hold a write transaction open until `release()` is called. */
async function holdTransaction(cms) {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => (release = () => resolve(undefined)));
  /** @type {(tx: any) => void} */
  let started = () => {};
  const ready = new Promise((resolve) => (started = resolve));
  const done = cms.adapter.transaction(async (tx) => {
    started(tx);
    await gate;
  });
  await ready;
  return { release, done };
}

describe('simultaneous writes in one process', () => {
  test.each([2, 5, 50])('%i creates, then updates, all succeed', async (n) => {
    const cms = await site();
    const start = Date.now();
    const docs = await Promise.all(range(n).map((i) => create(cms, `note ${i}`)));
    expect(await count(cms)).toBe(n);

    await Promise.all(docs.map((d, i) => cms.update({ collection: 'notes', id: d.id, data: { title: `new ${i}` }, overrideAccess: true })));
    const { docs: after } = await cms.find({ collection: 'notes', limit: 0, overrideAccess: true });
    expect(after.map((d) => d.title).sort()).toEqual(range(n).map((i) => `new ${i}`).sort());
    // One wait on SQLite's own lock is 5 seconds.
    expect(Date.now() - start).toBeLessThan(4000);
  });

  test('two CMS instances on one file share the queue', async () => {
    const a = await site();
    const b = await site({ push: false });
    await Promise.all(range(10).map((i) => create(i % 2 ? a : b, `note ${i}`)));
    expect(await count(a)).toBe(10);
  });

  test('writes outside a transaction wait for the open one', async () => {
    const cms = await site({
      config: {
        rateLimit: { store: 'database' },
        collections: [{ slug: 'users', auth: true, fields: [] }]
      }
    });
    const user = await cms.create({ collection: 'users', data: { email: 'a@example.com', password: 'correct horse battery' }, overrideAccess: true });
    const tx = await holdTransaction(cms);
    const now = new Date().toISOString();
    const writes = Promise.all([
      cms.adapter.rateLimits.hit('k', 60),
      cms.adapter.rateLimits.hit('k', 60),
      cms.adapter.auth.createSession({
        row: { id: 's1', tokenHash: 'h', collection: 'users', userId: user.id, createdAt: now, lastUsedAt: now, expiresAt: now, absoluteExpiresAt: now }
      }),
      cms.adapter.run(`insert into notes (id, title, created_at, updated_at) values ('raw', 'raw', '${now}', '${now}')`),
      cms.adapter.runStatements([`insert into notes (id, title, created_at, updated_at) values ('batch', 'batch', '${now}', '${now}')`])
    ]);
    let settled = false;
    writes.then(() => (settled = true), () => (settled = true));
    await sleep(30);
    expect(settled).toBe(false);
    tx.release();
    await tx.done;
    expect((await writes).slice(0, 2)).toEqual([1, 2]);
    expect(await cms.adapter.auth.findSession({ tokenHash: 'h' })).toMatchObject({ id: 's1' });
    expect(await count(cms)).toBe(2);
  });

  test('reads do not wait, and see only what is committed', async () => {
    const cms = await site();
    await create(cms, 'before');
    const tx = await holdTransaction(cms);
    const waiting = create(cms, 'after');
    expect(await count(cms)).toBe(1);
    expect(await cms.adapter.query('/* note */ with n as (select title from notes) select * from n')).toMatchObject([{ title: 'before' }]);
    tx.release();
    await Promise.all([tx.done, waiting]);
    expect(await count(cms)).toBe(2);
  });
});

describe('failures', () => {
  test('a rolled back transaction does not hold up later writes', async () => {
    const cms = await site({
      hooks: {
        beforeChange: [
          async ({ data, req }) => {
            await req.cms.create({ collection: 'logs', data: { title: data.title }, overrideAccess: true, req });
            if (data.title.startsWith('bad')) throw new Error('refused');
          }
        ]
      }
    });
    const results = await Promise.allSettled(['bad 1', 'good 1', 'bad 2', 'good 2'].map((t) => create(cms, t)));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'rejected', 'fulfilled']);
    await create(cms, 'good 3');
    expect(await count(cms)).toBe(3);
    // What the refused writes had already stored is gone.
    expect(await count(cms, 'logs')).toBe(3);
  });

  test('a failed statement does not hold up later writes', async () => {
    const cms = await site();
    await expect(cms.adapter.run('insert into missing values (1)')).rejects.toThrow();
    await expect(cms.adapter.runStatements(['insert into missing values (1)'])).rejects.toThrow();
    await create(cms, 'a');
    expect(await count(cms)).toBe(1);
  });
});

describe('nested calls', () => {
  test('a call with req joins the open transaction and never waits in the queue', async () => {
    const cms = await site({
      hooks: {
        beforeChange: [
          async ({ data, req }) => {
            await req.cms.create({ collection: 'logs', data: { title: data.title }, overrideAccess: true, req });
          }
        ]
      }
    });
    await Promise.all(range(10).map((i) => create(cms, `note ${i}`)));
    expect(await count(cms)).toBe(10);
    expect(await count(cms, 'logs')).toBe(10);
  });

  test('an awaited call without req fails after busyTimeout, without stopping the process', async () => {
    /** @type {any} */
    let error;
    const cms = await site({
      busyTimeout: 300,
      hooks: {
        beforeChange: [
          async ({ data, req }) => {
            if (data.title !== 'nested') return;
            await req.cms.create({ collection: 'logs', data: { title: 'x' }, overrideAccess: true }).catch((err) => (error = err));
          }
        ]
      }
    });
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    await create(cms, 'nested');
    clearInterval(timer);
    expect(error).toMatchObject({ code: 'SQLITE_BUSY' });
    expect(error.message).toMatch(/pass `req`/);
    expect(ticks).toBeGreaterThan(5);
    // The write that gave up left the queue, and the next one goes ahead.
    await create(cms, 'next');
    expect(await count(cms)).toBe(2);
    expect(await count(cms, 'logs')).toBe(0);
  });

  test('busyTimeout limits one transaction, not the length of the queue', async () => {
    const cms = await site({ busyTimeout: 400, hooks: { beforeChange: [() => sleep(100)] } });
    await Promise.all(range(8).map((i) => create(cms, `note ${i}`)));
    expect(await count(cms)).toBe(8);
  });
});
