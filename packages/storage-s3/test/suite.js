/** What any provider must do. Run against the fake server and, if configured, a real one. */
import { randomBytes } from 'node:crypto';
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { s3Storage } from '../src/index.js';

export const bytes = (text) => new TextEncoder().encode(text);
export const textOf = async (file) => new Response(file.body).text();
export const listed = async (storage, prefix) => {
  const out = [];
  for await (const item of storage.list({ prefix })) out.push(item);
  return out;
};

/**
 * @param {string} name
 * @param {() => Promise<import('../src/index.js').S3StorageOptions>} options
 * @param {{ timeout?: number, after?: () => Promise<void> }} [settings]
 */
export function describeStorage(name, options, { timeout = 20_000, after } = {}) {
  describe(name, { timeout }, () => {
    /** @type {any} */
    let storage;
    /** @type {any} */
    let base;
    const made = new Set();
    const put = async (key, text, extra = {}) => {
      made.add(key);
      await storage.put({ key, body: bytes(text), contentType: 'text/plain', ...extra });
    };

    beforeAll(async () => {
      base = await options();
      // Everything goes under a folder of its own, so that only the test's files are removed.
      const own = `gluon-test-${randomBytes(8).toString('hex')}`;
      base.prefix = base.prefix ? `${base.prefix}/${own}` : own;
      storage = s3Storage(base);
    });
    afterAll(async () => {
      for (const key of made) await storage.delete(key);
      await after?.();
    }, timeout);

    test('stores, reads and describes a file', async () => {
      await put('media/a.txt', 'hello world');
      const file = await storage.get('media/a.txt');
      expect(file).toMatchObject({ size: 11, totalSize: 11 });
      expect(file.etag).toBeTruthy();
      expect(file.lastModified).toBeInstanceOf(Date);
      expect(await textOf(file)).toBe('hello world');
      const info = await storage.stat('media/a.txt');
      expect(info).toEqual({ totalSize: 11, etag: file.etag, lastModified: file.lastModified });
      expect(await storage.has('media/a.txt')).toBe(true);
    });

    test('reads a range', async () => {
      const part = await storage.get('media/a.txt', { start: 6, end: 10 });
      expect(part).toMatchObject({ size: 5, totalSize: 11 });
      expect(await textOf(part)).toBe('world');
      const clipped = await storage.get('media/a.txt', { start: 6, end: 500 });
      expect(clipped.size).toBe(5);
      await clipped.body.cancel();
    });

    test('an empty file, with and without a range', async () => {
      await put('media/empty.txt', '');
      for (const range of [undefined, { start: 0, end: 0 }]) {
        const file = await storage.get('media/empty.txt', range);
        expect(file).toMatchObject({ size: 0, totalSize: 0 });
        expect(await textOf(file)).toBe('');
      }
      expect(await storage.stat('media/empty.txt')).toMatchObject({ totalSize: 0 });
    });

    test('a missing file', async () => {
      expect(await storage.get('media/none.txt')).toBeNull();
      expect(await storage.get('media/none.txt', { start: 0, end: 0 })).toBeNull();
      expect(await storage.stat('media/none.txt')).toBeNull();
      expect(await storage.has('media/none.txt')).toBe(false);
      await storage.delete('media/none.txt');
    });

    test('never overwrites, unless asked to', async () => {
      await put('media/b.txt', 'first');
      await expect(put('media/b.txt', 'second')).rejects.toMatchObject({ code: 'EEXIST' });
      expect(await textOf(await storage.get('media/b.txt'))).toBe('first');
      await put('media/b.txt', 'third', { overwrite: true });
      expect(await textOf(await storage.get('media/b.txt'))).toBe('third');
      await storage.delete('media/b.txt');
      expect(await storage.has('media/b.txt')).toBe(false);
    });

    test('concurrent puts of one name: exactly one wins', async () => {
      const results = await Promise.allSettled([0, 1, 2, 3].map((n) => put('media/race.txt', `writer ${n}`)));
      const won = results.flatMap((r, n) => (r.status === 'fulfilled' ? [n] : []));
      expect(won).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(r.reason.code).toBe('EEXIST');
      expect(await textOf(await storage.get('media/race.txt'))).toBe(`writer ${won[0]}`);
    });

    test('lists a folder, not its siblings', async () => {
      const keys = ['list/1.txt', 'list/2.txt', 'list/3.txt', 'list/4.txt', 'list/5.txt'];
      for (const [i, key] of keys.entries()) await put(key, 'x'.repeat(i + 1));
      await put('list-old/1.txt', 'old');
      const found = await listed(storage, 'list/');
      expect(found).toEqual(keys.map((key, i) => ({ key, size: i + 1 })));
      expect((await listed(storage, 'list-old/')).map((o) => o.key)).toEqual(['list-old/1.txt']);
      expect(await listed(storage, 'nothing/')).toEqual([]);
      expect((await listed(storage, '')).map((o) => o.key)).toEqual(expect.arrayContaining([...keys, 'list-old/1.txt']));
    });

    test('a larger file is streamed whole', async () => {
      const body = new Uint8Array(randomBytes(2 * 1024 * 1024));
      made.add('media/big.bin');
      await storage.put({ key: 'media/big.bin', body, contentType: 'application/octet-stream' });
      const file = await storage.get('media/big.bin');
      expect(file.body).toBeInstanceOf(ReadableStream);
      expect(Buffer.from(await new Response(file.body).arrayBuffer()).equals(Buffer.from(body))).toBe(true);
    });

    test('without conditional writes, the name is checked first', async () => {
      const plain = s3Storage({ ...base, conditionalWrites: false });
      const file = { key: 'media/plain.txt', body: bytes('one'), contentType: 'text/plain' };
      made.add(file.key);
      await plain.put(file);
      await expect(plain.put({ ...file, body: bytes('two') })).rejects.toMatchObject({ code: 'EEXIST' });
      await plain.put({ ...file, body: bytes('three'), overwrite: true });
      expect(await textOf(await plain.get(file.key))).toBe('three');
    });
  });
}
