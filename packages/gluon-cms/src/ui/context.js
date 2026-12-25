import { getContext, setContext } from 'svelte';

const KEY = Symbol('gluon-admin');

/** @typedef {'system' | 'light' | 'dark'} AdminTheme */

/**
 * @typedef {Object} AdminContext
 * @property {any} config        client config
 * @property {string} base       routes.admin
 * @property {any} user          the signed-in user ({ id, collection, email, title }) or null
 * @property {any} permissions   collection and global permissions, or null
 * @property {Record<string, import('../uploads/folders.js').Folder[]>} folders  by upload collection, in the views that show them
 * @property {any} route         the parsed admin route
 * @property {AdminTheme | undefined} theme  appearance preference, once interactive
 * @property {(theme: AdminTheme) => void} setTheme
 */

/** @param {AdminContext} ctx */
export const setAdmin = (ctx) => setContext(KEY, ctx);
/** @returns {AdminContext} */
export const getAdmin = () => getContext(KEY);

/** @param {any} config @param {string} slug */
export const findCollection = (config, slug) => config.collections.find((/** @type {any} */ c) => c.slug === slug);
/** @param {any} config @param {string} slug */
export const findGlobal = (config, slug) => config.globals.find((/** @type {any} */ g) => g.slug === slug);
