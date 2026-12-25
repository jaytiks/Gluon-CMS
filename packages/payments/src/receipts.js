import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { GluonError, logger } from 'gluon-cms';
import { formatAmount } from './currency.js';
import { PaymentsError, isTimeout } from './errors.js';
import { inTurn, insideTurn, loadPayment, savePayment, withoutHidden } from './store.js';
import { withTimeLimit } from './time-limit.js';

/** Receipts: their numbers, their text, and sending them by email. */

/** No characters that look alike: 0 and O, 1, I and L. */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

const MINUTE = 60_000;
/** The waits after each failed attempt but the last. */
const RETRIES = [1 * MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE];
const MAX_ATTEMPTS = RETRIES.length + 1;
/** How long a claimed receipt is left to the sender that claimed it. */
const CLAIM_MS = 10 * MINUTE;
/** The time `email.send` has, and `generateEmail` before it. */
const SEND_MS = 60_000;
/** Emails at a time. */
const PARALLEL = 5;
/** How long after its first receipt a run may start another, so that slow failures do not hold up the checks. */
const RUN_MS = 60_000;
/** Each lost save means that somebody else's succeeded, so this many in a row do not happen by chance. */
const MAX_SAVES = 20;
/** After a sent email whose save failed: more tries, and the pause before each. */
const SAVE_AGAIN = 3;
const SAVE_PAUSE_MS = 500;

/**
 * A new receipt number, such as `R-2026-7K3M9QXD`. Unique only once it is stored: the caller
 * tries another if the database refuses it.
 * @param {number} year
 */
export function receiptNumber(year) {
  let random = '';
  for (let i = 0; i < 8; i++) random += ALPHABET[randomInt(ALPHABET.length)];
  return `R-${year}-${random}`;
}

// --- the text ----------------------------------------------------------------------------------

const TEXTS = {
  en: {
    dir: 'ltr',
    subject: (/** @type {string} */ number, /** @type {string} */ from) => `Your receipt ${number}${from && ` from ${from}`}`,
    test: 'TEST: no money was taken.',
    thanks: 'We have received your payment. Thank you.',
    organization: 'Organization',
    number: 'Receipt number',
    date: 'Date',
    amount: 'Amount',
    purpose: 'Purpose',
    payer: 'Paid by',
    reference: 'Payment reference',
    note: 'This is a receipt for your payment, not a tax invoice.'
  },
  ar: {
    dir: 'rtl',
    subject: (/** @type {string} */ number, /** @type {string} */ from) => `إيصالك ${number}${from && ` من ${from}`}`,
    test: 'تجربة: لم يُسحب أي مبلغ.',
    thanks: 'لقد استلمنا دفعتك. شكرًا لك.',
    organization: 'الجهة',
    number: 'رقم الإيصال',
    date: 'التاريخ',
    amount: 'المبلغ',
    purpose: 'الغرض',
    payer: 'الدافع',
    reference: 'مرجع الدفع',
    note: 'هذا إيصال بدفعتك وليس فاتورة ضريبية.'
  }
};

/** The language part of a locale, or null if it is malformed. @param {unknown} locale */
function languageOf(locale) {
  try {
    return new Intl.Locale(String(locale)).language;
  } catch {
    return null;
  }
}

