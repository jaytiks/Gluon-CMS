import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { sanitizeConfig } from '../config/sanitize.js';
import { redact } from '../logging/redact.js';
import { fileInfo, placeOf, storageGroups } from './groups.js';
import { formatBytes, isSizeName, putMeta } from './types.js';

/**
 * `gluon uploads:import` and `gluon uploads:check`. They work with the configured storages only:
 * the database is not opened.
 */

export const UPLOADS_COMMANDS = new Set(['uploads:import', 'uploads:check']);

export const UPLOADS_HELP = `  uploads:import <folder> Copy <folder>/<collection>/<file> into the configured storage (for
                            example from local disk to a bucket). Deletes and replaces nothing.
  uploads:check           Write, read, list and delete a test file in every upload storage
`;

/**
 * @param {string} command
 * @param {string[]} rest  positionals after the command
 * @param {{ rawConfig: any, env: Record<string, string | undefined>, cwd: string, log: (m: string) => void }} ctx
 * @returns {Promise<number>}
 */
export async function uploadsCommand(command, rest, { rawConfig, env, cwd, log }) {
  const raw = typeof rawConfig === 'function' ? await rawConfig({ env }) : rawConfig;
  const config = sanitizeConfig(raw, { env, building: true, cli: true });
  if (!storageGroups(config).length) {
    log('No collection has uploads.');
    return command === 'uploads:check' ? 0 : 1;
  }
  if (command === 'uploads:check') return checkStorages(config, log);
  if (!rest[0]) {
    log('Usage: gluon uploads:import <folder>');
    return 1;
  }
  try {
    return await importUploads(config, path.resolve(cwd, rest[0]), log);
  } catch (err) {
    log(redact(/** @type {Error} */ (err).message));
    return 1;
  }
}

/** The real path of a folder, or the path itself where there is none. */
const real = (dir) => realpath(dir).catch(() => path.resolve(dir));

/**
 * @param {any} config
 * @param {string} folder
 * @param {(m: string) => void} log
 */
async function importUploads(config, folder, log) {
  if (!existsSync(folder) || !(await stat(folder)).isDirectory()) {
    log(`Folder not found: ${folder}`);
    return 1;
  }
  const collections = config.collections.filter((/** @type {any} */ c) => c.upload);
  const source = await real(folder);
  for (const c of collections) {
    const { root } = /** @type {any} */ (c.upload.storage);
    if (c.upload.storage.name === 'local-disk' && typeof root === 'string' && (await real(root)) === source) {
      log(`${folder} is the folder the "${c.slug}" collection already stores its files in: nothing to import. Configure the new storage first.`);
      return 1;
    }
  }
  for (const storage of new Set(collections.map((/** @type {any} */ c) => c.upload.storage))) await storage.prepare?.();

  let copied = 0;
  let there = 0;
  let conflicts = 0;
  let ignored = 0;
  const unknown = [];
  const dirs = (await readdir(folder, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const slug of dirs) {
    const collection = collections.find((/** @type {any} */ c) => c.slug === slug);
    if (!collection) {
      if (!slug.startsWith('.')) unknown.push(slug);
      continue;
    }
    const { storage, imageSizes } = collection.upload;
    const counts = { copied: 0, there: 0 };
    const files = (await readdir(path.join(folder, slug), { withFileTypes: true })).filter((f) => f.isFile() && !f.name.startsWith('.'));
    for (const { name } of files.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || name.includes('..')) {
        ignored++;
        continue;
      }
      const key = `${slug}/${name}`;
      const body = await readFile(path.join(folder, slug, name));
      let existing = await fileInfo(storage, key);
      if (!existing) {
        try {
          await storage.put({ key, body, ...putMeta({ key, isSize: isSizeName(imageSizes, name) }) });
          counts.copied++;
          continue;
        } catch (err) {
          if (/** @type {any} */ (err)?.code !== 'EEXIST') {
            throw new Error(`Could not copy ${key} to ${placeOf(storage)}: ${/** @type {Error} */ (err).message}`);
          }
          existing = await fileInfo(storage, key);
        }
      }
      if (existing?.totalSize === body.length) counts.there++;
      else {
        conflicts++;
        log(
          `Conflict: ${key} is in ${placeOf(storage)} with another size (${existing ? formatBytes(existing.totalSize) : 'unknown'} there, ${formatBytes(body.length)} in the folder). Not copied.`
        );
      }
    }
    log(`${slug}: ${counts.copied} copied, ${counts.there} already there`);
    copied += counts.copied;
    there += counts.there;
  }
  if (unknown.length) log(`Not copied, no upload collection has this name: ${unknown.join(', ')}.`);
  if (ignored) log(`Not copied: ${ignored} file(s) with names Gluon does not use.`);
  log(`Imported ${copied} file(s) from ${folder}; ${there} already there, ${conflicts} conflict(s).`);
  return conflicts ? 1 : 0;
}

