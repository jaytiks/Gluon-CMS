// Runs a built site as `node build` does, with the refreshed copies served ahead of it.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { logger } from '../logging/logger.js';
import { installBridge } from './bridge.js';
import { decodePath, encodePath, printable } from './paths.js';
import { renderPages } from './render.js';
import { createListener } from './serve.js';
import { createStore } from './store.js';

const UNSUPPORTED = "this build's adapter is not supported (use @sveltejs/adapter-node 6)";
/**
 * Loads the build, which starts its own server, and resolves once that server has closed.
 * @param {object} options
 * @param {string} options.buildDir adapter-node's output
 * @param {Record<string, string | undefined>} [options.env]
 * @param {number} [options.firstRefreshWait] how long requests for built pages wait for the first refresh
 */
export async function startSite({ buildDir, env = process.env, firstRefreshWait = 10_000 }) {
  const entry = path.join(buildDir, 'index.js');
  if (!existsSync(entry)) {
    throw Object.assign(new Error(`No build found in ${buildDir}. Run "vite build" first.`), { gluonCode: 'no-build' });
  }

  // Set once the build is loaded. A change before then needs nothing: the first refresh covers it.
  let refresh = async () => {};
  const bridge = installBridge({ refresh: () => refresh() });

  // The entry comes first: it loads the app's instrumentation before anything else of the app.
  const { server: http } = await import(pathToFileURL(entry).href);
  const closed = new Promise((resolve) => http?.once?.('close', () => resolve(undefined)));

  // The entry has loaded this file already, so the new listener is in place at once.
  // Another adapter may lack it. Its site is still served.
  const generated = path.join(buildDir, 'adapter-node.js');
  const build = existsSync(generated) ? await import(pathToFileURL(generated).href) : {};

  // The CMS in the build sets `run` when `rebuild.inApp` is on. One created later must not think it is
  // connected. Nothing is said here: without `inApp` there is no `run` either.
  if (!bridge.run) {
    bridge.problem = 'the CMS was not created while the server started';
    return closed;
  }

  const origin = build.origin || env[`${build.env_prefix ?? ''}ORIGIN`];
  const problem = !isSupported(build, http) ? UNSUPPORTED : !origin ? 'ORIGIN is not set' : null;
  if (problem) {
    bridge.problem = problem;
    logger.error(`Gluon: the static pages are not updated: ${problem}.`);
    return closed;
  }

  const store = createStore();
  const site = new URL(origin).origin;
  // `listening` is false before the server is up too, so it only counts once it has been true.
  let listened = http.listening;
  http.once('listening', () => (listened = true));
  const closing = () => listened && !http.listening;
  /** Built endpoints whose first refresh is done: requests for them no longer wait. @type {Set<string>} */
  const released = new Set();
  refresh = createRefresh(build, site, store, released, closing);
  intercept(http, build, site, store, released, firstRefresh(bridge.run, firstRefreshWait));
  return closed;
}

/** Is this what adapter-node 6 generates? @param {any} build @param {any} http */
function isSupported({ server, prerendered_assets, base }, http) {
  const entries = prerendered_assets?.entries;
  return (
    typeof server?.respond === 'function' &&
    Array.isArray(entries) &&
    entries.every((entry) => Array.isArray(entry) && typeof entry[0] === 'string') &&
    typeof base === 'string' &&
    typeof http?.listeners === 'function'
  );
}

/** @param {any} build @returns {string[]} */
const builtPaths = (build) => build.prerendered_assets.entries.map(([address]) => address);

/**
 * The built addresses that are prerendered endpoints: adapter-node writes every page as an `.html`
 * file, and an endpoint under its own name unless it answers HTML.
 * @param {any} build
 * @returns {Set<string>}
 */
function builtEndpoints(build) {
  const entries = build.prerendered_assets.entries.filter(
    ([address, meta]) => meta?.file && !meta.file.endsWith('.html') && !address.endsWith('__data.json')
  );
  return new Set(entries.map(([address]) => address));
}

/**
 * @param {any} build
 * @param {string} origin
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<string>} released
 * @param {() => boolean} closing
 */
function createRefresh(build, origin, store, released, closing) {
  const built = builtPaths(build);
  const endpoints = builtEndpoints(build);
  /** Pages already said to be unrenderable. @type {Set<string>} */
  const told = new Set();

  /** @param {string} address @param {import('./render.js').RouteMarker} marker */
  const respond = (address, marker) =>
    build.server.respond(new Request(origin + encodePath(address)), {
      platform: { gluonRefresh: marker },
      getClientAddress: () => '127.0.0.1'
    });

  return async () => {
    const previous = store.entries();
    /** @param {Map<string, import('./store.js').Copy>} fresh */
    const publish = (fresh) => {
      store.replace(new Map([...store.entries(), ...fresh]));
      for (const address of endpoints) released.add(address);
    };
    const { copies, errors, gone, unrenderable, truncated } = await renderPages({
      built,
      respond,
      origin,
      base: build.base,
      previous,
      endpoints,
      publish,
      stopped: closing
    });
    // A half-rendered set is of no use, and there is no one left to serve.
    if (closing()) throw Object.assign(new Error('the server is closing'), { gluonCode: 'closing' });
    store.replace(copies);

    for (const address of gone) {
      if (previous.get(address)?.kind !== 'gone') logger.warn(`Gluon: ${printable(address)} no longer exists, so its built file is not served.`);
    }
    for (const address of unrenderable) {
      if (told.has(address)) continue;
      told.add(address);
      logger.warn(`Gluon: ${printable(address)} cannot be updated. Use "export const prerender = 'auto'" instead of true.`);
    }
    if (truncated) logger.warn('Gluon: too many linked pages, so some of them are not updated.');
    if (errors.length) {
      const first = errors.slice(0, 5).map(({ path: address, error }) => printable(`${address} (${error?.message ?? error})`));
      throw new Error(`${errors.length} page(s) could not be updated: ${first.join(', ')}`);
    }
  };
}

/**
 * Puts the copies in front of the server's own listeners.
 * @param {import('node:http').Server} http
 * @param {any} build
 * @param {string} origin
 * @param {ReturnType<typeof createStore>} store
 * @param {Set<string>} released
 * @param {Promise<void>} ready
 */
function intercept(http, build, origin, store, released, ready) {
  const originals = http.listeners('request');
  const built = new Set(builtPaths(build));

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  const fallback = (req, res) => {
    for (const listener of originals) {
      // A listener that rejects must not take the process down.
      new Promise((resolve) => resolve(listener.call(http, req, res))).catch((error) => {
        // Without the query, which may hold a reset token.
        logger.error(`Gluon: could not serve ${printable(decodePath(req.url.split('?')[0]))}:`, error);
        if (res.headersSent) res.destroy();
        else res.writeHead(500, { 'content-length': 0 }).end();
      });
    }
  };

  /** A page that is gone, rendered as an anonymous GET. @param {string} address @param {string} search @param {import('node:http').IncomingMessage} req */
  const renderLive = (address, search, req) =>
    build.server.respond(new Request(origin + encodePath(address) + search), {
      getClientAddress: () => req.socket.remoteAddress
    });

  http.removeAllListeners('request');
  http.on('request', createListener({ store, fallback, renderLive, holds: (address) => built.has(address) && !released.has(address), ready }));
}

/** Settles when the first refresh ends, however it ends, or after `wait` ms. @param {() => Promise<unknown>} run @param {number} wait */
function firstRefresh(run, wait) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
    const timer = setTimeout(done, wait);
    timer.unref();
    run().then(done, (error) => {
      logger.error('Gluon: updating the static pages failed:', error);
      done();
    });
  });
}
