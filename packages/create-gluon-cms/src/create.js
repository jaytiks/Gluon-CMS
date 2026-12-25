import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATE = fileURLToPath(new URL('../template', import.meta.url));

/**
 * The versions a new site gets are this package's own devDependencies: the workspace keeps them
 * current, and publishing turns `workspace:^` into the released version.
 * @type {Record<string, string>}
 */
const VERSIONS = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).devDependencies;

/** GHSA-67mh-4wv8-2f99: drizzle-kit pulls an old esbuild. The same override as in Gluon's pnpm-workspace.yaml. */
const ESBUILD = '0.25.12';

/** How each package manager runs a script of the site, and the `gluon` command. */
const MANAGERS = {
  npm: { run: 'npm run', exec: 'npx' },
  pnpm: { run: 'pnpm', exec: 'pnpm' },
  yarn: { run: 'yarn', exec: 'yarn' },
  bun: { run: 'bun run', exec: 'bunx' }
};

/** @typedef {keyof typeof MANAGERS} Manager */
/** @typedef {'sqlite' | 'postgres'} Database */

/** What the databases are called in the question and the messages. The first is the default. */
export const DATABASES = [
  { value: 'sqlite', label: 'SQLite', hint: 'one file, nothing to install; for a site on one server' },
  { value: 'postgres', label: 'Postgres', hint: 'needs a Postgres server; for serverless hosts or several servers' }
];

/** A mistake in an answer or option, with a message for the person who gave it. */
export class InputError extends Error {}

/** The package manager that started this: npm, pnpm, yarn and bun all say so in the environment. */
export function detectManager(userAgent = '') {
  const name = userAgent.split('/')[0];
  return /** @type {Manager} */ (Object.hasOwn(MANAGERS, name) ? name : 'npm');
}

/**
 * @param {string} dir
 * @param {string} [cwd]
 * @returns {string} the absolute folder
 */
export function checkDir(dir, cwd = process.cwd()) {
  if (!dir.trim()) throw new InputError('Give the folder a name.');
  const target = path.resolve(cwd, dir.trim());
  const slug = path.basename(target);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) {
    throw new InputError(`The folder name becomes the package name: use lowercase letters, digits and hyphens, not "${slug}".`);
  }
  if (existsSync(target) && readdirSync(target).some((file) => file !== '.git')) throw new InputError(`${target} is not empty.`);
  return target;
}

/** @param {string} value @returns {Database} */
export function checkDatabase(value) {
  const found = DATABASES.find((d) => d.value === value.trim().toLowerCase());
  if (!found) throw new InputError(`The database is sqlite or postgres, not "${value}".`);
  return /** @type {Database} */ (found.value);
}

/**
 * @param {string} value  codes with commas between them, the default language first
 * @returns {{ code: string, label: string }[]}
 */
export function checkLocales(value) {
  const codes = value.split(',').map((code) => code.trim()).filter(Boolean);
  if (!codes.length || new Set(codes).size !== codes.length) throw new InputError('Give one or more different language codes, such as en,ar.');
  return codes.map((code) => {
    try {
      const label = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
      return { code, label: label[0].toLocaleUpperCase(code) + label.slice(1) };
    } catch {
      throw new InputError(`Not a language code: ${code}`);
    }
  });
}

/** `acme-studio` → `Acme Studio` @param {string} target */
export const nameFrom = (target) =>
  path.basename(target).split(/[._-]+/).filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

/** The parts of the site that depend on the database. @param {Database} db @param {string} databaseName */
function databaseParts(db, databaseName) {
  if (db === 'postgres') {
    return {
      adapter: 'postgresAdapter',
      url: 'env.DATABASE_URL',
      env: `postgres://postgres:postgres@localhost:5432/${databaseName}`,
      example: `# The Postgres server.
DATABASE_URL=postgres://user:password@localhost:5432/${databaseName}
# Keep uploads on a persistent disk, and back them up together with the database.`,
      readme: 'Postgres, at `DATABASE_URL` in `.env`. The server must be running, with that database created'
    };
  }
  return {
    adapter: 'sqliteAdapter',
    url: "env.DATABASE_URL ?? 'file:.data/site.db'",
    env: 'file:.data/site.db',
    example: `# Keep both on a persistent disk, and back them up together.
DATABASE_URL=file:.data/site.db`,
    readme: 'SQLite, in the file `.data/site.db`'
  };
}

/**
 * Write a new site.
 * @param {Object} options
 * @param {string} options.target  from checkDir
 * @param {string} options.name  the site's name, as visitors see it
 * @param {{ code: string, label: string }[]} options.locales  from checkLocales
 * @param {Database} options.db
 * @param {string} options.email  the first administrator's
 * @param {Manager} options.manager
 * @param {Record<string, string>} [options.versions]  for tests
 * @returns {{ databaseName: string, steps: string[] }} `steps`: the commands to run in the site
 */
