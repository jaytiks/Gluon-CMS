# @gluon-cms/payments

One-time payments, such as donations, for [Gluon CMS](https://www.npmjs.com/package/gluon-cms). The
payer pays on the payment gateway's own page, so card data never reaches your site. Gluon stores each
payment, confirms it with the gateway and sends a receipt.

It has an adapter for Stripe and a test gateway for development. You can write adapters for others.

> **Before you go live**
>
> - The Stripe adapter has only been tried against a stand-in, **not against Stripe itself**. Try it in
>   Stripe's test mode before you take money.
> - Use Postgres for live payments. SQLite is fine for development.
> - Set `NODE_ENV=production` on the live site. Without it, the configuration below serves the test
>   gateway to the public when `STRIPE_SECRET_KEY` is missing.

```bash
npm install @gluon-cms/payments
```

```js
// cms.config.js
import { defineConfig } from 'gluon-cms';
import { definePayments, testGateway } from '@gluon-cms/payments';
import { stripe } from '@gluon-cms/payments/stripe';

export const payments = definePayments({
  gateways: ({ env }) => [
    env.STRIPE_SECRET_KEY
      ? stripe({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '' })
      : testGateway()
  ],
  currencies: { AED: { min: 1000, max: 5_000_000 } }, // 10 to 50,000 AED
  site: 'example'
});

export default defineConfig(({ env }) => ({
  // …database, secret
  collections: [/* yours, */ ...payments.collections]
}));
```

Amounts are whole numbers in the currency's smallest unit: 1000 is 10.00 AED.

Next, create a migration, connect the payments to the CMS, and add the webhook and form routes. The
[payments guide](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/payments.md) has each step.

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
