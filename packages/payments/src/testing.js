import { GatewayError, WebhookRefused } from './gateways/http.js';

/**
 * The tests every gateway adapter must pass. Give it your test runner's functions:
 *
 *   testGatewayContract({ describe, it, expect }, async () => ({ gateway, pay, refund, webhookFor }));
 *
 * `setup` runs once for each test and returns a new gateway, with ways to act on it:
 * - `pay(ref)`: the payer pays;
 * - `refund(ref, amount)`: this much is refunded in all, in minor units;
 * - `webhookFor(ref, secret?)`: the webhook the gateway sends about the payment. When the suite
 *   gives a secret, sign with that one instead of the right one;
 * - `fail(ref)` and `expire(ref)`, optional: the payment fails, or its checkout expires. Without
 *   them those states are not tested;
 * - `repeatable: false`, optional: the gateway cannot give the same checkout again when
 *   `createCheckout` is repeated with the same `id`. Without it, that is tested.
 *
 * @param {{ describe: Function, it: Function, expect: any }} runner
 * @param {() => Promise<{
 *   gateway: import('./gateways/http.js').Gateway,
 *   pay: (ref: string) => any,
 *   refund: (ref: string, amount: number) => any,
 *   fail?: (ref: string) => any,
 *   expire?: (ref: string) => any,
 *   repeatable?: boolean,
 *   webhookFor: (ref: string, secret?: string) => Webhook | Promise<Webhook>
 * }>} setup
 *
 * @typedef {{ headers: Headers, rawBody: Uint8Array }} Webhook
 */
