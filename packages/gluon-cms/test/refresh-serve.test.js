import { describe, test, expect, afterEach, vi } from 'vitest';
import http from 'node:http';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { createStore } from '../src/refresh/store.js';
import { createListener } from '../src/refresh/serve.js';
import { setLogOutput } from '../src/logging/logger.js';

const HTML = '<p>stored</p>'.repeat(20);
const CSP = "script-src 'self' 'sha256-abc'";

/** @returns {import('../src/refresh/store.js').PageCopy} */
const page = (text = HTML) => ({
  kind: 'page',
  headers: { 'content-type': 'text/html', 'content-security-policy': CSP },
  body: Buffer.from(text),
  gz: gzipSync(text),
  br: brotliCompressSync(text),
  etag: '"hash"'
});

let server;
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  vi.restoreAllMocks();
});

/** A server with these copies. Requests SvelteKit would get are answered with `fallback`. */
async function serve(copies = {}, options = {}) {
  const store = createStore();
  store.replace(new Map(Object.entries(copies)));
  const listener = createListener({
    store,
    fallback: (req, res) => res.end('fallback'),
    renderLive: async () => new Response('live'),
    holds: () => false,
    ready: Promise.resolve(),
    ...options
  });
  server = http.createServer(listener);
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  return store;
}

/** `http.request`, since `fetch` decompresses and hides `content-encoding`. @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer }>} */
function get(path, { method = 'GET', headers = {} } = {}) {
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}

