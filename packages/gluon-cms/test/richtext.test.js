import { describe, test, expect, afterEach } from 'vitest';
import { createCMS, ValidationError } from '../src/index.js';
import { memoryStorage, tinyFile, testAdapter } from './fixtures.js';
import { isSafeHref, cleanRichText, checkRichText, DEFAULT_FEATURES } from '../src/richtext/schema.js';
import { richTextToHTML, richTextToPlainText, srcset } from '../src/client.js';
import { textDirection, nodeDirection } from '../src/richtext/direction.js';

/** @type {any} */
let cms;
afterEach(() => cms?.close());
const anyone = () => true;
const open = { read: anyone, create: anyone, update: anyone, delete: anyone };

const doc = (...content) => ({ type: 'doc', content });
const p = (...content) => ({ type: 'paragraph', content });
const t = (text, ...marks) => (marks.length ? { type: 'text', text, marks } : { type: 'text', text });
const link = (href) => ({ type: 'link', attrs: { href } });
const ilink = (relationTo, value) => ({ type: 'internalLink', attrs: { relationTo, value } });
const upload = (value) => ({ type: 'upload', attrs: { relationTo: 'media', value } });

async function setup() {
  cms = await createCMS(
    {
      db: testAdapter(),
      upload: { storage: memoryStorage() },
      localization: { locales: ['en', 'ar'], defaultLocale: 'en' },
      collections: [
        { slug: 'media', access: open, upload: true, fields: [{ name: 'alt', type: 'text' }] },
        {
          slug: 'products',
          access: { ...open, read: ({ user }) => (user ? true : { published: { equals: true } }) },
          fields: [
            { name: 'name', type: 'text' },
            { name: 'published', type: 'checkbox', defaultValue: false },
            { name: 'range', type: 'select', options: ['still', 'sparkling'] }
          ]
        },
        {
          slug: 'pages',
          access: open,
          fields: [
            { name: 'title', type: 'text' },
            {
              name: 'body',
              type: 'richText',
              localized: true,
              features: { headings: [2, 3], internalLinks: ['products', 'pages'], uploads: ['media'] }
            },
            { name: 'plain', type: 'richText', features: { headings: false, links: false, lists: false, bold: false } },
            {
              name: 'layout',
              type: 'blocks',
              blocks: [{ slug: 'text', fields: [{ name: 'content', type: 'richText', features: { internalLinks: ['products'] } }] }]
            },
            { name: 'featured', type: 'relationship', relationTo: 'products', filterOptions: { range: { equals: 'still' } } },
            {
              name: 'related',
              type: 'relationship',
              relationTo: ['products', 'pages'],
              hasMany: true,
              filterOptions: ({ relationTo, siblingData }) => (relationTo === 'pages' ? { title: { not_equals: siblingData.title } } : true)
            }
          ]
        }
      ]
    },
    { env: {} }
  );
}

describe('links', () => {
  test('only safe link targets', () => {
    for (const ok of ['https://example.com', 'http://x.test/a?b#c', 'mailto:a@b.c', 'tel:+97150', '/about', '#top', 'page.html', '?q=1', '../up']) {
      expect(isSafeHref(ok), ok).toBe(true);
    }
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,<b>', 'vbscript:x', '//evil.example', '', 'file:///etc/passwd']) {
      expect(isSafeHref(bad), bad).toBe(false);
    }
  });
});

describe('schema', () => {
  test('cleaning drops unknown attributes but keeps what validation must judge', () => {
    const input = doc(
      { type: 'heading', attrs: { level: 2, textAlign: 'left', id: 'x' }, content: [t('Hi', { type: 'link', attrs: { href: ' /a ', target: '_blank', rel: 'x', class: 'evil' } })] },
      { type: 'script', content: [] }
    );
    const out = cleanRichText(input, DEFAULT_FEATURES);
    expect(out.content[0]).toEqual({ type: 'heading', attrs: { level: 2 }, content: [t('Hi', { type: 'link', attrs: { href: '/a', newTab: true } })] });
    expect(out.content[1].type).toBe('script');
    expect(checkRichText(out, DEFAULT_FEATURES)).toBe('"script" is not allowed here.');
  });

  test('features limit nodes and marks', () => {
    const features = { ...DEFAULT_FEATURES, headings: [2], lists: false, code: false };
    expect(checkRichText(doc({ type: 'heading', attrs: { level: 1 }, content: [t('x')] }), features)).toMatch(/Heading level 1/);
    expect(checkRichText(doc({ type: 'bulletList', content: [{ type: 'listItem', content: [p(t('x'))] }] }), features)).toMatch(/Lists/);
    expect(checkRichText(doc(p(t('x', { type: 'code' }))), features)).toMatch(/Code text/);
    expect(checkRichText(doc(p(t('x', link('javascript:alert(1)')))), features)).toMatch(/Links must start/);
    expect(checkRichText(doc(p({ type: 'paragraph' })), features)).toMatch(/not allowed inside a paragraph/);
    let deep = p(t('x'));
    for (let i = 0; i < 40; i++) deep = { type: 'blockquote', content: [deep] };
    expect(checkRichText(doc(deep), features)).toMatch(/nested too deeply/);
    expect(checkRichText(doc(p(t('ok', { type: 'bold' }), { type: 'hardBreak' }, t('fine'))), features)).toBe(true);
  });

  test('config checks features', async () => {
    await expect(
      createCMS({ db: testAdapter(), collections: [{ slug: 'a', fields: [{ name: 'b', type: 'richText', features: { tables: true } }] }] }, { env: {} })
    ).rejects.toThrow(/tables/);
    await expect(
      createCMS({ db: testAdapter(), collections: [{ slug: 'a', fields: [{ name: 'b', type: 'richText', features: { uploads: ['a'] } }] }] }, { env: {} })
    ).rejects.toThrow(/"a" is not an upload collection/);
  });
});

