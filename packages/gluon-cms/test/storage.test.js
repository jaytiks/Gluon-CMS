import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCMS, localDiskStorage } from '../src/index.js';
import { run } from '../src/cli/index.js';
import { memoryStorage, testAdapter, TINY_PNG } from './fixtures.js';

const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
const PDF = new TextEncoder().encode('%PDF-1.4\n%%EOF');
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

let dir;
/** @type {any} */
let cms;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gluon-storage-'));
});
afterEach(async () => {
  await cms?.close();
  cms = null;
  delete globalThis.__storages;
  await rm(dir, { recursive: true, force: true });
});

const config = (storage, upload = {}) => ({
  db: testAdapter(),
  upload: { storage },
  collections: [{ slug: 'media', access: open, upload: { imageSizes: [], mimeTypes: ['image/*', 'image/svg+xml', 'application/pdf'], ...upload }, fields: [{ name: 'alt', type: 'text' }] }]
});

const text = async (file) => new Response(file.body).text();
const collect = async (iterable) => {
  const out = [];
  for await (const item of iterable) out.push(item.key);
  return out;
};

describe('localDiskStorage', () => {
  test('stat, list and overwrite', async () => {
    const storage = localDiskStorage({ dir });
    expect(await collect(storage.list({ prefix: '' }))).toEqual([]);
    const put = (key, body, more = {}) => storage.put({ key, body: Buffer.from(body), contentType: 'text/plain', ...more });
    await put('media/a.txt', 'one');
    await put('media/b.txt', '');
    await put('docs/c.txt', 'three');
    await writeFile(join(dir, 'media', '.tmp-0123'), 'half');
    await mkdir(join(dir, 'media', 'nested'));
    await writeFile(join(dir, 'loose.txt'), 'x');

    expect(await collect(storage.list({ prefix: '' }))).toEqual(['docs/c.txt', 'media/a.txt', 'media/b.txt']);
    expect(await collect(storage.list({ prefix: 'media/' }))).toEqual(['media/a.txt', 'media/b.txt']);
    expect(await collect(storage.list({ prefix: 'media/b' }))).toEqual(['media/b.txt']);
    expect(await collect(storage.list({ prefix: 'none/' }))).toEqual([]);

    const got = await storage.get('media/a.txt');
    const info = await storage.stat('media/a.txt');
    expect(info).toEqual({ totalSize: 3, etag: got.etag, lastModified: got.lastModified });
    await got.body.cancel();
    expect(await storage.stat('media/none.txt')).toBeNull();
    const empty = await storage.get('media/b.txt');
    expect([empty.size, await text(empty)]).toEqual([0, '']);

    await expect(put('media/a.txt', 'two')).rejects.toMatchObject({ code: 'EEXIST' });
    await put('media/a.txt', 'replaced', { overwrite: true });
    expect(await text(await storage.get('media/a.txt'))).toBe('replaced');
    expect((await readdir(join(dir, 'media'))).filter((f) => f.startsWith('.tmp-'))).toEqual(['.tmp-0123']);
  });
});

describe('puts', () => {
  test('say how the file is to be served', async () => {
    const storage = memoryStorage();
    cms = await createCMS(config(storage, { imageSizes: [{ name: 'thumb', width: 1, height: 1 }] }), { env: {} });
    const png = await cms.create({ collection: 'media', data: {}, file: { data: TINY_PNG, name: 'p.png' } });
    await cms.create({ collection: 'media', data: {}, file: { data: PDF, name: 'r.pdf' } });
    await cms.create({ collection: 'media', data: {}, file: { data: SVG, name: 's.svg' } });
    const meta = (key) => {
      const { cacheControl, contentDisposition } = storage.files.get(key);
      return [cacheControl, contentDisposition];
    };
    expect(meta('media/p.png')).toEqual(['public, max-age=3600', 'inline']);
    expect(meta('media/r.pdf')).toEqual(['public, max-age=3600', 'attachment; filename="r.pdf"']);
    expect(meta('media/s.svg')).toEqual(['public, max-age=3600', 'attachment; filename="s.svg"']);
    for (const size of Object.values(png.sizes)) {
      expect(meta(`media/${size.filename}`)[0]).toBe('public, max-age=31536000, immutable');
    }
  });

  test('an SVG that is linked to directly is a download', async () => {
    const storage = Object.assign(memoryStorage(), { publicURL: (key) => `https://cdn.test/${key}` });
    cms = await createCMS(config(storage), { env: {} });
    await cms.create({ collection: 'media', data: {}, file: { data: SVG, name: 's.svg' } });
    expect(storage.files.get('media/s.svg').contentDisposition).toBe('attachment; filename="s.svg"');
  });
});

