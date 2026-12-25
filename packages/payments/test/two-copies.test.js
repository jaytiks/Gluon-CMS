import { afterEach, describe, expect, test, vi } from 'vitest';
import { ValidationError, setLogOutput } from 'gluon-cms';
import { deliver, donation, makePayments } from './helpers.js';

/**
 * A SvelteKit build puts `gluon-cms` into the site's bundle, but leaves this package outside, where
 * it imports its own copy of `gluon-cms`. The errors that the CMS throws are then of other classes
 * than those this package knows.
 */

/** @type {any} */
let site;
afterEach(async () => {
  setLogOutput(null);
  await site?.cms.close();
  site = null;
});

async function setup() {
  setLogOutput({ info: () => {}, warn: () => {}, error: () => {} });
  vi.resetModules();
  const { makeCMS } = await import('../../gluon-cms/test/fixtures.js');
  site = await makePayments({}, {}, makeCMS);
  const other = await import('gluon-cms');
  expect(other.ValidationError).not.toBe(ValidationError);
  return { ...site, other };
}

describe('a CMS from another copy of gluon-cms', () => {
  test('a webhook about an unknown payment is noted once, and accepted each time', async () => {
    const { cms, gateway, control } = await setup();
    const { ref } = await gateway.createCheckout({
      id: 'not-in-gluon', site: 'default', amount: 500, currency: 'AED',
      returnUrl: 'https://example.com/thanks', cancelUrl: 'https://example.com/donate', expiresAt: new Date().toISOString()
    });
    for (let i = 0; i < 2; i++) expect((await deliver(site, control.webhookFor(ref))).status).toBe(200);
    const { docs } = await cms.find({ collection: 'payment-events', overrideAccess: true, depth: 0 });
    expect(docs).toMatchObject([{ change: 'unknown payment', gatewayRef: ref }]);
  });

  test('start passes on the errors of the CMS, and hides those of the database', async () => {
    const { cms, pay, other } = await setup();
    const create = vi.spyOn(cms, 'create');
    const refused = new other.ValidationError([{ path: 'metadata', message: 'Too long.' }]);
    create.mockRejectedValueOnce(refused);
    await expect(pay.start(donation())).rejects.toBe(refused);
    create.mockRejectedValueOnce(Object.assign(new Error('failed for mariam@example.com'), { code: 'SQLITE_FULL' }));
    await expect(pay.start(donation())).rejects.toThrow('The payment could not be saved (SQLITE_FULL).');
  });
});