describe('rich text in documents', () => {
  test('saved cleaned, checked against the field, references must exist', async () => {
    await setup();
    const prod = await cms.create({ collection: 'products', data: { name: 'Still', published: true } });
    const page = await cms.create({
      collection: 'pages',
      data: { title: 'Home', body: doc(p(t('See ', { type: 'bold' }), t('Still', ilink('products', prod.id)))) }
    });
    expect(page.body.content[0].content[1].marks[0].attrs.value).toMatchObject({ id: prod.id, name: 'Still' }); // depth 1
    const stored = await cms.findByID({ collection: 'pages', id: page.id, depth: 0 });
    expect(stored.body.content[0].content[1].marks[0]).toEqual(ilink('products', prod.id));

    const err = await cms
      .create({ collection: 'pages', data: { plain: doc({ type: 'heading', attrs: { level: 2 }, content: [t('x')] }), body: doc(p(t('x', ilink('products', 'missing')))) } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors).toEqual(
      expect.arrayContaining([
        { path: 'plain', message: 'Heading level 2 is not allowed here.' },
        { path: 'body', message: 'The referenced document (missing) in "products" does not exist.' }
      ])
    );
  });

  test('depth populates links and embedded files, with read access', async () => {
    await setup();
    const img = await cms.create({ collection: 'media', data: { alt: 'Bottle' }, file: tinyFile() });
    const hidden = await cms.create({ collection: 'products', data: { name: 'Secret' } });
    const page = await cms.create({
      collection: 'pages',
      data: { title: 'P', body: doc(p(t('x', ilink('products', hidden.id))), upload(img.id)) }
    });
    const read = await cms.findByID({ collection: 'pages', id: page.id, depth: 1, user: null });
    expect(read.body.content[1].attrs.value).toMatchObject({ id: img.id, alt: 'Bottle', url: expect.stringContaining('/api/media/file/') });
    expect(read.body.content[0].content[0].marks[0].attrs.value).toBe(hidden.id); // not readable: stays an id
    const shallow = await cms.findByID({ collection: 'pages', id: page.id, depth: 0 });
    expect(shallow.body.content[1].attrs.value).toBe(img.id);
  });

  test('deleting a linked document unlinks the text and removes embedded files, in every locale and in blocks', async () => {
    await setup();
    const img = await cms.create({ collection: 'media', data: { alt: 'x' }, file: tinyFile() });
    const prod = await cms.create({ collection: 'products', data: { name: 'P' } });
    const page = await cms.create({
      collection: 'pages',
      data: {
        title: 'P',
        body: doc(p(t('Our '), t('water', { type: 'bold' }, ilink('products', prod.id))), upload(img.id)),
        layout: [{ blockType: 'text', content: doc(p(t('Buy', ilink('products', prod.id)))) }]
      }
    });
    await cms.update({ collection: 'pages', id: page.id, locale: 'ar', data: { body: doc(p(t('مياه', ilink('products', prod.id)))) } });

    await cms.delete({ collection: 'products', id: prod.id });
    await cms.delete({ collection: 'media', id: img.id });
    const all = await cms.findByID({ collection: 'pages', id: page.id, locale: 'all', depth: 0 });
    expect(all.body.en).toEqual(doc(p(t('Our '), t('water', { type: 'bold' }))));
    expect(all.body.ar).toEqual(doc(p(t('مياه'))));
    expect(all.layout[0].content).toEqual(doc(p(t('Buy'))));
  });
});

describe('filterOptions', () => {
  test('a where object and a function, checked on save', async () => {
    await setup();
    const still = await cms.create({ collection: 'products', data: { name: 'S', range: 'still' } });
    const fizzy = await cms.create({ collection: 'products', data: { name: 'F', range: 'sparkling' } });
    const other = await cms.create({ collection: 'pages', data: { title: 'Other' } });

    expect((await cms.create({ collection: 'pages', data: { title: 'A', featured: still.id } })).featured).toBe(still.id);
    const err = await cms.create({ collection: 'pages', data: { title: 'B', featured: fizzy.id } }).catch((e) => e);
    expect(err.errors).toEqual([{ path: 'featured', message: 'This choice is not allowed here.' }]);

    const ok = await cms.create({
      collection: 'pages',
      data: { title: 'C', related: [{ relationTo: 'pages', value: other.id }, { relationTo: 'products', value: fizzy.id }] }
    });
    expect(ok.related).toHaveLength(2);
    const self = await cms.create({ collection: 'pages', data: { title: 'Other', related: [{ relationTo: 'pages', value: other.id }] } }).catch((e) => e);
    expect(self.errors[0].path).toBe('related');
  });
});

describe('rendering', () => {
  const value = doc(
    { type: 'heading', attrs: { level: 2 }, content: [t('Water & <health>')] },
    p(t('Read '), t('this', link('https://example.com/a"b')), t(' and '), t('that', ilink('pages', { id: '1', slug: 'about' }))),
    p(t('bad', link('javascript:alert(1)'))),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('مياه'))] }] },
    upload({ url: '/api/media/file/a.png', mimeType: 'image/png', alt: 'A "b"', width: 2, height: 1 })
  );

  test('HTML is escaped, unsafe links dropped, internal links resolved by the site', () => {
    const html = richTextToHTML(value, { internalHref: (ref) => `/${ref.value.slug}` });
    expect(html).toBe(
      '<h2 dir="auto">Water &amp; &lt;health&gt;</h2>' +
        '<p dir="auto">Read <a href="https://example.com/a&quot;b">this</a> and <a href="/about">that</a></p>' +
        '<p dir="auto">bad</p>' +
        '<ul dir="rtl"><li dir="rtl"><p dir="auto">مياه</p></li></ul>' +
        '<figure><img src="/api/media/file/a.png" alt="A &quot;b&quot;" width="2" height="1" loading="lazy"></figure>'
    );
  });

  test('plain text, with a word-boundary cut', () => {
    expect(richTextToPlainText(value)).toBe('Water & <health>\n\nRead this and that\n\nbad\n\nمياه');
    expect(richTextToPlainText(value, { maxLength: 12 })).toBe('Water &…');
    expect(richTextToPlainText(null)).toBe('');
  });

  test('srcset offers one picture at several widths', () => {
    const media = {
      url: '/f/a.jpg',
      width: 2000,
      height: 1000,
      sizes: {
        thumbnail: { url: '/f/a-thumb.webp', width: 300, height: 300 },
        small: { url: '/f/a-small.webp', width: 640, height: 320 },
        large: { url: '/f/a-large.webp', width: 1600, height: 800 }
      }
    };
    expect(srcset(media)).toBe('/f/a-small.webp 640w, /f/a-large.webp 1600w, /f/a.jpg 2000w');
    expect(srcset(media, { only: ['thumbnail'] })).toBe('/f/a-thumb.webp 300w');
    expect(srcset(null)).toBe('');
  });
});

