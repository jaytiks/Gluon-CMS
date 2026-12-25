#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createCMS } from '../local-api.js';
import { sanitizeConfig } from '../config/sanitize.js';
import { generateTypes } from '../typegen/generate.js';
import { commandEnv, withConfigFile } from './config-file.js';
import { createAdmin } from './create-admin.js';
import { BACKUP_COMMANDS, BACKUP_HELP, backupCommand } from '../backup/index.js';
import { UPLOADS_COMMANDS, UPLOADS_HELP, uploadsCommand } from '../uploads/commands.js';
import { sendTestEmail } from '../email/delivery.js';
import { redact } from '../logging/redact.js';
import { startSite } from '../refresh/start.js';

const HELP = `Gluon CMS

Usage: gluon <command> [options]

Commands:
  start                   Serve the built site and, with rebuild.inApp, update its static pages
                          when content changes. Reads no .env unless --env-file is given.
      --build <dir>         The adapter-node output (default: build)
  migrate                 Apply pending migrations
  migrate:create [name]   Write a migration for the changes in cms.config.js
      --rename <from:to>    A renamed column (table.old_column:new_column) or table
                            (old_table:new_table), so its data is kept. Repeatable.
      --accept-drops        Removed columns and tables really are removed (their data is deleted)
  migrate:status          List applied and pending migrations
  migrate:down            Roll back the last batch of migrations
  migrate:fresh           Drop every table and re-apply all migrations (not in production)
  generate:types          Write types for the collections and globals in cms.config.js
      --out <file>          Where (default: typescript.outputFile, or src/lib/cms-types.d.ts)
      --format <dts|jsdoc>  A TypeScript declaration file, or JSDoc @typedefs in a .js file
  create-admin            Create an administrator (how the first account is made in production)
      --email <email>       The account's email (required)
      --name <name>         Sets the collection's name field
      --data <json>         Other required fields, e.g. '{"team":"web"}'
      --additional          Allow it when accounts already exist
                            The password is asked for without echo, or read from stdin when
                            piped. It is never accepted as an argument.
  schedule:run            Carry out the planned publishes and unpublishes that are due, once
                          (for cron; exit code 1 if one failed for good)
  search:reindex [collection…]
                          Rebuild the search index (all searchable collections by default)
  email:test              Send a test message through config.email (exit code 1 if it fails)
      --to <address>        Who receives it
      --subject <text>      Subject (default: "Gluon CMS test email")

${BACKUP_HELP}${UPLOADS_HELP}
Options:
  --config <file>         Config file (default: cms.config.js)
  --env-file <file>       Environment file to load if present (default: .env)
  -h, --help              Show this help
`;

/** `start` has run a site: the app may still be finishing, so the process is left to end by itself. */
let served = false;

/**
 * Run the CLI. Exported so tests can call it without spawning a process.
 * @param {string[]} argv
 * @param {{ cwd?: string, log?: (msg: string) => void, env?: Record<string, string | undefined>, stdin?: any }} [io]
 * @returns {Promise<number>} exit code
 */
