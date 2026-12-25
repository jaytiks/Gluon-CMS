import { pay } from '#lib/server/payments.js';
import { asLocale } from '#lib/site.js';

// Each payer comes back to their own address.
export const prerender = false;

export async function load(event) {
  return { payment: await pay.fromReturn(event), locale: asLocale(event.locals.locale) };
}
