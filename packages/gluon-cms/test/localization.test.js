import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { makeCMS, siteConfig, editor } from './fixtures.js';

/** @type {any} */
let cms;
beforeEach(async () => {
  cms = await makeCMS();
});
afterEach(() => cms.close());

describe('localized fields', () => {
  test('each locale stores its own value; shared fields are shared', async () => {
    const p = await cms.create({ collection: 'products', data: { name: 'Still Water', slug: 'still', ph: 7 }, user: editor });
    await cms.update({ collection: 'products', id: p.id, locale: 'ar', data: { name: 'مياه طبيعية', ph: 7.5 }, user: editor });
    const en = await cms.findByID({ collection: 'products', id: p.id, user: editor });
    const ar = await cms.findByID({ collection: 'products', id: p.id, locale: 'ar', user: editor });
    expect([en.name, ar.name]).toEqual(['Still Water', 'مياه طبيعية']);
    expect([en.ph, ar.ph]).toEqual([7.5, 7.5]);
  });

  test('empty values fall back to the default locale unless fallback is off', async () => {
    const i = await cms.create({ collection: 'insights', data: { title: 'Water', slug: 'water', excerpt: 'English excerpt' }, user: editor });
    await cms.update({ collection: 'insights', id: i.id, locale: 'ar', data: { title: 'الماء' }, user: editor });
    const ar = await cms.findByID({ collection: 'insights', id: i.id, locale: 'ar', user: editor });
    expect(ar.title).toBe('الماء');
    expect(ar.excerpt).toBe('English excerpt');
    const strict = await cms.findByID({ collection: 'insights', id: i.id, locale: 'ar', fallbackLocale: 'none', user: editor });
    expect(strict.excerpt).toBeNull();
  });

  test('locale "all" returns every locale', async () => {
    const i = await cms.create({ collection: 'insights', data: { title: 'Water', slug: 'water', seo: { title: 'SEO' } }, user: editor });
    await cms.update({ collection: 'insights', id: i.id, locale: 'ar', data: { title: 'الماء' }, user: editor });
    const all = await cms.findByID({ collection: 'insights', id: i.id, locale: 'all', user: editor });
    expect(all.title).toEqual({ en: 'Water', ar: 'الماء' });
    expect(all.seo.title).toEqual({ en: 'SEO', ar: null });
    expect(all.slug).toBe('water');
  });

  test('editing one locale does not fall back to (and copy) another', async () => {
    const i = await cms.create({ collection: 'insights', data: { title: 'Water', slug: 'water', excerpt: 'EN' }, user: editor });
    await cms.update({ collection: 'insights', id: i.id, locale: 'ar', data: { title: 'الماء' }, user: editor });
    const all = await cms.findByID({ collection: 'insights', id: i.id, locale: 'all', user: editor });
    expect(all.excerpt).toEqual({ en: 'EN', ar: null });
  });

  test('required localized fields are checked in the locale being saved', async () => {
    const p = await cms.create({ collection: 'products', data: { name: 'Still', slug: 'still' }, user: editor });
    // Arabic name empty is allowed to stay empty only if… it is required, so saving Arabic without it fails:
    const err = await cms.update({ collection: 'products', id: p.id, locale: 'ar', data: { ph: 7 }, user: editor }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'name', message: 'This field is required.' }]);
    // creating directly in Arabic only needs the Arabic value
    const ar = await cms.create({ collection: 'products', locale: 'ar', data: { name: 'فوارة', slug: 'fizzy' }, user: editor });
    const en = await cms.findByID({ collection: 'products', id: ar.id, fallbackLocale: 'none', user: editor });
    expect(en.name).toBeNull();
  });

  test('localized blocks can differ per locale', async () => {
    const page = await cms.create({
      collection: 'pages',
      data: { title: 'Home', slug: 'home', layout: [{ blockType: 'hero', heading: 'Welcome' }, { blockType: 'productGrid', heading: 'Range' }] },
      user: editor
    });
    await cms.update({ collection: 'pages', id: page.id, locale: 'ar', data: { title: 'الرئيسية', layout: [{ blockType: 'hero', heading: 'أهلاً' }] }, user: editor });
    const en = await cms.findByID({ collection: 'pages', id: page.id, user: editor });
    const ar = await cms.findByID({ collection: 'pages', id: page.id, locale: 'ar', user: editor });
    expect(en.layout.map((b) => b.blockType)).toEqual(['hero', 'productGrid']);
    expect(ar.layout.map((b) => b.heading)).toEqual(['أهلاً']);
  });

  test('sorting on a localized field uses the requested locale', async () => {
    const a = await cms.create({ collection: 'products', data: { name: 'Alpha', slug: 'a' }, user: editor });
    const b = await cms.create({ collection: 'products', data: { name: 'Beta', slug: 'b' }, user: editor });
    await cms.update({ collection: 'products', id: a.id, locale: 'ar', data: { name: 'ي' }, user: editor });
    await cms.update({ collection: 'products', id: b.id, locale: 'ar', data: { name: 'أ' }, user: editor });
    const en = await cms.find({ collection: 'products', sort: 'name', user: editor });
    const ar = await cms.find({ collection: 'products', sort: 'name', locale: 'ar', user: editor });
    expect(en.docs.map((d) => d.slug)).toEqual(['a', 'b']);
    expect(ar.docs.map((d) => d.slug)).toEqual(['b', 'a']);
  });

  test('unknown locales are rejected', async () => {
    await expect(cms.find({ collection: 'products', locale: 'fr', user: editor })).rejects.toThrow(/Unknown locale/);
  });

  test('without localization config, localized flags are ignored', async () => {
    cms.close();
    cms = await makeCMS({ ...siteConfig(), localization: undefined });
    const p = await cms.create({ collection: 'products', data: { name: 'N', slug: 'n' }, user: editor });
    expect(p.name).toBe('N');
    expect(cms.model.collections.get('products').locales).toBeNull();
  });
});

