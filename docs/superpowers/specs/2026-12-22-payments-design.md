# Payments: design

Date: 2026-12-22. Status: approved and built. Updated where the build differs.

## Goal

A Gluon site can take one-time payments through any payment gateway, in any currency. Each payment is
confirmed reliably, the payer gets a receipt, and staff can see where Gluon and the gateway disagree.
The first use is a donation page in English and Arabic.

**Success means:**

- no gateway name, status or data format appears outside that gateway's adapter;
- adding a gateway means writing one adapter and passing a shared test suite, with no core change;
- a payment is marked paid only when the gateway says so, for the right amount and currency;
- a lost, repeated, late, out-of-order or forged webhook never leads to a wrong final state;
- a payment is never counted twice, and the `onPaid` hook's database changes happen exactly once;
- a site without payments behaves exactly as today and installs nothing new.

**Not in this version:** recurring payments, saved cards, carts, tax invoices, starting refunds from
Gluon (they are made in the gateway's dashboard and recorded here), and matching bank payouts and
fees. "Reconciliation" here means Gluon's records against the gateway's records.

## What "global" means

| | |
|---|---|
| Gateway | Any, through an adapter. A site can use several at once and choose one per payment. |
| Currency | Any ISO 4217 code, with 0, 2 or 3 decimals. An adapter can refuse some: Stripe's refuses three decimals, because Stripe does not document how it counts them. |
| Language | Any locale the site has. Receipt text is built in for English and Arabic; a site supplies others. |

Gateways share no common protocol, so an adapter for each cannot be avoided. The first release has:

- **Stripe**, the first real adapter;
- a **test gateway** for development and automated tests, refused in production;
- the **adapter contract test suite**, for writing others.

A second real adapter (N-Genius is the likely one for the UAE) is a follow-up. The interface below was
checked against its public documentation, because it differs from Stripe where it matters most:

| | Stripe | N-Genius Online |
|---|---|---|
| Webhook delivery | Retried for up to three days; order not guaranteed; may repeat | Sent once, **no retries** |
| Webhook proof | HMAC signature over the raw body, with a timestamp | An optional fixed header value |
| Look up one payment | Yes | Yes |
| List payments for a period | Yes | Not found in the public API documentation |

## The main rule: a webhook is only a hint

A webhook never carries a status into the database. It only says "look at this payment". Gluon then
asks the gateway for that payment's current state and applies the answer. The same function serves
webhooks, the payer's return, the background check and reconciliation:

```
webhook ───────────┐
payer returns ─────┤
background check ──┼──▶ sync(payment) ──▶ gateway.fetch() ──▶ next state ──▶ save if unchanged
reconciliation ────┘
```

So repeated and out-of-order events do no harm, a forged one causes at most a lookup, and a lost one
is repaired by the background check.

## Using it

```js
// cms.config.js
import { definePayments } from '@gluon-cms/payments';
import { stripe } from '@gluon-cms/payments/stripe';

export const payments = definePayments({
  gateways: ({ env }) => [
    stripe({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET })
  ],
  currencies: { AED: { min: 1000, max: 5_000_000 } },   // minor units: 10 to 50,000 AED
  site: 'example',                                       // when sites share a gateway account
  receipts: { organization: { en: 'Example Aid', ar: '…' }, timeZone: 'Asia/Dubai' },  // default: UTC
  access: { read: isFinance },                           // default: the admin role
  onPaid: async ({ payment, req }) => { /* runs once, in the same transaction */ }
});

export default defineConfig(({ env }) => ({
  collections: [/* … */, ...payments.collections]
}));
```

```js
// src/lib/server/payments.js
export const pay = payments.connect(cms, { building });   // close `pay` before `cms`

// src/routes/payments/webhook/[gateway]/+server.js
export const POST = (event) => pay.webhook(event);

// a donation page's form action
const { redirectTo } = await pay.start({
  amount: 25000, currency: 'AED', purpose: 'donation',
  payer: { name, email }, locale: locals.locale, returnPath: '/donate/thanks', event
});
redirect(303, redirectTo);

// the thank-you page
const payment = await pay.fromReturn(event);   // { status, amount, amountText, currency, receiptNumber } or null
```

`payments` is a named export so that the command line can read it without loading the SvelteKit app.
Secrets are read when `connect` runs. A missing gateway secret stops a production start with a clear
message, except while SvelteKit is building. A currency that no gateway takes only gives a warning.

## Gateway interface

```js
{
  name: 'stripe',                    // used in the webhook address and stored on each payment
  mode: 'live' | 'test',
  testOnly?: true,                   // takes no money: production refuses it
  supports: (currency) => boolean,
  whyNot?: (currency) => string | null,              // why it does not take a currency
  checkAmount?: (amount, currency) => string | null, // what is wrong with an amount
  async createCheckout({ id, site, amount, currency, purpose, description, payer, locale, returnUrl, cancelUrl, expiresAt })
    → { ref, url },
  async fetch(ref) → Snapshot,
  async readWebhook({ headers, rawBody }) → { refs: WebhookRef[] },   // throws WebhookRefused if not genuine
  list?: ({ from, to }) → AsyncIterable<Snapshot>                 // optional; gives something every 30 s
}

// WebhookRef: `ref`, or `paymentRef` if the webhook has only that; the others if it has them
{ ref?, paymentRef?, paymentId?, site? }

// Snapshot: one gateway payment in Gluon's words
{ ref, paymentId, site, state: 'open' | 'paid' | 'failed' | 'expired',
  amount, currency, refunded, disputed, paidAt, paymentRef }
```

- **Amounts** are whole numbers in ISO 4217 minor units on both sides of this interface. An adapter
  converts where its gateway differs (Stripe takes ISK and UGX with two decimals).
- **`paymentId`** is Gluon's id, sent when the checkout is created and read back. Gluon checks that it
  matches, and reconciliation uses it to find the payment.
- **`site`** is the site's name, sent and read back in the same way, because sites can share a gateway
  account. An unknown payment is reported only if it carries this site's name.
- **`createCheckout`** must be safe to repeat with the same `id`, if the gateway allows it. Stripe:
  the `Idempotency-Key` header.
- **Requests** use `fetch` with a 15-second limit. The Stripe adapter pins an API version and calls
  the HTTP API directly, so the package has no runtime dependencies.
- **Checkout is always on the gateway's page.** No adapter may accept card data.

## Stored data

Three collections, in the admin group "Payments". Nobody can create, change or delete them through
the admin panel or the APIs; only the package writes them. Reading needs `access.read`.

**`payments`**

| Field | |
|---|---|
| `status` | `created`, `pending`, `paid`, `failed`, `expired` |
| `amount`, `currency`, `refundedAmount` | minor units |
| `disputed`, `needsReview`, `reviewReason` | flags for staff |
| `amountText` | the amount for staff, such as `250.00 AED` |
| `reviewResolved` | hidden; the reasons that a person has dealt with |
| `purpose`, `description`, `metadata` | the site's own, `metadata` as JSON of at most 4 KB |
| `site` | the site's name when the payment was made |
| `payerName`, `payerEmail`, `locale` | |
| `gateway`, `mode`, `gatewayRef`, `paymentRef` | `gatewayKey` (`gateway:mode:gatewayRef`, hidden) is unique |
| `returnTokenHash` | hidden |
| `receiptNumber` | unique, set when paid |
| `receiptStatus`, `receiptAttempts`, `receiptNextAt` | |
| `paidAt`, `expiresAt`, `checkedAt`, `nextCheckAt`, `revision` | |

**`payment-events`**: what happened to a payment: time, source (webhook, return, check,
reconciliation), and the change. No raw webhook bodies, because they can hold personal data.

**`payment-reconciliations`**: one entry per run: period, counts, and the differences found.

Payments in `test` and `live` mode are never mixed in totals or reconciliation.

## Changing a payment's state

`nextState(payment, snapshot)` is a pure function:

| Gateway says | Result |
|---|---|
| `paid`, same amount and currency | `paid`, from any status, including `failed` and `expired` |
| `paid`, different amount or currency | status unchanged; `needsReview` |
| `failed` or `expired` | that status, unless already `paid` |
| `paid` before, and now something else | stays `paid`; `needsReview` |
| refunded amount changed | recorded, including decreases (a refund can fail); not if the currency differs, only `needsReview` |
| an answer for another `paymentId` or `site` | nothing but `needsReview` |
| disputed | flag set; status unchanged |

The save succeeds only if `revision` is what was read; otherwise Gluon reads again and repeats, up to
five times. The status change, receipt number, queued receipt, event entry and `onPaid` share one
transaction. If `onPaid` throws, nothing is saved, and the background check tries again, also for a
payment that had failed or expired. If it has not ended after 30 seconds, an error is logged; it is not
stopped, because what it still wrote would be outside the transaction. `onPaid` is
for database changes. It can run again after a failure, so it must not send email or call other services.

## Starting a payment

1. Check amount, currency, limits, email and return path (a path on this site only).
2. Count the attempt against the visitor's address, 10 in 10 minutes by default, and against its network
   (/24 or /64), five times as many. Both are in Gluon's rate limit store. Open donation forms attract
   stolen-card testing, so this is always on; the documentation also says to turn on the gateway's own
   fraud checks.
3. Save the payment as `created`, then call `createCheckout`, then save `ref` and `pending`.
4. If the gateway fails, or its reply is lost, the visitor sees an error and can retry. They never
   received the payment page's address, so the lost checkout cannot be paid. A payment still `created`
   after an hour becomes `expired`.

The amount always comes from the server's own validated input, never from the return address.

**The payer's return.** The return address holds a random token, stored only as a hash. It shows the
status, amount and receipt number, never the name or email. The page is sent with
`Cache-Control: no-store` and `Referrer-Policy: no-referrer`. If the payment is still open, Gluon asks
the gateway once, so most payers see the final result at once.

## Webhooks

- The raw body is read as bytes, at most 1 MB, before anything parses it.
- Stripe: `v1` signatures only, compared in constant time, at most 5 minutes old. Several secrets are
  accepted, so that a secret can be replaced without losing events.
- Not genuine: `400`, a log entry and no lookup. Unknown payment: `200`, and an entry in
  `payment-events` for staff, if the adapter can tell that it was made by this site. `reconcile` does not
  read these entries: it finds such payments only through the gateway's `list`.
- Gluon answers `200` after the state is saved. If the lookup fails, it answers `500` so that gateways
  that retry do so; the background check covers the others.
- **Form-encoded webhooks:** SvelteKit refuses these before any route runs when they have no `Origin`
  header, as server requests normally do not. Stripe and N-Genius send JSON. An adapter for a gateway that posts forms needs its own
  answer to this, and is out of scope here.

## Background check

Every minute, a running site syncs payments whose `nextCheckAt` has passed and sends due receipts. A
payment is checked:

- **while open:** after 2, 5, 15 and 60 minutes, then hourly until an hour after `expiresAt`. If the
  gateway still says `open` (some bank payments take days), then daily for 14 days, then `needsReview`;
- **once paid:** after 1, 7, 30, 90 and 180 days, to find refunds and disputes whose webhook was lost.
  With a gateway that does not retry webhooks, such a refund can therefore show up late.

Several servers can run it: each payment is claimed by the same `revision` rule. It does not run
during builds, and `worker: false` turns it off for sites that schedule the command instead.

## Receipts

- **Number:** `R-2026-7K3M9QXD`: the year and eight random characters, without ones that look alike.
  It is unique but not consecutive. A country that requires consecutive numbers needs a tax invoice,
  which this is not.
- **Email:** sent through the site's `config.email`, in the payer's language, right to left for
  Arabic. It has the organization, number, date (in `receipts.timeZone`), amount, currency, description
  (or else purpose) and payment reference. For test payments it says that no money was taken.
  `receipts.generateEmail` replaces all of this text.
- **Retries:** after 1, 5, 30 and 120 minutes, then `failed`, which staff can see. If the server stops
  between sending and saving, a payer can get the same receipt twice; it has the same number.
- Without `config.email`, production start logs a loud warning and receipts stay queued.

## Reconciliation

```bash
npx gluon-payments reconcile                     # the last 3 days
npx gluon-payments reconcile --from 2026-12-01 --to 2026-12-31
npx gluon-payments sync                          # one background check, for schedulers
npx gluon-payments receipt --payment <id>        # queue a receipt again
npx gluon-payments resolve --payment <id> --reason <reason>   # a person has dealt with it
```

`reconcile` syncs every payment in the period. If the gateway has `list`, it also compares both ways.
It also names every payment made outside the period that needs review, because most flags are raised later
than the period of a daily run. A new flag is logged once, as a warning.

It exits with code 1 when something needs a person, so a scheduler can raise an alert: a payment to
review, a payment missing from Gluon, a failed check, live payments whose gateway or mode the site no
longer has, or no gateway that takes money. Repairs alone give 0. `sync` exits with 1 when a check failed,
or a receipt that is not tried again.

Both name the gateways with their mode, `reconcile` with the number of payments checked, and both warn when
no gateway takes money. A command that runs without the site's variables would otherwise look successful.
Only `reconcile` exits with 1 for that.

`resolve` clears the review flag, but only for the reason that the person names. That reason is not
raised again for the payment.

| Difference | What happens |
|---|---|
| Paid at the gateway, not in Gluon (a missed webhook) | Repaired, receipt sent, listed as repaired |
| Refund or dispute not recorded | Repaired, listed as repaired |
| Amount or currency differs | `needsReview` |
| Paid in Gluon, not found or not paid at the gateway | `needsReview`; never undone by itself |
| Made by this site, but missing from Gluon | Listed for staff; no payment is invented |
| Gateway has no `list` | The run says that missing payments could not be checked |

## Changes to existing packages

Checking the code showed four small gaps:

1. **`adapter.updateIf({ entity, id, expect, values, tx })`** in `@gluon-cms/drizzle`: `cms.update`
   reads a document and writes all of it back, so two simultaneous updates can lose one. This is the
   existing `compareAndSetCredentials` idea for ordinary fields.
2. **`cms.transaction(fn)`**: public access to the transaction Gluon already uses.
3. **`rebuild: false` on a collection**: by default every collection's changes update the static
   pages, so each donation would render the whole site again.
4. **`integer` columns are 32-bit on Postgres.** Amounts are limited to 2,147,483,647 minor units
   (21.4 million AED), and `start` refuses more. Larger columns are not needed for this version.

## Testing

- **Unit:** every row of the state table, currency decimals, signatures (including Stripe's format),
  tokens and receipt text in both languages.
- **Contract suite:** run on the test gateway and on Stripe with recorded replies.
- **Integration, on SQLite and Postgres:** the same webhook 20 times at once gives one receipt and one
  `onPaid`; events out of order; a lost webhook; an `onPaid` that throws; a lost `createCheckout`
  reply; two servers checking at once; refund, failed refund and dispute; every reconciliation row.
- **Security:** forged and old signatures, changed bodies, changed amounts, return paths to other
  sites, guessed tokens, writes through REST and the admin panel, and secrets missing from logs.
- **Browser:** a donation in the example site, in English and Arabic, with the test gateway.
- **Stripe's test mode:** a manual run with keys the site owner puts in `.env`. Until that is done,
  the documentation says the Stripe adapter has not been tried against Stripe itself.

## Order of work

1. The four core changes.
2. The package: data, state changes, test gateway and contract suite.
3. Starting payments, webhooks, the payer's return and the background check.
4. Receipts.
5. Reconciliation and the command line.
6. The Stripe adapter.
7. A donation page in the example site, and `docs/payments.md`.
