import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setLogOutput } from 'gluon-cms';
import { definePayments, testGateway } from '../src/index.js';
import { run } from '../src/cli.js';
import { makeCMS, testAdapter } from '../../gluon-cms/test/fixtures.js';
import { eventsOf, pendingPayment, stored } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '.tmp', `cli-${process.pid}`);
const CLI = path.join(here, '..', 'src', 'cli.js');
const DAY = 86_400_000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** @type {any} */
let site;
/** @type {string[]} */
let out;
let configs = 0;

/** The test gateway, passed off as a real one in test mode: without a real one, reconcile exits with 1. */
const realGateway = () => ({ ...testGateway(), testOnly: undefined });

/**
 * A site whose cms.config.js a command can load: it uses the same database and test gateway, and
 * `opened` counts how often the database was opened and closed.
 */
async function setup(over = {}, config = {}) {
  const adapter = testAdapter();
  const opened = { init: 0, close: 0 };
  let db;
  /** Replaces methods of the database that commands open. @type {Record<string, any>} */
  const replaced = {};
  const shared = {
    ...adapter,
    init: async (args) => {
      opened.init++;
      db ??= await adapter.init(args);
      return { ...db, ...replaced, close: async () => void opened.close++ };
    }
  };
  const gateway = realGateway();
  const payments = definePayments({ gateways: () => [gateway], currencies: { AED: {} }, ...over });
  const options = { db: shared, collections: payments.collections, ...config };
  const cms = await makeCMS(options);
  const { ctx } = payments.connect(cms, { worker: false });
  Object.assign(globalThis, { cliTest: { payments, config: options } });
  const file = writeConfig('export const { payments, config } = globalThis.cliTest;\nexport default config;\n');
  site = { cms, ctx, gateway, control: gateway.control, opened, file, over: replaced, database: () => db, close: async () => (await cms.close(), await db.close()) };
  return site;
}

function writeConfig(text) {
  const file = `cms-${++configs}.config.js`;
  writeFileSync(path.join(dir, file), text);
  return file;
}
const cli = (...args) => run([...args, '--config', site.file], { cwd: dir, log: (m) => void out.push(m), env: {} });
const text = () => out.join('\n');

