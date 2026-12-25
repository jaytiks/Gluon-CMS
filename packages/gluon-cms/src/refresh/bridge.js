// Where `gluon start` and the CMS inside the built app meet. The build bundles its own copy of
// gluon-cms, so the two sides share no modules, only this global.

const KEY = Symbol.for('gluon.refresh');

export const BRIDGE_VERSION = 1;
export const NOT_STARTED = 'the site was not started with "gluon start"';
const OTHER_VERSION = 'the site was built with a different version of gluon-cms: build it again';

/**
 * `gluon start` sets `refresh` and, when it cannot refresh after all, `problem`. The CMS sets `run`.
 * @typedef {{ version: number, refresh: () => Promise<void>, problem: string | null, run: (() => Promise<boolean>) | null }} Bridge
 */

/** @param {{ refresh: () => Promise<void> }} options @returns {Bridge} */
export function installBridge({ refresh }) {
  const bridge = { version: BRIDGE_VERSION, refresh, problem: null, run: null };
  /** @type {any} */ (globalThis)[KEY] = bridge;
  return bridge;
}

export function removeBridge() {
  delete (/** @type {any} */ (globalThis)[KEY]);
}

/**
 * The bridge, or why it cannot be used.
 * @returns {{ bridge: Bridge | null, problem: string | null }}
 */
export function bridgeState() {
  /** @type {Bridge | undefined} */
  const bridge = /** @type {any} */ (globalThis)[KEY];
  if (!bridge) return { bridge: null, problem: NOT_STARTED };
  if (bridge.version !== BRIDGE_VERSION) return { bridge: null, problem: OTHER_VERSION };
  if (bridge.problem) return { bridge: null, problem: bridge.problem };
  return { bridge, problem: null };
}
