import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, open, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createEncryptor, explainDecryptError, generateKey, isEncrypted, KEY_ENV, openDecrypted, parseKey } from './crypto.js';
import { extractTar, tarStream } from './tar.js';
import { canList, placeOf, storageGroups } from '../uploads/groups.js';
import { isSizeName, putMeta } from '../uploads/types.js';

/**
 * Backups: the database and the uploaded files (local folders and listable storages such as a
 * bucket) in one archive, with a manifest
 * (Gluon version, dialect, migration state, a SHA-256 for every file), encrypted with AES-256-GCM.
 *
 * Archive layout (a tar file, then encrypted):
 *   database.sqlite | database.pgdump   SQLite snapshot (VACUUM INTO) or pg_dump custom format
 *   uploads/<n>/<collection>/<file>     each upload folder or storage, numbered
 *   manifest.json                       last, so it can list the checksums of everything before it
 */
export const FORMAT = 'gluon-backup';
export const FORMAT_VERSION = 1;
const MIGRATION_FILE = /^\d{8}T\d{6}_[\w-]+\.js$/;
const UPLOAD_ENTRY = /^uploads\/(\d+)\/([a-z][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;
const STORAGE_KEY = /^[a-z][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const allowEntry = (/** @type {string} */ name) =>
  name === 'manifest.json' || name === 'database.sqlite' || name === 'database.pgdump' || UPLOAD_ENTRY.test(name);

export const BACKUP_COMMANDS = new Set(['backup', 'backup:verify', 'backup:keygen', 'restore']);

export const BACKUP_HELP = `  backup                  Back up the database and uploads into one encrypted file
      --out <file|dir>      Where (default: backups/gluon-<dialect>-<time>.gluonbak)
      --no-encrypt          Write a plain .tar instead (refused unless given explicitly)
      --skip-remote-files   Leave out files that are not on local disk (e.g. in a bucket)
  backup:verify <file>    Restore drill: decrypt, check every checksum, open the database copy
      --scratch-url <url>   Postgres: also restore into this empty database, check it, then empty it
  restore <file>          Restore a backup into the configured database and upload storage(s)
      --force               Replace a database or upload folder that is not empty, and files
                            of the same name in a bucket (nothing is deleted there)
      --allow-migration-mismatch  Restore a backup that has migrations this project does not
  backup:keygen           Print a new random key for ${KEY_ENV}
`;

const gluonVersion = async () => JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version;
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/**
 * The path of a `file:` SQLite url, or null for memory and remote databases.
 * @param {string} url
 */
function sqliteFile(url) {
  if (typeof url !== 'string' || !url.startsWith('file:')) return null;
  const file = decodeURIComponent(url.slice(5).replace(/[?#].*$/, '')).replace(/^\/\/(localhost)?(?=\/)/, '');
  return file && !file.startsWith(':memory:') ? path.resolve(file) : null;
}

/** @param {string} key */
const isStoredKey = (key) => STORAGE_KEY.test(key) && !key.includes('..');

/**
 * The stored uploads of these collections in a storage with `list`: key → size, sorted.
 * @param {import('../uploads/storage.js').StorageAdapter} storage
 * @param {string[]} collections
 */
async function storedKeys(storage, collections) {
  /** @type {[string, number][]} */
  const out = [];
  for (const slug of collections) {
    const prefix = `${slug}/`;
    for await (const item of /** @type {Function} */ (storage.list).call(storage, { prefix })) {
      if (item.key.startsWith(prefix) && isStoredKey(item.key)) out.push([item.key, item.size]);
    }
  }
  return new Map(out.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}

/**
 * A file of an upload folder, opened for the archive; null if it is gone.
 * @param {string} file
 */
async function openLocal(file) {
  let fh;
  try {
    fh = await open(file, 'r');
  } catch (err) {
    if (/** @type {any} */ (err).code === 'ENOENT') return null;
    throw err;
  }
  const info = await fh.stat();
  const mtime = info.mtimeMs / 1000;
  if (info.size === 0) {
    await fh.close();
    return { size: 0, mtime, body: Readable.from([]) };
  }
  return { size: info.size, mtime, body: fh.createReadStream({ end: info.size - 1 }) };
}

/** Files in an upload folder that are stored uploads (`<collection>/<file>`), sorted. @param {string} root */
async function uploadFiles(root) {
  if (!existsSync(root)) return [];
  const out = [];
  for (const dir of (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory())) {
    for (const f of await readdir(path.join(root, dir.name), { withFileTypes: true })) {
      const key = `${dir.name}/${f.name}`;
      if (f.isFile() && STORAGE_KEY.test(key)) out.push(key);
    }
  }
  return out.sort();
}

/** @param {string} dir */
async function migrationFiles(dir) {
  const abs = path.resolve(dir);
  if (!existsSync(abs)) return [];
  return (await readdir(abs)).filter((f) => MIGRATION_FILE.test(f)).map((f) => f.replace(/\.js$/, '')).sort();
}

/**
 * How a backup's migrations compare with this project's migration files.
 * @param {string[]} applied  migrations applied in the backed-up database
 * @param {string[]} local    this project's migration files
 */
export function migrationCompatibility(applied, local) {
  const have = new Set(local);
  const done = new Set(applied);
  return {
    /** Applied in the backup but unknown here: the backup comes from newer code. */
    missing: applied.filter((n) => !have.has(n)),
    /** Known here but not applied in the backup: run `gluon migrate` after restoring. */
    pending: local.filter((n) => !done.has(n))
  };
}

// --- Postgres client tools ----------------------------------------------------------------------

/**
 * Connection for pg_dump/pg_restore: the url without its password, which goes in PGPASSWORD so
 * it does not show in the process list.
 * @param {string | undefined} url
 */
function pgConnection(url) {
  if (!url) {
    throw new Error(
      'Postgres backups need the adapter configured with `url`: pg_dump and pg_restore connect by themselves (`pool` and `pglite` are not supported).'
    );
  }
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  u.password = '';
  return { dbname: u.toString(), env: password ? { PGPASSWORD: password } : {} };
}

/**
 * @param {'pg_dump' | 'pg_restore'} tool
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {Record<string, string>} extraEnv
 */
function runPgTool(tool, args, env, extraEnv = {}) {
  const dir = env.GLUON_PG_BIN ?? process.env.GLUON_PG_BIN;
  const bin = dir ? path.join(dir, tool) : tool;
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env: { ...process.env, ...extraEnv }, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && /** @type {any} */ (err).code === 'ENOENT') {
        reject(
          new Error(
            `${tool} was not found${dir ? ` in GLUON_PG_BIN (${dir})` : ' on PATH'}. Install the PostgreSQL client tools, the same major version as the server or newer, or set GLUON_PG_BIN to their folder.`
          )
        );
      } else if (err) reject(new Error(`${tool} failed: ${String(stderr || err.message).trim()}`));
      else resolve(String(stdout));
    });
  });
}

const pgIdent = (/** @type {string} */ name) => `"${name.replace(/"/g, '""')}"`;

// --- backup -------------------------------------------------------------------------------------

/**
 * Write a backup of an open CMS.
 * @param {any} cms
 * @param {{ out?: string, key: Buffer | null, cwd: string, env: Record<string, string | undefined>, skipRemoteFiles?: boolean }} options
 * @returns {Promise<{ file: string, manifest: any, sha256: string, size: number, vanished: string[] }>}
 *   vanished: files deleted while the backup was being made, which it therefore does not have
 */
export async function createBackup(cms, { out, key, cwd, env, skipRemoteFiles = false }) {
  await cms.ready();
  const adapter = cms.adapter;
  const dialect = adapter.dialect;
  const dbOptions = cms.config.db.options ?? {};
  if (dialect !== 'sqlite' && dialect !== 'postgres') throw new Error(`Backups support the sqlite and postgres adapters, not "${dialect}".`);

  const tables = (await adapter.listTables()).filter((/** @type {string} */ t) => !t.startsWith('sqlite_')).sort();
  if (!tables.length) throw new Error('The database has no tables: nothing to back up.');
  const migrations = await adapter.migrator.status();

  const ext = key ? '.gluonbak' : '.tar';
  let target = path.resolve(cwd, out ?? 'backups');
  if (!out || (existsSync(target) && (await stat(target)).isDirectory()) || /[/\\]$/.test(out)) {
    target = path.join(target, `gluon-${dialect}-${stamp()}${ext}`);
  }
  if (existsSync(target)) throw new Error(`${target} already exists.`);
  await mkdir(path.dirname(target), { recursive: true });

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'gluon-backup-'));
  const partial = `${target}.partial`;
  try {
    // 1. The database first, then the files: files uploaded meanwhile are extra, never missing.
    /** @type {any} */
    const database = { tables };
    let dbEntry;
    if (dialect === 'sqlite') {
      if (!sqliteFile(dbOptions.url)) throw new Error('SQLite backups need a local database file (url "file:…").');
      const snapshot = path.join(tmp, 'database.sqlite');
      // A consistent copy through SQLite itself, never the live file (which has a WAL beside it).
      await adapter.query(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
      dbEntry = { name: 'database.sqlite', file: snapshot };
    } else {
      const conn = pgConnection(dbOptions.url);
      const schema = String((await adapter.query('select current_schema() as s'))[0].s);
      database.schema = schema;
      const dump = path.join(tmp, 'database.pgdump');
      await runPgTool(
        'pg_dump',
        ['--format=custom', '--no-owner', '--no-acl', `--file=${dump}`, `--dbname=${conn.dbname}`, ...tables.map((t) => `--table=${pgIdent(schema)}.${pgIdent(t)}`)],
        env,
        conn.env
      );
      dbEntry = { name: 'database.pgdump', file: dump };
    }
    database.file = dbEntry.name;

    // 2. Uploaded files. They are listed now and opened one at a time while the archive is written.
    const uploads = [];
    /** @type {{ storage: string, collections: string[] }[]} */
    const skipped = [];
    /** @type {import('./tar.js').TarInput[]} */
    const uploadEntries = [];
    /** @type {string[]} */
    const vanished = [];
    for (const group of storageGroups(cms.config)) {
      const { storage, root, collections } = group;
      const name = storage.name ?? 'custom';
      if (!canList(group) || (skipRemoteFiles && root === null)) {
        const found = skipped.find((s) => s.storage === name);
        if (found) found.collections.push(...collections);
        else skipped.push({ storage: name, collections: [...collections] });
        continue;
      }
      const index = uploads.length;
      const upload = { index, collections, files: 0, storage: name };
      uploads.push(upload);
      const keys = root === null ? [...(await storedKeys(storage, collections)).keys()] : await uploadFiles(root);
      for (const k of keys) {
        uploadEntries.push({
          name: `uploads/${index}/${k}`,
          async open() {
            const opened = root === null ? await storage.get(k) : await openLocal(path.join(root, k));
            if (!opened) {
              vanished.push(k);
              return null;
            }
            upload.files++; // the manifest, written last, counts what is in the archive
            return opened;
          }
        });
      }
    }

    /** @type {Record<string, import('./tar.js').FileRecord>} */
    const records = {};
    const manifest = {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      gluon: await gluonVersion(),
      node: process.version,
      dialect,
      encrypted: Boolean(key),
      database,
      migrations: { applied: migrations.applied, pending: migrations.pending },
      uploads,
      skippedStorage: skipped,
      files: records
    };
    async function* entries() {
      yield dbEntry;
      yield* uploadEntries;
      yield { name: 'manifest.json', data: Buffer.from(JSON.stringify({ ...manifest, files: { ...records } }, null, 2)) };
    }
    const tar = Readable.from(tarStream(entries(), records));
    const fh = await open(partial, 'wx', 0o600);
    const sink = fh.createWriteStream();
    if (key) {
      const enc = createEncryptor(key);
      await pipeline(
        tar,
        enc.cipher,
        async function* (/** @type {AsyncIterable<Buffer>} */ source) {
          yield enc.header;
          yield* source;
          yield enc.tag();
        },
        sink
      );
    } else {
      await pipeline(tar, sink);
    }
    await rename(partial, target);
    delete records['manifest.json'];
    const { sha256, size } = await hashFile(target);
    return { file: target, manifest, sha256, size, vanished };
  } finally {
    await rm(partial, { force: true });
    await rm(tmp, { recursive: true, force: true });
  }
}

/** @param {string} file */
async function hashFile(file) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest('hex'), size };
}

