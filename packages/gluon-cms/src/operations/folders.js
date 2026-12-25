import { FolderNotEmpty, Forbidden, GluonError, NotFound, ValidationError } from '../errors.js';
import { andNodes } from '../query/where.js';
import { MAX_DEPTH, descendantIds, folderPath, sameName } from '../uploads/folders.js';
import { accessWhere, deleteOne, entityLabel, getCollection, idCond, needTrash, queryLocale } from './collections.js';
import { createReq, notFound, withTransaction } from './context.js';

/**
 * Folders of upload collections (see config/folders.js): the rules for saving one, and deleting
 * one with everything in it.
 */

/** @typedef {import('../uploads/folders.js').Folder} Folder */

/**
 * Every folder of a folder collection, without access checks.
 * @param {any} cms @param {string} slug  the folder collection's @param {any} [tx]
 * @returns {Promise<Folder[]>}
 */
export async function readFolders(cms, slug, tx) {
  const { docs } = await cms.adapter.find({ entity: cms.model.collections.get(slug), where: null, locales: [], countTotal: false, tx });
  return docs.map((/** @type {any} */ d) => ({ id: d.id, name: d.name, parent: d.parent ?? null }));
}

/**
 * Until the transaction ends, other changes to these folders wait, so that two changes that are
 * each fine cannot break a rule together. (SQLite has one writer at a time anyway.)
 * @param {any} cms @param {string} slug @param {any} tx
 */
export const lockFolders = (cms, slug, tx) => cms.adapter.lockName({ name: `gluon:folders:${slug}`, tx });

/** A beforeValidate hook: spaces around a name are never meant. @param {{ data: any }} args */
export function trimFolderName({ data }) {
  return typeof data.name === 'string' ? { ...data, name: data.name.trim() } : data;
}

/**
 * A beforeChange hook: the name is free, the folder is not inside itself, and nothing gets too deep.
 * @param {{ data: any, req: any, collection: any, id?: string }} args
 */
export async function checkFolder({ data, req, collection, id }) {
  const { cms, transaction: tx } = req;
  await lockFolders(cms, collection.slug, tx);
  const folders = await readFolders(cms, collection.slug, tx);
  const parent = refId(data.parent);
  const inside = id ? descendantIds(folders, id) : [];

  if (parent && (parent === id || inside.includes(parent))) {
    throw new ValidationError([{ path: 'parent', message: 'A folder cannot be moved into itself.' }]);
  }
  if (folders.some((f) => f.id !== id && f.parent === parent && sameName(f.name, data.name))) {
    throw new ValidationError([{ path: 'name', message: 'A folder with this name already exists here.' }]);
  }
  const own = id ? folderPath(folders, id).length : 0;
  const below = Math.max(0, ...inside.map((f) => folderPath(folders, f).length - own));
  if (folderPath(folders, parent).length + 1 + below > MAX_DEPTH) {
    throw new ValidationError([{ path: 'parent', message: `Folders can be at most ${MAX_DEPTH} levels deep.` }]);
  }
}

/** @param {any} v @returns {string | null} */
const refId = (v) => (v && typeof v === 'object' ? v.id : v) || null;

// --- deleting ------------------------------------------------------------------------------------

/** @typedef {{ folders: number, files: number }} Contents  totals at every level, without the folder itself */

const NOT_ALLOWED = 'This folder holds files you may not delete.';

/** @param {string[]} ids */
const inFolders = (ids) => ({
  type: 'cond',
  target: { kind: 'column', table: 'main', column: 'folder_id', valueType: 'scalar' },
  op: 'in',
  value: ids
});

/**
 * What deleting a folder would delete, if this user may delete all of it. Files that are already
 * in the trash are left out: they stay there.
 * @param {any} cms @param {any} entity @param {any} req @param {string} id @param {boolean} overrideAccess
 * @returns {Promise<{ folders: string[], files: string[] }>}
 */
