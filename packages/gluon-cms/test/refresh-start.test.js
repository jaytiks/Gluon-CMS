import { describe, test, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli/index.js', import.meta.url));
const BUILD = fileURLToPath(new URL('./fixtures/fake-build', import.meta.url));
const START = new URL('../src/refresh/start.js', import.meta.url).href;

/** @returns {Promise<number>} */
const freePort = () =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (probe.address());
      probe.close(() => resolve(port));
    });
  });

/** A working directory with the fake build's state, removed after the test. */
async function project({ onTestFinished }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'gluon-start-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const state = path.join(dir, 'state.json');
  const set = (next) => writeFile(state, JSON.stringify(next));
  await set({ version: 'one' });
  return { dir, state, set };
}

/** Runs Node in `dir`. It is stopped after the test, also when the test fails. */
function node({ onTestFinished }, dir, args, env = {}) {
  const { ORIGIN, FAKE_ENV, ...inherited } = process.env;
  const child = spawn(process.execPath, args, { cwd: dir, env: { ...inherited, ...env } });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  const exited = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const stop = async () => {
    child.kill('SIGTERM');
    const force = setTimeout(() => child.kill('SIGKILL'), 5000);
    const code = await exited;
    clearTimeout(force);
    return code;
  };
  onTestFinished(async () => void (await stop()));
  return { child, exited, stop, output: () => output };
}

const cli = (context, dir, args, env) => node(context, dir, [CLI, ...args], env);

/**
 * `gluon start` on the fake build, once it answers. `command` runs it some other way.
 * @param {any} context
 * @param {{ dir: string, state: string }} project
 * @param {{ env?: Record<string, string | undefined>, args?: string[], build?: string, command?: string[] }} [options]
 */
async function start(context, { dir, state }, { env = {}, args = [], build = BUILD, command } = {}) {
  const port = await freePort();
  const site = node(context, dir, command ?? [CLI, 'start', '--build', build, ...args], {
    PORT: String(port),
    FAKE_STATE: state,
    ORIGIN: 'http://site.test',
    ...env
  });
  const url = `http://127.0.0.1:${port}`;
  const request = (address, options) => fetch(url + address, { redirect: 'manual', ...options });
  const get = async (address, options) => (await request(address, options)).text();
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (site.child.exitCode !== null || Date.now() > deadline) throw new Error(`the site did not start:\n${site.output()}`);
    try {
      await get('/env');
      break;
    } catch {
      await new Promise((done) => setTimeout(done, 25));
    }
  }
  return { ...site, request, get, refresh: () => get('/refresh', { method: 'POST' }) };
}

const count = (text, part) => text.split(part).length - 1;

// Closing cleanly is tested by ending the site with SIGTERM. Windows has no signals between
// processes: Node's kill() there ends the process at once, as Task Manager would.
const signals = process.platform !== 'win32';
const graceful = test.skipIf(!signals);

