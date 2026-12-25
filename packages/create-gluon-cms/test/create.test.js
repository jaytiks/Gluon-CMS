import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../src/cli.js';

/** What the published package's versions look like. */
const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies;
const versions = Object.fromEntries(Object.entries(own).map(([name, version]) => [name, version === 'workspace:^' ? '^0.1.0' : version]));

/** @type {string} */
let cwd;
beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), 'create-gluon-'));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const read = (/** @type {string} */ file) => readFileSync(path.join(cwd, file), 'utf8');

/**
 * Run the command. With `answers` it is on a terminal: each is typed when its question appears.
 * @param {string[]} argv
 * @param {{ answers?: [question: string, answer: string][], userAgent?: string, versions?: Record<string, string> }} [options]
 */
async function create(argv, { answers, userAgent = 'npm/11.0.0 node/v24', ...rest } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: Boolean(answers) });
  const output = new PassThrough();
  const left = [...(answers ?? [])];
  let text = '';
  let seen = 0;
  output.on('data', (chunk) => {
    text += chunk;
    const at = left.length ? text.indexOf(left[0][0], seen) : -1;
    if (at === -1) return;
    seen = text.length;
    const [, answer] = /** @type {[string, string]} */ (left.shift());
    setImmediate(() => (answer === 'END' ? input.end() : input.write(`${answer}\n`)));
  });
  const code = await run(argv, { cwd, input, output, userAgent, versions, ...rest });
  return { code, text, left };
}