const ENTITIES = /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });
const escapeHtml = (/** @type {string} */ text) => text.replace(/[&<>"']/g, (c) => ENTITIES[c]);

/** Line breaks, and every other control character. */
const CONTROL = /[\p{Cc}\u2028\u2029]+/gu;
const oneLine = (/** @type {unknown} */ text) => String(text ?? '').replace(CONTROL, ' ').trim();

/**
 * The built-in email, in Arabic for Arabic locales and in English for all others.
 * @param {{ payment: Record<string, any>, organization?: string | null, locale?: string | null, timeZone?: string }} input
 *   timeZone: an IANA name, for the date
 * @returns {{ subject: string, text: string, html: string }}
 */
export function receiptEmail({ payment, organization, locale, timeZone = 'UTC' }) {
  const language = languageOf(locale) === 'ar' ? 'ar' : 'en';
  const t = TEXTS[language];
  const from = oneLine(organization);
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone, calendar: 'gregory', numberingSystem: 'latn' });
  const amount = formatAmount(payment.amount, payment.currency, language);

  /** @type {Array<[label: string, values: string[]]>} */
  const rows = [
    [t.organization, [from]],
    [t.number, [payment.receiptNumber]],
    [t.date, [date.format(new Date(payment.paidAt)), `(${timeZone})`]],
    // A sign such as "$" stands for several currencies.
    [t.amount, [amount, amount.includes(payment.currency) ? '' : `(${payment.currency})`]],
    // The description is written for the payer, in their language. The purpose can be a code word.
    [t.purpose, [oneLine(payment.description) || payment.purpose]],
    [t.payer, [payment.payerName, payment.payerEmail]],
    [t.reference, [payment.paymentRef ?? payment.gatewayRef]]
  ];
  const filled = rows
    .map(([label, values]) => ({ label, values: values.map(oneLine).filter(Boolean) }))
    .filter(({ values }) => values.length);

  const test = payment.mode === 'test' ? [t.test] : [];
  const paragraphs = [
    ...[...test, t.thanks].map(escapeHtml),
    filled
      .map(({ label, values }) => `<strong>${escapeHtml(label)}:</strong> ${values.map((v) => `<bdi>${escapeHtml(v)}</bdi>`).join(' ')}`)
      .join('<br>\n'),
    escapeHtml(t.note)
  ];
  return {
    subject: [...test, t.subject(oneLine(payment.receiptNumber), from)].join(' '),
    text: [...test, t.thanks, filled.map(({ label, values }) => `${label}: ${values.join(' ')}`).join('\n'), t.note].join('\n\n'),
    html: `<div lang="${language}" dir="${t.dir}">\n${paragraphs.map((p) => `<p>${p}</p>`).join('\n')}\n</div>`
  };
}

/** An error whose name says what is wrong, since only names are logged. */
const named = (/** @type {string} */ name, /** @type {string} */ message) => Object.assign(new Error(message), { name });

/** The organization's name in the payer's language, or the nearest there is. */
function organizationName(/** @type {Record<string, string>} */ names, /** @type {string} */ locale) {
  for (const key of [locale, languageOf(locale), 'en']) if (key && Object.hasOwn(names, key)) return names[key];
  return Object.values(names)[0] ?? null;
}

/**
 * @param {import('./store.js').Ctx} ctx @param {Record<string, any>} stored
 * @returns {Promise<{ subject: string, text?: string, html?: string }>}
 */
async function writeEmail(ctx, stored) {
  const { organization: names, generateEmail, timeZone } = ctx.options.receipts;
  const payment = withoutHidden(ctx, stored);
  const locale = payment.locale ?? 'en';
  const organization = organizationName(names, locale);
  if (!generateEmail) return receiptEmail({ payment, organization, locale, timeZone });

  const { subject, text, html } = (await generateEmail({ payment, organization, locale })) ?? {};
  const isText = (/** @type {unknown} */ v) => typeof v === 'string' && v.trim() !== '';
  const valid =
    isText(subject) && !/[\r\n\u2028\u2029]/.test(subject) && (text != null || html != null) && [text, html].every((v) => v == null || isText(v));
  if (!valid) {
    throw named('InvalidReceiptEmail', 'receipts.generateEmail must return a subject without line breaks, and text or html.');
  }
  return { subject, text: text ?? undefined, html: html ?? undefined };
}

// --- sending -----------------------------------------------------------------------------------

/** The name of an error only: mail errors often quote the recipient. */
const nameOf = (/** @type {unknown} */ err) => (err instanceof Error ? err.name : 'not an Error');

/** @param {string} id @param {string} what */
const logFailure = (id, what) => logger.error(`Gluon payments: the receipt of payment ${id} ${what}`);

