// The refreshed copies, held in memory.

/** @typedef {{ kind: 'page', headers: Record<string, string>, body: Buffer, gz: Buffer, br: Buffer, etag: string }} PageCopy
 *  @typedef {{ kind: 'redirect', status: number, location: string }} RedirectCopy
 *  @typedef {{ kind: 'gone' }} Gone
 *  @typedef {PageCopy | RedirectCopy | Gone} Copy */

export function createStore() {
  /** @type {Map<string, Copy>} */
  let copies = new Map();
  return {
    /** @param {string} path */
    get: (path) => copies.get(path),
    entries: () => copies,
    /** Swaps the whole set at once. @param {Map<string, Copy>} next */
    replace(next) {
      copies = next;
    }
  };
}
