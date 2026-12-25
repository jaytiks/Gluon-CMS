import { getContext, setContext } from 'svelte';

const KEY = Symbol('gluon-form');

/**
 * @typedef {Object} FormContext
 * @property {Record<string, string>} errors          error message by field path
 * @property {{ version: number, paths: string[] }} reveal  bumped to open tabs, collapsibles and rows that hold these paths
 * @property {boolean} readOnly                        the whole document is read-only
 * @property {Record<string, { read: boolean, write: boolean }>} fieldPermissions  by schema path
 * @property {'create' | 'update'} mode
 * @property {Record<string, any>} doc                 the whole document being edited
 * @property {{ code: string, dir: string, label: string } | null} locale   content locale
 * @property {boolean} isDefaultLocale
 * @property {(path: string, field: any, value: unknown) => void} validate
 * @property {(prefix: string) => void} clearErrors   remove errors at or under a path
 * @property {(text: string) => void} announce
 * @property {Record<string, import('../admin/shared/summary.js').RelatedSummary>} related  linked documents by `slug:id`
 * @property {(list: import('../admin/shared/summary.js').RelatedSummary[]) => void} addRelated
 * @property {(args: SearchArgs) => Promise<SearchResult>} search  documents a field may link to
 * @property {string} createBase  admin URL prefix for creating documents inline
 * @property {number} savedCount  bumped after each successful save
 * @property {(file: File | null) => void} setFile  the file to upload with the next save
 */

/**
 * @typedef {{ field: string, path: string, relationTo: string, q?: string, page?: number, kind?: 'link' | 'upload', folder?: string }} SearchArgs
 * @typedef {{ docs: import('../admin/shared/summary.js').RelatedSummary[], hasNextPage: boolean, page: number, totalDocs: number }} SearchResult
 */

/** @param {FormContext} ctx */
export const setForm = (ctx) => setContext(KEY, ctx);
/** @returns {FormContext} */
export const getForm = () => getContext(KEY);
