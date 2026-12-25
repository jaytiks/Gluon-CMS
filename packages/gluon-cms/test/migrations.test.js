import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCMS } from '../src/index.js';
import { run } from '../src/cli/index.js';
import { memoryStorage, tinyFile } from './fixtures.js';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { postgresAdapter } from '@gluon-cms/db-postgres';

const here = path.dirname(fileURLToPath(import.meta.url));
let dir;
let n = 0;

beforeEach(() => {
  dir = path.join(here, '.tmp', `mig-${process.pid}-${Date.now()}-${n++}`);
  mkdirSync(dir, { recursive: true });
});
afterEach(async () => {
  if (DB === 'postgres') {
    const admin = postgresAdapter({ url: PG_URL });
    const db = await admin.init({ model: { tables: new Map(), collections: new Map(), globals: new Map() }, localeCodes: [] });
    await db.runStatements([`DROP SCHEMA IF EXISTS ${pgSchema()} CASCADE`]);
    await db.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

/**
 * These tests reopen the same database several times, so each test gets one that survives a
 * close: a SQLite file, a PGlite data directory, or a Postgres schema (GLUON_TEST_DB, see
 * fixtures.js).
 */
const DB = process.env.GLUON_TEST_DB ?? 'sqlite';
const PG_URL = process.env.GLUON_TEST_PG_URL;
const pgSchema = () => `m_${path.basename(dir).replace(/[^a-z0-9]/gi, '_').toLowerCase()}`.slice(0, 60);
function adapterFor(opts) {
  const migrationDir = path.join(dir, 'migrations');
  if (DB === 'pglite') return postgresAdapter({ pglite: path.join(dir, 'pg'), migrationDir, ...opts });
  if (DB === 'postgres') return postgresAdapter({ url: PG_URL, schema: pgSchema(), max: 2, migrationDir, ...opts });
  return sqliteAdapter({ url: `file:${path.join(dir, 'cms.db')}`, migrationDir, ...opts });
}
/** An identifier as the dialect quotes it in generated SQL. */
const q = (name) => (DB === 'sqlite' ? `\`${name}\`` : `"${name}"`);
const re = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ANY/g, '[\\s\\S]*'));
async function columnsOf(cms, table) {
  const rows =
    DB === 'sqlite'
      ? await cms.adapter.query(`PRAGMA table_info(${table})`)
      : await cms.adapter.query(`select column_name as name from information_schema.columns where table_schema = current_schema() and table_name = '${table}'`);
  return rows.map((r) => r.name);
}

const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
const v1 = () => ({
  localization: { locales: ['en', 'ar'] },
  collections: [
    { slug: 'posts', access: open, fields: [{ name: 'title', type: 'text', localized: true, required: true }, { name: 'views', type: 'text' }] }
  ]
});
const v2 = () => {
  const c = v1();
  c.collections[0].fields.push({ name: 'summary', type: 'textarea' });
  c.collections[0].fields[1] = { name: 'views', type: 'number', integer: true };
  c.collections.push({ slug: 'tags', access: open, fields: [{ name: 'name', type: 'text', unique: true }] });
  return c;
};

const make = (config, opts = {}) =>
  createCMS(
    { db: adapterFor(opts.db), ...config },
    { env: {}, ...opts.create }
  );

describe('migrations', () => {
  test('turning on media folders keeps the files', async () => {
    const media = (folders) => ({
      upload: { storage: memoryStorage() },
      collections: [{ slug: 'media', access: open, trash: true, upload: { folders }, fields: [{ name: 'alt', type: 'text' }] }]
    });
    let cms = await make(media(false), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.adapter.migrator.migrate();
    const doc = await cms.create({ collection: 'media', data: { alt: 'Old file' }, file: tinyFile('old.png') });
    await cms.close();

    cms = await make(media(true), { create: { checkMigrations: false } });
    const added = await cms.adapter.migrator.create('media folders');
    expect(added.up.join('\n')).toMatch(re(`CREATE TABLE ${q('media_folders')}`));
    expect(added.up.join('\n')).not.toMatch(/DROP/i);
    await cms.adapter.migrator.migrate();
    await cms.close();

    cms = await make(media(true));
    expect(await cms.findByID({ collection: 'media', id: doc.id })).toMatchObject({ alt: 'Old file', filename: doc.filename, folder: null });
    const folder = await cms.create({ collection: 'media-folders', data: { name: 'New' } });
    expect((await cms.update({ collection: 'media', id: doc.id, data: { folder: folder.id } })).folder).toBe(folder.id);
    // Files in the trash still point at the folder when its row is deleted.
    await cms.delete({ collection: 'media-folders', id: folder.id, contents: { folders: 0, files: 1 } });
    expect((await cms.restore({ collection: 'media', id: doc.id })).folder).toBe(null);
    await cms.close();
  });

  test('create, apply, evolve, roll back', async () => {
    let cms = await make(v1(), { create: { checkMigrations: false } });
    const first = await cms.adapter.migrator.create('initial');
    expect(first.name).toMatch(/^\d{8}T\d{6}_initial$/);
    expect(first.up.join('\n')).toMatch(re(`CREATE TABLE ${q('posts')}`));
    expect(first.up.join('\n')).toMatch(re(`CREATE TABLE ${q('_gluon_migrations')}`));
    expect(await cms.adapter.migrator.create('again')).toBeNull(); // nothing changed
    expect(await cms.adapter.migrator.migrate()).toEqual([first.name]);
    const post = await cms.create({ collection: 'posts', data: { title: 'Hello', views: '12' } });
    await cms.update({ collection: 'posts', id: post.id, locale: 'ar', data: { title: 'مرحبا' } });
    await cms.close();

    // The config changes: a new field, a changed column type (table rebuild), a new collection.
    cms = await make(v2(), { create: { checkMigrations: false } });
    const second = await cms.adapter.migrator.create('add summary');
    expect(second.name).toMatch(/_add_summary$/);
    expect(second.name > first.name).toBe(true);
    expect(await cms.adapter.migrator.status()).toEqual({ applied: [first.name], pending: [second.name] });
    await cms.close();

    // Starting with pending migrations is refused.
    await expect(make(v2())).rejects.toThrow(/1 migration\(s\) have not been applied/);

    cms = await make(v2(), { create: { checkMigrations: false } });
    await cms.adapter.migrator.migrate();
    await cms.close();
    cms = await make(v2());
    // Existing data survived the rebuild of the posts table, including rows in posts_locales
    // (which reference posts with ON DELETE CASCADE).
    const kept = await cms.findByID({ collection: 'posts', id: post.id, locale: 'all' });
    expect(kept.title).toEqual({ en: 'Hello', ar: 'مرحبا' });
    expect(kept.views).toBe(12);
    await cms.update({ collection: 'posts', id: post.id, data: { summary: 'S' } });
    await cms.create({ collection: 'tags', data: { name: 'water' } });

    // Roll back the last batch.
    expect(await cms.adapter.migrator.down()).toEqual([second.name]);
    expect(await cms.adapter.listTables()).not.toContain('tags');
    expect(await cms.adapter.migrator.status()).toEqual({ applied: [first.name], pending: [second.name] });
    await cms.close();

    // Snapshot and migration files are written side by side.
    expect(readdirSync(path.join(dir, 'migrations')).sort()).toEqual(
      [`${first.name}.js`, `${first.name}.json`, `${second.name}.js`, `${second.name}.json`].sort()
    );
  });

  test('push is skipped for a database managed by migrations', async () => {
    let cms = await make(v1(), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.adapter.migrator.migrate();
    await cms.close();
    const warnings = [];
    const warn = console.warn;
    console.warn = (m) => warnings.push(m);
    try {
      cms = await make(v1(), { db: { push: true } });
    } finally {
      console.warn = warn;
    }
    expect(warnings.join()).toMatch(/push is skipped/);
    await cms.close();
  });

  test('push refuses changes that would delete data', async () => {
    let cms = await make(v2(), { db: { push: true } });
    await cms.create({ collection: 'tags', data: { name: 'x' } });
    await cms.close();
    await expect(make(v1(), { db: { push: true } })).rejects.toThrow(/would delete data/);
    cms = await make(v1(), { db: { push: { acceptDataLoss: true } } });
    expect(await cms.adapter.listTables()).not.toContain('tags');
    await cms.close();
  });

  test('push is refused in production', async () => {
    await expect(createCMS({ db: sqliteAdapter({ url: ':memory:', push: true }), secret: 'x'.repeat(32), ...v1() }, { env: { NODE_ENV: 'production' } })).rejects.toThrow(/refused when NODE_ENV=production/);
  });

  test('migrate: onStartup applies pending migrations', async () => {
    let cms = await make(v1(), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.close();
    cms = await make(v1(), { db: { migrate: 'onStartup' } });
    expect((await cms.adapter.migrator.status()).pending).toEqual([]);
    await cms.close();
  });
});

describe('renames and removals', () => {
  const withFields = (fields) => ({
    localization: { locales: ['en', 'ar'] },
    collections: [{ slug: 'posts', access: open, fields: [{ name: 'title', type: 'text', localized: true }, ...fields] }]
  });

  test('a rename is refused until it is explained; --rename keeps the data, down restores it', async () => {
    let cms = await make(withFields([{ name: 'summary', type: 'text' }, { name: 'teaser', type: 'text', localized: true }]), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.adapter.migrator.migrate();
    const post = await cms.create({ collection: 'posts', data: { title: 'T', summary: 'S', teaser: 'Hook' } });
    await cms.close();

    cms = await make(withFields([{ name: 'excerpt', type: 'text' }, { name: 'lede', type: 'text', localized: true }]), { create: { checkMigrations: false } });
    const err = await cms.adapter.migrator.create('rename').catch((e) => e);
    expect(err.gluonCode).toBe('ambiguous');
    expect(err.message).toMatch(/in "posts": columns removed: summary; columns added: excerpt/);
    expect(err.message).toMatch(/in "posts_locales": columns removed: teaser; columns added: lede/);
    expect(err.message).toMatch(/--rename posts\.summary:excerpt/);
    expect(readdirSync(path.join(dir, 'migrations')).length).toBe(2); // nothing written

    await expect(cms.adapter.migrator.create('x', { renames: ['posts.nope:excerpt'] })).rejects.toThrow(/no such column/);
    const m = await cms.adapter.migrator.create('rename', { renames: ['posts.summary:excerpt', 'posts_locales.teaser:lede'] });
    expect(m.up).toEqual([
      `ALTER TABLE ${q('posts')} RENAME COLUMN ${q('summary')} TO ${q('excerpt')}`,
      `ALTER TABLE ${q('posts_locales')} RENAME COLUMN ${q('teaser')} TO ${q('lede')}`
    ]);
    await cms.adapter.migrator.migrate();
    await cms.close();

    cms = await make(withFields([{ name: 'excerpt', type: 'text' }, { name: 'lede', type: 'text', localized: true }]));
    expect(await cms.findByID({ collection: 'posts', id: post.id })).toMatchObject({ excerpt: 'S', lede: 'Hook' });
    expect(await cms.adapter.migrator.down()).toEqual([m.name]);
    expect(await columnsOf(cms, 'posts')).toContain('summary');
    await cms.close();
  });

  test('--accept-drops confirms real removals', async () => {
    let cms = await make(withFields([{ name: 'summary', type: 'text' }]), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.close();
    cms = await make(withFields([{ name: 'excerpt', type: 'text' }]), { create: { checkMigrations: false } });
    const m = await cms.adapter.migrator.create('swap', { acceptDrops: true });
    expect(m.up.join('\n')).toMatch(re(`DROP COLUMN ${q('summary')}ANYADD ${DB === 'sqlite' ? '' : 'COLUMN '}${q('excerpt')}`));
    await cms.close();
  });

  test('removing alone, or adding alone, needs no flags', async () => {
    let cms = await make(withFields([{ name: 'summary', type: 'text' }]), { create: { checkMigrations: false } });
    await cms.adapter.migrator.create('initial');
    await cms.close();
    cms = await make(withFields([]), { create: { checkMigrations: false } });
    expect((await cms.adapter.migrator.create('drop')).up).toEqual([`ALTER TABLE ${q('posts')} DROP COLUMN ${q('summary')}`]);
    await cms.close();
  });

  test('push never prompts: a rename with data is refused with advice, accepted with acceptDataLoss', async () => {
    let cms = await make(withFields([{ name: 'summary', type: 'text' }]), { db: { push: true } });
    const post = await cms.create({ collection: 'posts', data: { title: 'T', summary: 'S' } });
    await cms.close();
    const err = await make(withFields([{ name: 'excerpt', type: 'text' }]), { db: { push: true } }).catch((e) => e);
    expect(err.gluonCode).toBe('dataLoss');
    expect(err.message).toMatch(/column "posts.summary" \(1 value\)/);
    expect(err.message).toMatch(/If you renamed a field/);
    cms = await make(withFields([{ name: 'excerpt', type: 'text' }]), { db: { push: { acceptDataLoss: true } } });
    const doc = await cms.findByID({ collection: 'posts', id: post.id });
    expect(doc).toMatchObject({ title: 'T', excerpt: null });
    expect(doc).not.toHaveProperty('summary');
    await cms.close();
    // an empty column can be swapped freely
    cms = await make(withFields([{ name: 'summary', type: 'text' }]), { db: { push: true } });
    await cms.close();
  });

  test('push refuses a database it did not create', async () => {
    const cms = await make(v1(), { create: { checkMigrations: false } });
    await cms.adapter.runStatements(['create table legacy (id integer)']);
    await cms.close();
    await expect(make(v1(), { db: { push: true } })).rejects.toThrow(/already has tables \(legacy\)/);
  });
});

describe('gluon CLI', () => {
  const writeConfig = (version) => {
    const fields = version === 1 ? "[{ name: 'title', type: 'text' }]" : "[{ name: 'title', type: 'text' }, { name: 'body', type: 'textarea' }]";
    writeFileSync(
      path.join(dir, 'cms.config.js'),
      `import { sqliteAdapter } from '@gluon-cms/db-sqlite';
export default ({ env }) => ({
  secret: 'a-test-secret-that-is-long-enough-1234567',
  db: sqliteAdapter({ url: env.DATABASE_URL }),
  collections: [{ slug: 'posts', access: { read: () => true }, fields: ${fields} }]
});
`
    );
    writeFileSync(path.join(dir, '.env'), `DATABASE_URL=file:${path.join(dir, 'cli.db')}\n`);
  };

  test('migrate:create, migrate, migrate:status, migrate:down, migrate:fresh', async () => {
    writeConfig(1);
    const out = [];
    const cli = (...args) => run(args, { cwd: dir, log: (m) => out.push(m), env: { DATABASE_URL: `file:${path.join(dir, 'cli.db')}` } });
    expect(await cli('migrate:create', 'initial')).toBe(0);
    expect(out.pop()).toMatch(/Created migrations\/\d{8}T\d{6}_initial\.js/);
    expect(await cli('migrate:status')).toBe(0);
    expect(out.pop()).toMatch(/Pending \(1\)/);
    expect(await cli('migrate')).toBe(0);
    expect(out.pop()).toMatch(/Applied 1 migration/);
    expect(await cli('migrate:create')).toBe(0);
    expect(out.pop()).toMatch(/No changes/);
    writeConfig(2);
    // A fresh module URL is needed because Node caches imports: use the process CLI for v2.
    const bin = path.join(here, '..', 'src', 'cli', 'index.js');
    const stdout = execFileSync(process.execPath, [bin, 'migrate:create', 'add_body'], { cwd: dir, encoding: 'utf8' });
    expect(stdout).toMatch(/_add_body\.js \(1 statement/);
    const migration = readdirSync(path.join(dir, 'migrations')).find((f) => f.endsWith('_add_body.js'));
    expect(readFileSync(path.join(dir, 'migrations', migration), 'utf8')).toMatch(/ALTER TABLE `posts` ADD `body` text/);
    expect(execFileSync(process.execPath, [bin, 'migrate'], { cwd: dir, encoding: 'utf8' })).toMatch(/Applied 1/);
    expect(execFileSync(process.execPath, [bin, 'migrate:down'], { cwd: dir, encoding: 'utf8' })).toMatch(/Rolled back/);
    expect(execFileSync(process.execPath, [bin, 'migrate:fresh'], { cwd: dir, encoding: 'utf8' })).toMatch(/applied 2 migration/);
    expect(await cli('bogus')).toBe(1);
    expect(out.pop()).toMatch(/Unknown command/);
  });

  test('migrate:fresh is refused in production', async () => {
    writeConfig(1);
    const out = [];
    const code = await run(['migrate:fresh'], { cwd: dir, log: (m) => out.push(m), env: { NODE_ENV: 'production', DATABASE_URL: `file:${path.join(dir, 'p.db')}` } });
    expect(code).toBe(1);
    expect(out.join()).toMatch(/refused/);
  });
});

describe('while SvelteKit builds', () => {
  test('the config is checked, but the database opens only on first use', async () => {
    let opened = 0;
    const db = sqliteAdapter({ url: ':memory:', push: true });
    const init = db.init;
    db.init = (/** @type {any} */ args) => {
      opened += 1;
      return init(args);
    };
    const config = { db, collections: [{ slug: 'notes', access: { read: () => true, create: () => true }, fields: [{ name: 'text', type: 'text' }] }] };

    await expect(createCMS({ ...config, collections: [{ slug: 'x', fields: [{ name: 'a', type: 'nope' }] }] }, { env: {}, building: true })).rejects.toThrow(/nope/);

    const cms = await createCMS(config, { env: { NODE_ENV: 'production' }, building: true });
    expect(opened).toBe(0);
    expect(cms.adapter).toBeNull();
    // Push is refused in production; the error comes on first use, not at import.
    await expect(cms.find({ collection: 'notes' })).rejects.toThrow(/push is a development tool/);
    expect(opened).toBe(1);
    await cms.close();

    const devDb = sqliteAdapter({ url: ':memory:', push: true });
    const devInit = devDb.init;
    devDb.init = (/** @type {any} */ args) => {
      opened += 1;
      return devInit(args);
    };
    const dev = await createCMS({ ...config, db: devDb }, { env: {}, building: true });
    // Two calls before the database is open: it opens once. (An in-memory database has one
    // connection, so the write waits for the read.)
    const first = dev.count({ collection: 'notes' });
    const second = dev.count({ collection: 'notes' });
    expect((await first).totalDocs).toBe(0);
    expect((await second).totalDocs).toBe(0);
    expect((await dev.create({ collection: 'notes', data: { text: 'hi' } })).text).toBe('hi');
    expect(opened).toBe(2); // the production instance once, this one once
    await dev.close();
  });
});
