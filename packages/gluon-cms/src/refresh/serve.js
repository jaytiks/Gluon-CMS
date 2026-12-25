// Answers requests from the refreshed copies, ahead of the built files.
/** @import { IncomingMessage, ServerResponse } from 'node:http' */
import { logger } from '../logging/logger.js';
import { decodePath, printable } from './paths.js';

/** @typedef {import('./store.js').PageCopy} PageCopy */
/** @typedef {import('./store.js').RedirectCopy} RedirectCopy */

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./store.js').createStore>} options.store
 * @param {(req: IncomingMessage, res: ServerResponse) => void} options.fallback SvelteKit's own listener
 * @param {(path: string, search: string, req: IncomingMessage) => Promise<Response>} options.renderLive `path` is decoded
 * @param {(path: string) => boolean} options.holds is this a built page or its data file?
 * @param {Promise<void>} options.ready settles after the first refresh or 10 s; never rejects
 */
export function createListener({ store, fallback, renderLive, holds, ready }) {
  let waiting = true;
  ready.then(() => (waiting = false));

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fallback(req, res);
    const url = /** @type {string} */ (req.url);
    const query = url.indexOf('?');
    const path = decodePath(query === -1 ? url : url.slice(0, query));
    const search = query === -1 ? '' : url.slice(query);

    if (waiting && holds(path)) await ready;
    const copy = store.get(path);
    if (!copy) return fallback(req, res);

    try {
      if (copy.kind === 'page') sendPage(req, res, copy);
      else if (copy.kind === 'redirect') sendRedirect(res, copy, search);
      else await sendLive(req, res, await renderLive(path, search, req));
    } catch (error) {
      logger.error(`[gluon] could not serve ${printable(path)}:`, error);
      if (res.headersSent) res.destroy();
      else res.writeHead(500, { 'content-length': 0 }).end();
    }
  };
}

/** @param {IncomingMessage} req @param {ServerResponse} res @param {PageCopy} copy */
function sendPage(req, res, copy) {
  const encoding = negotiate(req.headers['accept-encoding']);
  const body = encoding ? copy[encoding] : copy.body;
  const etag = encoding ? `${copy.etag.slice(0, -1)}.${encoding}"` : copy.etag;
  const validators = { etag, vary: 'Accept-Encoding' };

  if (matches(req.headers['if-none-match'], etag)) {
    res.writeHead(304, validators).end();
    return;
  }
  /** @type {Record<string, string | number>} */
  const headers = { ...withCharset(copy.headers), ...validators, 'content-length': body.length };
  if (encoding) headers['content-encoding'] = encoding === 'gz' ? 'gzip' : 'br';
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** As adapter-node sends built HTML: without a charset, Arabic text may be garbled. @param {Record<string, string>} headers */
const withCharset = (headers) => (headers['content-type'] === 'text/html' ? { ...headers, 'content-type': 'text/html;charset=utf-8' } : headers);

/** The query goes along, unless the target has its own. @param {ServerResponse} res @param {RedirectCopy} copy @param {string} search */
function sendRedirect(res, { status, location }, search) {
  const [target, ...fragment] = location.split('#');
  const whole = target.includes('?') ? location : [target + search, ...fragment].join('#');
  res.writeHead(status, { location: whole, 'content-length': 0 }).end();
}

/** A page that is gone is SvelteKit's to answer. @param {IncomingMessage} req @param {ServerResponse} res @param {Response} response */
async function sendLive(req, res, response) {
  const body = Buffer.from(await response.arrayBuffer());
  const headers = withCharset(Object.fromEntries(response.headers));
  // Cookies are not passed on, as none are stored for a copy.
  delete headers['set-cookie'];
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  // A HEAD or 304 answer without a body does not tell how long the page is.
  if (body.length || (req.method !== 'HEAD' && response.status !== 304)) headers['content-length'] = String(body.length);
  res.writeHead(response.status, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * The form to send, by the same rule as adapter-node. Brotli wins a tie.
 * @param {string | undefined} header
 * @returns {'br' | 'gz' | undefined}
 */
function negotiate(header) {
  if (!header) return;
  /** @type {Map<string, number>} */
  const weights = new Map();
  for (const part of header.toLowerCase().split(',')) {
    const [coding, ...params] = part.split(';');
    let weight = 1;
    for (const param of params) {
      const [name, value] = param.split('=');
      if (name.trim() === 'q') weight = parseFloat(value) || 0;
    }
    weights.set(coding.trim(), weight);
  }
  /** @param {string} coding */
  const weight = (coding) => weights.get(coding) ?? weights.get('*') ?? 0;
  const br = weight('br');
  const gzip = weight('gzip');
  if (gzip > br) return 'gz';
  if (br > 0) return 'br';
}

/** Weak comparison. @param {string | undefined} header @param {string} etag */
function matches(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
}
