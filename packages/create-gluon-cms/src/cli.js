import path from 'node:path';
import { parseArgs } from 'node:util';
import { DATABASES, InputError, checkDatabase, checkDir, checkLocales, createSite, detectManager, nameFrom } from './create.js';
import { Cancelled, createPrompt } from './prompt.js';

const HELP = `Create a SvelteKit site with Gluon CMS.

Usage: npm create gluon-cms [folder] [-- options]
       pnpm create gluon-cms [folder] [options]

It asks for what you leave out.

  --name <name>       The site's name, as visitors see it (default: from the folder)
  --locales <codes>   Language codes, the default first (default: en). Example: en,ar
  --db <database>     sqlite or postgres (default: sqlite)
  --email <email>     The first administrator's email (default: admin@example.test)
  -y, --yes           Ask nothing: use the defaults for what you leave out
  -h, --help          Show this help
`;

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, input?: any, output?: any, userAgent?: string, versions?: Record<string, string> }} [io]  for tests
 * @returns {Promise<number>} exit code
 */
export async function run(argv, io = {}) {
  const { cwd = process.cwd(), input = process.stdin, output = process.stdout, userAgent = process.env.npm_config_user_agent } = io;
  const say = (/** @type {string} */ text) => output.write(`${text}\n`);
  /** @type {ReturnType<typeof createPrompt> | undefined} */
  let prompt;
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: 'string' },
        locales: { type: 'string' },
        db: { type: 'string' },
        email: { type: 'string', default: 'admin@example.test' },
        yes: { type: 'boolean', short: 'y' },
        help: { type: 'boolean', short: 'h' }
      }
    });
    if (values.help) {
      say(HELP);
      return 0;
    }
    if (positionals.length > 1) throw new InputError(`One folder, please, not ${positionals.length}: ${positionals.join(' ')}`);
    // What was given is checked before the first question.
    const given = {
      target: positionals.length ? checkDir(positionals[0], cwd) : undefined,
      name: values.name?.trim() || undefined,
      locales: values.locales === undefined ? undefined : checkLocales(values.locales),
      db: values.db === undefined ? undefined : checkDatabase(values.db)
    };
    if (!/^[^\s@]+@[^\s@]+$/.test(values.email)) throw new InputError(`Not an email address: ${values.email}`);

    if (!values.yes && input.isTTY) prompt = createPrompt({ input, output });
    if (!prompt && !given.target) throw new InputError('Name the folder for the site, for example: npm create gluon-cms my-site');

    const target = given.target ?? (await prompt.text('Folder for the site', 'my-site', (dir) => checkDir(dir, cwd)));
    const name = given.name ?? (prompt ? await prompt.text('Name of the site', nameFrom(target), (text) => text) : nameFrom(target));
    const locales = given.locales ?? (prompt ? await prompt.text('Languages, the default first', 'en', checkLocales) : checkLocales('en'));
    const db = given.db ?? checkDatabase(prompt ? await prompt.choose('Which database should it use?', DATABASES) : 'sqlite');
    prompt?.close();

    const { databaseName, steps } = createSite({
      target, name, locales, db, email: values.email, manager: detectManager(userAgent), ...(io.versions ? { versions: io.versions } : {})
    });

    const folder = path.relative(cwd, target);
    say(`
Created ${name} in ${target}
Languages: ${locales.map((l) => `${l.code} (${l.label})`).join(', ')}
Database: ${db === 'postgres' ? `Postgres, database ${databaseName}` : 'SQLite, in .data/site.db'}
${
  db === 'postgres'
    ? `
First create the empty database ${databaseName} on your Postgres server, and correct DATABASE_URL in
.env if its user, password or address differ.
`
    : ''
}
Next:
${[...(folder ? [`cd ${/\s/.test(folder) ? `"${folder}"` : folder}`] : []), ...steps].map((step) => `  ${step}`).join('\n')}

Then sign in at /admin as ${values.email}, with the password from .env.`);
    return 0;
  } catch (err) {
    if (err instanceof Cancelled) {
      say('\nCancelled: nothing was created.');
      return 130;
    }
    // parseArgs explains a wrong option in its message.
    if (err instanceof InputError || String(/** @type {any} */ (err)?.code).startsWith('ERR_PARSE_ARGS')) {
      say(/** @type {Error} */ (err).message);
      return 1;
    }
    throw err;
  } finally {
    prompt?.close();
  }
}
