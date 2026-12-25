// Stands in for adapter-node's generated file. What the pages say comes from the JSON file named by
// FAKE_STATE, `{ version, fail: [], deleted: [], unmatched: [], hang: [] }`, so a test can change it
// while the site runs. Also: `links` written on /a, `nav` (/a loads /nav.json from the site, as a
// SvelteKit load does with a prerendered endpoint), `throws` (address to error message) and `trace`
// (print each render). FAKE_EXTRA adds built entries.
import { readFileSync } from 'node:fs';

// The real server loads this file itself, after its instrumentation: nothing may load it first.
if (!(/** @type {any} */ (globalThis).fakeServerLoading)) console.log('adapter-node.js was loaded before the server');

export const base = '';
export const origin = undefined;

const entries = [['/a', {}], ['/b', {}], ...JSON.parse(process.env.FAKE_EXTRA ?? '[]')];
export const prerendered_assets = process.env.FAKE_SHAPE === 'unsupported' ? new Map(entries) : { entries, aliases: [] };

export const server = {
  /** @param {Request} request @param {any} options */
  async respond(request, options) {
    const { pathname, search } = new URL(request.url);
    const marker = options.platform?.gluonRefresh;
    const { version, fail = [], deleted = [], unmatched = [], hang = [], links = [], nav, throws = {}, trace } = JSON.parse(readFileSync(process.env.FAKE_STATE, 'utf8'));
    if (trace) console.log(`rendering ${pathname}`);
    // Long enough that a request made right after the server starts has to wait for the first refresh.
    await new Promise((done) => setTimeout(done, 200));
    if (marker) marker.routeId = unmatched.includes(pathname) ? null : pathname;
    const headers = { 'content-type': 'text/html' };
    if (hang.includes(pathname)) return new Promise(() => {});
    if (unmatched.includes(pathname)) return new Response('no route', { status: 404, headers });
    if (throws[pathname]) throw new Error(throws[pathname]);
    if (fail.includes(pathname)) return new Response('broken', { status: 500, headers });
    if (deleted.includes(pathname)) {
      const seen = `${request.method} ${pathname}${search} cookie=${request.headers.get('cookie')} address=${options.getClientAddress()}`;
      return new Response(`not found: ${seen}`, { status: 404, headers });
    }
    if (pathname === '/nav.json') return new Response(`nav ${version}`, { headers: { 'content-type': 'application/json' } });
    let body = `<p>${pathname} ${version}</p>`;
    if (pathname === '/a') {
      body += links.map((href) => `<a href="${href}">x</a>`).join('');
      if (nav) body += await (await fetch(`http://127.0.0.1:${process.env.PORT}/nav.json`)).text();
    }
    return new Response(body, { headers });
  }
};