/** Whether a receipt waits to be sent, or its sender has not come back in time. */
const isDue = (/** @type {Record<string, any>} */ p, /** @type {Date} */ now) =>
  p.status === 'paid' &&
  ['pending', 'sending'].includes(p.receiptStatus) &&
  Boolean(p.receiptNextAt) &&
  Date.parse(p.receiptNextAt) <= now.getTime();

/**
 * Change a payment's receipt. If somebody else saves the payment in between, it is read and
 * judged again.
 * @param {import('./store.js').Ctx} ctx
 * @param {string} id
 * @param {(payment: Record<string, any>) => Record<string, any> | null} decide  the new values, or null for no change
 * @returns {Promise<Record<string, any> | null>} the payment as saved, or null if it was not changed
 */
async function changeReceipt(ctx, id, decide) {
  for (let i = 0; i < MAX_SAVES; i++) {
    const payment = await loadPayment(ctx, id);
    const values = decide(payment);
    if (!values) return null;
    const saved = await savePayment(ctx, payment, values, { source: 'check' });
    if (saved) return saved;
  }
  throw named('TooManyChanges', `Payment ${id} was being changed by others, so its receipt was not saved.`);
}

/**
 * Send one receipt, if it is due and nobody else is sending it. The attempt counts from the claim
 * on, so that a crash cannot repeat for ever. Never throws: failures are logged.
 * @param {import('./store.js').Ctx} ctx
 * @param {string} id
 * @returns {Promise<{ sent: boolean, final?: boolean, timedOut?: boolean } | null>}
 *   final: it is not tried again; timedOut: the mail server, or `generateEmail`, did not answer;
 *   null: there was nothing to do
 */
export async function sendReceipt(ctx, id) {
  const { email } = ctx.cms.config;
  if (!email) return null;

  let claimed;
  try {
    claimed = await changeReceipt(ctx, id, (payment) => {
      const now = ctx.now();
      if (!isDue(payment, now)) return null;
      const attempts = payment.receiptAttempts ?? 0;
      // The last sender stopped before it could save how it went.
      if (attempts >= MAX_ATTEMPTS) return { receiptStatus: 'failed', receiptNextAt: null };
      return {
        receiptStatus: 'sending',
        receiptAttempts: attempts + 1,
        receiptNextAt: new Date(now.getTime() + CLAIM_MS).toISOString()
      };
    });
  } catch (err) {
    logFailure(id, `could not be claimed (${nameOf(err)}).`);
    return { sent: false };
  }
  if (!claimed) return null;
  if (claimed.receiptStatus === 'failed') {
    logFailure(id, 'has failed: the last attempt did not finish.');
    return { sent: false, final: true };
  }

  const attempt = claimed.receiptAttempts;
  const wait = RETRIES[attempt - 1];
  let sent = false;
  let timedOut = false;
  let final = false;
  try {
    const timeout = () => named('TimeoutError', 'The email took too long.');
    const message = await withTimeLimit(() => writeEmail(ctx, claimed), SEND_MS, timeout);
    await withTimeLimit(() => email.send({ to: claimed.payerEmail, from: email.from ?? undefined, ...message }), SEND_MS, timeout);
    sent = true;
  } catch (err) {
    timedOut = isTimeout(err);
    const next = wait ? `It is tried again in ${wait / MINUTE} min.` : 'It is not tried again.';
    logFailure(id, `could not be sent (${nameOf(err)}), attempt ${attempt} of ${MAX_ATTEMPTS}. ${next}`);
  }

  const save = () =>
    changeReceipt(ctx, id, (payment) => {
      const mine =
        payment.receiptStatus === 'sending' &&
        payment.receiptAttempts === attempt &&
        Date.parse(payment.receiptNextAt) === Date.parse(claimed.receiptNextAt);
      if (!mine) return null;
      if (sent) return { receiptStatus: 'sent', receiptNextAt: null };
      if (!wait) return { receiptStatus: 'failed', receiptNextAt: null };
      return { receiptStatus: 'pending', receiptNextAt: new Date(ctx.now().getTime() + wait).toISOString() };
    });
  for (let again = sent ? SAVE_AGAIN : 0; ; again--) {
    try {
      final = (await save())?.receiptStatus === 'failed';
      break;
    } catch (err) {
      // Not saved as sent, it would be sent a second time.
      if (again > 0) {
        await sleep(SAVE_PAUSE_MS);
        continue;
      }
      logFailure(id, `was ${sent ? 'sent' : 'not sent'}, but that could not be saved (${nameOf(err)}), so it may be sent again.`);
      break;
    }
  }
  return { sent, final, timedOut };
}