/**
 * @param {any} config
 * @param {(m: string) => void} log
 */
async function checkStorages(config, log) {
  let broken = 0;
  for (const group of storageGroups(config)) {
    const place = placeOf(group.storage);
    const name = group.storage.name ?? 'custom';
    log(`Checking ${name}${place === name ? '' : ` (${place})`} for ${group.collections.join(', ')}`);
    if (!(await checkStorage(group, log))) broken++;
  }
  log(broken ? `${broken} storage(s) have a problem.` : 'All storages work.');
  return broken ? 1 : 0;
}

/**
 * @param {import('./groups.js').StorageGroup} group
 * @param {(m: string) => void} log
 * @returns {Promise<boolean>} whether everything worked
 */
async function checkStorage({ storage, root, collections }, log) {
  let ok = true;
  const passed = (what) => log(`  ✓ ${what}`);
  const failed = (what, err, advice) => {
    ok = false;
    log(`  ✗ ${what}${err ? `: ${redact(/** @type {Error} */ (err).message ?? String(err))}` : ''}\n    ${advice}`);
  };

  try {
    await storage.prepare?.();
  } catch (err) {
    failed('settings', err, 'Set the missing values in the environment, or in the storage options in cms.config.js.');
    return false;
  }

  const slug = collections[0];
  const key = `${slug}/gluon-check-${randomBytes(8).toString('hex')}.txt`;
  const content = `Gluon storage check ${new Date().toISOString()}\n`;
  const meta = putMeta({ key, mimeType: 'text/plain', isSize: false });
  // Folders the check itself makes on local disk are removed again, the innermost first.
  const made = [];
  if (root !== null) for (let dir = path.join(root, slug); !existsSync(dir); dir = path.dirname(dir)) made.push(dir);
  let written = false;
  try {
    try {
      await storage.put({ key, body: Buffer.from(content), ...meta });
      written = true;
      passed('write');
    } catch (err) {
      failed('write', err, 'Check the storage settings in cms.config.js (address, bucket or folder, credentials) and that they may write.');
      return false;
    }

    try {
      const file = await storage.get(key);
      const text = file && (await new Response(file.body).text());
      if (text === content) passed('read');
      else failed(file ? 'read: other content came back' : 'read: the file is not there', null, 'Check that nothing between Gluon and the storage caches or changes files.');
    } catch (err) {
      failed('read', err, 'Check that the credentials may read.');
    }

    try {
      await storage.put({ key, body: Buffer.from('second write\n'), ...meta });
      failed(
        'a second write replaced the file',
        null,
        'Uploads could overwrite each other. A storage must refuse with code EEXIST; with s3Storage, set conditionalWrites: false for a provider without conditional writes.'
      );
    } catch (err) {
      if (/** @type {any} */ (err)?.code === 'EEXIST') passed('a second write is refused');
      else failed('a second write', err, 'It must be refused with code EEXIST. With s3Storage, try conditionalWrites: false.');
    }

    if (typeof storage.list === 'function') {
      try {
        let found = false;
        for await (const item of storage.list({ prefix: key })) if (item.key === key) found = true;
        if (found) passed('list');
        else failed('list: the file is not listed', null, 'Backups would miss files. Check the prefix and what the credentials may list.');
      } catch (err) {
        failed('list', err, 'Backups need listing: allow the credentials to list the bucket.');
      }
    } else log('  - list: not supported, so backups leave these files out');
  } finally {
    try {
      await storage.delete(key);
      if (written) {
        if (await storage.has(key)) failed('delete: the file is still there', null, `Allow the credentials to delete, and remove ${key} by hand.`);
        else passed('delete');
      }
    } catch (err) {
      // After a failed write there may be nothing to delete, and the cause is reported already.
      if (written) failed('delete', err, `Allow the credentials to delete, and remove ${key} by hand.`);
    }
    for (const dir of made) await rmdir(dir).catch(() => {});
  }
  return ok;
}