describe('createListener', () => {
  test('sends a stored page', async () => {
    await serve({ '/a': page() });
    const { status, headers, body } = await get('/a');
    expect(status).toBe(200);
    expect(body.toString()).toBe(HTML);
    expect(headers).toMatchObject({
      etag: '"hash"',
      vary: 'Accept-Encoding',
      'content-type': 'text/html;charset=utf-8',
      'content-length': String(Buffer.byteLength(HTML)),
      'content-security-policy': CSP
    });
    expect(headers['content-encoding']).toBeUndefined();
  });

  test.each([
    ['br, gzip', 'br', '"hash.br"', brotliDecompressSync],
    ['gzip', 'gzip', '"hash.gz"', gunzipSync],
    ['br;q=0, gzip', 'gzip', '"hash.gz"', gunzipSync],
    ['br;q=0.5, gzip', 'gzip', '"hash.gz"', gunzipSync],
    ['*', 'br', '"hash.br"', brotliDecompressSync],
    ['br;q=0, gzip;q=0', undefined, '"hash"', (body) => body],
    [undefined, undefined, '"hash"', (body) => body]
  ])('compresses: accept-encoding %s', async (accept, encoding, etag, decompress) => {
    await serve({ '/a': page() });
    const options = { headers: accept ? { 'accept-encoding': accept } : {} };
    const { headers, body } = await get('/a', options);
    expect(headers['content-encoding']).toBe(encoding);
    expect(headers.etag).toBe(etag);
    expect(headers['content-length']).toBe(String(body.length));
    expect(decompress(body).toString()).toBe(HTML);

    const head = await get('/a', { ...options, method: 'HEAD' });
    expect(head.headers['content-length']).toBe(String(body.length));
    const again = await get('/a', { headers: { ...options.headers, 'if-none-match': etag } });
    expect(again.status).toBe(304);
  });

  test('answers 304', async () => {
    await serve({ '/a': page() });
    for (const sent of ['"hash"', 'W/"hash"', '"old", "hash"', '*']) {
      const { status, headers, body } = await get('/a', { headers: { 'if-none-match': sent } });
      expect(status, sent).toBe(304);
      expect(headers).toMatchObject({ etag: '"hash"', vary: 'Accept-Encoding' });
      expect(body.length).toBe(0);
    }
    expect((await get('/a', { headers: { 'if-none-match': '"old"' } })).status).toBe(200);
  });

  test('HEAD has headers and no body', async () => {
    await serve({ '/a': page() });
    const { status, headers, body } = await get('/a', { method: 'HEAD' });
    expect(status).toBe(200);
    expect(headers).toMatchObject({ etag: '"hash"', 'content-type': 'text/html;charset=utf-8', 'content-length': String(Buffer.byteLength(HTML)) });
    expect(body.length).toBe(0);
  });

  test('ignores the query and matches encoded addresses', async () => {
    await serve({ '/a': page(), '/ا': page('arabic') });
    expect((await get('/a?x=1')).body.toString()).toBe(HTML);
    expect((await get('/%D8%A7')).body.toString()).toBe('arabic');
  });

  test('only a bare text/html gets a charset', async () => {
    const typed = (type) => ({ ...page(), headers: { 'content-type': type } });
    await serve({ '/a': typed('text/html; charset=windows-1256'), '/b': typed('application/xml') });
    expect((await get('/a')).headers['content-type']).toBe('text/html; charset=windows-1256');
    expect((await get('/b')).headers['content-type']).toBe('application/xml');
  });

  test('redirects', async () => {
    await serve({
      '/old': { kind: 'redirect', status: 308, location: '/new' },
      '/asked': { kind: 'redirect', status: 302, location: '/new?y=2' },
      '/part': { kind: 'redirect', status: 307, location: '/new#top' }
    });
    const plain = await get('/old');
    expect(plain.status).toBe(308);
    expect(plain.headers).toMatchObject({ location: '/new', 'content-length': '0' });
    expect((await get('/old?x=1')).headers.location).toBe('/new?x=1');
    expect((await get('/asked?x=1')).headers.location).toBe('/new?y=2');
    expect((await get('/part?x=1')).headers.location).toBe('/new?x=1#top');
  });

  test('gone is rendered on each visit', async () => {
    const renderLive = vi.fn(
      async () => new Response('not here', { status: 404, headers: { 'content-type': 'text/html', 'set-cookie': 'x=1' } })
    );
    await serve({ '/a': { kind: 'gone' } }, { renderLive });
    for (let visit = 1; visit <= 2; visit++) {
      const { status, headers, body } = await get('/a?x=1');
      expect(status).toBe(404);
      expect(headers['content-type']).toBe('text/html;charset=utf-8');
      expect(headers['content-length']).toBe('8');
      expect(headers['set-cookie']).toBeUndefined();
      expect(body.toString()).toBe('not here');
      expect(renderLive).toHaveBeenCalledTimes(visit);
    }
    expect(renderLive).toHaveBeenLastCalledWith('/a', '?x=1', expect.objectContaining({ method: 'GET' }));
  });

  test('gone without a body says nothing of its length to HEAD', async () => {
    await serve({ '/a': { kind: 'gone' } }, { renderLive: async () => new Response(null, { status: 404 }) });
    const { status, headers } = await get('/a', { method: 'HEAD' });
    expect(status).toBe(404);
    expect(headers['content-length']).toBeUndefined();
  });

  test("a failed live render is logged through Gluon's log, with control characters escaped", async () => {
    const logged = [];
    const previous = setLogOutput({ info() {}, warn() {}, error: (...args) => logged.push(args) });
    try {
      await serve({ '/a\nb': { kind: 'gone' } }, { renderLive: async () => Promise.reject(new Error('down')) });
      expect((await get('/a%0Ab')).status).toBe(500);
    } finally {
      setLogOutput(previous);
    }
    expect(logged).toEqual([['[gluon] could not serve /a%0Ab:', expect.anything()]]);
  });

  test('a failed live render answers 500 and the server goes on', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const renderLive = async () => {
      throw new Error('boom');
    };
    await serve({ '/a': { kind: 'gone' }, '/b': page() }, { renderLive });
    expect((await get('/a')).status).toBe(500);
    expect((await get('/b')).status).toBe(200);
    expect(log).toHaveBeenCalledOnce();
  });

  test('an error after the headers destroys the response', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // A body that cannot be written fails only once the headers are set.
    await serve({ '/a': { ...page(), body: /** @type {any} */ ({ length: 1 }) }, '/b': page() });
    await expect(get('/a')).rejects.toThrow();
    expect((await get('/b')).status).toBe(200);
  });

  test('everything else goes to the fallback', async () => {
    await serve({ '/a': page() });
    expect((await get('/a', { method: 'POST' })).body.toString()).toBe('fallback');
    expect((await get('/missing')).body.toString()).toBe('fallback');
    expect((await get('/%E0%A4%A')).body.toString()).toBe('fallback');
  });

  test('requests for built pages wait for ready; others do not', async () => {
    let settle;
    const ready = new Promise((resolve) => (settle = resolve));
    const holds = vi.fn((path) => path === '/a');
    const store = await serve({}, { ready, holds });

    let answered = false;
    const waiting = get('/a').then((answer) => ((answered = true), answer));
    await vi.waitFor(() => expect(holds).toHaveBeenCalledWith('/a'));
    expect((await get('/other')).body.toString()).toBe('fallback');
    expect(answered).toBe(false);

    store.replace(new Map([['/a', page('fresh')]]));
    settle();
    expect((await waiting).body.toString()).toBe('fresh');

    // Once settled, nothing is asked about.
    holds.mockClear();
    await get('/a');
    expect(holds).not.toHaveBeenCalled();
  });
});