// --- unpack, verify, restore --------------------------------------------------------------------

/**
 * Decrypt and unpack a backup into `dir`, then check the GCM tag and every checksum.
 * @param {string} file
 * @param {Buffer | null} key
 * @param {string} dir
 */
export async function unpackBackup(file, key, dir) {
  if (!existsSync(file)) throw new Error(`Backup not found: ${file}`);
  const encrypted = await isEncrypted(file);
  /** @type {Record<string, import('./tar.js').FileRecord>} */
  let records = {};
  if (encrypted) {
    if (!key) throw new Error(`This backup is encrypted: set ${KEY_ENV} to the key it was made with.`);
    const { source, decipher } = await openDecrypted(file, key);
    try {
      await pipeline(source, decipher, async (/** @type {AsyncIterable<Buffer>} */ s) => {
        records = await extractTar(s, dir, allowEntry);
      });
    } catch (err) {
      const e = explainDecryptError(err);
      // Before the tag is checked, unpacking reads unauthenticated bytes: a damaged file shows
      // up as a broken archive. Report it as what it is.
      if (e === err && !(/** @type {any} */ (err).code)) {
        throw new Error(`The backup failed its integrity check: the file is damaged or was changed (${/** @type {any} */ (err).message}).`);
      }
      throw e;
    }
  } else {
    records = await extractTar(createReadStream(file), dir, allowEntry);
  }

  if (!records['manifest.json']) throw new Error('The backup has no manifest.json.');
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new Error('The backup manifest is not valid JSON.');
  }
  if (manifest?.format !== FORMAT) throw new Error('Not a Gluon backup (unknown manifest format).');
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new Error(`This backup uses format version ${manifest.formatVersion}; this Gluon reads version ${FORMAT_VERSION}.`);
  }
  const problems = [];
  const listed = manifest.files ?? {};
  for (const [name, rec] of Object.entries(listed)) {
    const got = records[name];
    if (!got) problems.push(`missing ${name}`);
    else if (got.sha256 !== rec.sha256 || got.size !== rec.size) problems.push(`checksum mismatch: ${name}`);
  }
  for (const name of Object.keys(records)) if (name !== 'manifest.json' && !listed[name]) problems.push(`not in the manifest: ${name}`);
  if (!listed[manifest.database?.file]) problems.push('the database file is missing');
  if (problems.length) throw new Error(`The backup failed its checksum check: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? ' …' : ''}`);
  return { manifest, records, encrypted };
}

