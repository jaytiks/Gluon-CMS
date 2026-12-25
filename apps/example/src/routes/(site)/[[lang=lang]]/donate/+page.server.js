import { fail, redirect } from '@sveltejs/kit';
import { payments } from '../../../../../cms.config.js';
import { toFils } from '#lib/amount.js';
import { pay } from '#lib/server/payments.js';
import { asLocale, formatDirhams, localePath, texts } from '#lib/site.js';

// The form is answered on the server.
export const prerender = false;

const CURRENCY = 'AED';
/** The amounts offered, in dirhams. */
const AMOUNTS = ['50', '100', '250'];
const { min, max } = payments.options.currencies[CURRENCY];

export function load({ locals }) {
  const locale = asLocale(locals.locale);
  return { locale, amounts: AMOUNTS.map((value) => ({ value, label: formatDirhams(locale, Number(value)) })) };
}

/**
 * What to tell the visitor when a payment did not start. Null if it is not for them to know. Told
 * apart by status: in a built site, the errors of the payments package are not of the classes
 * that this file could import.
 * @param {any} err @param {'en' | 'ar'} locale
 */
function explain(err, locale) {
  const t = texts[locale];
  if (err?.status === 400) {
    const path = err.errors?.[0]?.path;
    if (path === 'amount') return { field: 'amount', message: t.amountRange(formatDirhams(locale, min / 100), formatDirhams(locale, max / 100)) };
    if (path === 'payer.email') return { field: 'email', message: t.emailInvalid };
    return null;
  }
  if (err?.status === 429) return { field: null, message: t.tooMany };
  return err?.status === 502 ? { field: null, message: t.donateError } : null;
}

export const actions = {
  default: async (event) => {
    const locale = asLocale(event.locals.locale);
    const form = await event.request.formData();
    const read = (/** @type {string} */ name) => String(form.get(name) ?? '').trim();
    const values = { choice: read('choice'), other: read('other'), name: read('name').slice(0, 200), email: read('email') };

    const amount = toFils(values.choice === 'other' ? values.other : values.choice);
    if (amount === null) return fail(400, { values, error: { field: 'amount', message: texts[locale].amountFormat } });

    let redirectTo;
    try {
      ({ redirectTo } = await pay.start({
        amount,
        currency: CURRENCY,
        purpose: 'donation',
        description: texts[locale].donation,
        payer: { name: values.name, email: values.email },
        locale,
        returnPath: localePath(locale, '/donate/thanks'),
        event
      }));
    } catch (err) {
      const error = explain(err, locale);
      if (!error) throw err;
      return fail(/** @type {any} */ (err).status, { values, error });
    }
    redirect(303, redirectTo);
  }
};
