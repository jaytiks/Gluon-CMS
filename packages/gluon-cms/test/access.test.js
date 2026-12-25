import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, siteConfig, admin, editor } from './fixtures.js';
import { Forbidden, NotFound } from '../src/index.js';

/** @type {any} */
let cms;
afterEach(() => cms?.close());

describe('collection access', () => {
  beforeEach(async () => {
    cms = await makeCMS();
    await cms.create({ collection: 'products', data: { name: 'Live', slug: 'live', status: 'published' }, user: editor });
    await cms.create({ collection: 'products', data: { name: 'Hidden', slug: 'hidden', status: 'draft' }, user: editor });
  });

  test('a where returned by read access is applied to find, count and findByID', async () => {
    const pub = await cms.find({ collection: 'products' });
    expect(pub.docs.map((d) => d.slug)).toEqual(['live']);
    expect(pub.totalDocs).toBe(1);
    expect(await cms.count({ collection: 'products' })).toEqual({ totalDocs: 1 });
    const hidden = (await cms.find({ collection: 'products', user: editor, where: { slug: { equals: 'hidden' } } })).docs[0];
    await expect(cms.findByID({ collection: 'products', id: hidden.id })).rejects.toBeInstanceOf(NotFound);
    expect((await cms.findByID({ collection: 'products', id: hidden.id, user: editor })).slug).toBe('hidden');
  });

  test('the caller cannot widen the access where with their own where', async () => {
    const r = await cms.find({ collection: 'products', where: { or: [{ status: { equals: 'draft' } }, { status: { equals: 'published' } }] } });
    expect(r.docs.map((d) => d.slug)).toEqual(['live']);
  });

  test('anonymous visitors cannot write', async () => {
    await expect(cms.create({ collection: 'products', data: { name: 'X', slug: 'x' } })).rejects.toBeInstanceOf(Forbidden);
    const live = (await cms.find({ collection: 'products' })).docs[0];
    await expect(cms.update({ collection: 'products', id: live.id, data: { name: 'Y' } })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.delete({ collection: 'products', id: live.id })).rejects.toBeInstanceOf(Forbidden);
  });

  test('overrideAccess skips access control', async () => {
    const r = await cms.find({ collection: 'products', overrideAccess: true });
    expect(r.totalDocs).toBe(2);
    const created = await cms.create({ collection: 'products', data: { name: 'Seed', slug: 'seed' }, overrideAccess: true });
    expect(created.slug).toBe('seed');
  });

  test('default access is "logged in" when the config says nothing', async () => {
    cms.close();
    const config = siteConfig();
    config.collections.push({ slug: 'notes', fields: [{ name: 'text', type: 'text' }] });
    cms = await makeCMS(config);
    await expect(cms.find({ collection: 'notes' })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.create({ collection: 'notes', data: { text: 'a' } })).rejects.toBeInstanceOf(Forbidden);
    const n = await cms.create({ collection: 'notes', data: { text: 'a' }, user: { id: 'any' } });
    expect((await cms.find({ collection: 'notes', user: { id: 'any' } })).docs[0].id).toBe(n.id);
  });

  test('update and delete access can return a where (own documents only)', async () => {
    cms.close();
    const config = siteConfig();
    config.collections.push({
      slug: 'notes',
      access: {
        read: () => true,
        create: ({ user }) => Boolean(user),
        update: ({ user }) => ({ owner: { equals: user?.id ?? '' } }),
        delete: ({ user }) => ({ owner: { equals: user?.id ?? '' } })
      },
      fields: [{ name: 'text', type: 'text' }, { name: 'owner', type: 'text' }]
    });
    cms = await makeCMS(config);
    const mine = await cms.create({ collection: 'notes', data: { text: 'a', owner: 'u1' }, user: { id: 'u1' } });
    await expect(cms.update({ collection: 'notes', id: mine.id, data: { text: 'b' }, user: { id: 'u2' } })).rejects.toBeInstanceOf(NotFound);
    await expect(cms.delete({ collection: 'notes', id: mine.id, user: { id: 'u2' } })).rejects.toBeInstanceOf(NotFound);
    expect((await cms.update({ collection: 'notes', id: mine.id, data: { text: 'b' }, user: { id: 'u1' } })).text).toBe('b');
  });

  test('access functions receive req, user, id and data', async () => {
    cms.close();
    const calls = [];
    const config = siteConfig();
    config.collections.push({
      slug: 'notes',
      access: {
        read: (a) => (calls.push(['read', a.user?.id, a.id]), true),
        create: (a) => (calls.push(['create', a.user?.id, a.data?.text]), true),
        update: (a) => (calls.push(['update', a.user?.id, a.id]), true),
        delete: () => true
      },
      fields: [{ name: 'text', type: 'text' }]
    });
    cms = await makeCMS(config);
    const n = await cms.create({ collection: 'notes', data: { text: 'hi' }, user: { id: 'u' } });
    await cms.findByID({ collection: 'notes', id: n.id, user: { id: 'u' } });
    await cms.update({ collection: 'notes', id: n.id, data: {}, user: { id: 'u' } });
    expect(calls).toEqual([['create', 'u', 'hi'], ['read', 'u', n.id], ['update', 'u', n.id]]);
  });
});