describe('text direction', () => {
  test('from the first letter; digits and punctuation are neutral', () => {
    expect(textDirection('مياه Gluon')).toBe('rtl');
    expect(textDirection('Gluon مياه')).toBe('ltr');
    expect(textDirection('2026 — مياه')).toBe('rtl');
    expect(textDirection('שלום')).toBe('rtl');
    expect(textDirection('123 !?')).toBeUndefined();
    expect(textDirection('')).toBeUndefined();
  });

  test('lists and quotes get an explicit direction from the text inside them', () => {
    const list = (/** @type {string[]} */ ...items) => ({
      type: 'bulletList',
      content: items.map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: t ? [{ type: 'text', text: t }] : [] }] }))
    });
    expect(nodeDirection(list('', '  ', 'البند'))).toBe('rtl');
    expect(nodeDirection(list('Item', 'البند'))).toBe('ltr');
    expect(nodeDirection(list(''))).toBeUndefined();
    const html = richTextToHTML({
      type: 'doc',
      content: [
        list('Item', 'البند'),
        { type: 'blockquote', content: [{ type: 'paragraph', content: [{ type: 'text', text: '١٢ اقتباس' }] }] },
        list('')
      ]
    });
    expect(html).toBe(
      '<ul dir="ltr"><li dir="ltr"><p dir="auto">Item</p></li><li dir="rtl"><p dir="auto">البند</p></li></ul>' +
        '<blockquote dir="rtl"><p dir="auto">١٢ اقتباس</p></blockquote>' +
        '<ul><li><p dir="auto"></p></li></ul>'
    );
  });
});
