// Fill a fresh database, build the site and start it with `gluon start`, as a deployment would.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { rmSync } from 'node:fs';
import { environment } from './server.js';

const port = process.env.PORT ?? '4198';
for (const f of ['e2e.db', 'e2e.db-wal', 'e2e.db-shm', 'e2e-uploads']) rmSync(`.data/${f}`, { force: true, recursive: true });

const env = environment(port);
/** @param {string[]} args */
function run(...args) {
  const step = spawnSync(process.execPath, args, { stdio: 'inherit', env: /** @type {any} */ (env) });
  if (step.status !== 0) throw new Error(`${args[0]} failed`);
}
// Pages are prerendered, so the content must be there before the build.
run('scripts/seed.js');
run('node_modules/vite/bin/vite.js', 'build');

// E2E_RUNTIME runs the built server on another runtime, such as Bun (where `bun build` is the bundler, hence the file).
const start = () => spawn(process.env.E2E_RUNTIME ?? process.execPath, ['node_modules/gluon-cms/src/cli/index.js', 'start'], { stdio: 'inherit', env });
let server = start();

// For e2e/server.js: restarts the site as after a crash, without building it again.
createServer(async (_req, res) => {
  try {
    server.kill('SIGKILL');
    await once(server, 'exit');
    server = start();
    let up = false;
    for (let i = 0; !up && i < 100; i++) {
      // Not a built page: the test's own request must be the first one for a built page.
      up = await fetch(`http://localhost:${port}/api/users/me`).then((r) => r.ok, () => false);
      if (!up) await new Promise((r) => setTimeout(r, 100));
    }
    if (!up) throw new Error('the site did not start again');
    res.end('ok');
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
}).listen(Number(port) + 100, 'localhost');

for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    server.kill(/** @type {NodeJS.Signals} */ (sig));
    process.exit(0);
  });