/**
 * Send the receipts that are due, the longest due first. Without `config.email` they stay queued.
 * No more are started after an email that takes too long, or a minute after the first one: a mail
 * server that hangs would hold up the background check for minutes. The rest wait for the next run.
 * @param {import('./store.js').Ctx} ctx
 * @param {{ limit?: number, stopped?: () => boolean }} [options]  stopped: true once no more may be started
 * @returns {Promise<{ sent: number, failed: number, final: number }>}
 *   failed: attempts, most of which are repeated; final: those among them that are not
 */
export async function sendDueReceipts(ctx, { limit = 50, stopped = () => false } = {}) {
  const { cms } = ctx;
  const result = { sent: 0, failed: 0, final: 0 };
  if (!cms.config.email) return result;

  const where = {
    status: { equals: 'paid' },
    receiptStatus: { in: ['pending', 'sending'] },
    receiptNextAt: { less_than_equal: ctx.now() }
  };
  const { docs } = await inTurn(cms, () =>
    cms.find({ collection: 'payments', where, sort: 'receiptNextAt', limit, depth: 0, overrideAccess: true })
  );
  const end = ctx.now().getTime() + RUN_MS;
  let hangs = false;
  const next = async () => {
    while (docs.length && !hangs && !stopped() && ctx.now().getTime() < end) {
      const outcome = await sendReceipt(ctx, docs.shift().id);
      if (!outcome) continue;
      if (outcome.timedOut) hangs = true;
      if (outcome.final) result.final++;
      result[outcome.sent ? 'sent' : 'failed']++;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, next));
  return result;
}

/**
 * Queue the receipt of a paid payment again, with the same number and all its attempts.
 * @param {import('./store.js').Ctx} ctx
 * @param {string} paymentId
 * @returns {Promise<void>}
 */
export async function queueReceipt(ctx, paymentId) {
  if (insideTurn(ctx.cms)) {
    throw new PaymentsError('inside-on-paid', 'A receipt cannot be queued inside onPaid, whose transaction is still open. Do it after onPaid.');
  }
  await changeReceipt(ctx, paymentId, (payment) => {
    const now = ctx.now();
    if (payment.status !== 'paid') throw new GluonError(`Payment ${paymentId} is not paid, so it has no receipt.`, 409);
    if (payment.receiptStatus === 'sending' && !isDue(payment, now)) {
      throw new GluonError(`The receipt of payment ${paymentId} is being sent right now. Try again in 10 minutes.`, 409);
    }
    return { receiptStatus: 'pending', receiptAttempts: 0, receiptNextAt: now.toISOString() };
  });
}

/**
 * At startup in production: say when receipts do not name the organization, and loudly when there
 * is no way to send them.
 * @param {any} cms
 * @param {Record<string, any>} options  the checked options of definePayments
 */
export function checkReceiptDelivery({ config, env }, { receipts }) {
  if (env.NODE_ENV !== 'production') return;
  if (!Object.keys(receipts.organization).length) {
    logger.warn("Gluon payments: payments.receipts.organization is not set, so receipts do not say who was paid. Set it, e.g. { en: 'Example Aid' }.");
  }
  if (config?.email) return;
  logger.warn(
    [
      '',
      '************************************************************************************',
      '* Gluon payments: NO EMAIL IS CONFIGURED (config.email), but NODE_ENV=production.',
      '* Receipts will NOT be sent: they stay queued until there is a way to send them.',
      '* Set config.email = { from, send } and check it with: npx gluon email:test --to …',
      '************************************************************************************',
      ''
    ].join('\n')
  );
}