/**
 * Open a second CMS on another database with the same config (for drills).
 * @param {any} rawConfig  the user's config (object or function)
 * @param {Record<string, string | undefined>} env
 * @param {Record<string, any>} dbOverrides
 */
async function openWith(rawConfig, env, dbOverrides) {
  const raw = typeof rawConfig === 'function' ? await rawConfig({ env }) : rawConfig;
  if (typeof raw.db?.withOptions !== 'function') return null;
  const { createCMS } = await import('../local-api.js');
  const db = raw.db.withOptions({ push: false, migrate: undefined, ...dbOverrides });
  // As the command line: a drill never needs the storage's settings.
  const cms = await createCMS({ ...raw, db }, { env, push: false, checkMigrations: false, cli: true });
  await cms.ready();
  return cms;
}

/**
 * Check a restored database: migrations as recorded, documents counted, upload files present.
 * @param {any} cms
 * @param {any} manifest
 * @param {Record<string, any>} records
 */
async function inspectRestored(cms, manifest, records) {
  const lines = [];
  const problems = [];
  if (cms.adapter.dialect === 'sqlite') {
    const rows = await cms.adapter.query('PRAGMA integrity_check');
    const result = rows.map((/** @type {any} */ r) => Object.values(r)[0]).join('; ');
    if (result !== 'ok') problems.push(`SQLite integrity check: ${result}`);
    else lines.push('SQLite integrity check: ok');
  }
  const status = await cms.adapter.migrator.status();
  if (status.applied.join() !== (manifest.migrations?.applied ?? []).join()) {
    problems.push('the restored database records different migrations than the manifest');
  }
  const counts = [];
  let missingFiles = 0;
  for (const c of cms.config.collections) {
    const { totalDocs } = await cms.count({ collection: c.slug, overrideAccess: true });
    counts.push(`${c.slug} ${totalDocs}`);
    const entry = (manifest.uploads ?? []).find((/** @type {any} */ u) => u.collections.includes(c.slug));
    if (!c.upload || !entry) continue;
    const { docs } = await cms.find({ collection: c.slug, overrideAccess: true, pagination: false, depth: 0 });
    for (const doc of docs) {
      const names = [doc.filename, ...Object.values(doc.sizes ?? {}).map((/** @type {any} */ s) => s?.filename)].filter(Boolean);
      for (const n of names) if (!records[`uploads/${entry.index}/${c.slug}/${n}`]) missingFiles++;
    }
  }
  if (missingFiles) problems.push(`${missingFiles} uploaded file(s) referenced by documents are not in the backup`);
  lines.push(`Documents: ${counts.join(', ') || 'none'}`);
  return { lines, problems };
}

