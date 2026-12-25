import { describe, test, expect } from 'vitest';
import { postgresAdapter, cleanStatements } from '../src/index.js';
import { postgresDialect, fitName } from '@gluon-cms/drizzle';
import { createCMS } from '../../gluon-cms/src/index.js';

/**
 * Postgres-only details. The whole core suite also runs on Postgres with
 * GLUON_TEST_DB=pglite or GLUON_TEST_DB=postgres (see gluon-cms/test/fixtures.js).
 */

describe('postgres adapter', () => {
  test('needs exactly one connection option, and a plain schema name', () => {
    expect(() => postgresAdapter({})).toThrow(/exactly one of/);
    expect(() => postgresAdapter({ url: 'postgres://x', pglite: true })).toThrow(/exactly one of/);
    expect(() => postgresAdapter({ url: 'postgres://x', schema: 'Bad-Name' })).toThrow(/schema must be/);
    expect(postgresAdapter({ url: 'postgres://x', schema: 'cms' }).name).toBe('postgres');
  });

  test('generated SQL: schema left to search_path, type changes convert existing values', () => {
    expect(
      cleanStatements([
        'ALTER TABLE "a" ADD CONSTRAINT "fk" FOREIGN KEY ("b") REFERENCES "public"."c"("id") ON DELETE cascade;',
        'ALTER TABLE "posts" ALTER COLUMN "views" SET DATA TYPE integer;',
        'ALTER TABLE "posts" ALTER COLUMN "x" SET DATA TYPE jsonb USING "x"::jsonb;',
        '  '
      ])
    ).toEqual([
      'ALTER TABLE "a" ADD CONSTRAINT "fk" FOREIGN KEY ("b") REFERENCES "c"("id") ON DELETE cascade',
      'ALTER TABLE "posts" ALTER COLUMN "views" SET DATA TYPE integer USING "views"::integer',
      'ALTER TABLE "posts" ALTER COLUMN "x" SET DATA TYPE jsonb USING "x"::jsonb'
    ]);
  });

  test('driver errors become Gluon errors', () => {
    const wrapped = { message: 'Failed query', cause: { code: '23505', table: 'posts_locales', detail: 'Key (slug, _locale)=(a, en) already exists.' } };
    expect(postgresDialect.mapError(wrapped)).toMatchObject({ gluonCode: 'unique', table: 'posts_locales', columns: ['slug', '_locale'] });
    expect(postgresDialect.mapError({ code: '23503' })).toMatchObject({ gluonCode: 'foreignKey' });
    expect(postgresDialect.mapError(new Error('other'))).toBeNull();
  });

  test('timestamps come back as ISO strings, the same as SQLite', () => {
    expect(postgresDialect.normalizeTimestamp(new Date('2026-12-20T06:23:08.305Z'))).toBe('2026-12-20T06:23:08.305Z');
    expect(postgresDialect.normalizeTimestamp('2026-12-20 10:23:08.305+04')).toBe('2026-12-20T06:23:08.305Z');
    expect(postgresDialect.normalizeTimestamp(null)).toBeNull();
  });

  test('long index names are shortened the same way every time; long table names are refused', async () => {
    const long = 'a_very_long_collection_name_published_locales_some_group_some_field_unique';
    const short = fitName(long, 63);
    expect(short.length).toBeLessThanOrEqual(63);
    expect(fitName(long, 63)).toBe(short);
    expect(fitName(long.replace('field', 'other'), 63)).not.toBe(short);
    expect(fitName('short_name', 63)).toBe('short_name');

    await expect(
      createCMS(
        {
          db: postgresAdapter({ pglite: true, push: true }),
          collections: [{ slug: 'x'.repeat(70), fields: [{ name: 'title', type: 'text' }] }]
        },
        { env: {} }
      )
    ).rejects.toThrow(/longer than postgres allows/);
  });

  test('a PGlite database: values round-trip with Postgres types', async () => {
    const open = { read: () => true, create: () => true, update: () => true, delete: () => true };
    const cms = await createCMS(
      {
        db: postgresAdapter({ pglite: true, push: true, schema: 'cms' }),
        collections: [
          {
            slug: 'items',
            access: open,
            fields: [
              { name: 'n', type: 'number' },
              { name: 'flag', type: 'checkbox' },
              { name: 'when', type: 'date' },
              { name: 'tags', type: 'select', hasMany: true, options: ['a', 'b'] },
              { name: 'rows', type: 'array', fields: [{ name: 'score', type: 'number' }, { name: 'label', type: 'text' }] }
            ]
          }
        ]
      },
      { env: {} }
    );
    try {
      const doc = await cms.create({
        collection: 'items',
        data: { n: 1.5, flag: true, when: '2026-12-20T06:00:00.000Z', tags: ['b'], rows: [{ score: 9, label: 'Nine' }, { score: 10, label: 'Ten' }] }
      });
      expect(doc).toMatchObject({ n: 1.5, flag: true, when: '2026-12-20T06:00:00.000Z', tags: ['b'] });
      expect(doc.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      await cms.create({ collection: 'items', data: { n: 2, rows: [{ score: 2 }] } });
      const find = async (where) => (await cms.find({ collection: 'items', where })).docs.map((d) => d.n);
      // Numbers inside rows compare as numbers (10 > 9), not as text ("10" < "9").
      expect(await find({ 'rows.score': { greater_than: 9 } })).toEqual([1.5]);
      expect(await find({ 'rows.label': { like: 'ten' } })).toEqual([1.5]);
      expect(await find({ 'rows.label': { exists: false } })).toEqual([2]);
      expect(await find({ tags: { in: ['b'] } })).toEqual([1.5]);
      expect(await find({ flag: { equals: true } })).toEqual([1.5]);
      expect(await find({ when: { greater_than: '2026-12-19T00:00:00.000Z' } })).toEqual([1.5]);
      expect(await cms.adapter.listTables()).toContain('items');
    } finally {
      await cms.close();
    }
  });
});