export function testGatewayContract({ describe, it, expect }, setup) {
  const checkout = (over = {}) => ({
    id: '0190a000-0000-7000-8000-000000000001',
    site: 'contract-site',
    amount: 25000,
    currency: 'AED',
    purpose: 'donation',
    description: 'Donation',
    payer: { name: 'Test Payer', email: 'payer@example.com' },
    locale: 'en',
    returnUrl: 'https://example.com/thanks',
    cancelUrl: 'https://example.com/donate',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    ...over
  });
  const errorOf = async (/** @type {Promise<any>} */ promise) => {
    try {
      await promise;
    } catch (err) {
      return err;
    }
    return null;
  };

  describe('gateway contract', () => {
    it('has a name, a mode and the currency', async () => {
      const { gateway } = await setup();
      expect(gateway.name).toMatch(/^[a-z0-9-]+$/);
      expect(['live', 'test']).toContain(gateway.mode);
      expect(gateway.supports('AED')).toBe(true);
      expect(gateway.checkAmount?.(25000, 'AED') ?? null).toBe(null);
    });

    it('creates a checkout and reads it back, with paymentId and site', async () => {
      const { gateway } = await setup();
      const { ref, url } = await gateway.createCheckout(checkout());
      expect(typeof ref).toBe('string');
      expect(new URL(url).protocol).toMatch(/^https?:$/);
      expect(await gateway.fetch(ref)).toMatchObject({
        ref,
        paymentId: checkout().id,
        site: 'contract-site',
        state: 'open',
        amount: 25000,
        currency: 'AED',
        refunded: 0,
        disputed: false,
        paidAt: null
      });
    });

    it('makes one checkout when createCheckout is repeated with the same id', async () => {
      const { gateway, repeatable = true } = await setup();
      if (!repeatable) return;
      const input = checkout();
      const first = await gateway.createCheckout(input);
      expect(await gateway.createCheckout(input)).toEqual(first);
    });

    it('reports a paid payment, then its refund', async () => {
      const { gateway, pay, refund } = await setup();
      const { ref } = await gateway.createCheckout(checkout());
      await pay(ref);
      const paid = await gateway.fetch(ref);
      expect(paid).toMatchObject({ state: 'paid', amount: 25000, currency: 'AED', refunded: 0 });
      expect(Number.isNaN(Date.parse(/** @type {string} */ (paid.paidAt)))).toBe(false);
      expect(paid.paymentRef).toBeTruthy();
      await refund(ref, 500);
      const refunded = await gateway.fetch(ref);
      expect(refunded).toMatchObject({ state: 'paid', amount: 25000, refunded: 500 });
      // Gluon records what it is told, also a smaller refund than before, so "not known" is an error.
      for (const snapshot of [paid, refunded]) {
        expect(Number.isInteger(snapshot.refunded)).toBe(true);
        expect(typeof snapshot.disputed).toBe('boolean');
      }
    });

    it('reports a failed payment', async () => {
      const { gateway, fail } = await setup();
      if (!fail) return;
      const { ref } = await gateway.createCheckout(checkout());
      await fail(ref);
      expect(await gateway.fetch(ref)).toMatchObject({ state: 'failed', paidAt: null });
    });

    it('reports an expired payment', async () => {
      const { gateway, expire } = await setup();
      if (!expire) return;
      const { ref } = await gateway.createCheckout(checkout());
      await expire(ref);
      expect(await gateway.fetch(ref)).toMatchObject({ state: 'expired', paidAt: null });
    });

    it('reads the payment from a genuine webhook', async () => {
      const { gateway, pay, webhookFor } = await setup();
      const { ref } = await gateway.createCheckout(checkout());
      await pay(ref);
      const { refs } = await gateway.readWebhook(await webhookFor(ref));
      expect(refs).toHaveLength(1);
      const [named] = refs;
      if (named.ref === undefined) expect(named.paymentRef).toBe((await gateway.fetch(ref)).paymentRef);
      else expect(named.ref).toBe(ref);
      if (named.paymentId !== undefined) expect(named.paymentId).toBe(checkout().id);
      if (named.site !== undefined) expect(named.site).toBe('contract-site');
    });

    it('refuses a webhook with a changed body, a wrong secret or no headers', async () => {
      const { gateway, pay, webhookFor } = await setup();
      const { ref } = await gateway.createCheckout(checkout());
      await pay(ref);
      const { headers, rawBody } = await webhookFor(ref);
      // Still valid JSON, so that only the signature can give it away.
      const changed = new Uint8Array([...rawBody, 0x20]);
      for (const webhook of [
        { headers, rawBody: changed },
        await webhookFor(ref, 'not-the-right-secret'),
        { headers: new Headers(), rawBody }
      ]) {
        expect(await errorOf(gateway.readWebhook(webhook))).toBeInstanceOf(WebhookRefused);
      }
    });

    it('says notFound for a payment it does not know', async () => {
      const { gateway } = await setup();
      const err = await errorOf(gateway.fetch('unknown-reference'));
      expect(err).toBeInstanceOf(GatewayError);
      expect(err.notFound).toBe(true);
    });

    /** The refs listed from `from` to `to` hours from now. */
    const listed = async (/** @type {any} */ gateway, /** @type {number} */ from, /** @type {number} */ to) => {
      /** @type {string[]} */
      const refs = [];
      const at = (/** @type {number} */ hours) => new Date(Date.now() + hours * 3_600_000);
      for await (const s of gateway.list({ from: at(from), to: at(to) })) if (s.paymentId !== null) refs.push(s.ref);
      return refs.sort();
    };

    it('lists each payment once, if it can list', async () => {
      const { gateway } = await setup();
      if (!gateway.list) return;
      /** @type {string[]} */
      const made = [];
      for (const n of [1, 2, 3]) {
        made.push((await gateway.createCheckout(checkout({ id: `0190a000-0000-7000-8000-00000000000${n}` }))).ref);
      }
      expect(await listed(gateway, -1, 1)).toEqual(made.sort());
    });

    it('lists only the payments of the period, if it can list', async () => {
      const { gateway } = await setup();
      if (!gateway.list) return;
      await gateway.createCheckout(checkout());
      expect(await listed(gateway, -2, -1)).toEqual([]);
      expect(await listed(gateway, 1, 2)).toEqual([]);
    });
  });
}