beforeEach(() => {
  out = [];
  mkdirSync(dir, { recursive: true });
  const write = (...args) => void out.push(args.map(String).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
});
afterEach(async () => {
  await site?.close();
  site = null;
  setLogOutput(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('reconcile', () => {
  test('0 when clean or only repaired, with what was found and no payer data', async () => {
    const { cms, control, gateway } = await setup();
    expect(await cli('reconcile')).toBe(0);
    expect(text()).toContain('No differences');
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    out = [];
    expect(await cli('reconcile')).toBe(0);
    expect((await stored(cms, id)).status).toBe('paid');
    for (const part of ['repaired-paid', id, ref, 'test', '1 checked', '1 repaired']) expect(text()).toContain(part);
    expect(text()).not.toMatch(/mariam|haddad|@/i);
    expect(gateway.control.calls.list).toBe(2);
  });

  test('says how many payments were looked at with each gateway, and its mode, also without differences', async () => {
    const live = { ...testGateway(), name: 'acme', mode: 'live', testOnly: undefined };
    const test = testGateway();
    await setup({ gateways: () => [live, test] });
    expect(await cli('reconcile')).toBe(0);
    expect(out).toContain('Checked 0 payments with acme (live).');
    expect(out).toContain('Checked 0 payments with test (test).');
    for (let i = 0; i < 2; i++) await pendingPayment({ ...site, gateway: test });
    await pendingPayment({ ...site, gateway: live });
    out = [];
    expect(await cli('reconcile')).toBe(0);
    expect(out).toContain('Checked 1 payment with acme (live).');
    expect(out).toContain('Checked 2 payments with test (test).');
    expect(text()).not.toContain('No real payments');
  });

  test('1 when a payment needs review, until it is resolved', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref, { amount: 1 });
    expect(await cli('reconcile')).toBe(1);
    expect(text()).toContain(`gluon-payments resolve --payment ${id} --reason amount-mismatch`);
    expect(await cli('reconcile')).toBe(1);
    out = [];
    expect(await cli('resolve', '--payment', id, '--reason', 'still-open')).toBe(1);
    expect(text()).toContain('amount-mismatch');
    expect((await stored(cms, id)).needsReview).toBe(true);
    out = [];
    expect(await cli('resolve', '--payment', id, '--reason', 'amount-mismatch')).toBe(0);
    expect(text()).toContain('amount-mismatch');
    expect(text()).toContain(id);
    expect(await stored(cms, id)).toMatchObject({ needsReview: false, reviewReason: null, reviewResolved: 'amount-mismatch' });
    expect((await eventsOf(cms, id)).at(-1).change).toBe('review resolved: amount-mismatch');
    expect(await cli('reconcile')).toBe(0);
    out = [];
    expect(await cli('resolve', '--payment', id, '--reason', 'amount-mismatch')).toBe(1);
    expect(text()).toContain('does not need review');
  });

  test.each([
    ['still open after the last check', 'still-open', () => {}],
    ['paid with a wrong amount', 'amount-mismatch', (control, ref) => control.pay(ref, { amount: 1 })]
  ])('1 for a payment older than the period that the background check flagged, %s, until it is resolved', async (_, reason, act) => {
    const { cms, control, gateway } = await setup();
    const { id, ref } = await pendingPayment(site);
    // At the gateway it is as old, so it is not in the list of these days.
    gateway.list = async function* () {};
    const at = (days) => new Date(Date.now() - days * DAY).toISOString();
    const entity = cms.model.collections.get('payments');
    await cms.adapter.updateIf({ entity, id, expect: { status: 'pending' }, values: { createdAt: at(20), expiresAt: at(19.9) } });
    act(control, ref);
    expect(await cli('reconcile')).toBe(0);
    expect(await cli('sync')).toBe(0);
    expect(await stored(cms, id)).toMatchObject({ needsReview: true, reviewReason: reason });
    for (let i = 0; i < 2; i++) {
      out = [];
      expect(await cli('reconcile')).toBe(1);
      expect(text()).toContain('1 to review');
      expect(text()).toContain(`gluon-payments resolve --payment ${id} --reason ${reason}`);
    }
    expect(await cli('resolve', '--payment', id, '--reason', reason)).toBe(0);
    expect(await cli('reconcile')).toBe(0);
  });

  test('the printed command has the --config and --env-file given, quoted if a shell needs it', async () => {
    const { control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref, { amount: 1 });
    writeFileSync(path.join(dir, "job's.env"), 'A=1\n');
    const command = `gluon-payments resolve --payment ${id} --reason amount-mismatch`;
    await cli('reconcile');
    expect(out.map((line) => line.trim())).toContain(`Once dealt with: ${command} --config ${site.file}`);
    out = [];
    await cli('reconcile', '--env-file', "job's.env");
    expect(text()).toContain(`${command} --config ${site.file} --env-file 'job'\\''s.env'`);
    const spaced = 'my config.mjs';
    writeFileSync(path.join(dir, spaced), `export { default, payments } from ${JSON.stringify(`./${site.file}`)};\n`);
    out = [];
    await run(['reconcile', '--config', spaced], { cwd: dir, log: (m) => void out.push(m), env: {} });
    expect(text()).toContain(`${command} --config 'my config.mjs'`);
  });

  test('1 for a payment that is missing here, and for a gateway error', async () => {
    const { gateway } = await setup();
    gateway.list = async function* () {
      yield { ref: 'r1', paymentId: 'gone', site: 'default', state: 'paid', amount: 100, currency: 'AED' };
    };
    expect(await cli('reconcile')).toBe(1);
    expect(text()).toContain('unknown-here');
    out = [];
    gateway.list = () => {
      throw new Error('sk_live_123 mariam@example.com');
    };
    expect(await cli('reconcile')).toBe(1);
    expect(text()).toContain('gateway-error');
    expect(text()).not.toMatch(/sk_live|mariam/);
  });

  test('says what could not be compared', async () => {
    const { gateway } = await setup();
    delete gateway.list;
    await pendingPayment(site, { gateway: 'old' });
    expect(await cli('reconcile')).toBe(0);
    expect(text()).toContain('old (test): 1 payment');
    expect(text()).toMatch(/test .*no list/);
    expect(text()).toContain('No differences');
    out = [];
    for (let i = 0; i < 2; i++) await pendingPayment(site, { gateway: 'old', mode: 'live' });
    expect(await cli('reconcile')).toBe(1);
    expect(text()).toContain('old (live): 2 payments, because the site has no gateway "old"');
    expect(text()).not.toContain('No differences');
  });

  test('1 with the findings first when the run cannot be saved', async () => {
    const { control, database } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const { create } = database();
    site.over.create = async (args) => {
      if (args.entity.slug === 'payment-reconciliations') throw new Error('disk full');
      return create(args);
    };
    expect(await cli('reconcile')).toBe(1);
    expect(text()).toContain(id);
    expect(text().indexOf('repaired-paid')).toBeLessThan(text().indexOf('could not be saved'));
    expect(text()).not.toContain('Saved as');
  });

  test('the last 3 days by default; --to is part of the period', async () => {
    const { gateway } = await setup();
    const list = vi.spyOn(gateway, 'list');
    const today = Date.parse(day(Date.now()));
    const asked = () => {
      const { from, to } = /** @type {any} */ (list.mock.lastCall[0]);
      return [from.toISOString(), to.toISOString()];
    };
    const iso = (ms) => new Date(ms).toISOString();
    await cli('reconcile');
    expect(asked()).toEqual([iso(today - 2 * DAY), iso(today + DAY)]);
    await cli('reconcile', '--from', '2026-12-01', '--to', '2026-12-31');
    expect(asked()).toEqual(['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
    await cli('reconcile', '--from', '2026-02-28', '--to', '2026-02-28');
    expect(asked()).toEqual(['2026-02-28T00:00:00.000Z', '2026-03-01T00:00:00.000Z']);
    await cli('reconcile', '--to', '2026-03-01');
    expect(asked()).toEqual(['2026-02-27T00:00:00.000Z', '2026-03-02T00:00:00.000Z']);
    await cli('reconcile', '--from', day(today - 10 * DAY));
    expect(asked()).toEqual([iso(today - 10 * DAY), iso(today + DAY)]);
  });

  test.each([
    [['--from', '2026-02-30'], '--from'],
    [['--to', '2026-13-01'], '--to'],
    [['--to', '01/12/2026'], '--to'],
    [['--from', '2026-12-1'], '--from'],
    [['--from', '2026-12-02', '--to', '2026-12-01'], 'after'],
    [['--from', '2999-01-01'], 'after']
  ])('refuses the dates %j before anything is opened', async (args, message) => {
    const { opened } = await setup();
    expect(await cli('reconcile', ...args)).toBe(1);
    expect(text()).toContain(message);
    expect(opened.init).toBe(1);
  });
});

describe('without a gateway that takes money', () => {
  test.each([
    ['only one for tests', () => [testGateway()], 'test (test)'],
    ['none', () => [], 'no payment gateway']
  ])('%s: reconcile and sync warn, and only reconcile exits with 1', async (_name, gateways, said) => {
    await setup({ gateways });
    for (const [command, code] of [['reconcile', 1], ['sync', 0]]) {
      out = [];
      expect(await cli(command)).toBe(code);
      expect(text()).toContain(said);
      expect(text()).toMatch(/WARNING: No real payments were looked at.*NODE_ENV/);
    }
  });

  test('a real gateway in test mode is no reason for the warning', async () => {
    await setup({ gateways: () => [{ ...testGateway(), name: 'acme', testOnly: undefined }] });
    for (const command of ['reconcile', 'sync']) {
      out = [];
      expect(await cli(command)).toBe(0);
      expect(text()).toContain('acme (test)');
      expect(text()).not.toContain('WARNING');
    }
  });
});

describe('sync', () => {
  test('makes one background check', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await pendingPayment(site, { nextCheckAt: new Date(Date.now() - 1000).toISOString() });
    control.pay(ref);
    expect(await cli('sync')).toBe(0);
    expect(text()).toContain('1 checked');
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('1 when a check failed', async () => {
    const { control } = await setup();
    await pendingPayment(site, { nextCheckAt: new Date(Date.now() - 1000).toISOString() });
    control.failNext('fetch');
    expect(await cli('sync')).toBe(1);
    expect(text()).toContain('1 failed');
  });

  test('1 when a receipt has finally failed, 0 when it is tried again', async () => {
    const send = async () => {
      throw new Error('refused');
    };
    await setup({}, { email: { send, from: 'aid@example.com' } });
    const receipt = { status: 'paid', nextCheckAt: null, receiptStatus: 'pending', receiptNextAt: new Date(Date.now() - 1000).toISOString() };
    await pendingPayment(site, receipt);
    expect(await cli('sync')).toBe(0);
    await pendingPayment(site, { ...receipt, receiptAttempts: 4 });
    out = [];
    expect(await cli('sync')).toBe(1);
    expect(text()).toContain('1 receipt failed');
    expect(text()).toContain(`gluon-payments receipt --payment <id> --config ${site.file}`);
    writeFileSync(path.join(dir, 'job.env'), 'A=1\n');
    await pendingPayment(site, { ...receipt, receiptAttempts: 4 });
    out = [];
    expect(await cli('sync', '--env-file', 'job.env')).toBe(1);
    expect(text()).toContain(`gluon-payments receipt --payment <id> --config ${site.file} --env-file job.env`);
  });

  test("does not print what the site's onPaid says", async () => {
    const { control } = await setup({
      onPaid: ({ payment }) => {
        throw new Error(`no stock for ${payment.payerName}\n${payment.payerEmail}`);
      }
    });
    const { id, ref } = await pendingPayment(site, { nextCheckAt: new Date(Date.now() - 1000).toISOString() });
    control.pay(ref);
    expect(await cli('sync')).toBe(1);
    expect(text()).toContain(id);
    expect(text()).not.toMatch(/mariam|haddad/i);
  });
});

describe('receipt', () => {
  test('queues it and says who sends it', async () => {
    const { cms } = await setup();
    const { id } = await pendingPayment(site, { status: 'paid', receiptStatus: 'failed', receiptNumber: 'R-2026-7K3M9QXD', receiptAttempts: 5 });
    expect(await cli('receipt', '--payment', id)).toBe(0);
    expect(text()).toContain('gluon-payments sync');
    expect(await stored(cms, id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 0 });
  });

  test('1 for an unpaid or unknown payment', async () => {
    await setup();
    const { id } = await pendingPayment(site);
    expect(await cli('receipt', '--payment', id)).toBe(1);
    expect(text()).toContain('not paid');
    expect(await cli('receipt', '--payment', 'nope')).toBe(1);
    expect(text()).toContain('not found');
  });
});

describe('the process', () => {
  test('waits for a receipt that a repair started before the database is closed', async () => {
    let closedDuring;
    const send = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      closedDuring = site.opened.close;
    });
    const { cms, control } = await setup({}, { email: { send, from: 'aid@example.com' } });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    expect(await cli('reconcile')).toBe(0);
    expect(closedDuring).toBe(0);
    expect(site.opened.close).toBe(1);
    expect((await stored(cms, id)).receiptStatus).toBe('sent');
  });

  test('closes everything after an error too', async () => {
    const { opened } = await setup({
      gateways: ({ env }) => {
        if (!site) return [testGateway()];
        throw new Error(`no secret in ${Object.keys(env).length} variables`);
      }
    });
    await expect(cli('sync')).rejects.toThrow('no secret');
    expect(opened).toEqual({ init: 2, close: 1 });
  });

  test.each([
    [[], 'Usage'],
    [['bogus'], 'Unknown command'],
    [['reconcile', '--jason'], '--jason'],
    [['reconcile', 'now'], 'now'],
    [['sync', '--from', '2026-12-01'], '--from'],
    [['reconcile', '--payment', 'x'], '--payment'],
    [['receipt'], '--payment'],
    [['resolve', '--reason', 'amount-mismatch'], '--payment'],
    [['resolve', '--payment', '', '--reason', 'amount-mismatch'], '--payment'],
    [['resolve', '--payment', 'x'], '--reason'],
    [['receipt', '--payment', 'x', '--reason', 'y'], '--reason']
  ])('%j is a usage error', async (args, message) => {
    const log = (m) => void out.push(m);
    expect(await run(args, { cwd: dir, log, env: {} })).toBe(1);
    expect(text()).toContain(message);
  });

  test('--help is not an error', async () => {
    expect(await run(['--help'], { cwd: dir, log: (m) => void out.push(m), env: {} })).toBe(0);
    for (const word of ['reconcile', 'sync', 'receipt', 'resolve', '--env-file', '--config']) expect(text()).toContain(word);
  });

  test('a config that is missing, or has no payments', async () => {
    site = null;
    const io = { cwd: dir, log: (m) => void out.push(m), env: {} };
    expect(await run(['sync'], io)).toBe(1);
    expect(text()).toContain('Config file not found');
    const file = writeConfig('export default {};\n');
    expect(await run(['sync', '--config', file], io)).toBe(1);
    expect(text()).toContain('export const payments');
  });

  test('the installed command: exit codes, --env-file and a real database file', () => {
    const src = (p) => JSON.stringify(pathToFileURL(path.join(here, '..', '..', p)).href);
    const file = writeConfig(`
      import { sqliteAdapter } from ${src('db-sqlite/src/index.js')};
      import { definePayments, testGateway } from ${src('payments/src/index.js')};
      export const payments = definePayments({
        gateways: ({ env }) => {
          if (env.KEY !== 'from-the-file') throw new Error('The key is missing. password=hunter22');
          return [{ ...testGateway(), testOnly: false }];
        },
        currencies: { AED: {} }
      });
      export default { db: sqliteAdapter({ url: 'file:./site.db', push: true }), collections: payments.collections };
    `);
    writeFileSync(path.join(dir, 'job.env'), 'KEY=from-the-file\n');
    // npm links the command to the script on Linux and macOS. On Windows it writes a .cmd file that
    // runs the script itself, and making a link needs Developer Mode.
    const bin = process.platform === 'win32' ? CLI : path.join(dir, 'gluon-payments');
    if (bin !== CLI) symlinkSync(CLI, bin);
    const exec = (...args) => spawnSync(process.execPath, [bin, ...args, '--config', file], { cwd: dir, encoding: 'utf8' });
    const ok = exec('reconcile', '--env-file', 'job.env');
    expect(ok).toMatchObject({ status: 0, stderr: '' });
    expect(ok.stdout).toContain('No differences');
    const failed = exec('reconcile');
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('The key is missing');
    expect(failed.stderr).not.toContain('hunter22');
    expect(exec('bogus').status).toBe(1);
  });
});