describe('the questions', () => {
  it('asks for the database and uses the answer', async () => {
    const { code, text, left } = await create([], {
      answers: [['Folder', 'acme-site'], ['Name', "Acme's"], ['Languages', 'en,ar'], ['Choose 1-2', '2']]
    });
    expect(left).toEqual([]);
    expect(code).toBe(0);
    expect(text).toContain('Which database should it use?');
    expect(text).toContain('create the empty database acme_site');
    expect(read('acme-site/cms.config.js')).toContain("import { postgresAdapter } from '@gluon-cms/db-postgres';");
    expect(read('acme-site/.env')).toContain('DATABASE_URL=postgres://postgres:postgres@localhost:5432/acme_site');
    expect(read('acme-site/scripts/seed.js')).toContain("const siteName = 'Acme\\'s';");
    expect(read('acme-site/src/lib/locales.js')).toContain("code: 'ar'");
  });

  it('takes the defaults for empty answers: SQLite', async () => {
    const { code } = await create([], { answers: [['Folder', ''], ['Name', ''], ['Languages', ''], ['Choose 1-2', '']] });
    expect(code).toBe(0);
    expect(read('my-site/cms.config.js')).toContain("import { sqliteAdapter } from '@gluon-cms/db-sqlite';");
    expect(read('my-site/README.md')).toMatch(/^# My Site$/m);
  });

  it('asks again after an answer it cannot use', async () => {
    const { code, text } = await create(['a', '--name', 'A', '--locales', 'en'], {
      answers: [['Choose 1-2', '3'], ['Choose 1-2', 'mysql'], ['Choose 1-2', 'Postgres']]
    });
    expect(code).toBe(0);
    expect(text.match(/Type a number from 1 to 2/g)).toHaveLength(2);
    expect(read('a/package.json')).toContain('@gluon-cms/db-postgres');
  });

  it('asks only for what was not given', async () => {
    const { code, text } = await create(['a', '--db', 'sqlite'], { answers: [['Name', ''], ['Languages', '']] });
    expect(code).toBe(0);
    expect(text).not.toContain('Which database');
  });

  it('creates nothing when it is cancelled', async () => {
    const { code, text } = await create(['a', '--name', 'A', '--locales', 'en'], { answers: [['Choose 1-2', 'END']] });
    expect(code).toBe(130);
    expect(text).toContain('Cancelled');
    expect(existsSync(path.join(cwd, 'a'))).toBe(false);
  });
});

describe('without questions', () => {
  it('uses the defaults when there is no terminal, but needs a folder', async () => {
    expect((await create(['a'])).code).toBe(0);
    expect(read('a/package.json')).toContain('@gluon-cms/db-sqlite');
    const missing = await create([]);
    expect(missing.code).toBe(1);
    expect(missing.text).toContain('Name the folder');
  });

  it('asks nothing with --yes on a terminal', async () => {
    const { code, text } = await create(['a', '--yes', '--db', 'postgres'], { answers: [] });
    expect(code).toBe(0);
    expect(text).not.toContain('Which database');
    expect(read('a/package.json')).toContain('@gluon-cms/db-postgres');
  });

  it.each([
    [['a', '--db', 'mysql'], 'sqlite or postgres'],
    [['a', '--locales', 'en,en'], 'different language codes'],
    [['a', '--locales', 'not a code'], 'Not a language code'],
    [['a', '--email', 'nobody'], 'Not an email address'],
    [['My Site'], 'lowercase letters'],
    [['a', 'b'], 'One folder'],
    [['a', '--nope'], '--nope']
  ])('refuses %j', async (argv, message) => {
    const { code, text } = await create(argv);
    expect(code).toBe(1);
    expect(text).toContain(message);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it('refuses a folder with files in it', async () => {
    await create(['a']);
    writeFileSync(path.join(cwd, 'a/mine.txt'), 'x');
    const again = await create(['a']);
    expect(again.code).toBe(1);
    expect(again.text).toContain('is not empty');
  });

  it('makes sites in apps/ only when it runs from the checkout', async () => {
    const { code, text } = await create(['a'], { versions: own });
    expect(code).toBe(1);
    expect(text).toContain('apps');
    expect(existsSync(path.join(cwd, 'a'))).toBe(false);
  });
});

describe('the site', () => {
  it.each(['sqlite', 'postgres'])('has every placeholder filled in and one adapter: %s', async (db) => {
    await create(['a', '--db', db]);
    const files = readdirSync(path.join(cwd, 'a'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    for (const file of files) expect(readFileSync(path.join(file.parentPath, file.name), 'utf8'), file.name).not.toMatch(/__[A-Z_]+__/);
    const { dependencies, devDependencies } = JSON.parse(read('a/package.json'));
    expect(Object.keys(dependencies)).toEqual([`@gluon-cms/db-${db}`, 'gluon-cms', 'sharp']);
    expect(Object.values({ ...dependencies, ...devDependencies }).every((v) => typeof v === 'string' && !v.startsWith('workspace:'))).toBe(true);
    expect(read('a/.gitignore')).toContain('.env');
  });

  it('gives each site its own secret and password', async () => {
    await create(['a']);
    await create(['b']);
    const secrets = (/** @type {string} */ site) => read(`${site}/.env`).match(/(?:SECRET|PASSWORD)=(.{24,})/g);
    expect(secrets('a')).toHaveLength(2);
    expect(secrets('a')).not.toEqual(secrets('b'));
  });

  it.each([
    ['npm/11.0.0 node/v24', 'npm run seed', 'npx gluon migrate:create'],
    ['pnpm/10.34.10 npm/? node/v24', 'pnpm seed', 'pnpm gluon migrate:create'],
    ['yarn/4.0.0 npm/? node/v24', 'yarn seed', 'yarn gluon migrate:create'],
    ['bun/1.4.0 npm/? node/v24', 'bun run seed', 'bunx gluon migrate:create']
  ])('speaks the language of %s', async (userAgent, seed, gluon) => {
    const { text } = await create(['a'], { userAgent });
    expect(text).toContain(`  ${seed}\n`);
    expect(read('a/README.md')).toContain(seed);
    expect(read('a/README.md')).toContain(gluon);
    expect(existsSync(path.join(cwd, 'a/pnpm-workspace.yaml'))).toBe(userAgent.startsWith('pnpm'));
  });
});
