import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, siteConfig, editor, para } from './fixtures.js';
import { ValidationError } from '../src/index.js';
import { validateValue } from '../src/validation/validators.js';

describe('built-in validators (pure)', () => {
  const f = (type, extra = {}) => ({ type, name: 'x', ...extra });
  test.each([
    [f('text', { required: true }), '', 'This field is required.'],
    [f('text', { required: true }), '   ', 'This field is required.'],
    [f('text'), 5, 'Must be text.'],
    [f('text', { minLength: 3 }), 'ab', 'Must be at least 3 characters.'],
    [f('text', { maxLength: 3 }), 'abcd', 'Must be at most 3 characters.'],
    [f('text'), null, true],
    [f('email'), 'nope', 'Enter a valid email address.'],
    [f('email'), 'a@b.co', true],
    [f('number', { min: 1 }), 0, 'Must be at least 1.'],
    [f('number', { max: 1 }), 2, 'Must be at most 1.'],
    [f('number', { integer: true }), 1.5, 'Must be a whole number.'],
    [f('number'), '5', 'Must be a number.'],
    [f('number'), Number.NaN, 'Must be a number.'],
    [f('checkbox'), 'yes', 'Must be true or false.'],
    [f('checkbox', { required: true }), false, true],
    [f('select', { options: [{ value: 'a' }] }), 'b', '"b" is not one of the options.'],
    [f('select', { options: [{ value: 'a' }], hasMany: true }), ['a', 'a'], 'Each option can be chosen only once.'],
    [f('select', { options: [{ value: 'a' }, { value: 'b' }], hasMany: true, maxRows: 1 }), ['a', 'b'], 'Allows at most 1 item.'],
    [f('date'), 'not a date', 'Must be a valid date.'],
    [f('date'), '2026-12-18', true],
    [f('richText', { required: true }), para(''), 'This field is required.'],
    [f('richText'), { type: 'nope' }, 'Must be a rich text document.'],
    [f('relationship', { relationTo: 'x' }), 5, 'Must be a document id.'],
    [f('relationship', { relationTo: ['a', 'b'], polymorphic: true }), { relationTo: 'c', value: '1' }, 'Must be { relationTo, value } with relationTo one of: a, b.'],
    [f('relationship', { relationTo: 'x', hasMany: true, minRows: 2 }), ['1'], 'Needs at least 2 items.'],
    [f('array', { minRows: 1 }), [], 'Needs at least 1 item.'],
    [f('array'), [1], 'Each row must be an object.'],
    [f('blocks', { blocks: [{ slug: 'hero' }] }), [{ blockType: 'nope' }], '"nope" is not an allowed block type.']
  ])('%o with %j → %s', (field, value, expected) => {
    expect(validateValue(field, value)).toBe(expected);
  });
});

/** @type {any} */
let cms;
afterEach(() => cms?.close());