export async function run(argv, io = {}) {
  const log = io.log ?? ((m) => console.log(m));
  const cwd = io.cwd ?? process.cwd();
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'cms.config.js' },
      'env-file': { type: 'string' },
      build: { type: 'string', default: 'build' },
      rename: { type: 'string', multiple: true },
      'accept-drops': { type: 'boolean' },
      out: { type: 'string' },
      format: { type: 'string' },
      // create-admin (`password` is declared only so it can be refused with a clear message)
      email: { type: 'string' },
      name: { type: 'string' },
      data: { type: 'string' },
      additional: { type: 'boolean' },
      password: { type: 'string' },
      // backup, restore, backup:verify (src/backup)
      force: { type: 'boolean' },
      'no-encrypt': { type: 'boolean' },
      'allow-migration-mismatch': { type: 'boolean' },
      'scratch-url': { type: 'string' },
      'skip-remote-files': { type: 'boolean' },
      to: { type: 'string' },
      subject: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    log(HELP);
    return command || values.help ? 0 : 1;
  }

  // The built site has its own config. Like `node build`, `start` reads no environment file unless
  // asked to.
  if (command === 'start') return startCommand(path.resolve(cwd, values.build), commandEnv(values['env-file'] ?? null, io), log);

  return withConfigFile({ config: values.config, envFile: values['env-file'] }, { ...io, cwd, log }, async ({ module, env }) => {
    const config = module.default;
    // Types come from the config alone: no database needed.
    if (command === 'generate:types') return await generateTypesCommand(config, env, values, cwd, log);
    if (command === 'migrate:fresh' && env.NODE_ENV === 'production') {
      log('migrate:fresh deletes all data and is refused when NODE_ENV=production.');
      return 1;
    }
    // Email needs no database either.
    if (command === 'email:test') return await emailTestCommand(config, env, values, log);
    // Nor do the commands that only work with stored files.
    if (UPLOADS_COMMANDS.has(command)) return await uploadsCommand(command, rest, { rawConfig: config, env, cwd, log });
    if (BACKUP_COMMANDS.has(command)) {
      const open = () => createCMS(config, { env, push: false, checkMigrations: false, cli: true });
      return await backupCommand(command, rest, { rawConfig: config, createCMS: open, env, flags: values, cwd, log });
    }
    // These need the tables, so they open the database as the server would.
    const cms = ['create-admin', 'schedule:run', 'search:reindex'].includes(command)
      ? await createCMS(config, { env, cli: true })
      : await createCMS(config, { env, push: false, checkMigrations: false, cli: true });
    try {
      if (command === 'create-admin') {
        try {
          return await createAdmin(cms, values, { log, stdin: io.stdin });
        } finally {
          await cms.close();
        }
      }
      return await runCommand(cms, command, rest, env, log, values);
    } catch (err) {
      // Errors the developer can act on are reported plainly, without a stack trace.
      if (err?.gluonCode === 'ambiguous' || (command === 'search:reindex' && err?.status === 400) || /^(Invalid rename|Cannot rename)/.test(err?.message ?? '')) {
        log(err.message);
        return 1;
      }
      throw err;
    }
  });
}

/** `gluon start`: run the built site until its server closes. */
async function startCommand(buildDir, env, log) {
  served = true;
  try {
    await startSite({ buildDir, env });
    return 0;
  } catch (err) {
    if (err?.gluonCode !== 'no-build') throw err;
    log(err.message);
    return 1;
  }
}

/**
 * `gluon generate:types`: write the types file. Unchanged content is not rewritten, so file
 * watchers do not fire for nothing.
 */
async function generateTypesCommand(userConfig, env, flags, cwd, log) {
  const raw = typeof userConfig === 'function' ? await userConfig({ env }) : userConfig;
  const config = sanitizeConfig(raw, { env, building: true });
  const format = flags.format ?? config.typescript.format;
  if (format !== 'dts' && format !== 'jsdoc') {
    log('--format must be dts or jsdoc.');
    return 1;
  }
  const defaultFile = format === 'jsdoc' ? 'src/lib/cms-types.js' : 'src/lib/cms-types.d.ts';
  const file = path.resolve(cwd, flags.out ?? (format === config.typescript.format ? config.typescript.outputFile : defaultFile));
  const text = generateTypes(config, { format, source: path.relative(path.dirname(file), path.resolve(cwd, flags.config)) || 'cms.config.js' });
  const { readFile, writeFile, mkdir } = await import('node:fs/promises');
  const before = await readFile(file, 'utf8').catch(() => null);
  if (before === text) {
    log(`Types are up to date: ${path.relative(cwd, file)}`);
    return 0;
  }
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  log(`Wrote ${path.relative(cwd, file)} (${config.collections.length} collection(s), ${config.globals.length} global(s)).`);
  return 0;
}

