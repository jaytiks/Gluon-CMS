// Stands in for adapter-node's server: it listens on import and exports the HTTP server.
import http from 'node:http';

/** @type {any} */ (globalThis).fakeServerLoading = true;

const bridge = /** @type {any} */ (globalThis)[Symbol.for('gluon.refresh')];

async function answer(req, res) {
  if (req.url === '/env') return res.end(String(process.env.FAKE_ENV));
  // The app creates its CMS only now, long after the server started.
  if (req.url === '/late') return res.end(JSON.stringify(await lateCms()));
  if (req.url.startsWith('/boom')) throw new Error('the listener failed');
  if (req.method === 'POST' && req.url === '/refresh') {
    try {
      await bridge.refresh();
      return res.end('ok');
    } catch (error) {
      return res.end(error.message);
    }
  }
  res.end(`built ${req.url}`);
}

async function lateCms() {
  const { createCMS } = await import('../../../src/index.js');
  const { sqliteAdapter } = await import('@gluon-cms/db-sqlite');
  const cms = await createCMS({ db: sqliteAdapter({ url: ':memory:', push: true }), rebuild: { inApp: true }, collections: [] }, { env: {} });
  const result = { connected: cms.rebuild.connected, now: await cms.rebuild.now() };
  await cms.close();
  return result;
}

export const server = http.createServer(answer);

// The bundled CMS does this when `rebuild.inApp` is on.
if (!['0', 'late'].includes(process.env.FAKE_INAPP)) bridge.run = () => bridge.refresh().then(() => true, () => false);

server.listen(Number(process.env.PORT), '127.0.0.1');
// As adapter-node does: the app hears of the shutdown once the server has closed.
process.on('SIGTERM', () => {
  server.close(() => process.emit('sveltekit:shutdown', 'SIGTERM'));
  server.closeAllConnections();
});

// An app with work to finish when the server stops.
if (process.env.FAKE_SHUTDOWN) {
  process.on('sveltekit:shutdown', async () => {
    await new Promise((done) => setTimeout(done, 200));
    console.log('shutdown work done');
  });
}