describe('serving', () => {
  const get = (headers = {}, method = 'GET') => cms.rest(new Request('http://localhost/api/media/file/r.pdf', { method, headers }));

  for (const remote of [false, true]) {
    test(`${remote ? 'with' : 'without'} stat`, async () => {
      const storage = memoryStorage({ remote });
      cms = await createCMS(config(storage), { env: {} });
      await cms.create({ collection: 'media', data: {}, file: { data: PDF, name: 'r.pdf' } });
      storage.stat = remote ? async () => ({ totalSize: PDF.length, etag: '"e"', lastModified: new Date(0) }) : undefined;
      const spy = vi.spyOn(storage, 'get');
      const statSpy = remote ? vi.spyOn(storage, 'stat') : null;
      const calls = () => {
        const n = [spy.mock.calls.length, statSpy?.mock.calls.length ?? 0];
        spy.mockClear();
        statSpy?.mockClear();
        return n;
      };

      const full = await get();
      expect([full.status, full.headers.get('content-length'), (await full.arrayBuffer()).byteLength]).toEqual([200, String(PDF.length), PDF.length]);
      expect(calls()).toEqual(remote ? [1, 1] : [2, 0]);

      const part = await get({ range: 'bytes=1-3' });
      expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, `bytes 1-3/${PDF.length}`, 'PDF']);
      expect((await get({ range: 'bytes=-2' })).headers.get('content-length')).toBe('2');
      calls();

      const head = await get({}, 'HEAD');
      expect([head.status, head.headers.get('content-length')]).toEqual([200, String(PDF.length)]);
      expect(calls()).toEqual(remote ? [0, 1] : [1, 0]);
      expect((await get({ range: 'bytes=999-' })).status).toBe(416);
      if (remote) {
        calls();
        expect((await get({ 'if-none-match': '"e"' })).status).toBe(304);
        expect(calls()).toEqual([0, 1]);
        // Deleted between the two calls.
        storage.files.clear();
        expect((await get()).status).toBe(404);
        storage.stat = async () => null;
        expect((await get()).status).toBe(404);
      }
    });
  }

  test('an empty file on local disk', async () => {
    cms = await createCMS(config(localDiskStorage({ dir })), { env: {} });
    await cms.create({ collection: 'media', data: {}, file: { data: PDF, name: 'r.pdf' } });
    await writeFile(join(dir, 'media', 'r.pdf'), '');
    const res = await get();
    expect([res.status, res.headers.get('content-length'), await res.text()]).toEqual([200, '0', '']);
  });
});

describe('prepare', () => {
  const broken = () => {
    const storage = memoryStorage();
    return Object.assign(storage, {
      prepare: vi.fn(() => {
        throw new Error('missing bucket');
      })
    });
  };

  test('runs once per storage when the database is opened', async () => {
    const storage = Object.assign(memoryStorage(), { prepare: vi.fn() });
    const c = config(storage);
    c.collections.push({ ...c.collections[0], slug: 'docs' });
    cms = await createCMS(c, { env: {} });
    expect(storage.prepare).toHaveBeenCalledTimes(1);
  });

  test('its error reaches whoever starts the site', async () => {
    await expect(createCMS(config(broken()), { env: {} })).rejects.toThrow('missing bucket');
  });

  test('not while building, not in the command line', async () => {
    for (const options of [{ building: true }, { cli: true }]) {
      const storage = broken();
      cms = await createCMS(config(storage), { env: {}, ...options });
      expect(storage.prepare).not.toHaveBeenCalled();
      await cms.close();
    }
  });
});

