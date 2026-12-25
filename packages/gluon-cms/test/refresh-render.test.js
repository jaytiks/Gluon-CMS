import { describe, test, expect } from 'vitest';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { decodePath, encodePath, dataPath } from '../src/refresh/paths.js';
import { createStore } from '../src/refresh/store.js';
import { renderPages } from '../src/refresh/render.js';

const html = 'text/html';

/** A `respond` answering from a table. A route outside `marker.only` is refused as cms.handle does it. */
function fake(table) {
  const requested = [];
  const rendered = [];
  const respond = async (path, marker) => {
    requested.push(path);
    const entry = table[path] ?? { status: 404, routeId: null };
    if ('routeId' in entry) marker.routeId = entry.routeId;
    if (marker.only && !marker.only.has(entry.routeId)) return new Response(null, { status: 404 });
    rendered.push(path);
    if (entry.hang) return new Promise(() => {});
    if (entry.throws) throw new Error('boom');
    return new Response(entry.body ?? null, { status: entry.status ?? 200, headers: entry.headers });
  };
  return { respond, requested, rendered };
}

const page = (body, routeId = '/', headers = {}) => ({ body, routeId, headers: { 'content-type': html, ...headers } });
const data = (routeId = '/') => ({ body: '{"type":"data"}', routeId, headers: { 'content-type': 'application/json' } });

const run = (respond, built, options = {}) =>
  renderPages({ built, respond, origin: 'https://site.test', base: '', previous: new Map(), ...options });

const old = (text) => ({ kind: 'page', headers: {}, body: Buffer.from(text), gz: Buffer.alloc(0), br: Buffer.alloc(0), etag: '"old"' });