/**
 * Restore drill: unpack into a temporary folder, check everything, open the database copy.
 * @param {{ file: string, key: Buffer | null, rawConfig: any, config: any, env: Record<string, string | undefined>, scratchUrl?: string }} options
 * @returns {Promise<{ ok: boolean, lines: string[], problems: string[], manifest: any }>}
 */
export async function verifyBackup({ file, key, rawConfig, config, env, scratchUrl }) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'gluon-verify-'));
  const lines = [];
  /** @type {string[]} */
  const problems = [];
  try {
    const { manifest, records, encrypted } = await unpackBackup(file, key, tmp);
    const fileCount = Object.keys(records).length - 1;
    lines.push(
      `${encrypted ? 'Decrypted and authenticated (AES-256-GCM).' : 'Not encrypted.'} ${fileCount} file(s), all checksums match.`,
      `Made ${manifest.createdAt} by Gluon ${manifest.gluon} (${manifest.dialect}), ${manifest.migrations.applied.length} migration(s) applied.`
    );
    const dialect = config.db.name;
    if (manifest.dialect !== dialect) problems.push(`the backup is for ${manifest.dialect}, this project uses ${dialect}`);
    const local = await migrationFiles(config.db.options?.migrationDir ?? './migrations');
    const compat = migrationCompatibility(manifest.migrations.applied, local);
    if (compat.missing.length) problems.push(`the backup has migrations this project does not (${compat.missing.join(', ')}): restore would be refused`);
    else if (compat.pending.length) lines.push(`After a restore, ${compat.pending.length} migration(s) would be pending: run \`gluon migrate\`.`);

    if (!problems.length && manifest.dialect === 'sqlite') {
      const cms = await openWith(rawConfig, env, { url: `file:${path.join(tmp, 'database.sqlite')}` });
      if (!cms) lines.push('This adapter cannot be reopened elsewhere (no withOptions): the database copy was not opened.');
      else {
        try {
          const r = await inspectRestored(cms, manifest, records);
          lines.push(...r.lines);
          problems.push(...r.problems);
        } finally {
          await cms.close();
        }
      }
    } else if (!problems.length && manifest.dialect === 'postgres') {
      const list = await runPgTool('pg_restore', ['--list', path.join(tmp, 'database.pgdump')], env);
      const dataEntries = list.split('\n').filter((l) => /\bTABLE DATA\b/.test(l)).length;
      if (dataEntries !== manifest.database.tables.length) {
        problems.push(`pg_restore lists ${dataEntries} table(s) of data, the manifest ${manifest.database.tables.length}`);
      } else lines.push(`pg_restore reads the dump: ${dataEntries} table(s).`);
      if (scratchUrl && !problems.length) {
        const cms = await openWith(rawConfig, env, { url: scratchUrl, pool: undefined, pglite: undefined });
        if (!cms) throw new Error('This adapter cannot be reopened elsewhere (no withOptions).');
        try {
          const existing = await cms.adapter.listTables();
          if (existing.length) throw new Error(`The scratch database is not empty (${existing.length} table(s)): give an empty one.`);
          const schema = String((await cms.adapter.query('select current_schema() as s'))[0].s);
          if (schema !== manifest.database.schema) throw new Error(`The scratch database's schema is "${schema}"; the backup is of "${manifest.database.schema}".`);
          await pgRestore(scratchUrl, path.join(tmp, 'database.pgdump'), env);
          try {
            const r = await inspectRestored(cms, manifest, records);
            lines.push('Restored into the scratch database.', ...r.lines);
            problems.push(...r.problems);
          } finally {
            await cms.adapter.dropAll();
          }
        } finally {
          await cms.close();
        }
      }
    }
    return { ok: problems.length === 0, lines, problems, manifest };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** @param {string} url @param {string} dump @param {Record<string, string | undefined>} env */
async function pgRestore(url, dump, env) {
  const conn = pgConnection(url);
  await runPgTool(
    'pg_restore',
    ['--no-owner', '--no-acl', '--single-transaction', '--exit-on-error', '--clean', '--if-exists', `--dbname=${conn.dbname}`, dump],
    env,
    conn.env
  );
}

/** @param {string} dir */
const isEmptyDir = async (dir) => !existsSync(dir) || (await readdir(dir)).length === 0;

/**
 * Which folder or storage each backed-up file goes into: the one that now serves its collection,
 * whatever kind it was when the backup was made.
 * @param {any} config
 * @param {any} manifest
 * @param {Record<string, import('./tar.js').FileRecord>} records
 * @param {string} dir  the unpacked backup
 */
function planUploads(config, manifest, records, dir) {
  const groups = storageGroups(config);
  const groupOf = (/** @type {string} */ slug) => groups.find((g) => g.collections.includes(slug));
  /** @type {Map<string, { root: string, sources: { from: string, slug: string }[], files: number }>} */
  const folders = new Map();
  /** @type {Map<any, { storage: any, collections: string[], files: { key: string, path: string, size: number, sha256: string }[], existing: Map<string, number> }>} */
  const remotes = new Map();
  /** @type {Map<string, number>} files of folders that no upload collection has */
  const leftOut = new Map();

  for (const u of manifest.uploads ?? []) {
    /** @type {Map<string, string[]>} collection → the archive's entries */
    const bySlug = new Map();
    for (const name of Object.keys(records).sort()) {
      const m = UPLOAD_ENTRY.exec(name);
      if (!m || Number(m[1]) !== u.index) continue;
      const slug = m[2].split('/')[0];
      if (!bySlug.has(slug)) bySlug.set(slug, []);
      bySlug.get(slug)?.push(name);
    }
    const served = u.collections.filter((/** @type {string} */ slug) => {
      const g = groupOf(slug);
      return g && canList(g);
    });
    const unusable = u.collections.filter((/** @type {string} */ slug) => bySlug.has(slug) && groupOf(slug) && !served.includes(slug));
    if (unusable.length || (!served.length && bySlug.size)) {
      const names = unusable.length ? unusable : u.collections;
      throw new Error(`No upload folder or storage that can list its files is configured for ${names.join(', ')}, which the backup has files for.`);
    }
    // Folders of collections since removed travel with the first local folder, as they always have.
    const fallback = served.map(groupOf).find((/** @type {any} */ g) => g.root !== null);

    for (const slug of new Set([...served, ...bySlug.keys()])) {
      const group = served.includes(slug) ? groupOf(slug) : fallback;
      const names = bySlug.get(slug) ?? [];
      if (!group) {
        leftOut.set(slug, names.length);
      } else if (group.root !== null) {
        let folder = folders.get(group.root);
        if (!folder) folders.set(group.root, (folder = { root: group.root, sources: [], files: 0 }));
        if (names.length) folder.sources.push({ from: path.join(dir, 'uploads', String(u.index), slug), slug });
        folder.files += names.length;
      } else {
        let remote = remotes.get(group);
        if (!remote) remotes.set(group, (remote = { storage: group.storage, collections: [], files: [], existing: new Map() }));
        remote.collections.push(slug);
        for (const name of names) {
          const key = /** @type {RegExpExecArray} */ (UPLOAD_ENTRY.exec(name))[2];
          remote.files.push({ key, path: path.join(dir, name), size: records[name].size, sha256: records[name].sha256 });
        }
      }
    }
  }
  return { folders: [...folders.values()], remotes: [...remotes.values()], leftOut };
}

/** Whether the stored file has the backup's content; null if there is none. */
async function sameContent(storage, file) {
  const stored = await storage.get(file.key);
  if (!stored) return null;
  if (stored.totalSize !== file.size) {
    await stored.body.cancel().catch(() => {});
    return false;
  }
  const hash = createHash('sha256');
  for await (const chunk of stored.body) hash.update(chunk);
  return hash.digest('hex') === file.sha256;
}

/** Store one file of the backup, with the headers an upload would have had. */
async function putRestored(config, storage, file, overwrite) {
  const [slug, filename] = file.key.split('/');
  const imageSizes = config.collections.find((/** @type {any} */ c) => c.slug === slug)?.upload?.imageSizes ?? [];
  const meta = putMeta({ key: file.key, isSize: isSizeName(imageSizes, filename) });
  await storage.put({ key: file.key, body: await readFile(file.path), ...meta, ...(overwrite ? { overwrite: true } : {}) });
}

/**
 * Restore a backup into the CMS's configured database and upload storages.
 * @param {any} cms  opened by the caller; closed by this function
 * @param {{ file: string, key: Buffer | null, force?: boolean, allowMigrationMismatch?: boolean, env: Record<string, string | undefined> }} options
 * @returns {Promise<{ lines: string[], manifest: any }>}
 */
export async function restoreBackup(cms, { file, key, force = false, allowMigrationMismatch = false, env }) {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'gluon-restore-'));
  const lines = [];
  try {
    const { manifest, records } = await unpackBackup(file, key, tmp);
    await cms.ready();
    const adapter = cms.adapter;
    const config = cms.config;
    const dbOptions = config.db.options ?? {};
    if (manifest.dialect !== adapter.dialect) throw new Error(`This backup is for ${manifest.dialect}; this project uses ${adapter.dialect}.`);

    const local = await migrationFiles(dbOptions.migrationDir ?? './migrations');
    const compat = migrationCompatibility(manifest.migrations.applied, local);
    if (compat.missing.length && !allowMigrationMismatch) {
      throw new Error(
        `The backup's database has migrations this project does not have (${compat.missing.join(', ')}): it was made by a newer version of the site. Deploy that version first, or pass --allow-migration-mismatch.`
      );
    }

    const { folders, remotes, leftOut } = planUploads(config, manifest, records, tmp);
    for (const r of remotes) r.existing = await storedKeys(r.storage, r.collections);

    const tables = (await adapter.listTables()).filter((/** @type {string} */ t) => !t.startsWith('sqlite_'));
    const fullFolders = [];
    for (const t of folders) if (!(await isEmptyDir(t.root))) fullFolders.push(t.root);
    const fullRemotes = remotes.filter((r) => r.existing.size);
    if ((tables.length || fullFolders.length || fullRemotes.length) && !force) {
      const found = [
        `${tables.length} table(s)`,
        ...(fullFolders.length ? [`files in ${fullFolders.join(', ')}`] : []),
        ...fullRemotes.map((r) => `${r.existing.size} file(s) of ${r.collections.join(', ')} in ${placeOf(r.storage)}`)
      ];
      throw new Error(
        `The target is not empty (${found.join(', ')}). Pass --force to replace it${adapter.dialect === 'sqlite' ? ' (the current database file and upload folders are kept beside the new ones as *.pre-restore-<time>)' : ''}.${fullRemotes.length ? ' In remote storage, files of the same name are replaced and nothing is deleted.' : ''}`
      );
    }
    const suffix = `.pre-restore-${stamp()}`;

    // Everything that could refuse the restore is checked before anything is written.
    let dbFile = null;
    let schema = '';
    if (adapter.dialect === 'sqlite') {
      dbFile = sqliteFile(dbOptions.url);
      if (!dbFile) throw new Error('SQLite restores need a local database file (url "file:…").');
    } else {
      schema = String((await adapter.query('select current_schema() as s'))[0].s);
      if (schema !== manifest.database.schema) {
        throw new Error(`This project's Postgres schema is "${schema}"; the backup is of "${manifest.database.schema}".`);
      }
    }

    // Remote storage: add the missing files now, so a failure leaves the database as it was. Files
    // that are there with other content are replaced only once the database is restored.
    const results = [];
    for (const r of remotes) {
      const result = { remote: r, written: 0, same: 0, changed: /** @type {typeof r.files} */ ([]) };
      results.push(result);
      for (const f of r.files) {
        try {
          let same = r.existing.has(f.key) ? await sameContent(r.storage, f) : null;
          if (same === null) {
            try {
              await putRestored(config, r.storage, f, false);
              result.written++;
              continue;
            } catch (err) {
              if (/** @type {any} */ (err)?.code !== 'EEXIST') throw err;
              same = await sameContent(r.storage, f);
            }
          }
          if (same) result.same++;
          else result.changed.push(f);
        } catch (err) {
          throw new Error(`Could not restore ${f.key} to ${placeOf(r.storage)}: ${/** @type {Error} */ (err).message}. The database was not changed.`);
        }
      }
    }

    if (dbFile) {
      // Fold the WAL into the main file so the copy kept aside is complete, then let go of it.
      if (tables.length) await adapter.query('PRAGMA wal_checkpoint(TRUNCATE)');
      await cms.close();
      const incoming = `${dbFile}.restoring`;
      await copyFile(path.join(tmp, 'database.sqlite'), incoming);
      for (const ext of ['', '-wal', '-shm']) {
        if (!existsSync(dbFile + ext)) continue;
        if (tables.length) await rename(dbFile + ext, dbFile + suffix + ext);
        else await rm(dbFile + ext, { force: true });
      }
      await rename(incoming, dbFile);
      lines.push(`Database restored to ${dbFile}${tables.length ? ` (previous file kept as ${path.basename(dbFile + suffix)})` : ''}.`);
    } else {
      // Tables the backup does not have go first; pg_restore then replaces the others in one
      // transaction (--clean --single-transaction), so a failed restore leaves them as they were.
      const extra = tables.filter((/** @type {string} */ t) => !manifest.database.tables.includes(t));
      if (extra.length) await adapter.runStatements([`DROP TABLE IF EXISTS ${extra.map(pgIdent).join(', ')} CASCADE`]);
      await cms.close();
      await pgRestore(dbOptions.url, path.join(tmp, 'database.pgdump'), env);
      lines.push(`Database restored (${manifest.database.tables.length} table(s) in schema "${schema}").`);
    }

    for (const t of folders) {
      const incoming = `${t.root}.restoring-${process.pid}`;
      await rm(incoming, { recursive: true, force: true });
      await mkdir(incoming, { recursive: true });
      for (const s of t.sources) await cp(s.from, path.join(incoming, s.slug), { recursive: true });
      if (existsSync(t.root)) {
        if (await isEmptyDir(t.root)) await rmdir(t.root);
        else await rename(t.root, t.root + suffix);
      }
      await mkdir(path.dirname(t.root), { recursive: true });
      await rename(incoming, t.root);
      lines.push(`Uploads restored to ${t.root} (${t.files} file(s))${fullFolders.includes(t.root) ? `; previous folder kept as ${path.basename(t.root + suffix)}` : ''}.`);
    }

    for (const { remote, written, same, changed } of results) {
      const place = placeOf(remote.storage);
      for (const f of changed) {
        try {
          await putRestored(config, remote.storage, f, true);
        } catch (err) {
          throw new Error(
            `The database was restored, but ${f.key} could not be replaced in ${place}: ${/** @type {Error} */ (err).message}. Run the restore again with --force.`
          );
        }
      }
      lines.push(`Uploads restored to ${place} (${remote.files.length} file(s): ${written} written, ${changed.length} replaced, ${same} already there).`);
      const inBackup = new Set(remote.files.map((f) => f.key));
      const extra = [...remote.existing.keys()].filter((k) => !inBackup.has(k)).length;
      if (extra) lines.push(`${extra} file(s) in ${place} are not in the backup and were left there.`);
    }

    for (const [slug, files] of leftOut) {
      if (files) lines.push(`Not restored: ${files} file(s) of "${slug}", which no upload collection is called.`);
    }
    if (manifest.skippedStorage?.length) {
      lines.push(`Not in this backup (not on local disk): files of ${manifest.skippedStorage.map((/** @type {any} */ s) => s.collections.join(', ')).join('; ')}.`);
    }
    if (compat.pending.length) lines.push(`${compat.pending.length} migration(s) are pending: run \`gluon migrate\`.`);
    return { lines, manifest };
  } finally {
    await cms.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

// --- CLI ----------------------------------------------------------------------------------------

/**
 * `gluon backup`, `backup:verify`, `restore`, `backup:keygen`.
 * @param {string} command
 * @param {string[]} rest  positionals after the command
 * @param {{ rawConfig: any, createCMS: () => Promise<any>, env: Record<string, string | undefined>, flags: Record<string, any>, cwd: string, log: (m: string) => void }} ctx
 * @returns {Promise<number>}
 */
export async function backupCommand(command, rest, { rawConfig, createCMS, env, flags, cwd, log }) {
  if (command === 'backup:keygen') {
    log(`${KEY_ENV}=${generateKey()}\nKeep it outside the backups (a password manager or secrets store), and keep old keys as long as backups made with them.`);
    return 0;
  }
  let key;
  try {
    key = parseKey(env[KEY_ENV]);
  } catch (err) {
    log(/** @type {Error} */ (err).message);
    return 1;
  }
  const cms = await createCMS();
  try {
    if (command === 'backup') {
      if (!key && !flags['no-encrypt']) {
        log(`Set ${KEY_ENV} (make one with \`gluon backup:keygen\`) to encrypt the backup, or pass --no-encrypt to write it unencrypted.`);
        return 1;
      }
      if (key && flags['no-encrypt']) log(`--no-encrypt given: ${KEY_ENV} is ignored.`);
      const r = await createBackup(cms, {
        out: flags.out,
        key: flags['no-encrypt'] ? null : key,
        cwd,
        env,
        skipRemoteFiles: flags['skip-remote-files']
      });
      const m = r.manifest;
      const files = m.uploads.reduce((/** @type {number} */ n, /** @type {any} */ u) => n + u.files, 0);
      log(
        [
          `Wrote ${path.relative(cwd, r.file) || r.file} (${formatSize(r.size)}, ${m.encrypted ? 'AES-256-GCM encrypted' : 'NOT encrypted'}).`,
          `  ${m.dialect}: ${m.database.tables.length} table(s), ${m.migrations.applied.length} migration(s) applied${m.migrations.pending.length ? `, ${m.migrations.pending.length} pending` : ''}`,
          `  uploads: ${files} file(s)${m.skippedStorage.length ? ` (not included, not on local disk: ${m.skippedStorage.map((/** @type {any} */ s) => s.collections.join(', ')).join('; ')})` : ''}`,
          ...(r.vanished.length ? [`  left out, deleted while the backup was being made: ${r.vanished.join(', ')}`] : []),
          `  sha256 ${r.sha256}`
        ].join('\n')
      );
      return 0;
    }
    const file = rest[0] ? path.resolve(cwd, rest[0]) : null;
    if (!file) {
      log(`Usage: gluon ${command} <backup file>`);
      return 1;
    }
    if (command === 'backup:verify') {
      const r = await verifyBackup({ file, key, rawConfig, config: cms.config, env, scratchUrl: flags['scratch-url'] });
      log([...r.lines, ...r.problems.map((p) => `✗ ${p}`), r.ok ? 'Backup verified: OK.' : 'Backup verification FAILED.'].join('\n'));
      return r.ok ? 0 : 1;
    }
    if (command === 'restore') {
      const r = await restoreBackup(cms, { file, key, force: flags.force, allowMigrationMismatch: flags['allow-migration-mismatch'], env });
      log([...r.lines, 'Restore complete.'].join('\n'));
      return 0;
    }
    return 1;
  } catch (err) {
    log(/** @type {Error} */ (err).message);
    return 1;
  } finally {
    await cms.close();
  }
}

/** @param {number} n */
const formatSize = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
