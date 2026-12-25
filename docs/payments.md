# Payments

`@gluon-cms/payments` takes one-time payments, such as donations. The payer pays on the page of a
payment gateway, so card data never reaches your site. Gluon stores each payment, confirms it with
the gateway, sends a receipt, and shows where its records and the gateway's differ.

The package has an adapter for **Stripe** and a **test gateway** for development. Other gateways need
[an adapter](#writing-an-adapter).

> **Before you go live**
>
> - **The Stripe adapter has not been tried against Stripe itself**, only against a stand-in with
>   recorded answers. Do the [first tries in test mode](#first-tries-in-test-mode) before you take money.
> - **Use Postgres for live payments.** When several requests write at once, the current SQLite adapter
>   can fail or stall, and audit entries kept in the database can be lost. This is to be fixed in
>   `@gluon-cms/db-sqlite`. SQLite is fine for development.

[`apps/example`](../apps/example/README.md) has a donation page in English and Arabic that uses
everything here.

## Setup

In an app that has Gluon:

```bash
npm install @gluon-cms/payments
```

### 1. Configure it

```js
// cms.config.js
import { definePayments, testGateway } from '@gluon-cms/payments';
import { stripe } from '@gluon-cms/payments/stripe';

export const payments = definePayments({
  gateways: ({ env }) => [
    env.STRIPE_SECRET_KEY
      ? stripe({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '' })
      : testGateway()
  ],
  currencies: { AED: { min: 1000, max: 5_000_000 } },   // 10 to 50,000 AED
  site: 'example',
  receipts: { organization: { en: 'Example Aid', ar: 'مؤسسة المثال' }, timeZone: 'Asia/Dubai' }
});

export default defineConfig(({ env }) => ({
  // …
  collections: [/* yours */ ...payments.collections]
}));
```

Export it as `payments`: the `gluon-payments` command looks for that name.

Every amount is a whole number in the currency's **smallest unit**: 1000 is 10.00 AED, 1000 JPY or
1.000 KWD.

| Option | Default | |
|---|---|---|
| `gateways` | required | `({ env }) => [gateway]`. Called when the site starts, not when the config loads. |
| `currencies` | required | The currencies you take, each with an optional `min` and `max`. No amount can be over 2,147,483,647. |
| `site` | `'default'` | A name for this site. Set it when several sites share one gateway account, and keep it: after a change, `reconcile` no longer finds payments that were made under the old name and are missing from Gluon. |
| `receipts` | | See [Receipts](#receipts). |
| `access.read` | the `admin` role | `({ user }) => boolean`: who may read payments. |
| `onPaid` | | See [Doing something when a payment is paid](#doing-something-when-a-payment-is-paid). |
| `worker` | `true` | The [background check](#the-background-check). |
| `limits` | `{ max: 10, window: 600, perNetwork: 5 }` | See [Stolen cards](#stolen-cards). |

Then create a migration, and review and apply it as for [any schema change](cli.md#schema-changes):

```bash
pnpm exec gluon migrate:create payments
```

The admin panel gets a group **Payments** with the payments, their events and the reconciliations.
Nobody can create, change or delete them there or through the REST API; only the package writes them.
They do not make the static pages update.

### 2. Connect it to the CMS

```js
// src/lib/server/payments.js
import { building } from '$app/env';
import { payments } from '../../../cms.config.js';
import { cms } from './cms.js';

export const pay = payments.connect(cms, { building });

if (!building) {
  process.once('sveltekit:shutdown', async () => {
    await pay.close();   // first: a check that is still running needs the database
    await cms.close();
  });
}
```

Pass `building`, so that `vite build` needs no keys and starts no background check. Always close
`pay` before `cms`. `sveltekit:shutdown` is an event of `@sveltejs/adapter-node`.

Import this file in `src/hooks.server.js` too. Otherwise the background check starts only when
somebody opens a page that uses payments.

```js
import '#lib/server/payments.js';
```

**Set `NODE_ENV=production` on the live site.** The site then does not start without a gateway, nor with a
test gateway, not even beside a real one. The error says which. It does start with a Stripe **test key**, but the
log warns: donors would be thanked, and no money is taken.

Without `NODE_ENV=production`, nothing checks this. With the configuration above, a site that has no
`STRIPE_SECRET_KEY` then **serves the test gateway to the public**: donors are thanked, and no money is taken.

### 3. Add the routes

The webhook, where the gateway tells you about payments:

```js
// src/routes/payments/webhook/[gateway]/+server.js
import { pay } from '#lib/server/payments.js';
export const POST = (event) => pay.webhook(event);
```

The form:

```js
// src/routes/donate/+page.server.js
import { fail, redirect } from '@sveltejs/kit';
import { pay } from '#lib/server/payments.js';

export const prerender = false;

export const actions = {
  default: async (event) => {
    const form = await event.request.formData();
    const amount = toMinorUnits(form.get('amount'));   // your own check of what was typed
    if (amount === null) return fail(400, { message: 'Enter an amount such as 75 or 10.50.' });

    let redirectTo;
    try {
      ({ redirectTo } = await pay.start({
        amount,
        currency: 'AED',
        purpose: 'donation',
        payer: { name: form.get('name'), email: form.get('email') },
        locale: event.locals.locale,
        returnPath: '/donate/thanks',
        event
      }));
    } catch (err) {
      if (![400, 429, 502].includes(err.status)) throw err;
      return fail(err.status, { message: err.errors?.[0]?.message ?? err.message });
    }
    redirect(303, redirectTo);
  }
};
```

Convert the typed text to the smallest unit **without calculating with decimals**, which are not exact
in JavaScript. The [example's form](<../apps/example/src/routes/(site)/[[lang=lang]]/donate/+page.server.js>)
shows how. Never take the amount from the address of a page.

| `pay.start` | |
|---|---|
| `amount`, `currency` | Required. |
| `purpose` | Required, at most 200 characters. It is on the receipt if there is no `description`. With `'donation'`, Stripe's button says "Donate" instead of "Pay". |
| `payer` | `{ email, name }`. The email address is required; the name has at most 200 characters. |
| `returnPath` | Required: where the payer comes back to, also after cancelling. A path on this site only. |
| `event` | Required: SvelteKit's request event. |
| `locale` | The payer's language, for the gateway's page and the receipt. Default: the site's default language. |
| `description` | What the gateway's page and the receipt call the payment, at most 1000 characters. Write it in the payer's language. Default: `purpose`. |
| `metadata` | Your own data, at most 4 KB as JSON. It is stored with the payment and not sent to the gateway. |
| `gateway` | Its name. Default: the first one that takes the currency. |

It gives `{ paymentId, redirectTo }`. Its errors have a `status`: 400 for wrong input (`errors[0]` has
the `path` and a `message` in English), 429 for too many attempts, and 502 when the gateway gave no
checkout. Tell them apart by `status`, not with `instanceof`: in a built site, `gluon-cms` can be loaded
twice, so the classes differ.

In the form itself, use `bind:value` and `bind:group`, as the
[example](<../apps/example/src/routes/(site)/[[lang=lang]]/donate/+page.svelte>) does. With a plain
`value` or `checked`, Svelte resets the fields when the page's scripts have loaded. On a slow connection, a
donor who has already chosen 250 would then give the preselected amount.

The page the payer comes back to:

```js
// src/routes/donate/thanks/+page.server.js
import { pay } from '#lib/server/payments.js';

export const prerender = false;
export const load = async (event) => ({ payment: await pay.fromReturn(event) });
```

`fromReturn` gives `{ status, amount, amountText, currency, receiptNumber }`, or `null` if the address
names no payment. `amountText` is in the payer's language. The name and email are never in it.

**Show "paid" only when `status` is `'paid'`.** Payers come back here after cancelling too. `'pending'`
means that the gateway has not confirmed the payment: say so, and offer a link that loads the page
again. After a lookup, the gateway is not asked again for 5 seconds.

The address of this page has a secret token: whoever has it can see the payment's status, amount and
receipt number. So:

- **Load no analytics, error trackers or other scripts from outside on it.** They usually send the whole address.
- **Leave the query out of your access logs**, at the proxy and at a CDN. For nginx, in the `http` block:

  ```nginx
  log_format no_query '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent';
  access_log /var/log/nginx/access.log no_query;
  ```

  **Replace every `access_log` that you already have**, do not add this one beside it. nginx writes to all
  of them on the same level, and one in a `server` or `location` block is used instead of the one in `http`.

- Do not let a cache store it. It is sent with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.

### If you use a Content Security Policy

A policy with `form-action 'self'` blocks the way to the gateway: the browser also checks the address
that a form's answer redirects to. The payment has been started by then, but the payer stays on your
page and nothing seems to happen. We saw this in Chrome 159. `default-src` does not matter here.

Add the address of the gateway's page. For Stripe:

```
form-action 'self' https://checkout.stripe.com
```

If your Stripe account has its own domain for the payment page, add that one instead. Without a
`form-action`, there is nothing to do.

## Trying it without a gateway

`testGateway()` takes no money. Its page has the buttons **Pay**, **Fail** and **Cancel**. Give it a route:

```js
// src/routes/payments/test/+server.js
import { error } from '@sveltejs/kit';
import { pay } from '#lib/server/payments.js';

function checkout({ request }) {
  const gateway = pay.gateways.get('test');
  if (!gateway) error(404);   // the site uses a real one
  return gateway.handleCheckout(request);
}

export { checkout as GET, checkout as POST };
```

It keeps its payments in memory. After a restart it does not know them any more, and neither does the
`gluon-payments` command, which is a process of its own. `reconcile` therefore reports them as not found.

With `NODE_ENV=production`, the test gateway is refused. `GLUON_ALLOW_TEST_PAYMENTS=true` allows it, for testing a
production build on your own machine. Never set it on a real site.

## Stripe

### Keys

| Variable in the example | |
|---|---|
| `STRIPE_SECRET_KEY` | A secret key (`sk_test_…`, `sk_live_…`) or a restricted one (`rk_test_…`, `rk_live_…`). |
| `STRIPE_WEBHOOK_SECRET` | The signing secret of the webhook endpoint (`whsec_…`). |

The beginning of the key says whether payments are tests or live. Each payment stores this as its
**mode**, and the two are never mixed. Test and live mode have separate webhook endpoints, each with its
own secret.

A **restricted key** is safer. It needs:

- Checkout Sessions: write (and read);
- PaymentIntents: read;
- Charges: read.

**Without the last two, donors are charged, but their payments never become paid in Gluon.** They get no
receipt, and the thank-you page keeps saying that the payment is not confirmed. The log then says that the key
probably cannot read charges or payment intents, or that Stripe refused the key: `stripe answered with status
403 …: it refused the key`. Correct the key and restart the site. Then run
[`reconcile`](#reconciliation) for the days since, which marks these payments as paid.

### Webhook

Add an endpoint in Stripe's dashboard:

- **Address:** `https://<your site>/payments/webhook/stripe`
- **Events:**
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
  - `charge.refunded`
  - `refund.updated`
  - `refund.failed`
  - `charge.dispute.created`

A webhook is only a hint. Gluon asks Stripe for the payment's state and stores that answer, so a
repeated, late or lost webhook does no harm.

| Answer | Meaning |
|---|---|
| 200 | Everything is saved. |
| 400 | The signature is wrong or more than 5 minutes old. Check the secret and the server's clock. |
| 404 | The site has no gateway of that name. |
| 413 | The body is over 1 MB. |
| 500 | Something failed; the log says what. Stripe sends it again. |

SvelteKit itself answers 403 to webhooks that are sent like a form. Stripe sends JSON, so this does not
concern it.

### Replacing the webhook secret

Give the adapter both secrets while you change over:

```js
webhookSecret: [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_WEBHOOK_SECRET_OLD].filter(Boolean)
```

1. Roll the secret in Stripe's dashboard, and let the old one stay valid for a day.
2. Set both variables and restart the site.
3. When the old secret has expired, remove it and restart again.

Webhooks lost in between are made up for by the background check.

### Currencies and amounts

- **Currencies with three decimals are refused** (BHD, JOD, KWD, OMR and TND). Stripe's documentation does
  not say how it counts their amounts, and a wrong guess would charge ten times too much.
- MGA is taken only in whole ariary, because Stripe has no decimals for it.
- Which other currencies you can use depends on the country of your Stripe account.
- When the site starts, the log warns about a configured currency that no gateway takes. The site still
  starts, and `pay.start` refuses that currency.
- Stripe's **Adaptive Pricing is off** for these payments. The payer is charged the amount and the
  currency that you asked for.

A payment page lasts 60 minutes.

### First tries in test mode

Use a test key, and Stripe's test card `4242 4242 4242 4242`. On your own machine, Stripe's command line
passes webhooks on, and prints the secret to use:

```bash
stripe listen --forward-to localhost:5173/payments/webhook/stripe
```

1. **One donation**, to the thank-you page. Compare the amount in Stripe with the one in Gluon.
2. **A lost webhook.** Stop `stripe listen`, pay, and close the browser before it returns. Within a few
   minutes the background check finds the payment.
3. **A partial refund** in Stripe's dashboard. **Refunded** changes on the payment in Gluon.
4. **`pnpm exec gluon-payments reconcile`.** It should find no differences.
5. **A restricted key**, if you use one: repeat 1 and 3 with it.

**Before you allow a currency with three decimals**, somebody has to change the adapter, and first
confirm in test mode that a `unit_amount` of 1000 is shown and charged as 1.000 and not as 10.00, that
`amount_total` and `amount_refunded` count the same way, and whether the last digit must be 0.

## Receipts

A paid payment gets a number such as `R-2026-7K3M9QXD`, and an email in the payer's language. Emails go
out through [`config.email`](auth.md#sending-email). Without it they stay queued, and production warns
when it starts.

| `receipts` | Default | |
|---|---|---|
| `organization` | none | Your name, by language: `{ en: 'Example Aid', ar: '…' }`. |
| `timeZone` | `'UTC'` | For the date, such as `'Asia/Dubai'`. The receipt names it. |
| `generateEmail` | built-in text | `({ payment, organization, locale }) => ({ subject, text, html })`: your own text. |

The built-in text is Arabic for Arabic locales and English for all others.

**With `generateEmail`, say yourself that a test is a test.** The built-in text does this for payments in
test mode; yours replaces all of it:

```js
generateEmail: ({ payment, organization }) => ({
  subject: `${payment.mode === 'test' ? 'TEST, no money was taken: ' : ''}Receipt ${payment.receiptNumber}`,
  text: `${organization} has received ${payment.amountText}. Thank you.`
})
```

Good to know:

- Numbers are **unique, but not consecutive**. A receipt is **not a tax invoice**.
- A failed email is tried again after 1, 5, 30 and 120 minutes. Then the receipt is marked as failed.
- A payer can, rarely, get the same receipt twice: when the server stops after sending it and before
  saving that. Both have the same number.
- The date is the day of the charge. For bank payments that take days, that is earlier than the day the
  money was confirmed.

To send a receipt again:

```bash
pnpm exec gluon-payments receipt --payment <id>
```

This queues it. A running site sends it within a minute.

## Doing something when a payment is paid

```js
onPaid: async ({ payment, req }) => {
  const { campaign } = JSON.parse(payment.metadata ?? '{}');   // given to pay.start
  await req.cms.create({ collection: 'pledges', data: { campaign, amount: payment.amount }, overrideAccess: true, req });
}
```

`onPaid` runs **inside the transaction** that marks the payment as paid. Its changes are saved together
with the payment, exactly once.

- **Pass `req` to every operation**, or it is not part of the transaction.
- **Only change the database.** Send no email and call no other service. If the save fails, `onPaid` runs
  again, and those cannot be undone.
- If it throws, nothing is saved: the payment stays unpaid in Gluon, and the background check tries again.
- **It must end.** Until it does, its transaction stays open and can hold up other payments, and on SQLite it
  holds up all of them. Gluon does not stop it, but logs an error with the payment's id after 30 seconds.
- Do not catch database errors in it. Let them through.
- `pay.sync` and `pay.start` are refused inside it, as are the other `pay` methods that write or look
  payments up.
- The **message** of an error it throws is not logged, because it could name the payer. The log has the
  error's name, code and place in the code.

## The background check

Every minute, a running site looks up the payments that are due and sends the receipts that are due.

- **Open payments:** after 2, 5, 15 and 60 minutes, then hourly until an hour after the payment page has
  expired, then daily for 14 days. After that the payment needs review.
- **Paid payments:** after 1, 7, 30, 90 and 180 days, to find refunds and disputes whose webhook was lost.

Several servers can run it at once. **If your server does not run all the time**, as on serverless hosts,
set `worker: false` and schedule the same work:

```cron
* * * * *  cd /srv/site && pnpm exec gluon-payments sync --env-file /etc/site.env
```

Read [Running the commands on a server](#running-the-commands-on-a-server) first.

It exits with 1 when a check failed, or when a receipt has failed for good.

## Reconciliation

`reconcile` compares your payments with the gateway's records and repairs what was missed. **Schedule it
daily**, and let your scheduler tell somebody when it exits with 1:

```cron
30 6 * * *  cd /srv/site && pnpm exec gluon-payments reconcile --env-file /etc/site.env || echo "Payments need attention" | mail -s Payments you@example.com
```

```bash
pnpm exec gluon-payments reconcile                                   # the last 3 days, today included
pnpm exec gluon-payments reconcile --from 2026-12-01 --to 2026-12-31
```

Days are in UTC, and a payment belongs to the day it was started. **Payments that need review are reported
whatever their day**, since most are flagged long after they were started. The log also has a warning, with
the payment's id and the reason, when a payment is flagged.

### Running the commands on a server

**A scheduler does not know your site's variables.** Without them, the command can open a new, empty SQLite
file and use the test gateway. It then checks nothing that matters. `reconcile` exits with 1 in that case, but
`sync` with 0.

- Give it the site's own settings with `--env-file`. `/etc/site.env` is the file of
  [the deployment guide](deployment.md#steps-for-each-deploy).
- That file needs `NODE_ENV=production`, `DATABASE_URL`, `GLUON_SECRET`, `STRIPE_SECRET_KEY` and
  `STRIPE_WEBHOOK_SECRET`, and whatever else your `cms.config.js` reads.
- The user that runs the job must be able to read it.

**Run it once by hand**, as that user, before you rely on it:

```bash
cd /srv/site && pnpm exec gluon-payments reconcile --env-file /etc/site.env
```

```
Payments from 2026-12-20 to 2026-12-22 (UTC): 14 checked, 0 repaired, 0 to review.
Checked 14 payments with stripe (live).
No differences.
```

It must name your real gateway, as **live**, and the number of payments must be what the admin panel shows for
these days. Payments that never got a payment page are not counted. `sync` names the gateways too. Both print a
**warning** when there is no gateway but the test gateway. `reconcile` then exits with 1, and `sync` keeps its
exit code.

**Exit code 0:** nothing needs a person. Repairs alone do not count. **Exit code 1:** a payment needs
review, a payment is missing from Gluon, the gateway did not answer, the run could not be saved, there is no
gateway but the test gateway, or **live payments could not be compared** because the site no longer has their
gateway or its live key.

### Reading the differences

Each run is also stored under **Reconciliations** in the admin panel.

| Reported as | Meaning | What to do |
|---|---|---|
| `repaired-paid` | Paid at the gateway, and Gluon did not know. Now it does, and the receipt is on its way. | Nothing. If it happens often, check the webhook. |
| `repaired-refund`, `repaired-dispute` | A refund or a dispute that Gluon did not know. | Nothing in Gluon. Answer disputes at the gateway. |
| `amount` | Paid, but not the amount in Gluon. It is not marked as paid. | Compare the two, and refund or correct it at the gateway. |
| `currency` | The gateway has another currency. Refunds are then not recorded either. | The same. |
| `not-paid-at-gateway` | Paid in Gluon but not at the gateway, or still open after the last check. | Look it up at the gateway. |
| `not-found-at-gateway` | The gateway does not know it, or has another payment under that reference. | Check that the key belongs to the right account. |
| `unknown-here` | Made by this site, but not in Gluon. | Look for a restored backup or a second database. Gluon does not invent the payment. |
| `gateway-error` | The check itself failed. | Read the log, and run it again. |

Gluon never undoes a payment by itself. It flags the payment as **Needs review**, and `reconcile` reports it
until a person has dealt with it:

```bash
pnpm exec gluon-payments resolve --payment <id> --reason <reason>
```

`reconcile` prints the whole command. The reasons are `amount-mismatch`, `currency-mismatch`,
`not-paid-at-gateway`, `not-found-at-gateway`, `id-mismatch` and `still-open`. If the payment meanwhile
needs review for another reason, nothing changes and the exit code is 1. A resolved reason is not raised
again for that payment.

**Resolving only clears the flag.** A payment that was not marked as paid, such as one with a wrong amount, can
stay `pending`. The payer has no receipt, and their page keeps saying that the payment is not confirmed. Contact
the payer yourself.

**Payments that are missing from Gluon:** when a genuine webhook names a payment that this site made and Gluon
does not have, it is listed in the admin panel under **Payment events**, as `unknown payment`. `reconcile` does
not read these entries. It finds such payments only through the gateway's `list`.

## Stolen cards

Criminals use open donation forms to find out which stolen cards still work, with many small payments.

- **Limits are always on.** One address can start 10 payments in 10 minutes, and one network 50 (a `/24`
  for IPv4, a `/64` for IPv6). Change them with `limits.max`, `limits.window` (seconds) and
  `limits.perNetwork` (how many times `max` a network gets).
- Offices and mobile carriers put many people on one network. For an event where everybody donates from
  the same Wi-Fi, raise both limits for that day.
- **Behind a proxy, set [`trustedProxies`](deployment.md#behind-a-reverse-proxy)**. Otherwise all visitors
  seem to have one address and share one limit.
- With several servers, [share the counters](auth.md#stores).
- **Turn on the gateway's own fraud checks** (Stripe Radar). They see the cards; Gluon does not.
- Set a sensible `min`. Tests are usually made with very small amounts.

## Personal data and backups

- Gluon stores the payer's name, email address and language, and what you put in `metadata`. It never has
  card data.
- Names and email addresses are not in the log, in `payment-events` or in the reconciliations. Webhook
  bodies are not stored at all.
- Only users that `access.read` allows can see payments.
- **Nothing is deleted by itself.** Decide how long you keep names and addresses. A script can clear them
  with the Local API and `overrideAccess: true`. Do it after the last check, 180 days after the payment.
- [Backups](deployment.md#backups) contain the payments. Keep them encrypted, and no longer than your
  privacy policy allows.
- After restoring a backup, run `reconcile` for the time since it was made. It repairs the payments that
  are in the backup, and lists the later ones as `unknown-here`.

## Writing an adapter

An adapter is an object. All names and formats of the gateway stay inside it.

| | |
|---|---|
| `name` | Lowercase letters, digits and hyphens. It is in the webhook's address and on each payment. |
| `mode` | `'live'` or `'test'`. |
| `testOnly` | Optional. `true` if it never takes money: production then refuses it. |
| `supports(currency)` | Whether it takes a currency. |
| `whyNot(currency)` | Optional. Why it does not take one, as the end of a sentence, or `null`. |
| `checkAmount(amount, currency)` | Optional. What is wrong with an amount, in words for the payer, or `null`. Asked before a payment is stored. |
| `createCheckout(checkout)` | Makes the payment page. Gives `{ ref, url }`. Repeating it with the same `id` must give the same one. If the gateway cannot do that, tell the [contract suite](#the-contract-suite). |
| `fetch(ref)` | The payment's state now, as a snapshot. |
| `readWebhook({ headers, rawBody })` | Checks that the webhook is genuine, and gives `{ refs }`. |
| `list({ from, to })` | Optional. The snapshots of all payments made from `from` until `to` (not included), as an async iterable. It must give something at least every 30 seconds, or `reconcile` gives it up: after each page without a payment of Gluon's, give a snapshot with `paymentId: null`, which is ignored. Without `list`, `reconcile` cannot find payments that are missing from Gluon, and says so. |

`checkout` has `id`, `site`, `amount`, `currency`, `purpose`, `description`, `payer`, `locale`, `returnUrl`,
`cancelUrl` and `expiresAt`. Send `id` and `site` along, so that you can read them back.

**A snapshot** has these fields:

| | |
|---|---|
| `ref` | The gateway's reference, as `createCheckout` gave it. |
| `paymentId`, `site` | The `id` and `site` from the checkout, read back. If they differ from the payment's, it is flagged and nothing else changes. |
| `state` | `'open'`, `'paid'`, `'failed'` or `'expired'`. |
| `amount`, `currency` | What was charged. |
| `refunded` | The total refunded so far, 0 if nothing. |
| `disputed` | `true` or `false`. |
| `paidAt` | An ISO date, or `null`. |
| `paymentRef` | The gateway's name for the payment itself. Required once it is paid, and `null` before that if there is none yet. If the gateway has only one name, give `ref` again. It is on the receipt. |

If the gateway does not say what was refunded, throw an error. A 0 would delete a refund that is
already recorded.

**Each entry of `refs`** has a `ref`, or a `paymentRef` if the webhook has only that. Add `paymentId` and
`site` when the webhook has them. `paymentId` finds a payment whose reference is not saved yet. Without
`site`, a payment that is not in Gluon is ignored, because sites can share an account.

Three helpers come from `@gluon-cms/payments`:

- `gatewayFetch(url, init, { name })` makes a request, gives up after 15 seconds and reads the JSON.
- `GatewayError(message, { retryable, notFound })` is for a gateway that gives no usable answer. `fetch`
  must throw it with `notFound: true` for a payment the gateway does not know. Its message is logged, so
  keep keys, addresses and payer data out of it.
- `WebhookRefused` is for a webhook that is not genuine.

Compare signatures in constant time, with `timingSafeEqual` from `node:crypto`. Amounts are in ISO 4217
smallest units on Gluon's side; convert them if the gateway counts differently.

### The contract suite

Every adapter must pass the same tests. Give them your test runner's functions, and a way to act on a
stand-in for the gateway:

```js
import { describe, it, expect } from 'vitest';
import { testGatewayContract } from '@gluon-cms/payments/testing';

testGatewayContract({ describe, it, expect }, async () => {
  const fake = makeFakeGateway();   // yours: answers like the gateway
  return {
    gateway: myGateway({ apiKey: 'test', fetch: fake.fetch }),
    pay: (ref) => fake.pay(ref),
    refund: (ref, amount) => fake.refund(ref, amount),   // the total refunded
    fail: (ref) => fake.fail(ref),                       // optional
    expire: (ref) => fake.expire(ref),                   // optional
    webhookFor: (ref, secret) => fake.webhookFor(ref, secret)   // { headers, rawBody }
  };
});
```

When the suite gives `webhookFor` a secret, sign with that one: it checks that the adapter refuses it.
Without `fail` or `expire`, those states are not tested.

If the gateway cannot repeat `createCheckout` with the same `id`, add `repeatable: false` to what you return.
The suite then leaves out that one test. All the others stay, and so does the `paymentRef` of a paid payment.

### N-Genius Online compared with Stripe

N-Genius (Network International) is common in the UAE. There is no adapter for it yet. The interface was
checked against its public documentation:

| | Stripe | N-Genius Online |
|---|---|---|
| Webhook delivery | Tried again for up to three days | **Sent once** |
| Proof that it is genuine | A signature over the body, with a time | An optional fixed header value |
| Look up one payment | Yes | Yes |
| List the payments of a period | Yes | Not found in the public documentation |

What follows from that:

- A lost webhook is made up for only by the background check. A refund can therefore show up late: at the
  next planned check, 1, 7, 30, 90 or 180 days after the payment.
- Without `list`, `reconcile` cannot find payments that are missing from Gluon.
- Always set the fixed header value, and let the adapter refuse webhooks without it.

## Commands

Run them in the app's folder with `pnpm exec`. They read `cms.config.js`, and `.env` if there is one;
`--config <file>` and `--env-file <file>` choose others. On a server, they need
[the site's own variables](#running-the-commands-on-a-server): add `--env-file /etc/site.env`.

| Command | |
|---|---|
| `gluon-payments reconcile [--from <date>] [--to <date>]` | Compare with the gateways, and repair. Default: the last 3 days. Payments that need review are named whatever their day. |
| `gluon-payments sync` | One background check. |
| `gluon-payments receipt --payment <id>` | Queue a receipt again. |
| `gluon-payments resolve --payment <id> --reason <reason>` | A person has dealt with a payment that needed review. |

## Limits

- One-time payments only: no subscriptions, saved cards or carts.
- No tax invoices.
- Refunds are made in the gateway's dashboard. Gluon records them.
- Bank payouts and the gateway's fees are not matched. "Reconciliation" here means Gluon's records against
  the gateway's.
- A gateway whose webhooks are sent like a form needs its own solution, because SvelteKit refuses them.
- `setLogOutput` called by a built site may not reach the messages of this package, for the same reason
  that error classes differ. They are written to the console, with secrets removed.
