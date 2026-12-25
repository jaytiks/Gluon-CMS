import { canUseAdmin } from '../admin/permissions.js';
import { evaluateAccess } from '../operations/context.js';
import { checkFolder, trimFolderName } from '../operations/folders.js';
import { NAME_MAX } from '../uploads/folders.js';

/**
 * What `upload: { folders: true }` adds to the config: a collection of folders beside the upload
 * collection, and a field on the upload collection that says which folder a file is in. Files stay
 * where they are in storage.
 */

/** @param {string} slug  the upload collection's */
export const folderSlug = (slug) => `${slug}-folders`;

/**
 * The folder collection, as if the site had written it in its config.
 * @param {Record<string, any>} collection  the upload collection as the site wrote it
 */
export function folderCollectionInput(collection) {
  const slug = folderSlug(collection.slug);
  /**
   * The upload collection's own rule, without a document. One that allows some files (it returns
   * a constraint) allows working with folders, and still applies to each file. For changes that
   * holds only for people who use the admin panel: "customers may change their own files" must not
   * give them everybody's folders.
   * @param {string} name @param {any} args
   */
  const rule = async (name, { req, user }) => {
    const fn = collection.access?.[name];
    if (typeof fn !== 'function') return Boolean(user);
    const result = await evaluateAccess(fn, { req, user }, false);
    if (result === false || result === true || name === 'read') return result !== false;
    return canUseAdmin(req.cms, user);
  };
  const update = (/** @type {any} */ args) => rule('update', args);
  return {
    slug,
    labels: { singular: { en: 'Folder', ar: 'مجلد' }, plural: { en: 'Folders', ar: 'المجلدات' } },
    admin: { useAsTitle: 'name', hidden: true },
    defaultSort: 'name',
    // No page of the site shows a folder.
    rebuild: false,
    access: {
      // Files are often public, but the names of folders are the editors' own.
      read: async (/** @type {any} */ args) =>
        Boolean(args.user) && (await rule('read', args)) && ((await update(args)) || (await canUseAdmin(args.req.cms, args.user))),
      create: update,
      update,
      delete: update
    },
    hooks: { beforeValidate: [trimFolderName], beforeChange: [checkFolder] },
    fields: [
      { name: 'name', type: 'text', required: true, maxLength: NAME_MAX, label: { en: 'Name', ar: 'الاسم' } },
      { name: 'parent', type: 'relationship', relationTo: slug, label: { en: 'Inside', ar: 'داخل' } }
    ]
  };
}

/**
 * The field on the upload collection. Reads never replace its id with the folder (`folderField`):
 * the public may read files, but not folders.
 * @param {string} slug  the upload collection's
 */
export const folderField = (slug) => ({
  name: 'folder',
  type: 'relationship',
  relationTo: folderSlug(slug),
  hasMany: false,
  polymorphic: false,
  localized: false,
  folderField: true,
  label: { en: 'Folder', ar: 'المجلد' },
  admin: { position: 'sidebar' }
});