async function readContents(cms, entity, req, id, overrideAccess) {
  await accessWhere(cms, entity, req, 'delete', overrideAccess, { id });
  const tx = req.transaction;
  const all = await readFolders(cms, entity.slug, tx);
  if (!all.some((f) => f.id === id)) throw notFound(entityLabel(cms, entity), id);
  const folders = descendantIds(all, id);
  const uploads = getCollection(cms, entity.config.folderOf);
  const where = inFolders([id, ...folders]);
  const files = await cms.adapter.findIds({ entity: uploads, where, tx });
  if (files.length) {
    let constraint;
    try {
      constraint = await accessWhere(cms, uploads, req, 'delete', overrideAccess);
    } catch (err) {
      throw notAllowed(err);
    }
    if (constraint && (await cms.adapter.count({ entity: uploads, where: andNodes(where, constraint), locale: queryLocale(cms, req), tx })) < files.length) {
      throw new Forbidden(NOT_ALLOWED);
    }
  }
  return { folders, files };
}

/** One file that may not be deleted (or that the user may not even see): say so of the folder. @param {unknown} err */
const notAllowed = (err) => (err instanceof Forbidden || err instanceof NotFound ? new Forbidden(NOT_ALLOWED) : err);

/**
 * The totals to confirm before deleting a folder.
 * @param {any} cms
 * @param {{ collection: string, id: string, user?: any, req?: any, overrideAccess?: boolean }} args
 * @returns {Promise<Contents>}
 */
export async function folderContents(cms, args) {
  const entity = getCollection(cms, args.collection);
  const { folders, files } = await readContents(cms, entity, createReq(cms, args), args.id, Boolean(args.overrideAccess));
  return { folders: folders.length, files: files.length };
}

/** @param {any} contents @returns {Contents} */
function checkContents(contents) {
  if (contents === undefined) return { folders: 0, files: 0 };
  const whole = (/** @type {unknown} */ n) => Number.isInteger(n) && /** @type {number} */ (n) >= 0;
  if (!whole(contents?.folders) || !whole(contents?.files)) {
    throw new GluonError('contents must be { folders, files }, both whole numbers.', 400);
  }
  return contents;
}

/**
 * Delete a folder, the folders in it and all their files, in one transaction. The files are
 * deleted like any other: to the trash, in a collection that has one. The caller says how much
 * they expect to delete; if that is not what is there, nothing is deleted.
 * @param {any} cms
 * @param {any} args  as for `delete`, with `contents`
 */
export async function deleteFolder(cms, args) {
  const entity = getCollection(cms, args.collection);
  const { id } = args;
  if (typeof id !== 'string' || !id) throw new GluonError('delete needs an id.', 400);
  if (args.trash) needTrash(entity);
  const expected = checkContents(args.contents);
  const overrideAccess = Boolean(args.overrideAccess);
  const req = createReq(cms, args);
  const { result } = await withTransaction(cms, req, async () => {
    await lockFolders(cms, entity.slug, req.transaction);
    const { folders, files } = await readContents(cms, entity, req, id, overrideAccess);
    if (folders.length !== expected.folders || files.length !== expected.files) {
      throw new FolderNotEmpty({ folders: folders.length, files: files.length });
    }
    // Always in the same order, so that two deletes cannot wait for each other.
    files.sort();
    // From here on nobody can move these files away. One that was moved since the count, and is
    // now in a folder nobody asked to delete, must not be deleted with this one.
    const uploads = getCollection(cms, entity.config.folderOf);
    for (const file of files) await cms.adapter.lock({ entity: uploads, id: file, tx: req.transaction });
    const now = new Set((await readContents(cms, entity, req, id, overrideAccess)).files);
    if (now.size !== files.length || files.some((file) => !now.has(file))) {
      throw new FolderNotEmpty({ folders: folders.length, files: now.size });
    }
    for (const file of files) {
      try {
        await cms.delete({ collection: entity.config.folderOf, id: file, req, overrideAccess });
      } catch (err) {
        throw notAllowed(err);
      }
    }
    // A file added since it was counted is not deleted: the database empties its `folder`.
    for (const folder of folders.reverse()) await deleteOne(cms, { collection: entity.slug, id: folder, req, overrideAccess: true });
    return deleteOne(cms, { collection: entity.slug, id, req, overrideAccess: true });
  });
  return result;
}
