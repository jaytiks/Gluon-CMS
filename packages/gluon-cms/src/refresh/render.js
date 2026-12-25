// Renders the pages again, through the `respond` function passed in.
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { dataPath, decodePath, encodePath } from './paths.js';

const gzip = promisify(zlib.gzip);
const brotli = promisify(zlib.brotliCompress);

const KEPT = ['content-type', 'content-security-policy', 'content-security-policy-report-only', 'link', 'x-robots-tag', 'x-frame-options'];
// The `href` of an `<a>`. Quoted values are skipped whole, as they may contain `>`.
const LINK = /<a\s(?:"[^"]*"|'[^']*'|[^"'>])*?(?<=\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/** @typedef {import('./store.js').Copy} Copy */
/** `routeId` stays undefined until cms.handle writes it; null means no route matches.
 *  With `only`, cms.handle refuses routes outside the set instead of rendering them.
 *  @typedef {{ routeId?: string | null, only?: Set<string> }} RouteMarker */
/** @typedef {{ status: number, headers: Headers, body: Buffer }} Answer */

/**
 * Renders the prerendered endpoints, then the built pages, then the new pages they link to.
 * @param {object} options
 * @param {string[]} options.built every built address, data files included
 * @param {(path: string, marker: RouteMarker) => Promise<Response>} options.respond `path` is decoded
 * @param {string} options.origin
 * @param {string} options.base '' or '/base'
 * @param {Map<string, Copy>} options.previous
 * @param {number} [options.concurrency]
 * @param {number} [options.maxFollowed]
 * @param {number} [options.timeout] for one page and its data file
 * @param {Set<string>} [options.endpoints] the built addresses that are not pages
 * @param {(copies: Map<string, Copy>) => void} [options.publish] gets their copies before any page is rendered
 * @param {() => boolean} [options.stopped] once true, no new page is taken
 */