export function createSite({ target, name, locales, db, email, manager, versions = VERSIONS }) {
  const slug = path.basename(target);
  const databaseName = slug.replace(/[^a-z0-9]+/g, '_');
  // Run from a Gluon checkout, the versions are `workspace:^`, which only works inside it, with pnpm.
  const inWorkspace = versions['gluon-cms'].startsWith('workspace:');
  if (inWorkspace) manager = 'pnpm';
  const { run, exec } = MANAGERS[manager];
  const apps = fileURLToPath(new URL('../../../apps', import.meta.url));
  if (inWorkspace && path.dirname(target) !== path.resolve(apps)) {
    throw new InputError(`Run from the Gluon checkout, this makes sites in ${path.resolve(apps)} only: elsewhere they need the published packages.`);
  }

  mkdirSync(target, { recursive: true });
  cpSync(TEMPLATE, target, { recursive: true });
  // npm leaves out or renames files with these names when it publishes, so the template has others.
  renameSync(path.join(target, 'gitignore'), path.join(target, '.gitignore'));
  renameSync(path.join(target, 'env.example'), path.join(target, '.env.example'));

  const write = (/** @type {string} */ file, /** @type {string} */ text) => writeFileSync(path.join(target, file), text);
  const js = (/** @type {string} */ text) => `'${text.replace(/[\\']/g, '\\$&')}'`;
  const parts = databaseParts(db, databaseName);
  const adapter = `@gluon-cms/db-${db}`;
  // The template is written for pnpm.
  const commands = { 'pnpm gluon': `${exec} gluon`, 'pnpm ': `${run} ` };

  /** @type {Record<string, Record<string, string>>} */
  const replacements = {
    'cms.config.js': { __DB_ADAPTER__: parts.adapter, __DB_PACKAGE__: adapter, __DB_URL__: parts.url },
    '.env.example': { ...commands, __DATABASE_ENV__: parts.example },
    'README.md': {
      ...commands,
      __DATABASE__: parts.readme,
      __DOCS__: 'https://github.com/jaytiks/Gluon-CMS/tree/main/docs#readme',
      __SITE_NAME__: name
    },
    'vite.config.js': commands,
    'src/lib/locales.js': {
      __LOCALES__: `[\n${locales.map((l) => `  { code: ${js(l.code)}, label: ${js(l.label)} }`).join(',\n')}\n]`,
      "'__DEFAULT_LOCALE__'": js(locales[0].code)
    },
    'scripts/seed.js': { ...commands, __SITE_NAME_JSON__: js(name) }
  };
  for (const [file, pairs] of Object.entries(replacements)) {
    let text = readFileSync(path.join(target, file), 'utf8');
    for (const [from, to] of Object.entries(pairs)) text = text.replaceAll(from, () => to);
    write(file, text);
  }

  // Development values, for this computer only: .env is not committed.
  const random = () => randomBytes(32).toString('base64url');
  write(
    '.env',
    `# Development only. See .env.example.
GLUON_SECRET=${random()}
DATABASE_URL=${parts.env}
UPLOADS_DIR=.data/uploads
SEED_ADMIN_EMAIL=${email}
SEED_ADMIN_PASSWORD=${random().slice(0, 24)}
`
  );

  const pick = (/** @type {string[]} */ names) => Object.fromEntries(names.map((n) => [n, versions[n]]));
  write(
    'package.json',
    `${JSON.stringify(
      {
        name: slug,
        version: '0.0.1',
        private: true,
        type: 'module',
        engines: { node: '>=22' },
        imports: { '#lib/*': './src/lib/*' },
        scripts: {
          dev: 'vite dev',
          build: 'vite build',
          start: 'gluon start',
          seed: 'node scripts/seed.js',
          gluon: 'gluon',
          types: 'gluon generate:types',
          check: 'svelte-kit sync && svelte-check --tsconfig ./tsconfig.json --fail-on-warnings'
        },
        dependencies: pick([adapter, 'gluon-cms', 'sharp']),
        devDependencies: pick(['@sveltejs/adapter-node', '@sveltejs/kit', '@sveltejs/vite-plugin-svelte', 'svelte', 'svelte-check', 'typescript', 'vite']),
        ...(manager === 'npm' && !inWorkspace ? { overrides: { '@esbuild-kit/core-utils': { esbuild: ESBUILD } } } : {})
      },
      null,
      2
    )}\n`
  );
  if (manager === 'pnpm' && !inWorkspace) {
    write(
      'pnpm-workspace.yaml',
      `packages:
  - .
${db === 'sqlite' ? 'onlyBuiltDependencies:\n  - "@libsql/client"\n' : ''}overrides:
  # GHSA-67mh-4wv8-2f99: drizzle-kit pulls an old esbuild.
  "@esbuild-kit/core-utils>esbuild": "${ESBUILD}"
`
    );
  }

  return { databaseName, steps: [`${manager} install`, `${run} types`, `${run} seed`, `${run} dev`] };
}
