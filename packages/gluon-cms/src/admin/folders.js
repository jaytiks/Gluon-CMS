import { Forbidden, GluonError, NotFound, ValidationError } from '../errors.js';
import { folderSlug } from '../config/folders.js';
import { folderContents, lockFolders } from '../operations/folders.js';
import { parseAdminPath } from './shared/paths.js';

/** Folders of upload collections in the admin panel: loading them, and the folder actions. */

/** @typedef {import('../uploads/folders.js').Folder} Folder */

const GONE = 'This folder no longer exists.';
const MAX_MOVE = 100;

/** @param {any} d @returns {Folder} */
const toFolder = (d) => ({ id: d.id, name: d.name, parent: d.parent ?? null });

/**
 * The folders of one upload collection, or null when it has none or the user may not see them.
 * @param {any} cms @param {string} slug  the upload collection's @param {{ user: any, session?: any }} as
 * @returns {Promise<Folder[] | null>}
 */
async function readFolders(cms, slug, as) {
  if (!cms.model.collections.get(slug)?.config.upload?.folders) return null;
  try {
    const { docs } = await cms.find({ collection: folderSlug(slug), pagination: false, depth: 0, user: as.user, session: as.session });
    return docs.map(toFolder);
  } catch (err) {
    if (!(err instanceof Forbidden)) throw err;
    return null;
  }
}

/**
 * The folders of every upload collection that has them, for the list, the forms and the pickers.
 * @param {any} cms @param {{ user: any, session?: any }} as
 * @returns {Promise<Record<string, Folder[]>>}
 */
export async function loadFolders(cms, as) {
  /** @type {Record<string, Folder[]>} */
  const out = {};
  for (const slug of cms.model.collections.keys()) {
    const folders = await readFolders(cms, slug, as);
    if (folders) out[slug] = folders;
  }
  return out;
}

/**
 * The folder the list shows, from `?folder=`. A search or a filter looks in all of them.
 * @param {URL} url
 * @param {Folder[] | undefined} folders
 * @param {{ q: string, filters: any[] }} query
 * @param {boolean} canManage
 */
export function openFolder(url, folders, query, canManage) {
  if (!folders) return null;
  const asked = url.searchParams.get('folder') || null;
  const missing = asked !== null && !folders.some((f) => f.id === asked);
  return { id: missing ? null : asked, missing, searching: Boolean(query.q || query.filters.length), canManage };
}

/** The condition "directly in this folder" (null: at the top level). @param {string | null} id */
export const inFolder = (id) => ({ folder: id ? { equals: id } : { exists: false } });

/**
 * The upload collection a folder action is about: the one whose list it was posted from.
 * @param {any} cms @param {any} event
 */
function target(cms, event) {
  const route = parseAdminPath(event.params.path ?? '');
  if (route.view !== 'list' || !cms.model.collections.get(route.collection)?.config.upload?.folders) throw new NotFound('Not found.');
  return { files: route.collection, folders: folderSlug(route.collection) };
}

/** @param {FormData} form @param {string} name */
const text = (form, name) => String(form.get(name) ?? '');

/**
 * A folder id from a form (empty: the top level), refusing one that is gone in words that make
 * sense in the panel.
 */
async function destination(cms, slug, id, as) {
  if (!id) return null;
  if (!(await readFolders(cms, slug, as))?.some((f) => f.id === id)) throw new NotFound(GONE);
  return id;
}

/**
 * Why a file was not moved, in words for the person who moved it; null for a bug or an outage.
 * @param {unknown} err
 */
function whyNotMoved(err) {
  if (err instanceof ValidationError) return err.errors[0].message;
  if (err instanceof NotFound) return 'You may not change it.';
  return err instanceof GluonError && err.status < 500 ? err.message : null;
}

/**
 * The actions, without the checks every action has (see actions.js).
 * @type {Record<string, (ctx: { event: any, cms: any, auth: any, form: FormData }) => Promise<any>>}
 */
export const folderActions = {
  /** Create a folder (no `id`), or change its name, its place or both. */
  async saveFolder({ event, cms, auth, form }) {
    const slug = target(cms, event);
    const as = { user: auth.user, session: auth.session };
    const id = text(form, 'id');
    /** @type {Record<string, any>} */
    const data = {};
    if (form.has('name') || !id) data.name = text(form, 'name');
    if (form.has('parent')) data.parent = await destination(cms, slug.files, text(form, 'parent'), as);
    const doc = id
      ? await cms.update({ collection: slug.folders, id, data, depth: 0, ...as })
      : await cms.create({ collection: slug.folders, data, depth: 0, ...as });
    return { action: 'saveFolder', created: !id, folder: toFolder(doc) };
  },

  /** How much deleting a folder would delete, for the confirmation. */
  async folderContents({ event, cms, auth, form }) {
    const slug = target(cms, event);
    return { action: 'folderContents', contents: await folderContents(cms, { collection: slug.folders, id: text(form, 'id'), user: auth.user }) };
  },

  /** Delete a folder with everything in it, if that is still what was confirmed. */
  async deleteFolder({ event, cms, auth, form }) {
    const slug = target(cms, event);
    const count = (/** @type {string} */ name) => (/^\d{1,9}$/.test(text(form, name)) ? Number(text(form, name)) : NaN);
    const contents = { folders: count('folders'), files: count('files') };
    const doc = await cms.delete({ collection: slug.folders, id: text(form, 'id'), contents, user: auth.user, session: auth.session });
    const trashed = contents.files > 0 && Boolean(cms.model.collections.get(slug.files).config.trash);
    return { action: 'deleteFolder', deleted: true, trashed, parent: doc.parent ?? null, contents };
  },

  /** Move files to another folder: all of them, or none. */
  async moveFiles({ event, cms, auth, form }) {
    const slug = target(cms, event);
    const as = { user: auth.user, session: auth.session };
    const ids = [...new Set(form.getAll('id').map(String).filter(Boolean))].sort();
    if (!ids.length) throw new GluonError('Choose at least one file.', 400);
    if (ids.length > MAX_MOVE) throw new GluonError(`Move at most ${MAX_MOVE} files at a time.`, 400);
    const folder = await destination(cms, slug.files, text(form, 'folder'), as);
    await cms.transaction(async (/** @type {{ req: any }} */ { req }) => {
      // A folder that is being deleted is deleted first, or after the move.
      await lockFolders(cms, slug.folders, req.transaction);
      for (const id of ids) {
        try {
          await cms.update({ collection: slug.files, id, data: { folder }, depth: 0, req, ...as });
        } catch (err) {
          const why = whyNotMoved(err);
          // A file the user cannot see (any more) has no name to give.
          const file = why && (await cms.findByID({ collection: slug.files, id, depth: 0, req, ...as }).catch(() => null));
          if (!file) throw err;
          throw new GluonError(`"${file.filename}" could not be moved: ${why}`, 400);
        }
      }
    });
    return { action: 'moveFiles', moved: ids.length };
  }
};