describe('renderPages', () => {
  test('a 200 stores the page and its data file', async () => {
    const { respond } = fake({ '/a': page('<p>hi</p>', '/a', { 'set-cookie': 'x=1' }), '/a/__data.json': data('/a') });
    const { copies, errors } = await run(respond, ['/a', '/a/__data.json']);
    expect(errors).toEqual([]);
    expect([...copies.keys()].sort()).toEqual(['/a', '/a/__data.json']);
    for (const copy of /** @type {any[]} */ ([...copies.values()])) {
      expect(copy.kind).toBe('page');
      expect(gunzipSync(copy.gz)).toEqual(copy.body);
      expect(brotliDecompressSync(copy.br)).toEqual(copy.body);
      expect(copy.etag).toMatch(/^"[\w-]{43}"$/);
      expect(copy.headers).not.toHaveProperty('set-cookie');
    }
    expect(copies.get('/a')).toMatchObject({ headers: { 'content-type': html }, body: Buffer.from('<p>hi</p>') });
  });

  test('a redirect stores the redirect', async () => {
    const { respond } = fake({ '/old': { status: 308, headers: { location: '/' }, routeId: '/old' }, '/old/__data.json': data('/old') });
    const { copies, errors } = await run(respond, ['/old', '/old/__data.json']);
    expect(errors).toEqual([]);
    expect(copies.get('/old')).toEqual({ kind: 'redirect', status: 308, location: '/' });
    expect(copies.get('/old/__data.json')).toMatchObject({ kind: 'page' });
  });

  test('404 and 403 from a known route mean gone', async () => {
    for (const status of [404, 403]) {
      const { respond } = fake({ '/a': { status, routeId: '/[slug]' } });
      const { copies, gone } = await run(respond, ['/a', '/a/__data.json']);
      expect(copies.get('/a')).toEqual({ kind: 'gone' });
      expect(copies.get('/a/__data.json')).toEqual({ kind: 'gone' });
      expect(gone).toEqual(['/a']);
    }
  });

  test('404 without a route keeps the built file and is reported', async () => {
    const { respond } = fake({ '/fixed': { status: 404, routeId: null } });
    const { copies, errors, unrenderable } = await run(respond, ['/fixed', '/fixed/__data.json']);
    expect(copies.size).toBe(0);
    expect(errors).toEqual([]);
    expect(unrenderable).toEqual(['/fixed']);
  });

  test('an app that does not mark the route keeps the built file', async () => {
    const { respond } = fake({ '/a': { status: 404 } });
    const { copies, errors, unrenderable, gone } = await run(respond, ['/a']);
    expect(copies.size).toBe(0);
    expect([errors, unrenderable, gone]).toEqual([[], [], []]);
  });

  test('a failing page keeps its previous copies while others update', async () => {
    const failures = [
      { '/bad': { status: 500, routeId: '/bad' }, '/bad/__data.json': data('/bad') },
      { '/bad': { throws: true, routeId: '/bad' }, '/bad/__data.json': data('/bad') },
      { '/bad': page('new', '/bad'), '/bad/__data.json': { status: 500, routeId: '/bad' } }
    ];
    for (const failure of failures) {
      const previous = new Map([['/bad', old('page')], ['/bad/__data.json', old('data')]]);
      const { respond } = fake({ ...failure, '/good': page('fresh', '/good') });
      const { copies, errors } = await run(respond, ['/bad', '/bad/__data.json', '/good'], { previous });
      expect(errors.map((e) => e.path)).toEqual(['/bad']);
      expect(errors[0].error).toBeInstanceOf(Error);
      expect(copies.get('/bad')).toBe(previous.get('/bad'));
      expect(copies.get('/bad/__data.json')).toBe(previous.get('/bad/__data.json'));
      expect(copies.get('/good')).toMatchObject({ body: Buffer.from('fresh') });
    }
  });

  test('a page that never answers times out', async () => {
    const { respond } = fake({ '/slow': { hang: true, routeId: '/slow' }, '/good': page('ok', '/good') });
    const { copies, errors } = await run(respond, ['/slow', '/good'], { timeout: 50 });
    expect(errors.map((e) => e.path)).toEqual(['/slow']);
    expect(copies.has('/good')).toBe(true);
    expect(copies.has('/slow')).toBe(false);
  });

  test('a nonce in the policy is refused, a hash is kept', async () => {
    for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
      const { respond } = fake({ '/a': page('x', '/a', { [name]: "script-src 'nonce-abc'" }) });
      const { copies, errors } = await run(respond, ['/a']);
      expect(copies.size).toBe(0);
      expect(errors[0].error.message).toMatch(/mode: 'hash'/);
    }
    const policy = "script-src 'sha256-abc'";
    const { respond } = fake({ '/a': page('x', '/a', { 'content-security-policy': policy }) });
    const { copies } = await run(respond, ['/a']);
    expect(copies.get('/a')).toMatchObject({ headers: { 'content-security-policy': policy } });
  });

  test('a prerendered endpoint keeps its type and needs no data file', async () => {
    const { respond, requested } = fake({ '/sitemap.xml': { body: '<urlset/>', routeId: '/sitemap.xml', headers: { 'content-type': 'application/xml' } } });
    const { copies, errors } = await run(respond, ['/sitemap.xml']);
    expect(errors).toEqual([]);
    expect(copies.get('/sitemap.xml')).toMatchObject({ headers: { 'content-type': 'application/xml' } });
    expect(requested).toEqual(['/sitemap.xml']);
  });

  test('prerendered endpoints are rendered and published before any page', async () => {
    const json = { body: 'new', routeId: '/nav.json', headers: { 'content-type': 'application/json' } };
    const { respond, requested } = fake({
      '/a': page('a', '/a'),
      '/nav.json': json,
      '/down.json': { status: 500, routeId: '/down.json' }
    });
    const previous = new Map([['/down.json', old('down')]]);
    const published = [];
    const publish = (copies) => published.push({ copies, requested: [...requested] });
    const { copies } = await run(respond, ['/a', '/down.json', '/nav.json'], { previous, endpoints: new Set(['/down.json', '/nav.json']), publish });
    expect(published).toHaveLength(1);
    expect(published[0].requested.sort()).toEqual(['/down.json', '/nav.json']);
    expect([...published[0].copies.keys()].sort()).toEqual(['/down.json', '/nav.json']);
    expect(published[0].copies.get('/down.json')).toBe(previous.get('/down.json'));
    expect([...copies.keys()].sort()).toEqual(['/a', '/down.json', '/nav.json']);
    expect(requested.filter((p) => p === '/nav.json')).toHaveLength(1);
  });

  test('once stopped, no new page is taken', async () => {
    const table = {
      '/a': page('<a href="/n">n</a>', '/p'),
      '/b': page('b', '/p'),
      '/n': page('n', '/p')
    };
    for (const [built, expected] of [[['/a'], ['/a']], [['/a', '/b'], ['/a']]]) {
      const { respond, requested } = fake(table);
      let stopped = false;
      await run(
        (path, marker) => {
          stopped = true;
          return respond(path, marker);
        },
        built,
        { concurrency: 1, stopped: () => stopped }
      );
      expect(requested.filter((p) => !p.endsWith('__data.json'))).toEqual(expected);
    }
  });

  test('the robots and frame headers are kept', async () => {
    const headers = { 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY' };
    const { respond } = fake({ '/a': page('x', '/a', headers) });
    const { copies } = await run(respond, ['/a']);
    expect(copies.get('/a')).toMatchObject({ headers });
  });

  test('a followed page that answers private or no-store is not stored; a built one is', async () => {
    for (const value of ['private, max-age=60', 'no-store']) {
      const own = { 'cache-control': value };
      const sveltekit = { ...data('/p'), headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } };
      const { respond } = fake({
        '/list': page('<a href="/p/own">o</a><a href="/p/shared">s</a>', '/p', own),
        '/p/own': page('o', '/p', own),
        '/p/own/__data.json': sveltekit,
        '/p/shared': page('s', '/p'),
        '/p/shared/__data.json': sveltekit
      });
      const { copies, errors } = await run(respond, ['/list']);
      expect(errors).toEqual([]);
      expect([...copies.keys()].sort()).toEqual(['/list', '/p/shared', '/p/shared/__data.json']);
    }
  });

  test('new pages are found through links', async () => {
    const arabic = 'جديد';
    const links = [
      '<a class="x>" href="/a/new?x=1&amp;y=2#z">new</a>',
      '<a href="/logout">out</a>',
      '<a href="https://other.test/a/z">other</a>',
      `<a href="/a/${encodeURI(arabic)}">ar</a>`,
      '<a href="/a/old">old</a>'
    ].join('');
    const { respond, requested, rendered } = fake({
      '/list': page(links, '/list'),
      '/a/old': page('old', '/a/[slug]'),
      '/a/new': page('<a href="/a/deeper">d</a>', '/a/[slug]'),
      '/a/new/__data.json': data('/a/[slug]'),
      [`/a/${arabic}`]: page('ar', '/a/[slug]'),
      [`/a/${arabic}/__data.json`]: data('/a/[slug]'),
      '/a/deeper': page('deeper', '/a/[slug]'),
      '/logout': page('bye', '/logout')
    });
    const { copies, errors } = await run(respond, ['/list', '/a/old']);
    expect(errors).toEqual([]);
    expect([...copies.keys()].sort()).toEqual(
      ['/list', '/a/old', '/a/new', '/a/new/__data.json', `/a/${arabic}`, `/a/${arabic}/__data.json`, '/a/deeper'].sort()
    );
    expect(rendered).not.toContain('/logout');
    expect(requested).not.toContain('/a/z');
    expect(requested.filter((p) => p === '/logout')).toHaveLength(1);
    expect(requested.filter((p) => p === '/a/old')).toHaveLength(1);
  });

  test('links are followed only under the base path', async () => {
    const { respond, requested } = fake({
      '/base/list': page('<a href="item">in</a><a href="/outside">out</a><a href="mailto:a@b.test">m</a>', '/[slug]'),
      '/base/item': page('item', '/[slug]'),
      '/outside': page('out', '/[slug]')
    });
    const { copies } = await run(respond, ['/base/list'], { base: '/base' });
    expect(copies.has('/base/item')).toBe(true);
    expect(requested).not.toContain('/outside');
  });

  test('no link is followed when no route is marked', async () => {
    const { respond, requested } = fake({ '/a': { body: '<a href="/logout">x</a>', headers: { 'content-type': html } } });
    await run(respond, ['/a']);
    expect(requested).toEqual(['/a']);
  });

  test('a followed page that redirects or is gone is ignored, one that fails is an error', async () => {
    const previous = new Map([['/p/bad', old('bad')]]);
    const { respond } = fake({
      '/p/1': page('<a href="/p/moved">m</a><a href="/p/missing">g</a><a href="/p/bad">b</a>', '/p/[n]'),
      '/p/moved': { status: 307, headers: { location: '/' }, routeId: '/p/[n]' },
      '/p/missing': { status: 404, routeId: '/p/[n]' },
      '/p/bad': { status: 503, routeId: '/p/[n]' }
    });
    const { copies, errors, gone } = await run(respond, ['/p/1'], { previous });
    expect([...copies.keys()].sort()).toEqual(['/p/1', '/p/bad']);
    expect(copies.get('/p/bad')).toBe(previous.get('/p/bad'));
    expect(errors.map((e) => e.path)).toEqual(['/p/bad']);
    expect(gone).toEqual([]);
  });

  test('a new page that is no longer linked is dropped', async () => {
    const { respond } = fake({ '/list': page('none', '/list') });
    const { copies } = await run(respond, ['/list'], { previous: new Map([['/a/removed', old('x')]]) });
    expect([...copies.keys()]).toEqual(['/list']);
  });

  test('a built page that never answers still lets links reach its route', async () => {
    const { respond } = fake({
      '/a/slow': { hang: true, routeId: '/a/[slug]' },
      '/list': page('<a href="/a/new">n</a>', '/list'),
      '/a/new': page('new', '/a/[slug]')
    });
    const { copies } = await run(respond, ['/a/slow', '/list'], { timeout: 50 });
    expect(copies.has('/a/new')).toBe(true);
  });

  test('the links of a failing page are taken from its previous copy', async () => {
    const before = (body) => ({ ...old(body), headers: { 'content-type': html } });
    const previous = new Map([
      ['/list', before('<a href="/a/mid">m</a>')],
      ['/a/mid', before('<a href="/a/leaf">l</a>')]
    ]);
    const { respond } = fake({
      '/list': { status: 500, routeId: '/list' },
      '/a/old': page('old', '/a/[slug]'),
      '/a/mid': { status: 500, routeId: '/a/[slug]' },
      '/a/leaf': page('leaf', '/a/[slug]')
    });
    const { copies, errors } = await run(respond, ['/list', '/a/old'], { previous });
    expect(errors.map((e) => e.path)).toEqual(['/list', '/a/mid']);
    expect(copies.get('/a/mid')).toBe(previous.get('/a/mid'));
    expect(copies.get('/a/leaf')).toMatchObject({ body: Buffer.from('leaf') });
  });

  test('a link differing only by a trailing slash is the same page', async () => {
    const { respond, requested } = fake({
      '/a': page('<a href="/a/">a</a><a href="/b">b</a><a href="/c">c</a><a href="/c/">c</a>', '/[slug]'),
      '/a/__data.json': data('/[slug]'),
      '/b/': page('b', '/[slug]'),
      '/c': page('c', '/[slug]')
    });
    await run(respond, ['/a', '/a/__data.json', '/b/']);
    expect(requested.sort()).toEqual(['/a', '/a/__data.json', '/b/', '/c', '/c/__data.json']);
  });

  test('a followed link redirected to its other slash spelling is requested there', async () => {
    for (const [linked, target] of [['/b/', '/b'], ['/b', '/b/']]) {
      const { respond } = fake({
        '/a': page(`<a href="${linked}">1</a><a href="${target}">2</a>`, '/[slug]'),
        [linked]: { status: 308, headers: { location: target === '/b' ? '../b' : '/b/' }, routeId: '/[slug]' },
        [target]: page('b', '/[slug]'),
        '/b/__data.json': data('/[slug]')
      });
      const { copies, errors } = await run(respond, ['/a']);
      expect(errors).toEqual([]);
      expect([...copies.keys()].sort()).toEqual(['/a', target, '/b/__data.json'].sort());
      expect(copies.get(target)).toMatchObject({ body: Buffer.from('b') });
    }
  });

  test('two slash spellings redirecting to each other are each requested once', async () => {
    const { respond, requested } = fake({
      '/a': page('<a href="/b/">b</a>', '/[slug]'),
      '/b': { status: 308, headers: { location: '/b/' }, routeId: '/[slug]' },
      '/b/': { status: 308, headers: { location: '/b' }, routeId: '/[slug]' }
    });
    const { copies, errors } = await run(respond, ['/a']);
    expect(errors).toEqual([]);
    expect([...copies.keys()]).toEqual(['/a']);
    expect(requested).toEqual(['/a', '/b/', '/b']);
  });

  test('a page that answers after the timeout is asked nothing more', async () => {
    const requested = [];
    const respond = async (path, marker) => {
      requested.push(path);
      marker.routeId = '/[slug]';
      if (path === '/b') await new Promise((resolve) => setTimeout(resolve, 40));
      if (path === '/a') return new Response('<a href="/b">b</a>', { headers: { 'content-type': html } });
      return new Response('x', { headers: { 'content-type': html } });
    };
    // `/a` is built and `/b` is found through its link; `/slow` is built and late too.
    const late = async (path, marker) => {
      if (path !== '/slow') return respond(path, marker);
      requested.push(path);
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Response('x', { headers: { 'content-type': html } });
    };
    await run(late, ['/a', '/slow', '/slow/__data.json'], { timeout: 10 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(requested.sort()).toEqual(['/a', '/b', '/slow']);
  });

  test('stops at maxFollowed', async () => {
    const table = {
      '/p/1': page('<a href="/p/no">n</a><a href="/p/2">2</a><a href="/p/3">3</a>', '/p/[n]'),
      '/p/2': page('2', '/p/[n]'),
      '/p/3': page('3', '/p/[n]')
    };
    const limited = await run(fake(table).respond, ['/p/1'], { maxFollowed: 1 });
    expect(limited.copies.size).toBe(2);
    expect(limited.truncated).toBe(true);
    const whole = await run(fake(table).respond, ['/p/1'], { maxFollowed: 2 });
    expect(whole.copies.size).toBe(3);
    expect(whole.truncated).toBe(false);
  });

  test('at most four at a time', async () => {
    let open = 0;
    let most = 0;
    const respond = async (path, marker) => {
      marker.routeId = '/p/[n]';
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 5));
      open--;
      return new Response('x', { headers: { 'content-type': html } });
    };
    const { copies } = await run(respond, Array.from({ length: 12 }, (_, i) => `/p/${i}`));
    expect(copies.size).toBe(12);
    expect(most).toBe(4);
  });
});

describe('store', () => {
  test('replaces the whole set at once', () => {
    const store = createStore();
    expect(store.get('/a')).toBeUndefined();
    store.replace(new Map([['/a', { kind: 'gone' }]]));
    expect(store.get('/a')).toEqual({ kind: 'gone' });
    store.replace(new Map());
    expect(store.get('/a')).toBeUndefined();
    expect(store.entries().size).toBe(0);
  });
});

describe('paths', () => {
  test('decodes as adapter-node keys its files, and back', () => {
    expect(decodePath('/%D8%A7')).toBe('/ا');
    expect(decodePath('/a%2Fb')).toBe('/a%2Fb');
    expect(decodePath('/%E0%A4%A')).toBe('/%E0%A4%A');
    for (const path of ['/%D8%A7', '/a%2Fb', '/100%25']) expect(encodePath(decodePath(path))).toBe(path);
  });

  test('names the data file', () => {
    expect(dataPath('/')).toBe('/__data.json');
    expect(dataPath('/a')).toBe('/a/__data.json');
    expect(dataPath('/a/')).toBe('/a/__data.json');
    expect(dataPath('/a.html')).toBe('/a.html__data.json');
  });
});
