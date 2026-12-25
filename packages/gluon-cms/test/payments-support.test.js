import { describe, test, expect, afterEach } from 'vitest';
import { anyone, makeCMS } from './fixtures.js';

/** @type {any} */
let cms;
afterEach(async () => {
  await cms?.close();
  cms = null;
});

const open = { read: anyone, create: anyone, update: anyone, delete: anyone };

function site(overrides = {}) {
  return {
    localization: { locales: ['en', 'ar'], defaultLocale: 'en' },
    collections: [
      {
        slug: 'orders',
        access: open,
        fields: [
          { name: 'reference', type: 'text', unique: true },
          { name: 'state', type: 'text' },
          { name: 'note', type: 'text', localized: true },
          { name: 'payment', type: 'group', fields: [{ name: 'id', type: 'text' }] }
        ]
      }
    ],
    ...overrides
  };
}

const entity = () => cms.model.collections.get('orders');
const order = (data) => cms.create({ collection: 'orders', data });
const read = (id) => cms.findByID({ collection: 'orders', id });
const total = async () => (await cms.count({ collection: 'orders' })).totalDocs;

describe('conditional updates', () => {
  test('updateIf changes the row only when expect matches', async () => {
    cms = await makeCMS(site());
    const doc = await order({ reference: 'a', state: 'open', note: 'kept' });
    await new Promise((r) => setTimeout(r, 5));
    const args = { entity: entity(), id: doc.id };

    // null in `expect` means the column is empty; `group.field` names work too.
    expect(await cms.adapter.updateIf({ ...args, expect: { state: 'open', 'payment.id': null }, values: { state: 'paid' } })).toBe(true);
    const paid = await read(doc.id);
    expect(paid).toMatchObject({ reference: 'a', state: 'paid', note: 'kept' });
    expect(paid.updatedAt > doc.updatedAt).toBe(true);

    expect(await cms.adapter.updateIf({ ...args, expect: { state: 'open' }, values: { state: 'failed' } })).toBe(false);
    expect(await read(doc.id)).toEqual(paid);
  });

  test('updateIf with ten simultaneous callers lets one through', async () => {
    cms = await makeCMS(site());
    const doc = await order({ state: 'open' });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        cms.adapter.updateIf({ entity: entity(), id: doc.id, expect: { state: 'open' }, values: { state: 'paid' } })
      )
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  test('updateIf refuses a localized field', async () => {
    cms = await makeCMS(site());
    const doc = await order({ state: 'open' });
    const args = { entity: entity(), id: doc.id };
    await expect(cms.adapter.updateIf({ ...args, expect: {}, values: { note: 'x' } })).rejects.toThrow('updateIf: cannot use "note".');
    await expect(cms.adapter.updateIf({ ...args, expect: { note: null }, values: { state: 'x' } })).rejects.toThrow(
      'updateIf: cannot use "note".'
    );
    await expect(cms.adapter.updateIf({ ...args, expect: {}, values: { nope: 1 } })).rejects.toThrow('updateIf: cannot use "nope".');
  });

  test('updateIf reports a unique value already used', async () => {
    cms = await makeCMS(site());
    await order({ reference: 'a' });
    const doc = await order({ reference: 'b' });
    const err = await cms.adapter
      .updateIf({ entity: entity(), id: doc.id, expect: {}, values: { reference: 'a' } })
      .catch((e) => e);
    expect(err.gluonCode).toBe('unique');
  });
});

describe('public transactions', () => {
  test('transaction rolls back everything when fn throws', async () => {
    cms = await makeCMS(site());
    const doc = await order({ state: 'open' });
    await expect(
      cms.transaction(async ({ req }) => {
        await cms.create({ collection: 'orders', data: { state: 'open' }, req });
        const args = { entity: entity(), id: doc.id, expect: { state: 'open' }, values: { state: 'paid' } };
        expect(await cms.adapter.updateIf({ ...args, tx: req.transaction })).toBe(true);
        throw new Error('stop');
      })
    ).rejects.toThrow('stop');
    expect(await total()).toBe(1);
    expect((await read(doc.id)).state).toBe('open');
  });

  test('nested cms calls with req join the transaction', async () => {
    cms = await makeCMS(site());
    const result = await cms.transaction(async ({ req }) => {
      const doc = await cms.create({ collection: 'orders', data: { state: 'open' }, req });
      // A second transaction given the same req joins the first one.
      await cms.transaction(async (inner) => cms.update({ collection: 'orders', id: doc.id, data: { state: 'paid' }, req: inner.req }), { req });
      return (await cms.findByID({ collection: 'orders', id: doc.id, req })).state;
    });
    expect(result).toBe('paid');
    expect(await total()).toBe(1);
  });
});

describe('rebuild: false', () => {
  /** @param {Record<string, any>} [rebuild] */
  async function make(rebuild = {}) {
    const fields = [{ name: 'text', type: 'text' }];
    cms = await makeCMS({
      rebuild: { trigger: async () => {}, delay: 60_000, ...rebuild },
      collections: [
        { slug: 'notes', access: open, fields },
        { slug: 'donations', access: open, rebuild: false, fields }
      ]
    });
  }

  test('a collection with rebuild: false does not start a rebuild', async () => {
    await make();
    await cms.create({ collection: 'donations', data: { text: 'a' } });
    expect(cms.rebuild.pending).toBe(0);
    await cms.create({ collection: 'notes', data: { text: 'a' } });
    expect(cms.rebuild.pending).toBe(1);
  });

  test('naming it in rebuild.collections still wins', async () => {
    await make({ collections: ['donations'] });
    await cms.create({ collection: 'donations', data: { text: 'a' } });
    expect(cms.rebuild.pending).toBe(1);
  });

  test('rebuild must be true or false', async () => {
    const collections = [{ slug: 'notes', rebuild: 'no', fields: [{ name: 'text', type: 'text' }] }];
    await expect(makeCMS({ collections })).rejects.toThrow(/rebuild: must be true or false/);
  });
});
