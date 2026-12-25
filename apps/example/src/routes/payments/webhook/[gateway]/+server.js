import { pay } from '#lib/server/payments.js';

/** Where gateways send their webhooks, such as /payments/webhook/stripe. @param {import('@sveltejs/kit').RequestEvent} event */
export const POST = (event) => pay.webhook(event);
