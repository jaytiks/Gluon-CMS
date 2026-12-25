/**
 * The folders of an upload collection as a tree. Pure functions, shared by the server and the
 * admin panel (no Node APIs).
 */

/** @typedef {{ id: string, name: string, parent: string | null }} Folder */

/** How many folders deep a file can be. */
export const MAX_DEPTH = 10;
export const NAME_MAX = 100;

const key = (/** @type {string} */ name) => name.trim().normalize('NFC').toLowerCase();

/** Whether two names count as the same: spaces around them and case do not matter. @param {string} a @param {string} b */
export const sameName = (a, b) => key(a) === key(b);

/** @param {Folder} a @param {Folder} b */
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The folders from the top level down to `id`, itself included. Empty for the top level and for
 * a folder that does not exist.
 * @param {Folder[]} folders
 * @param {string | null} id
 * @returns {Folder[]}
 */
export function folderPath(folders, id) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  /** @type {Folder[]} */
  const path = [];
  for (let f = id ? byId.get(id) : undefined; f && !path.includes(f); f = f.parent ? byId.get(f.parent) : undefined) path.unshift(f);
  return path;
}

/**
 * The folders directly in `id` (null: at the top level), by name.
 * @param {Folder[]} folders
 * @param {string | null} id
 */
export const childrenOf = (folders, id) => folders.filter((f) => (f.parent ?? null) === id).sort(byName);

/**
 * Every folder inside `id` at any level, without itself, deepest last.
 * @param {Folder[]} folders
 * @param {string} id
 * @returns {string[]}
 */
export function descendantIds(folders, id) {
  const seen = new Set([id]);
  let level = [id];
  while (level.length) {
    const parents = new Set(level);
    level = folders.filter((f) => f.parent && parents.has(f.parent) && !seen.has(f.id)).map((f) => f.id);
    for (const f of level) seen.add(f);
  }
  return [...seen].slice(1);
}

/**
 * Every folder as a choice in a menu, each under its parent: `Campaigns › 2026`.
 * @param {Folder[]} folders
 * @param {Set<string>} [exclude]  folders to leave out, with everything inside them
 * @returns {{ id: string, label: string }[]}
 */
export function folderOptions(folders, exclude = new Set()) {
  /** @type {{ id: string, label: string }[]} */
  const out = [];
  const seen = new Set();
  /** @param {string | null} parent @param {string} prefix */
  const walk = (parent, prefix) => {
    for (const f of childrenOf(folders, parent)) {
      if (exclude.has(f.id) || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({ id: f.id, label: prefix + f.name });
      walk(f.id, `${prefix}${f.name} › `);
    }
  };
  walk(null, '');
  return out;
}