describe('globals', () => {
  test('defaults before the first save, then stored values', async () => {
    const before = await cms.findGlobal({ slug: 'site-settings' });
    expect(before).toMatchObject({ id: null, siteName: 'Example Co.' });
    await cms.updateGlobal({ slug: 'site-settings', data: { siteName: 'Gluon' }, overrideAccess: true });
    const after = await cms.findGlobal({ slug: 'site-settings' });
    expect(after.siteName).toBe('Gluon');
    expect(after.id).toMatch(/^[0-9a-f-]{36}$/);
    const again = await cms.updateGlobal({ slug: 'site-settings', data: { analyticsId: 'G-1' }, overrideAccess: true });
    expect(again.id).toBe(after.id);
    expect(again.siteName).toBe('Gluon');
  });

  test('localized global arrays, validation and population', async () => {
    const home = await cms.create({ collection: 'pages', data: { title: 'Home', slug: 'home' }, user: editor });
    await cms.updateGlobal({ slug: 'navigation', data: { items: [{ label: 'Home', page: home.id }] }, user: editor });
    await cms.updateGlobal({ slug: 'navigation', locale: 'ar', data: { items: [{ label: 'الرئيسية', page: home.id }] }, user: editor });
    const ar = await cms.findGlobal({ slug: 'navigation', locale: 'ar' });
    expect(ar.items[0].label).toBe('الرئيسية');
    expect(ar.items[0].page.slug).toBe('home');
    const err = await cms.updateGlobal({ slug: 'navigation', data: { items: [{ page: home.id }] }, user: editor }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'items.0.label', message: 'This field is required.' }]);
  });

  test('unknown global', async () => {
    await expect(cms.findGlobal({ slug: 'nope' })).rejects.toThrow(/Unknown global/);
  });
});