export async function renderPages({ built, respond, origin, base, previous, concurrency = 4, maxFollowed = 10_000, timeout = 30_000, endpoints = new Set(), publish, stopped = () => false }) {
  /** @type {Map<string, Copy>} */
  const copies = new Map();
  /** @type {{ path: string, error: Error }[]} */
  const errors = [];
  /** @type {string[]} */
  const gone = [];
  /** @type {string[]} */
  const unrenderable = [];

  const addresses = new Set(built);
  const dataFiles = new Set(built.map(dataPath));
  const pages = [...addresses].filter((path) => !dataFiles.has(path));
  /** The routes of the built pages: the only ones a link may lead to. @type {Set<string>} */
  const routes = new Set();
  /** @type {RouteMarker[]} */
  const markers = [];
  const seen = new Set(built.map(withoutSlash));
  /** The exact spellings requested or waiting. */
  const queued = new Set(addresses);
  /** New addresses still to request. @type {string[]} */
  const found = [];
  const site = new URL(origin).origin;

  /**
   * @param {{ over: boolean }} job of the page this request is for
   * @param {string} path
   * @param {RouteMarker} marker
   * @returns {Promise<Answer>}
   */
  async function request(job, path, marker) {
    if (job.over) throw new Error('the page was given up on.');
    const response = await respond(path, marker);
    return { status: response.status, headers: response.headers, body: Buffer.from(await response.arrayBuffer()) };
  }

  /** An address written on the page at `path`, or undefined when it leads elsewhere. @param {string} href @param {string} path */
  function local(href, path) {
    let url;
    try {
      url = new URL(href, origin + encodePath(path));
    } catch {
      return undefined;
    }
    const address = decodePath(url.pathname);
    if (url.origin === site && (address === base || address.startsWith(`${base}/`))) return address;
  }

  /** @param {string} path */
  function follow(path) {
    if (queued.has(path)) return;
    queued.add(path);
    found.push(path);
  }

  /** @param {string} path @param {string} html */
  function collect(path, html) {
    for (const [, double, single, bare] of html.matchAll(LINK)) {
      const link = local((double ?? single ?? bare).replaceAll('&amp;', '&'), path);
      if (link === undefined) continue;
      const key = withoutSlash(link);
      if (seen.has(key) || link.endsWith('__data.json')) continue;
      seen.add(key);
      follow(link);
    }
  }

  /** What one built page and its data file become. Throws when it fails. @param {string} path @param {{ over: boolean }} job */
  async function builtPage(path, job) {
    /** @type {RouteMarker} */
    const marker = {};
    markers.push(marker);
    const answer = await request(job, path, marker);
    const { status } = answer;
    const data = dataPath(path);
    const hasData = addresses.has(data);
    if (status >= 500) throw new Error(`it answered ${status}.`);

    const location = answer.headers.get('location');
    if (status >= 300 && status < 400 && location) {
      /** @type {[string, Copy][]} */
      const entries = [[path, { kind: 'redirect', status, location }]];
      if (hasData) {
        const file = await request(job, data, {});
        if (file.status >= 500) throw new Error(`its data file answered ${file.status}.`);
        if (file.status === 200) entries.push([data, await pageCopy(file)]);
      }
      return { entries };
    }

    if (status === 200) {
      /** @type {[string, Copy][]} */
      const entries = [[path, await pageCopy(answer)]];
      if (hasData) {
        const file = await request(job, data, {});
        if (file.status !== 200) throw new Error(`its data file answered ${file.status}.`);
        entries.push([data, await pageCopy(file)]);
      }
      return { entries, html: isHtml(answer.headers.get('content-type')) ? answer.body.toString() : undefined };
    }

    if (status >= 400 && typeof marker.routeId === 'string') {
      /** @type {[string, Copy][]} */
      const entries = [[path, { kind: 'gone' }]];
      if (hasData) entries.push([data, { kind: 'gone' }]);
      return { entries, list: gone };
    }
    if (status >= 400 && marker.routeId === null) return { entries: [], list: unrenderable };
    return { entries: [] };
  }

  /**
   * The same for a page found through a link. Only a page that answers 200 is stored, and not one that
   * says it is private: it goes on being rendered per visit. A redirect that only adds or drops the
   * trailing slash is followed; a link may spell an address either way.
   * @param {string} path
   * @param {{ over: boolean }} job
   */
  async function newPage(path, job) {
    const answer = await request(job, path, { only: routes });
    if (answer.status >= 500) throw new Error(`it answered ${answer.status}.`);
    const location = answer.headers.get('location');
    if (answer.status >= 300 && answer.status < 400 && location) {
      const target = local(location, path);
      const respelled = target !== undefined && withoutSlash(target) === withoutSlash(path);
      return { entries: [], again: respelled ? target : undefined };
    }
    if (answer.status !== 200) return { entries: [] };
    const html = isHtml(answer.headers.get('content-type'));
    // Only the page's own answer: SvelteKit sends every data file as private.
    if (html && /\b(private|no-store)\b/i.test(answer.headers.get('cache-control') ?? '')) return { entries: [] };
    /** @type {[string, Copy][]} */
    const entries = [[path, await pageCopy(answer)]];
    if (!html) return { entries };
    const data = dataPath(path);
    const file = await request(job, data, { only: routes });
    if (file.status >= 500) throw new Error(`its data file answered ${file.status}.`);
    if (file.status === 200) entries.push([data, await pageCopy(file)]);
    return { entries, html: answer.body.toString() };
  }

  /**
   * Renders one page. A failed one keeps the previous copies. Resolves to whether anything was stored.
   * @param {string} path
   * @param {(path: string, job: { over: boolean }) => Promise<{ entries: [string, Copy][], html?: string, list?: string[], again?: string }>} render
   */
  async function add(path, render) {
    const job = { over: false };
    try {
      // Recorded here, so an answer that comes after the timeout changes nothing.
      const { entries, html, list, again } = await within(timeout, render(path, job));
      list?.push(path);
      if (again !== undefined) follow(again);
      for (const [address, copy] of entries) copies.set(address, copy);
      if (html !== undefined) collect(path, html);
      return entries.length > 0;
    } catch (error) {
      job.over = true;
      errors.push({ path, error });
      // The pages it linked to before are still wanted.
      const last = previous.get(path);
      if (last?.kind === 'page' && isHtml(last.headers['content-type'])) collect(path, last.body.toString());
      let kept = false;
      for (const address of [path, dataPath(path)]) {
        const copy = previous.get(address);
        if (!copy) continue;
        copies.set(address, copy);
        kept = true;
      }
      return kept;
    }
  }

  /** @param {string[]} paths */
  function renderBuilt(paths) {
    let next = 0;
    return pool(concurrency, () => {
      const path = stopped() ? undefined : paths[next++];
      return path === undefined ? undefined : add(path, builtPage);
    });
  }

  // A page may load an endpoint over HTTP, so the new copy of each must be there first.
  if (endpoints.size) {
    await renderBuilt(pages.filter((path) => endpoints.has(path)));
    publish?.(new Map(copies));
  }
  await renderBuilt(pages.filter((path) => !endpoints.has(path)));

  // Read now, not after each answer: a page that threw or timed out may have marked its route.
  for (const { routeId } of markers) if (typeof routeId === 'string') routes.add(routeId);
  // With no marked route every link would be refused, or worse, rendered by an app without cms.handle.
  if (!routes.size) found.length = 0;
  let followed = 0;
  let open = 0;
  await pool(concurrency, () => {
    // A request under way may be stored, so it counts against the limit until it ends.
    if (stopped() || !found.length || followed + open >= maxFollowed) return undefined;
    open++;
    return add(found.shift(), newPage).then((stored) => {
      open--;
      if (stored) followed++;
    });
  });

  return { copies, errors, gone, unrenderable, truncated: found.length > 0 };
}

/** @param {string | null | undefined} type */
const isHtml = (type) => type?.startsWith('text/html') ?? false;

/** `/a/` and `/a` are one page. @param {string} path */
const withoutSlash = (path) => path.replace(/(?<=.)\/$/, '');

/** @param {Answer} answer @returns {Promise<import('./store.js').PageCopy>} */
async function pageCopy({ headers, body }) {
  /** @type {Record<string, string>} */
  const kept = {};
  for (const name of KEPT) {
    const value = headers.get(name);
    if (value === null) continue;
    if (name.startsWith('content-security-policy') && value.includes("'nonce-")) {
      throw new Error("its Content Security Policy uses a nonce, which a stored page cannot. Set mode: 'hash' in SvelteKit's csp option.");
    }
    kept[name] = value;
  }
  const [gz, br] = await Promise.all([gzip(body), brotli(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })]);
  const etag = `"${createHash('sha256').update(body).digest('base64url')}"`;
  return { kind: 'page', headers: kept, body, gz, br, etag };
}

/** @template T @param {number} ms @param {Promise<T>} work @returns {Promise<T>} */
function within(ms, work) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`it did not answer within ${ms} ms.`)), ms);
    // The server keeps the process alive. A page still rendering must not, once it has closed.
    timer.unref?.();
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/**
 * Runs the jobs `take` hands out, `size` at a time, until it has none and none is running.
 * @param {number} size
 * @param {() => Promise<unknown> | undefined} take starts the next job
 */
function pool(size, take) {
  return new Promise((resolve, reject) => {
    let running = 0;
    const fill = () => {
      while (running < size) {
        const job = take();
        if (!job) break;
        running++;
        job.then(() => {
          running--;
          fill();
        }, reject);
      }
      if (!running) resolve(undefined);
    };
    fill();
  });
}
