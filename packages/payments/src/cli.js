#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GluonError, createCMS, redact, withConfigFile } from 'gluon-cms';
import { queueReceipt } from './receipts.js';
import { reconcile, resolveReview } from './reconcile.js';

const HELP = `Gluon payments

Usage: gluon-payments <command> [options]

Commands:
  reconcile               Compare payments with the gateways and repair what was missed. Also names the
                          payments of other days that need review. Exit code 1 when something needs a
                          person, a live payment could not be compared, or no gateway takes money.
      --from <date>         First day, as YYYY-MM-DD in UTC (default: 2 days before --to)
      --to <date>           Last day (default: today)
  sync                    Check the payments and send the receipts that are due, once, as a running
                          site does every minute. Exit code 1 when a check failed, or a
                          receipt that is not tried again.
  receipt                 Queue the receipt of a paid payment again
      --payment <id>        The payment (required)
  resolve                 A person has dealt with a payment that needed review: clear the flag. The
                          same reason is not raised again.
      --payment <id>        The payment (required)
      --reason <reason>     What was dealt with, as reconcile names it (required). Nothing changes if
                            the payment needs review for another reason.

Options:
  --config <file>         Config file, with \`export const payments\` (default: cms.config.js)
  --env-file <file>       Environment file to load if present (default: .env)
  -h, --help              Show this help
`;

const DAY = 86_400_000;

/** The options of each command, beside those that all have. @type {Record<string, string[]>} */
const COMMANDS = { reconcile: ['from', 'to'], sync: [], receipt: ['payment'], resolve: ['payment', 'reason'] };
const COMMON = ['config', 'env-file', 'help'];

/** What is wrong with the arguments. */
class UsageError extends Error {}

/**
 * Run the command line. Exported so tests can call it without spawning a process.
 * @param {string[]} argv
 * @param {{ cwd?: string, log?: (msg: string) => void, env?: Record<string, string | undefined> }} [io]
 * @returns {Promise<number>} exit code
 */
export async function run(argv, io = {}) {
  const log = io.log ?? ((m) => console.log(m));
  let args;
  try {
    args = readArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    log(`${err.message}\nSee gluon-payments --help.`);
    return 1;
  }
  if (!args) {
    log(HELP);
    // Nothing asked for is a mistake, unless it was the help.
    return argv.length ? 0 : 1;
  }
  const { command, values, period } = args;
  const config = values.config ?? 'cms.config.js';

  return withConfigFile({ config, envFile: values['env-file'] }, { ...io, log }, async ({ module, env }) => {
    const { payments } = module;
    if (typeof payments?.connect !== 'function') {
      log(`${config} has no payments. It needs: export const payments = definePayments({ … }).`);
      return 1;
    }
    const cms = await createCMS(module.default, { env, cli: true });
    try {
      const pay = payments.connect(cms, { worker: false });
      try {
        if (command === 'reconcile') return await reconcileCommand(pay, period, sameSite(values), log);
        if (command === 'sync') return await syncCommand(pay, sameSite(values), log);
        if (command === 'receipt') return await receiptCommand(pay, values.payment, log);
        return await resolveCommand(pay, values, log);
      } catch (err) {
        // Such as an unknown payment: said plainly, without a stack trace.
        if (!(err instanceof GluonError)) throw err;
        log(err.message);
        return 1;
      } finally {
        await pay.close();
      }
    } finally {
      // Waits for the receipts that a repair has started to send.
      await cms.close();
    }
  });
}

/**
 * @param {string[]} argv
 * @returns {{ command: string, values: Record<string, any>, period: { from: Date, to: Date } } | null} null: show the help
 */
function readArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        'env-file': { type: 'string' },
        from: { type: 'string' },
        to: { type: 'string' },
        payment: { type: 'string' },
        reason: { type: 'string' },
        help: { type: 'boolean', short: 'h' }
      }
    });
  } catch (err) {
    throw new UsageError(/** @type {Error} */ (err).message);
  }
  /** @type {Record<string, any>} */
  const values = parsed.values;
  const [command, ...rest] = parsed.positionals;
  if (values.help || !argv.length) return null;
  if (!command) throw new UsageError('Name a command.');
  if (!Object.hasOwn(COMMANDS, command)) throw new UsageError(`Unknown command "${command}".`);
  if (rest.length) throw new UsageError(`Unknown argument "${rest[0]}".`);
  const allowed = [...COMMON, ...COMMANDS[command]];
  for (const name of Object.keys(values)) if (!allowed.includes(name)) throw new UsageError(`${command} has no option --${name}.`);
  for (const name of ['payment', 'reason']) {
    if (allowed.includes(name) && !values[name]) throw new UsageError(`${command} needs --${name} <${name === 'payment' ? 'id' : name}>.`);
  }
  return { command, values, period: readPeriod(values) };
}

/**
 * The days from `from` to `to`, both included, as the times they begin and end.
 * @param {{ from?: string, to?: string }} values
 */
function readPeriod({ from, to }) {
  const last = to === undefined ? Math.floor(Date.now() / DAY) * DAY : readDate('to', to);
  const first = from === undefined ? last - 2 * DAY : readDate('from', from);
  if (first > last) throw new UsageError(`--from is after ${to === undefined ? 'today' : '--to'}.`);
  return { from: new Date(first), to: new Date(last + DAY) };
}