describe('gluon uploads:check and uploads:import', () => {
  const out = [];
  const cli = (...args) => run(args, { cwd: dir, env: {}, log: (m) => out.push(m) });
  const printed = () => out.splice(0).join('\n');
  let id = 0;

  /** A cms.config.js whose storages are the given objects. No database is ever opened. */
  async function project(storages) {
    globalThis.__storages = storages;
    const name = `config-${id++}.js`;
    await writeFile(
      join(dir, name),
      `const open = { read: () => true };
export default {
  db: { name: 'none', init: () => { throw new Error('no database expected'); } },
  collections: Object.entries(globalThis.__storages).map(([slug, storage]) => ({ slug, access: open, upload: { storage }, fields: [{ name: 'alt', type: 'text' }] }))
};
`
    );
    return ['--config', name];
  }

  test('check: a working storage, and nothing is left behind', async () => {
    const remote = memoryStorage({ remote: true });
    const root = join(dir, 'uploads');
    const flags = await project({ media: remote, docs: localDiskStorage({ dir: root }) });
    expect(await cli('uploads:check', ...flags)).toBe(0);
    const report = printed();
    expect(report).toMatch(/memory \(memory:bucket\) for media\n {2}✓ write\n {2}✓ read\n {2}✓ a second write is refused\n {2}✓ list\n {2}✓ delete/);
    expect(report).toMatch(/All storages work\./);
    expect(remote.files.size).toBe(0);
    expect(existsSync(root)).toBe(false);
  });

  test('check: problems are explained, the file is removed, exit code 1', async () => {
    const overwrites = memoryStorage();
    overwrites.put = async ({ key, body }) => void overwrites.files.set(key, { body: new Uint8Array(body) });
    const unreadable = memoryStorage();
    unreadable.get = async () => {
      throw new Error('403 Forbidden');
    };
    const unprepared = Object.assign(memoryStorage(), {
      prepare() {
        throw new Error('missing bucket.');
      }
    });
    const flags = await project({ a: overwrites, b: unreadable, c: unprepared });
    expect(await cli('uploads:check', ...flags)).toBe(1);
    const report = printed();
    expect(report).toMatch(/✗ a second write replaced the file[\s\S]*conditionalWrites: false/);
    expect(report).toMatch(/✗ read: 403 Forbidden/);
    expect(report).toMatch(/✗ settings: missing bucket\./);
    expect(report).toMatch(/- list: not supported/);
    expect(report).toMatch(/3 storage\(s\) have a problem\./);
    expect(overwrites.files.size + unreadable.files.size).toBe(0);
  });

  test('import: copies, skips what is there, reports conflicts', async () => {
    const source = join(dir, 'old');
    await mkdir(join(source, 'media'), { recursive: true });
    await mkdir(join(source, 'gone'));
    await writeFile(join(source, 'media', 'a.png'), TINY_PNG);
    await writeFile(join(source, 'media', 'b.pdf'), PDF);
    await writeFile(join(source, 'media', '.tmp-1'), 'half');
    const storage = memoryStorage();
    await storage.put({ key: 'media/b.pdf', body: Buffer.from(PDF), contentType: 'application/pdf' });
    const flags = await project({ media: storage });

    expect(await cli('uploads:import', 'old', ...flags)).toBe(0);
    let report = printed();
    expect(report).toMatch(/media: 1 copied, 1 already there/);
    expect(report).toMatch(/no upload collection has this name: gone\./);
    expect(report).toMatch(/Imported 1 file\(s\) from .*old; 1 already there, 0 conflict\(s\)\./);
    expect([...storage.files.keys()].sort()).toEqual(['media/a.png', 'media/b.pdf']);
    expect(storage.files.get('media/a.png').contentType).toBe('image/png');

    await writeFile(join(source, 'media', 'a.png'), 'other');
    expect(await cli('uploads:import', 'old', ...flags)).toBe(1);
    report = printed();
    expect(report).toMatch(/Conflict: media\/a\.png is in memory with another size/);
    expect(storage.files.get('media/a.png').body).toEqual(TINY_PNG);
    expect(await readFile(join(source, 'media', 'a.png'), 'utf8')).toBe('other');
  });

  test('import: refuses the folder that is the storage', async () => {
    const flags = await project({ media: localDiskStorage({ dir: join(dir, 'uploads') }) });
    await mkdir(join(dir, 'uploads'));
    expect(await cli('uploads:import', 'uploads', ...flags)).toBe(1);
    expect(printed()).toMatch(/nothing to import/);
    expect(await cli('uploads:import', 'nowhere', ...flags)).toBe(1);
    expect(printed()).toMatch(/Folder not found/);
    expect(await cli('uploads:import', ...flags)).toBe(1);
    expect(printed()).toMatch(/Usage: gluon uploads:import <folder>/);
  });
});