describe('document validation', () => {
  beforeEach(async () => {
    cms = await makeCMS();
  });

  test('required, nested paths in groups, arrays and blocks', async () => {
    const err = await cms.create({
      collection: 'pages',
      data: {
        slug: 'x',
        layout: [{ blockType: 'hero' }, { blockType: 'hero', heading: 'ok', cta: { link: { relationTo: 'nope', value: '1' } } }],
        tags: [{ label: 'ok' }, { weight: 1 }]
      },
      user: editor
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors.map((e) => e.path).sort()).toEqual(['layout.0.heading', 'layout.1.cta.link', 'tags.1.label', 'title']);
  });

  test('unique values, also on update and after a race (database constraint)', async () => {
    const a = await cms.create({ collection: 'pages', data: { title: 'A', slug: 'same' }, user: editor });
    const err = await cms.create({ collection: 'pages', data: { title: 'B', slug: 'same' }, user: editor }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'slug', message: 'This value is already used by another document.' }]);
    // updating a document with its own value is fine
    await cms.update({ collection: 'pages', id: a.id, data: { title: 'A2' }, user: editor });
    // the database constraint is the backstop when the pre-check is bypassed by a concurrent write
    const entity = cms.model.collections.get('pages');
    const now = new Date().toISOString();
    const raw = cms.adapter.create({ entity, doc: { id: 'raw', createdAt: now, updatedAt: now, title: { en: 'C' }, slug: 'same' } });
    await expect(raw).rejects.toMatchObject({ gluonCode: 'unique' });
  });

  test('unique on a localized field is per locale', async () => {
    cms.close();
    const config = siteConfig();
    config.collections.push({
      slug: 'terms',
      access: { read: () => true, create: () => true, update: () => true, delete: () => true },
      fields: [{ name: 'word', type: 'text', localized: true, unique: true }]
    });
    cms = await makeCMS(config);
    const t = await cms.create({ collection: 'terms', data: { word: 'water' } });
    await cms.update({ collection: 'terms', id: t.id, locale: 'ar', data: { word: 'ماء' } });
    await cms.create({ collection: 'terms', data: { word: 'ماء' } }); // English "ماء" is fine
    const err = await cms.create({ collection: 'terms', locale: 'ar', data: { word: 'ماء' } }).catch((e) => e);
    expect(err.errors?.[0]?.path).toBe('word');
  });

  test('custom validate functions get value and context; async allowed', async () => {
    cms.close();
    const seen = [];
    const config = siteConfig();
    config.collections.push({
      slug: 'events',
      access: { read: () => true, create: () => true, update: () => true, delete: () => true },
      fields: [
        { name: 'start', type: 'date', required: true },
        {
          name: 'end',
          type: 'date',
          validate: async (value, { data, siblingData, operation, path, user }) => {
            seen.push({ operation, path, user: user?.id, same: data === siblingData });
            return !value || value > data.start || 'End must be after start.';
          }
        },
        {
          name: 'sessions',
          type: 'array',
          fields: [{ name: 'room', type: 'text', validate: (v, { siblingData }) => v !== 'closed' || `Room for ${siblingData.title ?? 'session'} is closed.` }, { name: 'title', type: 'text' }]
        }
      ]
    });
    cms = await makeCMS(config);
    const err = await cms.create({
      collection: 'events',
      data: { start: '2026-05-02', end: '2026-05-01', sessions: [{ room: 'closed', title: 'Intro' }] },
      user: { id: 'u' }
    }).catch((e) => e);
    expect(err.errors).toEqual([
      { path: 'end', message: 'End must be after start.' },
      { path: 'sessions.0.room', message: 'Room for Intro is closed.' }
    ]);
    expect(seen[0]).toEqual({ operation: 'create', path: 'end', user: 'u', same: true });
  });

  test('custom validate is not called when a built-in rule already failed', async () => {
    cms.close();
    let called = false;
    const config = siteConfig();
    config.collections.push({
      slug: 'things',
      access: { read: () => true, create: () => true, update: () => true, delete: () => true },
      fields: [{ name: 'n', type: 'number', max: 5, validate: () => ((called = true), true) }]
    });
    cms = await makeCMS(config);
    await cms.create({ collection: 'things', data: { n: 9 } }).catch(() => {});
    expect(called).toBe(false);
  });

  test('referenced documents must exist', async () => {
    const err = await cms.create({ collection: 'insights', data: { title: 'T', slug: 't', author: 'missing', relatedProducts: ['nope'] }, user: editor }).catch((e) => e);
    expect(err.errors.map((e) => e.path).sort()).toEqual(['author', 'relatedProducts']);
  });

  test('update validates the merged document', async () => {
    const p = await cms.create({ collection: 'products', data: { name: 'P', slug: 'p' }, user: editor });
    const err = await cms.update({ collection: 'products', id: p.id, data: { name: '' }, user: editor }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'name', message: 'This field is required.' }]);
    // fields not sent are not re-required
    expect((await cms.update({ collection: 'products', id: p.id, data: { ph: 7 }, user: editor })).ph).toBe(7);
  });
});