/**
 * `gluon email:test --to you@example.com`: send one message through config.email and say
 * clearly whether it worked. Errors from the provider are shown with secrets removed.
 */
async function emailTestCommand(userConfig, env, flags, log) {
  const raw = typeof userConfig === 'function' ? await userConfig({ env }) : userConfig;
  const config = sanitizeConfig(raw, { env, building: true });
  if (!flags.to) {
    log('Usage: gluon email:test --to you@example.com [--subject "…"]');
    return 1;
  }
  log(`Sending a test email to ${flags.to}${config.email?.from ? ` from ${config.email.from}` : ''}…`);
  const result = await sendTestEmail(config, { to: flags.to, subject: flags.subject });
  if ('ms' in result) {
    log(`✓ Sent in ${result.ms} ms. The provider accepted the message: check the inbox (and the spam folder) of ${flags.to}.`);
    return 0;
  }
  log(`✗ The test email could not be sent: ${result.error}`);
  return 1;
}

async function runCommand(cms, command, rest, env, log, flags) {
  const migrator = cms.adapter.migrator;
  try {
    switch (command) {
      case 'schedule:run': {
        const { done, failed, retrying } = await cms.runSchedules();
        log(`Scheduled publishing: ${done} done, ${failed} failed, ${retrying} to be retried.`);
        return failed > 0 ? 1 : 0;
      }
      case 'search:reindex': {
        const { collections } = await cms.reindexSearch(rest.length ? { collections: rest } : {});
        const lines = Object.entries(collections).map(([slug, n]) => `  ${slug}: ${n} document(s)`);
        log(lines.length ? `Search index rebuilt:\n${lines.join('\n')}` : 'No collection has search: add search: true to one.');
        return 0;
      }
      case 'migrate': {
        const applied = await migrator.migrate({ cms });
        log(applied.length ? `Applied ${applied.length} migration(s):\n${applied.map((n) => `  ${n}`).join('\n')}` : 'Nothing to migrate.');
        return 0;
      }
      case 'migrate:create': {
        const created = await migrator.create(rest[0], { renames: flags.rename ?? [], acceptDrops: flags['accept-drops'] });
        log(created ? `Created migrations/${created.name}.js (${created.up.length} statement(s)). Review it, then run \`gluon migrate\`.` : 'No changes: the database schema already matches the config.');
        return 0;
      }
      case 'migrate:status': {
        const { applied, pending } = await migrator.status();
        log(`Applied (${applied.length}):${applied.map((n) => `\n  ✓ ${n}`).join('')}\nPending (${pending.length}):${pending.map((n) => `\n  • ${n}`).join('')}`);
        return 0;
      }
      case 'migrate:down': {
        const rolled = await migrator.down({ cms });
        log(rolled.length ? `Rolled back:\n${rolled.map((n) => `  ${n}`).join('\n')}` : 'Nothing to roll back.');
        return 0;
      }
      case 'migrate:fresh': {
        if (env.NODE_ENV === 'production') {
          log('migrate:fresh deletes all data and is refused when NODE_ENV=production.');
          return 1;
        }
        await cms.adapter.dropAll();
        const applied = await migrator.migrate({ cms });
        log(`Dropped all tables and applied ${applied.length} migration(s).`);
        return 0;
      }
      default:
        log(`Unknown command "${command}".\n\n${HELP}`);
        return 1;
    }
  } finally {
    await cms.close();
  }
}

// Through npm's bin link, argv[1] is a symlink: compare real paths.
const invokedDirectly =
  process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedDirectly) {
  run(process.argv.slice(2)).then(
    (code) => {
      if (!served) process.exit(code);
      // Only a failure is set, so a code the app set itself while stopping stays.
      if (code) process.exitCode = code;
    },
    (err) => {
      console.error(redact(err?.message ?? err));
      process.exit(1);
    }
  );
}
