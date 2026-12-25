import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createCMS } from '../src/index.js';
import { run } from '../src/cli/index.js';
import { generateKey, parseKey } from '../src/backup/crypto.js';
import { extractTar, tarStream } from '../src/backup/tar.js';
import { migrationCompatibility } from '../src/backup/index.js';
import { postgresAdapter } from '@gluon-cms/db-postgres';
import { TINY_PNG } from './fixtures.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = path.join(here, '.tmp');
let n = 0;
const freshDir = (label) => {
  const d = path.join(tmpRoot, `backup-${label}-${process.pid}-${Date.now()}-${n++}`);
  mkdirSync(d, { recursive: true });
  return d;
};

/**
 * The CLI drills run on SQLite (default) and, with GLUON_TEST_DB=postgres and GLUON_TEST_PG_DUMP=1,
 * on a Postgres server through pg_dump/pg_restore (which must be on PATH, or in GLUON_PG_BIN, and
 * match the server's major version or be newer). PGlite cannot be dumped.
 */
const DB = process.env.GLUON_TEST_DB ?? 'sqlite';
const PG_URL = process.env.GLUON_TEST_PG_URL;
const drillDialect = DB === 'sqlite' ? 'sqlite' : DB === 'postgres' && process.env.GLUON_TEST_PG_DUMP === '1' ? 'postgres' : null;

