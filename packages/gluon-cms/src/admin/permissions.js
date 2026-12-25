import { createReq, evaluateAccess } from '../operations/context.js';
import { isLayoutField } from '../fields/index.js';

/**
 * What the signed-in user may do, worked out by running the config's access functions, so the
 * admin panel can hide or disable what is not allowed. This is only for display: every
 * operation checks access again on the server.
 */

/**
 * May this user use the admin panel at all? `access.admin` on the admin user collection
 * (default: any signed-in user of that collection).
 * @param {any} cms
 * @param {any} user
 */
export async function canUseAdmin(cms, user) {
  const slug = cms.config.admin.user;
  if (!user || !slug || user.collection !== slug) return false;
  const entity = cms.model.collections.get(slug);
  const req = createReq(cms, { user });
  return Boolean(await evaluateAccess(entity.config.access.admin, { req, user }, false));
}

/**
 * Collection- and global-level permissions for the navigation and dashboard. An access
 * function that returns a constraint counts as "allowed" (for some documents).
 * @param {any} cms
 * @param {any} user
 */
export async function entityPermissions(cms, user) {
  const req = createReq(cms, { user });
  /** @type {Record<string, { read: boolean, create: boolean, update: boolean, delete: boolean, readVersions: boolean }>} */
  const collections = {};
  for (const c of cms.config.collections) {
    collections[c.slug] = {
      read: await allowed(c.access.read, req),
      create: await allowed(c.access.create, req),
      update: await allowed(c.access.update, req),
      delete: await allowed(c.access.delete, req),
      readVersions: Boolean(c.versions) && (await allowed(c.access.readVersions, req))
    };
  }
  /** @type {Record<string, { read: boolean, update: boolean, readVersions: boolean }>} */
  const globals = {};
  for (const g of cms.config.globals) {
    globals[g.slug] = {
      read: await allowed(g.access.read, req),
      update: await allowed(g.access.update, req),
      readVersions: Boolean(g.versions) && (await allowed(g.access.readVersions, req))
    };
  }
  return { collections, globals };
}

/**
 * May this user see the collection's trash? It takes `read` and `delete`, and with drafts
 * `readVersions` too, because the trash shows documents' latest state.
 * @param {any} entity  collection storage
 * @param {{ read: boolean, delete: boolean, readVersions: boolean }} perms  from `entityPermissions`
 */
export function canSeeTrash(entity, perms) {
  return Boolean(entity.config.trash && perms.read && perms.delete && (!entity.published || perms.readVersions));
}

/**
 * The collections the panel's search covers for this user: those with `search` that the panel
 * shows and the user may read. The shell shows its search form under the same rule.
 * @param {any} cms
 * @param {Record<string, { read: boolean }>} collections  from `entityPermissions`
 * @returns {string[]}
 */
export function searchableCollections(cms, collections) {
  return cms.config.collections
    .filter((/** @type {any} */ c) => c.search && !c.admin.hidden && collections[c.slug]?.read)
    .map((/** @type {any} */ c) => c.slug);
}

/** @param {Function} fn @param {any} req */
async function allowed(fn, req) {
  return (await evaluateAccess(fn, { req, user: req.user }, false)) !== false;
}

/**
 * Field-level access for the edit form, for fields that have an `access` option. Keyed by
 * schema path: group and array fields add their name (`seo.title`, `links.url`); blocks add
 * the block slug (`layout.hero.heading`). Fields inside arrays and blocks are checked once per
 * field, with the document as context, not once per row.
 *
 * @param {any[]} fields
 * @param {{ cms: any, user: any, doc: Record<string, any> | null, operation: 'create' | 'update', id?: string | null }} ctx
 * @returns {Promise<Record<string, { read: boolean, write: boolean }>>}
 */
export async function fieldPermissions(fields, ctx) {
  const req = createReq(ctx.cms, { user: ctx.user });
  /** @type {Record<string, { read: boolean, write: boolean }>} */
  const out = {};
  await walk(fields, '', ctx.doc ?? {});
  return out;

  /** @param {any[]} list @param {string} prefix @param {any} sibling */
  async function walk(list, prefix, sibling) {
    for (const f of list) {
      if (f.type === 'tabs') {
        for (const t of f.tabs ?? []) await walk(t.fields ?? [], prefix, sibling);
        continue;
      }
      if (isLayoutField(f)) {
        await walk(f.fields ?? [], prefix, sibling);
        continue;
      }
      if (!f.name) continue;
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      if (f.access) {
        const args = { req, user: ctx.user ?? null, doc: ctx.doc, data: ctx.doc ?? {}, siblingData: sibling ?? {}, id: ctx.id ?? undefined };
        const read = f.access.read ? Boolean(await f.access.read(args)) : true;
        const writeFn = f.access[ctx.operation];
        const write = read && (writeFn ? Boolean(await writeFn(args)) : true);
        out[path] = { read, write };
      }
      if (f.type === 'group') await walk(f.fields ?? [], path, sibling?.[f.name] ?? {});
      else if (f.type === 'array') await walk(f.fields ?? [], path, {});
      else if (f.type === 'blocks') {
        for (const b of f.blocks ?? []) await walk(b.fields ?? [], `${path}.${b.slug}`, {});
      }
    }
  }
}
