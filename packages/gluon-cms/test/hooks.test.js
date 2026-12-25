import { describe, test, expect, afterEach } from 'vitest';
import { makeCMS, siteConfig } from './fixtures.js';
import { ValidationError } from '../src/index.js';

/** @type {any} */
let cms;
afterEach(() => cms?.close());

const open = { read: () => true, create: () => true, update: () => true, delete: () => true };

async function withNotes(hooks, extraCollections = []) {
  const config = siteConfig();
  config.collections.push(
    {
      slug: 'notes',
      access: open,
      hooks,
      fields: [
        { name: 'text', type: 'text', required: true },
        { name: 'upper', type: 'text' },
        { name: 'count', type: 'number' }
      ]
    },
    ...extraCollections
  );
  cms = await makeCMS(config);
}

describe('collection hooks', () => {
  test('run in order with the documented arguments', async () => {
    const log = [];
    const record = (name) => (args) => {
      log.push([name, args.operation, Object.keys(args).sort().join(',')]);
    };
    await withNotes({
      beforeValidate: [record('beforeValidate')],
      beforeChange: [record('beforeChange')],
      afterChange: [record('afterChange')],
      afterRead: [record('afterRead')],
      beforeDelete: [record('beforeDelete')],
      afterDelete: [record('afterDelete')]
    });
    const n = await cms.create({ collection: 'notes', data: { text: 'a' } });
    await cms.update({ collection: 'notes', id: n.id, data: { text: 'b' } });
    await cms.delete({ collection: 'notes', id: n.id });
    expect(log.map((l) => `${l[0]}:${l[1] ?? ''}`)).toEqual([
      'beforeValidate:create', 'beforeChange:create', 'afterRead:read', 'afterChange:create',
      'beforeValidate:update', 'beforeChange:update', 'afterRead:read', 'afterChange:update',
      'afterRead:read', 'beforeDelete:', 'afterDelete:'
    ]);
    expect(log[0][2]).toBe('collection,context,data,operation,originalDoc,req');
    expect(log[3][2]).toBe('collection,context,doc,operation,previousDoc,req');
    expect(log[9][2]).toBe('collection,context,doc,id,permanent,req');
  });

  test('before hooks can change data; returning undefined keeps it', async () => {
    await withNotes({
      beforeValidate: [({ data }) => ({ ...data, text: data.text?.trim() }), () => undefined],
      beforeChange: [({ data }) => ({ ...data, upper: data.text.toUpperCase() })]
    });
    const n = await cms.create({ collection: 'notes', data: { text: '  hi  ' } });
    expect(n).toMatchObject({ text: 'hi', upper: 'HI' });
  });

  test('beforeChange sees the full merged document on update', async () => {
    let seen;
    await withNotes({ beforeChange: [({ data, originalDoc }) => { seen = { data, originalDoc }; }] });
    const n = await cms.create({ collection: 'notes', data: { text: 'a', count: 1 } });
    await cms.update({ collection: 'notes', id: n.id, data: { count: 2 } });
    expect(seen.data).toMatchObject({ text: 'a', count: 2 });
    expect(seen.originalDoc).toMatchObject({ text: 'a', count: 1 });
  });

  test('afterRead can change what is returned', async () => {
    await withNotes({ afterRead: [({ doc }) => ({ ...doc, computed: `${doc.text}!` })] });
    await cms.create({ collection: 'notes', data: { text: 'a' } });
    expect((await cms.find({ collection: 'notes' })).docs[0].computed).toBe('a!');
  });

  test('a throwing before hook rolls back and nothing is written', async () => {
    await withNotes({
      beforeChange: [
        async ({ req }) => {
          // a nested write in the same transaction…
          await req.cms.create({ collection: 'pages', data: { title: 'Side effect', slug: 'side' }, req, overrideAccess: true });
          throw new Error('boom');
        }
      ]
    });
    await expect(cms.create({ collection: 'notes', data: { text: 'a' } })).rejects.toThrow('boom');
    expect((await cms.count({ collection: 'notes' })).totalDocs).toBe(0);
    // …is rolled back too
    expect((await cms.count({ collection: 'pages' })).totalDocs).toBe(0);
  });

  test('ValidationError from a hook becomes field errors', async () => {
    await withNotes({
      beforeValidate: [({ data }) => {
        if (data.text === 'bad') throw new ValidationError([{ path: 'text', message: 'Not that word.' }]);
      }]
    });
    const err = await cms.create({ collection: 'notes', data: { text: 'bad' } }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'text', message: 'Not that word.' }]);
  });

  test('nested Local API calls that pass req join the transaction and share context', async () => {
    await withNotes({
      afterChange: [
        async ({ doc, req, operation }) => {
          if (req.context.syncing || operation !== 'create') return;
          req.context.syncing = true;
          await req.cms.update({ collection: 'notes', id: doc.id, data: { count: 42 }, req });
        }
      ]
    });
    const n = await cms.create({ collection: 'notes', data: { text: 'a' } });
    expect((await cms.findByID({ collection: 'notes', id: n.id })).count).toBe(42);
  });

  test('beforeDelete can prevent deletion', async () => {
    await withNotes({ beforeDelete: [({ doc }) => { if (doc.text === 'keep') throw new Error('protected'); }] });
    const n = await cms.create({ collection: 'notes', data: { text: 'keep' } });
    await expect(cms.delete({ collection: 'notes', id: n.id })).rejects.toThrow('protected');
    expect((await cms.count({ collection: 'notes' })).totalDocs).toBe(1);
  });
});

describe('global hooks', () => {
  test('beforeChange, afterChange and afterRead run on globals', async () => {
    const log = [];
    const config = siteConfig();
    config.globals.push({
      slug: 'footer',
      access: { read: () => true, update: () => true },
      hooks: {
        beforeValidate: [() => void log.push('beforeValidate')],
        beforeChange: [({ data }) => (log.push('beforeChange'), { ...data, text: `${data.text}.` })],
        afterChange: [({ doc }) => void log.push(`afterChange:${doc.text}`)],
        afterRead: [({ doc }) => void log.push('afterRead')]
      },
      fields: [{ name: 'text', type: 'text' }]
    });
    cms = await makeCMS(config);
    const g = await cms.updateGlobal({ slug: 'footer', data: { text: 'Hi' } });
    expect(g.text).toBe('Hi.');
    expect(log).toEqual(['beforeValidate', 'beforeChange', 'afterRead', 'afterChange:Hi.']);
  });
});