describe('backup building blocks', () => {
  test('keys: base64 of 32 bytes, or a clear error', () => {
    expect(parseKey(undefined)).toBeNull();
    expect(parseKey(generateKey())).toHaveLength(32);
    expect(parseKey(Buffer.alloc(32, 7).toString('base64url'))).toEqual(Buffer.alloc(32, 7));
    expect(() => parseKey('short')).toThrow(/exactly 32 bytes/);
    expect(() => parseKey('not base64 !')).toThrow(/must be base64/);
  });

  test('tar: round trip with checksums; unexpected names are refused', async () => {
    const dir = freshDir('tar');
    try {
      const long = `uploads/0/media/${'a'.repeat(90)}.png`;
      const records = {};
      const bytes = [];
      for await (const chunk of tarStream([{ name: 'manifest.json', data: Buffer.from('{}') }, { name: long, data: Buffer.from(TINY_PNG) }, { name: 'empty', data: Buffer.alloc(0) }], records)) bytes.push(chunk);
      const archive = Buffer.concat(bytes);
      // Standard tar reads it, where available.
      writeFileSync(path.join(dir, 'a.tar'), archive);
      const tar = spawnSync('tar', ['-tf', path.join(dir, 'a.tar')], { encoding: 'utf8' });
      if (tar.status === 0) expect(tar.stdout.split('\n')).toContain(long);

      const out = path.join(dir, 'out');
      const got = await extractTar(Readable.from([archive.subarray(0, 700), archive.subarray(700)]), out, () => true);
      expect(got).toEqual(records);
      expect(readFileSync(path.join(out, long))).toEqual(Buffer.from(TINY_PNG));

      await expect(extractTar(Readable.from([archive]), path.join(dir, 'out2'), (name) => name !== 'empty')).rejects.toThrow(/Unexpected file/);
      const evil = [];
      for await (const chunk of tarStream([{ name: '../evil', data: Buffer.from('x') }], {})) evil.push(chunk);
      await expect(extractTar(Readable.from([Buffer.concat(evil)]), path.join(dir, 'out3'), () => true)).rejects.toThrow(/Unexpected file/);
      expect(existsSync(path.join(dir, 'evil'))).toBe(false);
      await expect(extractTar(Readable.from([archive.subarray(0, 1024)]), path.join(dir, 'out4'), () => true)).rejects.toThrow(/incomplete/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('migration compatibility', () => {
    expect(migrationCompatibility(['a', 'b'], ['a', 'b', 'c'])).toEqual({ missing: [], pending: ['c'] });
    expect(migrationCompatibility(['a', 'b', 'x'], ['a', 'b'])).toEqual({ missing: ['x'], pending: [] });
  });
});

describe.skipIf(!drillDialect)(`gluon backup / backup:verify / restore (${drillDialect})`, () => {
  const bin = path.join(here, '..', 'src', 'cli', 'index.js');
  const KEY = generateKey();
  let dir;
  /** Postgres databases made for this test: source, target, scratch. */
  let pgDbs = [];
  const pgUrl = (name) => {
    const u = new URL(PG_URL);
    u.pathname = `/${name}`;
    return u.toString();
  };
  async function pgAdmin(statements) {
    const admin = postgresAdapter({ url: PG_URL, max: 1 });
    const db = await admin.init({ model: { tables: new Map(), collections: new Map(), globals: new Map() }, localeCodes: [] });
    try {
      for (const s of statements) await db.query(s);
    } finally {
      await db.close();
    }
  }

  beforeAll(() => {
    const base = `gluon_bk_${process.pid}_${Date.now().toString(36)}`;
    pgDbs = ['src', 'dst', 'scr', 'dst2'].map((k) => `${base}_${k}`);
  });
  const dropDbs = () => pgAdmin(pgDbs.map((d) => `DROP DATABASE IF EXISTS ${d} WITH (FORCE)`));
  afterAll(async () => {
    if (drillDialect === 'postgres') await dropDbs();
  });
  beforeEach(async () => {
    dir = freshDir('cli');
    // Fresh, empty databases for each test.
    if (drillDialect === 'postgres') {
      await dropDbs();
      await pgAdmin(pgDbs.map((d) => `CREATE DATABASE ${d}`));
    }
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** An "installation": a database and an upload folder, both used through the same cms.config.js. */
  const site = (name, pgIndex) => ({
    GLUON_BACKUP_KEY: KEY,
    DATABASE_URL: drillDialect === 'postgres' ? pgUrl(pgDbs[pgIndex]) : `file:${path.join(dir, name, 'site.db')}`,
    UPLOAD_DIR: path.join(dir, name, 'uploads')
  });

  const writeConfig = () => {
    const adapter =
      drillDialect === 'postgres'
        ? `import { postgresAdapter } from '@gluon-cms/db-postgres';\nconst db = (env) => postgresAdapter({ url: env.DATABASE_URL, max: 2 });`
        : `import { sqliteAdapter } from '@gluon-cms/db-sqlite';\nconst db = (env) => sqliteAdapter({ url: env.DATABASE_URL });`;
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `${adapter}
import { localDiskStorage } from ${JSON.stringify(pathToFileURL(path.join(here, '..', 'src', 'index.js')).href)};
const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
export default ({ env }) => ({
  secret: 'a-test-secret-that-is-long-enough-1234567',
  db: db(env),
  upload: { storage: localDiskStorage({ dir: env.UPLOAD_DIR }) },
  collections: [
    { slug: 'posts', access: open, fields: [{ name: 'title', type: 'text' }] },
    { slug: 'media', access: open, upload: { imageSizes: [] }, fields: [{ name: 'alt', type: 'text' }] }
  ]
});
`
    );
  };

  async function openSite(env) {
    const config = (await import(pathToFileURL(path.join(dir, 'cms.config.js')).href)).default;
    return createCMS(config, { env, checkMigrations: false });
  }

  test('backup → verify → restore drill, with refusals', async () => {
    writeConfig();
    const out = [];
    const cli = (env, ...args) => run(args, { cwd: dir, env, log: (m) => out.push(m) });
    const a = site('a', 0);
    const b = site('b', 1);

    expect(await cli(a, 'migrate:create', 'initial')).toBe(0);
    expect(await cli(a, 'migrate')).toBe(0);
    let cms = await openSite(a);
    await cms.create({ collection: 'posts', data: { title: 'Hello' } });
    await cms.create({ collection: 'posts', data: { title: 'World' } });
    const media = await cms.create({ collection: 'media', data: { alt: 'Pixel' }, file: { data: TINY_PNG, name: 'pixel.png' } });
    await cms.close();
    expect(existsSync(path.join(a.UPLOAD_DIR, 'media', media.filename))).toBe(true);

    // Encryption is required unless refused explicitly.
    expect(await cli({ ...a, GLUON_BACKUP_KEY: '' }, 'backup')).toBe(1);
    expect(out.pop()).toMatch(/--no-encrypt/);

    const file = path.join(dir, 'backups', 'one.gluonbak');
    expect(await cli(a, 'backup', '--out', file)).toBe(0);
    expect(out.pop()).toMatch(/AES-256-GCM encrypted/);
    expect(readFileSync(file).subarray(0, 8).toString()).toBe('GLUONBAK');
    // The plaintext is not in the file.
    expect(readFileSync(file).includes(Buffer.from('manifest.json'))).toBe(false);
    expect(await cli(a, 'backup', '--out', file)).toBe(1);
    expect(out.pop()).toMatch(/already exists/);

    // Restore drill.
    const verifyArgs = drillDialect === 'postgres' ? ['--scratch-url', pgUrl(pgDbs[2])] : [];
    expect(await cli(a, 'backup:verify', file, ...verifyArgs)).toBe(0);
    const report = out.pop();
    expect(report).toMatch(/Backup verified: OK/);
    expect(report).toMatch(/posts 2, media 1/);
    if (drillDialect === 'sqlite') expect(report).toMatch(/integrity check: ok/);
    else expect(report).toMatch(/Restored into the scratch database/);

    // The same drill as a separate process, as a scheduled job would run it.
    const proc = spawnSync(process.execPath, [bin, 'backup:verify', file, ...verifyArgs], { cwd: dir, env: { ...process.env, ...a }, encoding: 'utf8' });
    expect(proc.stdout).toMatch(/Backup verified: OK/);
    expect(proc.status).toBe(0);

    // Wrong key, damaged file.
    expect(await cli({ ...a, GLUON_BACKUP_KEY: generateKey() }, 'backup:verify', file)).toBe(1);
    expect(out.pop()).toMatch(/different key/);
    const damaged = path.join(dir, 'damaged.gluonbak');
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    writeFileSync(damaged, bytes);
    expect(await cli(a, 'backup:verify', damaged)).toBe(1);
    expect(out.pop()).toMatch(/integrity check/);
    expect(await cli(b, 'restore', damaged)).toBe(1);
    expect(out.pop()).toMatch(/integrity check/);

    // Restore into an empty installation.
    expect(await cli(b, 'restore', file)).toBe(0);
    expect(out.pop()).toMatch(/Restore complete/);
    cms = await openSite(b);
    expect((await cms.find({ collection: 'posts', sort: 'title' })).docs.map((d) => d.title)).toEqual(['Hello', 'World']);
    expect((await cms.adapter.migrator.status()).pending).toEqual([]);
    await cms.create({ collection: 'posts', data: { title: 'Only in b' } });
    await cms.close();
    expect(readFileSync(path.join(b.UPLOAD_DIR, 'media', media.filename))).toEqual(readFileSync(path.join(a.UPLOAD_DIR, 'media', media.filename)));

    // A non-empty target needs --force.
    expect(await cli(b, 'restore', file)).toBe(1);
    expect(out.pop()).toMatch(/not empty[\s\S]*--force/);
    expect(await cli(b, 'restore', file, '--force')).toBe(0);
    out.pop();
    cms = await openSite(b);
    expect((await cms.count({ collection: 'posts' })).totalDocs).toBe(2);
    await cms.close();
    if (drillDialect === 'sqlite') {
      expect(readdirSync(path.join(dir, 'b')).some((f) => /^site\.db\.pre-restore-/.test(f))).toBe(true);
      expect(readdirSync(path.join(dir, 'b')).some((f) => /^uploads\.pre-restore-/.test(f))).toBe(true);
    }

    // A backup with migrations this project does not have is refused.
    const migDir = path.join(dir, 'migrations');
    const migration = readdirSync(migDir).find((f) => f.endsWith('.js'));
    renameSync(path.join(migDir, migration), path.join(dir, migration));
    const c = site('c', 3);
    expect(await cli(c, 'restore', file)).toBe(1);
    expect(out.pop()).toMatch(/migrations this project does not have/);
    expect(await cli(a, 'backup:verify', file)).toBe(1);
    expect(out.pop()).toMatch(/restore would be refused/);
    renameSync(path.join(dir, migration), path.join(migDir, migration));
  });

  test('--no-encrypt writes a plain tar that verifies without a key', async () => {
    writeConfig();
    const out = [];
    const a = { ...site('a', 0), GLUON_BACKUP_KEY: '' };
    const cli = (...args) => run(args, { cwd: dir, env: a, log: (m) => out.push(m) });
    expect(await cli('migrate:create', 'initial')).toBe(0);
    expect(await cli('migrate')).toBe(0);
    const cms = await openSite(a);
    await cms.create({ collection: 'posts', data: { title: 'Plain' } });
    await cms.close();
    expect(await cli('backup', '--no-encrypt', '--out', 'backups/')).toBe(0);
    expect(out.pop()).toMatch(/NOT encrypted/);
    const [file] = readdirSync(path.join(dir, 'backups'));
    expect(file).toMatch(new RegExp(`^gluon-${drillDialect}-\\d{8}T\\d{6}Z\\.tar$`));
    const tar = spawnSync('tar', ['-tf', path.join(dir, 'backups', file)], { encoding: 'utf8' });
    if (tar.status === 0) expect(tar.stdout).toMatch(/manifest\.json/);
    expect(await cli('backup:verify', path.join('backups', file))).toBe(0);
    expect(out.pop()).toMatch(/Not encrypted[\s\S]*Backup verified: OK/);
  });

  test('backup:keygen prints a usable key', async () => {
    writeConfig();
    const out = [];
    expect(await run(['backup:keygen'], { cwd: dir, env: site('a', 0), log: (m) => out.push(m) })).toBe(0);
    const key = /GLUON_BACKUP_KEY=(\S+)/.exec(out[0])[1];
    expect(parseKey(key)).toHaveLength(32);
  });
});