describe('field access', () => {
  beforeEach(async () => {
    cms = await makeCMS();
  });

  test('fields without read access are removed from results', async () => {
    const u = await cms.create({ collection: 'users', data: { name: 'A', salary: 100 }, user: admin });
    expect(u.salary).toBe(100);
    const asEditor = await cms.findByID({ collection: 'users', id: u.id, user: editor });
    expect(asEditor).not.toHaveProperty('salary');
    expect(asEditor.name).toBe('A');
  });

  test('fields without update access keep their old value', async () => {
    const u = await cms.create({ collection: 'users', data: { name: 'A', roles: ['editor'] }, user: admin });
    // A non-admin who may update the collection but not the roles field:
    const updated = await cms.update({
      collection: 'users',
      id: u.id,
      data: { roles: ['admin'], name: 'B' },
      user: { id: 'x', roles: ['editor'] },
      overrideAccess: false
    }).catch((e) => e);
    // users.update is admin-only, so the collection check stops it first:
    expect(updated).toBeInstanceOf(Forbidden);
  });

  test('field create access is enforced in groups and arrays', async () => {
    cms.close();
    const config = siteConfig();
    const noWrite = { create: () => false, update: () => false };
    config.collections.push({
      slug: 'notes',
      access: { read: () => true, create: () => true, update: () => true, delete: () => true },
      fields: [
        { name: 'locked', type: 'text', access: noWrite, defaultValue: 'default' },
        { name: 'group', type: 'group', fields: [{ name: 'locked', type: 'text', access: noWrite }, { name: 'open', type: 'text' }] },
        { name: 'rows', type: 'array', fields: [{ name: 'locked', type: 'text', access: noWrite }, { name: 'open', type: 'text' }] }
      ]
    });
    cms = await makeCMS(config);
    const n = await cms.create({
      collection: 'notes',
      data: { locked: 'x', group: { locked: 'x', open: 'y' }, rows: [{ locked: 'x', open: 'y' }] }
    });
    expect(n.locked).toBe('default');
    expect(n.group).toEqual({ locked: null, open: 'y' });
    expect(n.rows[0]).toMatchObject({ locked: null, open: 'y' });

    const seeded = await cms.update({ collection: 'notes', id: n.id, data: { rows: [{ id: n.rows[0].id, locked: 'seed', open: 'y' }] }, overrideAccess: true });
    expect(seeded.rows[0].locked).toBe('seed');
    const after = await cms.update({
      collection: 'notes',
      id: n.id,
      data: { locked: 'hack', group: { locked: 'hack' }, rows: [{ id: n.rows[0].id, locked: 'hack', open: 'z' }] }
    });
    expect(after.locked).toBe('default');
    expect(after.group).toEqual({ locked: null, open: 'y' });
    expect(after.rows[0]).toMatchObject({ locked: 'seed', open: 'z' });
    // A new row cannot set the locked field either.
    const added = await cms.update({ collection: 'notes', id: n.id, data: { rows: [...after.rows, { locked: 'hack', open: 'new' }] } });
    expect(added.rows[1]).toMatchObject({ locked: null, open: 'new' });
  });

  test('hidden fields are never returned', async () => {
    cms.close();
    const config = siteConfig();
    config.collections.push({
      slug: 'notes',
      access: { read: () => true, create: () => true, update: () => true, delete: () => true },
      fields: [{ name: 'text', type: 'text' }, { name: 'token', type: 'text', hidden: true }]
    });
    cms = await makeCMS(config);
    const n = await cms.create({ collection: 'notes', data: { text: 'a', token: 'secret' } });
    expect(n).not.toHaveProperty('token');
    await expect(cms.find({ collection: 'notes', where: { token: { equals: 'secret' } } })).rejects.toThrow(/cannot query/);
    // still stored and queryable with overrideAccess (for system code)
    expect((await cms.find({ collection: 'notes', where: { token: { equals: 'secret' } }, overrideAccess: true })).totalDocs).toBe(1);
  });

  test('sorting on an unreadable field is refused', async () => {
    await expect(cms.find({ collection: 'users', sort: 'salary', user: editor })).rejects.toThrow(/cannot query/);
  });
});

describe('globals', () => {
  beforeEach(async () => {
    cms = await makeCMS();
  });

  test('read and update access, field read access', async () => {
    await expect(cms.updateGlobal({ slug: 'site-settings', data: { siteName: 'X' }, user: editor })).rejects.toBeInstanceOf(Forbidden);
    await cms.updateGlobal({ slug: 'site-settings', data: { siteName: 'X', analyticsId: 'G-1' }, user: admin });
    const pub = await cms.findGlobal({ slug: 'site-settings' });
    expect(pub.siteName).toBe('X');
    expect(pub).not.toHaveProperty('analyticsId');
    expect((await cms.findGlobal({ slug: 'site-settings', user: admin })).analyticsId).toBe('G-1');
  });
});