/** @param {string} name @param {string} text @returns {number} when that day begins, in UTC */
function readDate(name, text) {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN;
  // Date.parse can take a day too many for the next month's first.
  if (Number.isNaN(time) || dayOf(time) !== text) throw new UsageError(`--${name} must be a date that exists, as YYYY-MM-DD.`);
  return time;
}

const dayOf = (/** @type {number} */ time) => new Date(time).toISOString().slice(0, 10);

/** @typedef {import('./define.js').Pay & { gateways: Map<string, any>, ctx: import('./store.js').Ctx }} Connected */
/** @typedef {(msg: string) => void} Log */

/**
 * The options that make another command use the same site, to be copied into a shell.
 * @param {Record<string, any>} values
 */
const sameSite = (values) =>
  ['config', 'env-file']
    .filter((name) => values[name] !== undefined)
    .map((name) => ` --${name} ${shellQuote(values[name])}`)
    .join('');

const shellQuote = (/** @type {string} */ text) => (/^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);

const withMode = (/** @type {import('./gateways/http.js').Gateway} */ { name, mode }) => `${name} (${mode})`;

/**
 * A command that runs without the site's own variables finds an empty database and the test
 * gateway, and then nothing is wrong. So it says that this proves nothing.
 * @param {Map<string, any>} gateways @param {Log} log
 * @returns {boolean} whether there is a real gateway
 */
function warnIfNoneIsReal(gateways, log) {
  if ([...gateways.values()].some(({ testOnly }) => !testOnly)) return true;
  log(
    `WARNING: No real payments were looked at: there is ${gateways.size ? 'only a gateway for tests' : 'no payment gateway'}. ` +
      "On a live site, run this with the site's own variables, such as NODE_ENV, DATABASE_URL and the keys of the gateway (--env-file <file>)."
  );
  return false;
}

/** @param {Connected} pay @param {{ from: Date, to: Date }} period @param {string} siteOptions  of the command to print @param {Log} log */
async function reconcileCommand({ ctx, gateways }, period, siteOptions, log) {
  const { id, checked, checkedWith, repaired, needsReview, uncompared, differences, unchecked, saveError } = await reconcile(ctx, period);
  log(`Payments from ${dayOf(period.from.getTime())} to ${dayOf(period.to.getTime() - 1)} (UTC): ${checked} checked, ${repaired} repaired, ${needsReview} to review.`);
  for (const gateway of gateways.values()) {
    const count = checkedWith[gateway.name];
    log(`Checked ${count} payment${count === 1 ? '' : 's'} with ${withMode(gateway)}.`);
  }
  const real = warnIfNoneIsReal(gateways, log);
  for (const { type, reason, paymentId, ref, gateway, detail } of differences) {
    const about = [gateway, paymentId && `payment ${paymentId}`, ref && `reference ${ref}`].filter(Boolean).join(', ');
    log(`  ${type}${about && ` (${about})`}: ${detail}`);
    if (reason) log(`    Once dealt with: gluon-payments resolve --payment ${paymentId} --reason ${reason}${siteOptions}`);
  }
  if (!differences.length && !uncompared) log('No differences.');
  for (const name of unchecked) {
    log(
      gateways.has(name)
        ? `Not compared: ${name} gives no list of its payments, so any that are missing from Gluon could not be found.`
        : `Not compared: ${name}.`
    );
  }
  log(id ? `Saved as reconciliation ${id}.` : `This run could not be saved: ${saveError}`);
  return !real || !id || needsReview || uncompared || differences.some(({ type }) => type === 'unknown-here' || type === 'gateway-error') ? 1 : 0;
}

/** @param {Connected} pay @param {string} siteOptions  of the command to print @param {Log} log */
async function syncCommand(pay, siteOptions, log) {
  if (pay.gateways.size) log(`Payment gateways: ${[...pay.gateways.values()].map(withMode).join(', ')}.`);
  warnIfNoneIsReal(pay.gateways, log);
  const { checked, receipts, errors, receiptsFailed } = await pay.runOnce();
  log(`${checked} checked, ${errors} failed, ${receipts} receipt${receipts === 1 ? '' : 's'} sent.`);
  if (receiptsFailed) {
    log(`${receiptsFailed} receipt${receiptsFailed === 1 ? '' : 's'} failed and will not be tried again. To queue one: gluon-payments receipt --payment <id>${siteOptions}`);
  }
  return errors || receiptsFailed ? 1 : 0;
}

/** @param {Connected} pay @param {string} id @param {Log} log */
async function receiptCommand({ ctx }, id, log) {
  await queueReceipt(ctx, id);
  log(`The receipt of payment ${id} is queued. A running site sends it within a minute, or: gluon-payments sync`);
  return 0;
}

/** @param {Connected} pay @param {Record<string, any>} values @param {Log} log */
async function resolveCommand({ ctx }, { payment: id, reason }, log) {
  const now = await resolveReview(ctx, id, reason);
  if (now.resolved) log(`Resolved: payment ${id} no longer needs review (${reason}).`);
  else if (now.reason) log(`Nothing was changed: payment ${id} now needs review for another reason, ${now.reason}.`);
  else log(`Payment ${id} does not need review, so nothing was changed.`);
  return now.resolved ? 0 : 1;
}

// Through npm's bin link, argv[1] is a symlink: compare real paths.
const invokedDirectly =
  process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (invokedDirectly) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(redact(err?.message ?? err));
      process.exit(1);
    }
  );
}