describe.concurrent('gluon start', () => {
  test('refreshes at start, then serves the copies', async (context) => {
    const site = await start(context, await project(context));
    const response = await site.request('/a');
    expect(await response.text()).toBe('<p>/a one</p>');
    expect(response.headers.get('content-type')).toBe('text/html;charset=utf-8');
    expect(response.headers.get('etag')).toBeTruthy();
    expect(await site.get('/other')).toBe('built /other');
    // It returns once the server has closed.
    if (signals) expect(await site.stop()).toBe(0);
  });

  test('a page that fails keeps its copy while others update, then recovers', async (context) => {
    const files = await project(context);
    const site = await start(context, files);
    expect(await site.get('/a')).toBe('<p>/a one</p>');

    await files.set({ version: 'two', fail: ['/a'] });
    expect(await site.refresh()).toBe('1 page(s) could not be updated: /a (it answered 500.)');
    expect(await site.get('/a')).toBe('<p>/a one</p>');
    expect(await site.get('/b')).toBe('<p>/b two</p>');

    await files.set({ version: 'three' });
    expect(await site.refresh()).toBe('ok');
    expect(await site.get('/a')).toBe('<p>/a three</p>');
  });

  test('a deleted page is gone, also after a restart', async (context) => {
    const files = await project(context);
    const site = await start(context, files);
    expect(await site.get('/b')).toBe('<p>/b one</p>');
    await files.set({ version: 'two', deleted: ['/b'] });
    await site.refresh();
    await site.refresh();

    const response = await site.request('/b?x=1', { headers: { cookie: 'session=secret' } });
    expect(response.status).toBe(404);
    // Rendered for this visit, as an anonymous GET from the visitor's address.
    expect(await response.text()).toBe('not found: GET /b?x=1 cookie=null address=127.0.0.1');
    expect((await site.request('/b', { method: 'HEAD' })).status).toBe(404);
    expect(count(site.output(), 'Gluon: /b no longer exists, so its built file is not served.')).toBe(1);
    await site.stop();

    const again = await start(context, files);
    expect((await again.request('/b')).status).toBe(404);
    expect(await again.get('/a')).toBe('<p>/a two</p>');
  });

  test('a failing listener of the build does not stop the server', async (context) => {
    const site = await start(context, await project(context));
    expect((await site.request('/boom?token=hidden-value')).status).toBe(500);
    expect(await site.get('/a')).toBe('<p>/a one</p>');
    expect(site.output()).toContain('could not serve /boom:');
    expect(site.output()).toContain('the listener failed');
    expect(site.output()).not.toContain('hidden-value');
  });

  test('loads the server before the rest of the build', async (context) => {
    const site = await start(context, await project(context));
    expect(await site.get('/a')).toBe('<p>/a one</p>');
    expect(site.output()).not.toContain('loaded before the server');
  });

  test('says once that a page cannot be updated', async (context) => {
    const files = await project(context);
    await files.set({ version: 'one', unmatched: ['/b'] });
    const site = await start(context, files);
    expect(await site.get('/a')).toBe('<p>/a one</p>');
    expect(await site.refresh()).toBe('ok');
    expect(await site.refresh()).toBe('ok');
    expect(await site.get('/b')).toBe('built /b');
    expect(count(site.output(), `Gluon: /b cannot be updated. Use "export const prerender = 'auto'" instead of true.`)).toBe(1);
  });

  test('holds requests for built pages only so long for the first refresh', async (context) => {
    const files = await project(context);
    await files.set({ version: 'one', hang: ['/a'] });
    const script = `import(${JSON.stringify(START)}).then(({ startSite }) => startSite({ buildDir: ${JSON.stringify(BUILD)}, firstRefreshWait: 1000 }))`;
    const began = Date.now();
    const site = await start(context, files, { command: ['--input-type=module', '--eval', script] });
    expect(await site.get('/a', { signal: AbortSignal.timeout(8000) })).toBe('built /a');
    expect(Date.now() - began).toBeGreaterThanOrEqual(1000);
    // The refresh that is still waiting for the page does not keep the process alive.
    if (signals) expect(await site.stop()).toBe(0);
  });

  graceful("lets the app finish its own work when the server closes", async (context) => {
    const site = await start(context, await project(context), { env: { FAKE_SHUTDOWN: '1' } });
    expect(await site.get('/a')).toBe('<p>/a one</p>');
    // The process ends by itself: `stop` only kills it after 5 s, and then there is no code.
    expect(await site.stop()).toBe(0);
    expect(site.output()).toContain('shutdown work done');
  });

  test('a build without adapter-node.js is served as it is', async (context) => {
    const files = await project(context);
    const build = path.join(files.dir, 'build');
    await mkdir(build);
    await writeFile(path.join(build, 'package.json'), '{ "type": "module" }');
    await copyFile(path.join(BUILD, 'index.js'), path.join(build, 'index.js'));
    const site = await start(context, files, { build });
    expect(await site.get('/a')).toBe('built /a');
    expect(site.output()).toContain("this build's adapter is not supported (use @sveltejs/adapter-node 6)");
  });

  test('without inApp the build answers as it is', async (context) => {
    const site = await start(context, await project(context), { env: { FAKE_INAPP: '0', FAKE_SHAPE: 'unsupported' } });
    expect(await site.get('/a')).toBe('built /a');
    expect(site.output()).not.toContain('Gluon:');
  });

  test('a CMS created after the server started is told so and not connected', async (context) => {
    const site = await start(context, await project(context), { env: { FAKE_INAPP: 'late' } });
    expect(await site.get('/a')).toBe('built /a');
    expect(site.output()).not.toContain('Gluon:');
    expect(JSON.parse(await site.get('/late'))).toEqual({ connected: false, now: false });
    expect(site.output()).toContain(
      'Gluon: config.rebuild.inApp is on, but the CMS was not created while the server started, so content changes made here do not update the static pages.'
    );
  });

  test('pages that load a prerendered endpoint get its new copy, without a wait', async (context) => {
    const files = await project(context);
    await files.set({ version: 'one', nav: true });
    const site = await start(context, files, { env: { FAKE_EXTRA: '[["/nav.json", { "file": "nav.json" }]]' } });
    // Well under the 10 s for which the first refresh would hold the page's own request.
    expect(await site.get('/a', { signal: AbortSignal.timeout(5000) })).toBe('<p>/a one</p>nav one');
    await files.set({ version: 'two', nav: true });
    expect(await site.refresh()).toBe('ok');
    expect(await site.get('/a')).toBe('<p>/a two</p>nav two');
  });

  graceful('a refresh under way when the server closes takes no new pages', async (context) => {
    const files = await project(context);
    await files.set({ version: 'one', links: ['/c'], trace: true });
    const site = await start(context, files);
    // The first refresh is still rendering /a and /b.
    expect(await site.stop()).toBe(0);
    expect(site.output()).toContain('rendering /a');
    expect(site.output()).not.toContain('rendering /c');
  });

  test('control characters in an address or a page error are escaped in the log', async (context) => {
    const files = await project(context);
    await files.set({
      version: 'one',
      deleted: ['/gone%0Aforged'],
      unmatched: ['/fixed%0Aforged'],
      links: ['/new%0Aforged'],
      throws: { '/new%0Aforged': 'first\nforged' }
    });
    const extra = JSON.stringify([['/gone\nforged', {}], ['/fixed\nforged', {}]]);
    const site = await start(context, files, { env: { FAKE_EXTRA: extra } });
    await site.get('/a');
    expect(await site.refresh()).toBe('1 page(s) could not be updated: /new%0Aforged (first%0Aforged)');
    expect((await site.request('/boom%0Aforged')).status).toBe(500);
    expect(site.output()).toContain('Gluon: /gone%0Aforged no longer exists');
    expect(site.output()).toContain('Gluon: /fixed%0Aforged cannot be updated');
    expect(site.output()).toContain('could not serve /boom%0Aforged:');
  });

  test('an unsupported adapter still serves the site', async (context) => {
    const site = await start(context, await project(context), { env: { FAKE_SHAPE: 'unsupported' } });
    expect(await site.get('/a')).toBe('built /a');
    expect(site.output()).toContain("this build's adapter is not supported (use @sveltejs/adapter-node 6)");
  });

  test('without ORIGIN the site is served and not updated', async (context) => {
    const site = await start(context, await project(context), { env: { ORIGIN: undefined } });
    expect(await site.get('/a')).toBe('built /a');
    expect(site.output()).toContain('ORIGIN is not set');
  });

  test('no build', async (context) => {
    const { dir } = await project(context);
    const site = cli(context, dir, ['start', '--build', 'missing']);
    expect(await site.exited).toBe(1);
    expect(site.output()).toMatch(/^No build found in .*missing\. Run "vite build" first\.\n$/);
  });

  test('does not load .env unless asked', async (context) => {
    const files = await project(context);
    await writeFile(path.join(files.dir, '.env'), 'FAKE_ENV=from-file\n');
    const plain = await start(context, files);
    expect(await plain.get('/env')).toBe('undefined');
    const asked = await start(context, files, { args: ['--env-file', '.env'] });
    expect(await asked.get('/env')).toBe('from-file');
  });
});
