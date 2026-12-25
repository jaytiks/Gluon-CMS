import { ValidationError } from '../errors.js';
import { allRoles } from '../auth/setup.js';

/**
 * `gluon create-admin`: create an administrator (every option of the `roles` field) in the admin
 * user collection, from the server's shell. This is how the first account is made in production,
 * where the web sign-up is locked (see auth/setup.js).
 *
 * The password is never taken from the command line (it would stay in the shell history and be
 * visible in the process list): it is asked for without echo on a terminal, or read from stdin
 * when piped (`printf '%s' "$PW" | gluon create-admin --email …`).
 *
 * @param {any} cms
 * @param {{ email?: string, name?: string, data?: string, additional?: boolean, password?: string }} flags
 * @param {{ log: (msg: string) => void, stdin?: string | NodeJS.ReadableStream & { isTTY?: boolean, setRawMode?: (on: boolean) => void }, prompt?: NodeJS.WritableStream }} io
 * @returns {Promise<number>} exit code
 */
export async function createAdmin(cms, flags, io) {
  const { log } = io;
  if (flags.password !== undefined) {
    log('Never pass a password on the command line: it is kept in shell history and visible to other users. Pipe it on stdin, or let create-admin ask for it.');
    return 1;
  }
  const slug = cms.config.admin.user;
  if (!slug) {
    log('No collection has auth enabled, so there is no admin user collection.');
    return 1;
  }
  if (!flags.email) {
    log('Usage: gluon create-admin --email <email> [--name <name>] [--data <json>] [--additional]');
    return 1;
  }
  let extra = {};
  if (flags.data !== undefined) {
    try {
      extra = JSON.parse(flags.data);
    } catch {
      extra = null;
    }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
      log('--data must be a JSON object, e.g. --data \'{"name":"Ada"}\'.');
      return 1;
    }
  }

  const entity = cms.model.collections.get(slug);
  const empty = await cms.needsFirstUser();
  if (!empty && !flags.additional) {
    log(`"${slug}" already has accounts. Sign in and invite people from the admin panel, or pass --additional to create another administrator anyway.`);
    return 1;
  }

  const password = await readPassword(io);
  if (password === null) {
    log('The passwords do not match.');
    return 1;
  }

  /** @type {Record<string, any>} */
  const data = { ...extra, email: flags.email, password };
  if (flags.name !== undefined) data.name = flags.name;
  const roles = allRoles(entity);
  if (roles !== undefined) data.roles = roles;

  try {
    const doc = await cms.create({ collection: slug, data, overrideAccess: true, depth: 0 });
    log(`Created the administrator ${doc.email} in "${slug}"${roles !== undefined ? ` with roles: ${[roles].flat().join(', ')}` : ''}. Sign in at ${cms.config.routes.admin}.`);
    return 0;
  } catch (err) {
    if (err instanceof ValidationError) {
      log(`The account was not created:\n${err.errors.map((/** @type {any} */ e) => `  - ${e.path}: ${e.message}`).join('\n')}`);
      return 1;
    }
    throw err;
  }
}

/**
 * The new password: from a string (tests), from piped stdin, or asked twice on a terminal
 * without echo. Returns null when the two typed passwords differ.
 * @param {any} io
 * @returns {Promise<string | null>}
 */
async function readPassword(io) {
  if (typeof io.stdin === 'string') return stripNewline(io.stdin);
  const stdin = io.stdin ?? process.stdin;
  const out = io.prompt ?? process.stderr;
  if (stdin.isTTY && typeof stdin.setRawMode === 'function') {
    const first = await askHidden(stdin, out, 'Password: ');
    const second = await askHidden(stdin, out, 'Confirm password: ');
    return first === second ? first : null;
  }
  let text = '';
  for await (const chunk of stdin) text += chunk;
  return stripNewline(text);
}

const stripNewline = (/** @type {string} */ s) => s.replace(/\r?\n$/, '');

/**
 * Read one line from a terminal in raw mode, echoing nothing.
 * @param {any} stdin @param {any} out @param {string} question
 * @returns {Promise<string>}
 */
function askHidden(stdin, out, question) {
  out.write(question);
  return new Promise((resolve, reject) => {
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const done = (/** @type {Error | null} */ err) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      out.write('\n');
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (/** @type {string} */ chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(null);
        if (ch === '\u0003') return done(new Error('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}
