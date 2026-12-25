import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCMS, localDiskStorage } from '../src/index.js';
import { run } from '../src/cli/index.js';
import { unpackBackup } from '../src/backup/index.js';
import { memoryStorage, TINY_PNG } from './fixtures.js';

/** Backups and restores of remote storages. SQLite only, like the other drills without pg_dump. */
const DB = process.env.GLUON_TEST_DB ?? 'sqlite';
const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0;

describe.skipIf(DB !== 'sqlite')('backup and restore with remote storage', () => {
  let dir;
  const out = [];
  const printed = () => out.splice(0).join('\n');

  beforeEach(() => {
    dir = path.join(here, '.tmp', `backup-storage-${process.pid}-${Date.now()}-${n++}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `import { sqliteAdapter } from '@gluon-cms/db-sqlite';
const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
export default ({ env }) => {
  const storages = globalThis.__sites[env.SITE];
  return {
    secret: 'a-test-secret-that-is-long-enough-1234567',
    db: sqliteAdapter({ url: env.DATABASE_URL }),
    collections: Object.entries(storages).map(([slug, storage]) => ({ slug, access: open, upload: { storage, imageSizes: [] }, fields: [{ name: 'alt', type: 'text' }] }))
  };
};
`
    );
    globalThis.__sites = {};
    out.length = 0;
  });
  afterEach(() => {
    delete globalThis.__sites;
    rmSync(dir, { recursive: true, force: true });
  });

  const local = (name) => localDiskStorage({ dir: path.join(dir, name, 'uploads') });
  const bucket = (name = 'bucket') => memoryStorage({ remote: name });

  /** An installation: a database, and a storage for each upload collection. */
  function site(name, storages) {
    globalThis.__sites[name] = storages;
    const env = { SITE: name, DATABASE_URL: `file:${path.join(dir, name, 'site.db')}`, GLUON_BACKUP_KEY: '' };
    mkdirSync(path.join(dir, name), { recursive: true });
    return { env, storages, cli: (...args) => run(args, { cwd: dir, env, log: (m) => out.push(m) }) };
  }

  async function openSite(s) {
    const { default: config } = await import(path.join(dir, 'cms.config.js'));
    return createCMS(config, { env: s.env, checkMigrations: false });
  }

  /** A migrated site with one file per name, `<collection>/<name>`. */
  async function filled(name, storages, keys) {
    const s = site(name, storages);
    if (!existsSync(path.join(dir, 'migrations'))) expect(await s.cli('migrate:create', 'initial')).toBe(0);
    expect(await s.cli('migrate')).toBe(0);
    const cms = await openSite(s);
    for (const key of keys) {
      const [collection, filename] = key.split('/');
      await cms.create({ collection, data: {}, file: { data: TINY_PNG, name: filename } });
      png = await read(storages[collection], key);
    }
    await cms.close();
    out.length = 0;
    return s;
  }

  const backup = async (s, ...args) => {
    const file = path.join(dir, `b${n++}.tar`);
    expect(await s.cli('backup', '--no-encrypt', '--out', file, ...args)).toBe(0);
    return file;
  };
  const manifestOf = async (file) => {
    const target = path.join(dir, `unpacked-${n++}`);
    return (await unpackBackup(file, null, target)).manifest;
  };
  const read = async (storage, key) => {
    const file = await storage.get(key);
    return file && Buffer.from(await new Response(file.body).arrayBuffer());
  };
  /** An uploaded TINY_PNG as stored: cleaned by sharp where there is one. */
  let png = Buffer.from(TINY_PNG);
  const docs = async (s, collection) => {
    const cms = await openSite(s);
    const { totalDocs } = await cms.count({ collection });
    await cms.close();
    return totalDocs;
  };

  test('remote to remote: backup, verify, restore with headers', async () => {
    const a = await filled('a', { media: bucket() }, ['media/one.png', 'media/two.png']);
    const gets = vi.spyOn(a.storages.media, 'get');
    const file = await backup(a);
    expect(printed()).toMatch(/uploads: 2 file\(s\)\n {2}sha256/);
    expect(gets).toHaveBeenCalledTimes(2);
    expect((await manifestOf(file)).uploads).toEqual([{ index: 0, collections: ['media'], files: 2, storage: 'memory' }]);

    // Verifying reads the archive only.
    gets.mockClear();
    const lists = vi.spyOn(a.storages.media, 'list');
    expect(await a.cli('backup:verify', file)).toBe(0);
    expect(printed()).toMatch(/Backup verified: OK/);
    expect(gets.mock.calls.length + lists.mock.calls.length).toBe(0);

    const b = site('b', { media: bucket('other') });
    expect(await b.cli('restore', file)).toBe(0);
    expect(printed()).toMatch(/Uploads restored to memory:other \(2 file\(s\): 2 written, 0 replaced, 0 already there\)\./);
    expect(await read(b.storages.media, 'media/two.png')).toEqual(png);
    expect(b.storages.media.files.get('media/one.png')).toMatchObject({ contentType: 'image/png', cacheControl: 'public, max-age=3600', contentDisposition: 'inline' });
    expect(await docs(b, 'media')).toBe(2);
  });

  test('local to remote, and remote to local', async () => {
    const a = await filled('a', { media: local('a') }, ['media/one.png']);
    const fromDisk = await backup(a);
    const b = site('b', { media: bucket() });
    expect(await b.cli('restore', fromDisk)).toBe(0);
    expect(await read(b.storages.media, 'media/one.png')).toEqual(png);

    const fromBucket = await backup(b);
    const c = site('c', { media: local('c') });
    out.length = 0;
    expect(await c.cli('restore', fromBucket)).toBe(0);
    expect(printed()).toMatch(/Uploads restored to .*c[/\\]uploads \(1 file\(s\)\)\./);
    expect(readFileSync(path.join(dir, 'c', 'uploads', 'media', 'one.png'))).toEqual(png);
  });

  test('a shared storage lists only its own collections; two storages stay apart', async () => {
    const shared = bucket();
    const a = await filled('a', { media: shared, docs: shared, photos: local('a') }, ['media/m.png', 'docs/d.png', 'photos/p.png']);
    await shared.put({ key: 'elsewhere/x.png', body: png, contentType: 'image/png' });
    await shared.put({ key: 'media/.hidden', body: png, contentType: 'image/png' });
    const file = await backup(a);
    expect((await manifestOf(file)).uploads).toEqual([
      { index: 0, collections: ['media', 'docs'], files: 2, storage: 'memory' },
      { index: 1, collections: ['photos'], files: 1, storage: 'local-disk' }
    ]);

    // The other way round: what was in the bucket goes to disk, and the reverse.
    const target = bucket('target');
    const b = site('b', { media: local('b'), docs: local('b'), photos: target });
    expect(await b.cli('restore', file)).toBe(0);
    expect(readdirSync(path.join(dir, 'b', 'uploads')).sort()).toEqual(['docs', 'media']);
    expect([...target.files.keys()]).toEqual(['photos/p.png']);

    // Two storages merged into one folder: neither replaces the other.
    const c = site('c', { media: local('c'), docs: local('c'), photos: local('c') });
    expect(await c.cli('restore', file)).toBe(0);
    expect(readdirSync(path.join(dir, 'c', 'uploads')).sort()).toEqual(['docs', 'media', 'photos']);
  });

  test('--skip-remote-files and storages without list are reported', async () => {
    const custom = memoryStorage();
    const a = await filled('a', { media: bucket(), docs: custom }, ['media/m.png', 'docs/d.png']);
    const all = await backup(a);
    expect(printed()).toMatch(/uploads: 1 file\(s\) \(not included, not on local disk: docs\)/);
    expect((await manifestOf(all)).skippedStorage).toEqual([{ storage: 'memory', collections: ['docs'] }]);

    const list = vi.spyOn(a.storages.media, 'list');
    const none = await backup(a, '--skip-remote-files');
    expect(list).not.toHaveBeenCalled();
    expect(printed()).toMatch(/uploads: 0 file\(s\) \(not included, not on local disk: media, docs\)/);
    expect((await manifestOf(none)).uploads).toEqual([]);

    const b = site('b', { media: bucket('b'), docs: memoryStorage() });
    expect(await b.cli('restore', none)).toBe(0);
    expect(printed()).toMatch(/Not in this backup \(not on local disk\): files of media, docs\./);

    // Files cannot go into a storage that cannot list them.
    const c = site('c', { media: memoryStorage(), docs: memoryStorage() });
    expect(await c.cli('restore', all)).toBe(1);
    expect(printed()).toMatch(/can list its files is configured for media/);
    expect(existsSync(c.env.DATABASE_URL.slice(5))).toBe(true);
    expect(c.storages.media.files.size).toBe(0);
  });

  test('--force: same, different and extra files', async () => {
    const a = await filled('a', { media: bucket() }, ['media/same.png', 'media/changed.png', 'media/missing.png']);
    const file = await backup(a);
    const storage = bucket('b');
    const b = await filled('b', { media: storage }, []);
    await storage.put({ key: 'media/same.png', body: png, contentType: 'image/png' });
    // The same size with other content.
    const other = Buffer.from(png);
    other[other.length - 1] ^= 1;
    await storage.put({ key: 'media/changed.png', body: other, contentType: 'image/png' });
    await storage.put({ key: 'media/extra.png', body: png, contentType: 'image/png' });

    expect(await b.cli('restore', file)).toBe(1);
    expect(printed()).toMatch(/not empty \(\d+ table\(s\), 3 file\(s\) of media in memory:b\)[\s\S]*--force/);
    expect(await read(storage, 'media/changed.png')).toEqual(other);

    const puts = vi.spyOn(storage, 'put');
    expect(await b.cli('restore', file, '--force')).toBe(0);
    const report = printed();
    expect(report).toMatch(/3 file\(s\): 1 written, 1 replaced, 1 already there/);
    expect(report).toMatch(/1 file\(s\) in memory:b are not in the backup and were left there\./);
    expect(puts.mock.calls.map(([p]) => [p.key, Boolean(p.overwrite)])).toEqual([
      ['media/missing.png', false],
      ['media/changed.png', true]
    ]);
    expect(await read(storage, 'media/changed.png')).toEqual(png);
    expect(storage.files.has('media/extra.png')).toBe(true);
  });

  test('a file that cannot be written leaves the database as it was', async () => {
    const a = await filled('a', { media: bucket() }, ['media/one.png']);
    const file = await backup(a);
    const storage = bucket('b');
    const b = await filled('b', { media: storage }, []);
    storage.put = async () => {
      throw new Error('503 Slow Down');
    };
    expect(await b.cli('restore', file, '--force')).toBe(1);
    expect(printed()).toMatch(/Could not restore media\/one\.png to memory:b: 503 Slow Down\. The database was not changed\./);
    expect(await docs(b, 'media')).toBe(0);
    expect(readdirSync(path.join(dir, 'b')).filter((f) => /restor/.test(f))).toEqual([]);
  });

  test('a file deleted while the backup is made is left out, and verify finds it missing', async () => {
    const storage = bucket();
    const a = await filled('a', { media: storage }, ['media/one.png', 'media/two.png']);
    const { get } = storage;
    storage.get = async (key, range) => (key === 'media/one.png' ? null : get(key, range));
    const file = await backup(a);
    expect(printed()).toMatch(/uploads: 1 file\(s\)\n {2}left out, deleted while the backup was being made: media\/one\.png/);
    expect((await manifestOf(file)).uploads[0].files).toBe(1);
    expect(await a.cli('backup:verify', file)).toBe(1);
    expect(printed()).toMatch(/1 uploaded file\(s\) referenced by documents are not in the backup/);
  });

  test('a file that is not the size it was said to be fails the backup', async () => {
    const storage = bucket();
    const a = await filled('a', { media: storage }, ['media/one.png']);
    const { get } = storage;
    storage.get = async (key) => ({ ...(await get(key)), size: png.length + 1 });
    const file = path.join(dir, 'short.tar');
    expect(await a.cli('backup', '--no-encrypt', '--out', file)).toBe(1);
    expect(printed()).toMatch(/not the size it was said to be/);
    expect(existsSync(file) || existsSync(`${file}.partial`)).toBe(false);
  });

  test('a backup made before storages were named restores as before', async () => {
    const a = await filled('a', { media: local('a') }, ['media/one.png']);
    const file = await backup(a);
    // What Gluon 0.1 wrote: the same archive, without `storage` in the manifest.
    const { extractTar, tarStream } = await import('../src/backup/tar.js');
    const { createReadStream } = await import('node:fs');
    const unpacked = path.join(dir, 'old');
    const records = await extractTar(createReadStream(file), unpacked, () => true);
    const manifest = JSON.parse(readFileSync(path.join(unpacked, 'manifest.json'), 'utf8'));
    delete manifest.uploads[0].storage;
    const entries = Object.keys(records)
      .filter((name) => name !== 'manifest.json')
      .map((name) => ({ name, file: path.join(unpacked, name) }));
    const chunks = [];
    for await (const chunk of tarStream([...entries, { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) }], {})) chunks.push(chunk);
    const old = path.join(dir, 'old.tar');
    writeFileSync(old, Buffer.concat(chunks));

    const b = site('b', { media: local('b') });
    expect(await b.cli('restore', old)).toBe(0);
    expect(readFileSync(path.join(dir, 'b', 'uploads', 'media', 'one.png'))).toEqual(png);
  });
});
