/** The storages of a config, and what backups, imports and serving ask them. */

/**
 * @typedef {Object} StorageGroup
 * @property {import('./storage.js').StorageAdapter} storage
 * @property {string | null} root   local disk only: the folder
 * @property {string[]} collections the upload collections that use it
 */

/**
 * The storages the upload collections of a (sanitized) config use. Collections that share a storage
 * object, a local folder or a `location` are one group.
 * @param {any} config
 * @returns {StorageGroup[]}
 */
export function storageGroups(config) {
  /** @type {Map<any, StorageGroup>} */
  const groups = new Map();
  for (const c of config.collections) {
    const storage = c.upload?.storage;
    if (!storage) continue;
    const root = storage.name === 'local-disk' && typeof storage.root === 'string' ? storage.root : null;
    const id = root !== null ? `folder:${root}` : typeof storage.location === 'string' ? `location:${storage.location}` : storage;
    const group = groups.get(id);
    if (group) group.collections.push(c.slug);
    else groups.set(id, { storage, root, collections: [c.slug] });
  }
  return [...groups.values()];
}

/** Whether a group's files can be enumerated, which backups and restores need. @param {StorageGroup} group */
export const canList = (group) => group.root !== null || typeof group.storage.list === 'function';

/** How a storage is named in messages. @param {import('./storage.js').StorageAdapter} storage */
export const placeOf = (storage) => storage.location ?? /** @type {any} */ (storage).root ?? storage.name ?? 'custom';

/**
 * Size and validators of a stored file, or null. Storages without `stat` are asked for one byte.
 * @param {import('./storage.js').StorageAdapter} storage
 * @param {string} key
 */
export async function fileInfo(storage, key) {
  if (storage.stat) return storage.stat(key);
  const head = await storage.get(key, { start: 0, end: 0 });
  if (!head) return null;
  await head.body.cancel().catch(() => {});
  return { totalSize: head.totalSize, etag: head.etag, lastModified: head.lastModified };
}
