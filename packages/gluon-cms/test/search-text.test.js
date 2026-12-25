import { describe, test, expect } from 'vitest';
import { fold, highlight, indexText, searchWords } from '../src/search/text.js';
import { extractText, searchSettings, INDEX_VERSION } from '../src/search/extract.js';
import * as client from '../src/client.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { localizeDoc } from '../src/operations/read.js';
import { ConfigError, slugField } from '../src/index.js';
import { anyone, para, siteConfig, testAdapter } from './fixtures.js';

/** What the database's LIKE patterns find in one stored text. */
const matches = (text, query) => {
  const index = indexText(text);
  const words = searchWords(query);
  return words.length > 0 && words.every((w) => index.includes(w.inside ? w.text : ` ${w.text}`));
};
const words = (query) => searchWords(query).map((w) => w.text);
const marked = (text, query, options) => highlight(text, searchWords(query), options).filter((p) => p.hit).map((p) => p.text);
const joined = (pieces) => pieces.map((p) => p.text).join('');

describe('folding', () => {
  test.each([
    ['capitals and accents', 'Crème BRÛLÉE', 'creme brulee'],
    ['letters without an accent to take off', 'Straße Æsir œuvre Øre Łódź đ ıI', 'strasse aesir oeuvre ore lodz d ii'],
    ['a dotted capital İ', 'İstanbul', 'istanbul'],
    ['hamza forms', 'أ إ آ ٱ ؤ ئ', 'ا ا ا ا و ي'],
    ['taa marbuta and alef maksura', 'مدرسة على', 'مدرسه علي'],
    ['Persian kaf and yeh', 'کتابی', 'كتابي'],
    ['vowel signs and tatweel', 'مُحَمَّـــدٌ', 'محمد'],
    ['Arabic and Persian digits', '٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹', '0123456789 0123456789'],
    ['presentation forms and full width', 'ﻻ Ｇｌｕｏｎ ﬁn', 'لا gluon fin'],
    ['invisible characters', 'co\u00adoperate می\u200cروم', 'cooperate ميروم']
  ])('%s', (_name, input, output) => {
    expect(fold(input).text).toBe(output);
  });

  test('the map points at where each character came from', () => {
    expect(fold('aße\u0301😀İ')).toEqual({ text: 'asse😀i', map: [0, 1, 1, 2, 4, 4, 6] });
    expect(fold('مـُد')).toEqual({ text: 'مد', map: [0, 3] });
    expect(fold('')).toEqual({ text: '', map: [] });
  });

  test('a symbol does not turn into letters stuck to a word', () => {
    expect(indexText('Gluon™ ½ price')).toBe(' gluon 1 2 price ');
  });

  test('indexText is words with single spaces, or nothing', () => {
    expect(indexText("  It's 100% — (re)used_now!\n\n")).toBe(' it s 100 re used now ');
    expect(indexText(' .,%_\\ ')).toBe('');
    expect(indexText(null)).toBe('');
  });
});

describe('search words', () => {
  test('are unique, at most eight, from the first 200 characters', () => {
    expect(words('Water water WÁTER')).toEqual(['water']);
    expect(words('a b c d e f g h i j')).toHaveLength(8);
    expect(words(`${'x '.repeat(100)}late`)).toEqual(['x']);
    expect(searchWords(' !!! ')).toEqual([]);
    expect(searchWords(undefined)).toEqual([]);
  });

  test('Latin plurals lose one s', () => {
    expect(words('minerals glass gas bus 1950s waters')).toEqual(['mineral', 'glass', 'gas', 'bus', '1950s', 'water']);
    expect(matches('A mineral water', 'minerals')).toBe(true);
    expect(matches('Minerals', 'mineral')).toBe(true);
  });

  test('a word matches the beginning of a word only', () => {
    expect(matches('Sparkling water', 'spark')).toBe(true);
    expect(matches('Sparkling water', 'kling')).toBe(false);
    expect(matches('Sparkling water', 'water sparkling')).toBe(true);
    expect(matches('Sparkling water', 'water still')).toBe(false);
    expect(matches('Café Zürich', 'cafe zurich')).toBe(true);
  });

  test.each([
    ['المياه', 'مياه'],
    ['والمياه', 'مياه'],
    ['بالماء', 'ماء'],
    ['كالبحر', 'بحر'],
    ['فالكتاب', 'كتاب'],
    ['للأطفال', 'اطفال'],
    ['الى', 'الي'],
    ['بال', 'بال'],
    ['الم', 'الم']
  ])('the Arabic word %s is looked for as %s', (typed, searched) => {
    expect(words(typed)).toEqual([searched]);
  });

  test('Arabic words of three letters or more also match inside a word', () => {
    expect(searchWords('مياه')).toEqual([{ text: 'مياه', inside: true }]);
    expect(searchWords('في')).toEqual([{ text: 'في', inside: false }]);
    expect(matches('والمياه المعدنية', 'مياه')).toBe(true);
    expect(matches('مياه معدنية', 'المياه المعدنيه')).toBe(true);
    expect(matches('للأطفال', 'اطفال')).toBe(true);
    expect(matches('كتابي', 'تاب')).toBe(true);
    expect(matches('مفيد', 'في')).toBe(false);
  });

  test('Arabic spellings people really type', () => {
    expect(matches('مؤسَّسة الإمارات', 'موسسه الامارات')).toBe(true);
    expect(matches('مستشفى', 'مستشفي')).toBe(true);
    expect(matches('سنة ٢٠٢٤', '2024')).toBe(true);
    expect(matches('سال ۱۴۰۳', '١٤٠٣')).toBe(true);
    expect(matches('جَمِيــــل', 'جميل')).toBe(true);
  });

  test('scripts written without spaces match inside', () => {
    for (const [text, query] of [['天然矿泉水很好', '矿泉水'], ['おいしいミネラルウォーター', 'ウォーター'], ['น้ำแร่ธรรมชาติ', 'ธรรมชาติ'], ['ທຳມະຊາດ', 'ຊາດ'], ['ទឹកសុទ្ធ', 'សុទ្ធ']]) {
      expect(searchWords(query)[0].inside).toBe(true);
      expect(matches(text, query)).toBe(true);
    }
    expect(searchWords('water')[0].inside).toBe(false);
  });
});

describe('highlight', () => {
  test('marks what matches, in the original spelling', () => {
    expect(highlight('Crème brûlée', searchWords('creme'))).toEqual([{ text: 'Crème', hit: true }, { text: ' brûlée', hit: false }]);
    expect(marked('Sparkling spark, despark', 'spark')).toEqual(['Spark', 'spark']);
    expect(marked('والمِيَاهُ العذبة', 'مياه')).toEqual(['مِيَاهُ']);
    expect(marked('مـيـاه', 'مياه')).toEqual(['مـيـاه']);
  });

  test('keeps whole characters: decomposed accents, surrogate pairs, expansions', () => {
    expect(marked('cafe\u0301 au lait', 'café')).toEqual(['cafe\u0301']);
    expect(marked('😀 𠮷野家 😀', '𠮷')).toEqual(['𠮷']);
    expect(marked('Straße', 'strass')).toEqual(['Straß']);
    expect(marked('İİ tail', 'tail')).toEqual(['tail']);
    expect(marked('می\u200cروم', 'ميروم')).toEqual(['می\u200cروم']);
  });

  test('merges overlapping and touching hits', () => {
    expect(marked('mineralwater', 'mineral min')).toEqual(['mineral']);
    expect(marked('كتكتكت', 'كتكت')).toEqual(['كتكتكت']);
    expect(marked('天然水', '天然 然水')).toEqual(['天然水']);
  });

  test('no hit, no words and no text', () => {
    expect(highlight('Plain text', searchWords('zzz'))).toEqual([{ text: 'Plain text', hit: false }]);
    expect(highlight('Plain text', [])).toEqual([{ text: 'Plain text', hit: false }]);
    expect(highlight('', searchWords('a'))).toEqual([]);
    expect(highlight(undefined, searchWords('a'))).toEqual([]);
  });

  test('cuts a long text around the first hit, between words', () => {
    const text = `${'alpha beta '.repeat(40)}needle ${'gamma delta '.repeat(40)}needle`;
    const pieces = highlight(text, searchWords('needle'), { around: 20 });
    expect(pieces[0]).toEqual({ text: '… ', hit: false });
    expect(pieces.at(-1)).toEqual({ text: ' …', hit: false });
    expect(pieces.filter((p) => p.hit)).toEqual([{ text: 'needle', hit: true }]);
    const cut = joined(pieces.slice(1, -1));
    expect(cut.length).toBeLessThanOrEqual(60);
    expect(` ${text} `).toContain(` ${cut} `);
  });

  test('the beginning of a long text without a hit', () => {
    const pieces = highlight('word '.repeat(100), searchWords('zzz'), { around: 10 });
    expect(pieces).toEqual([{ text: 'word word word word word word', hit: false }, { text: ' …', hit: false }]);
  });

  test('never splits a surrogate pair or a letter from its marks in unbroken text', () => {
    for (const unit of ['𠮷', 'e\u0301', 'بَ']) {
      for (let around = 3; around < 12; around++) {
        const pieces = highlight(`${unit.repeat(60)}針${unit.repeat(60)}`, searchWords('針'), { around });
        expect(pieces.filter((p) => p.hit)).toEqual([{ text: '針', hit: true }]);
        for (const piece of pieces) {
          expect(piece.text).not.toMatch(/^[\p{M}\udc00-\udfff]|[\ud800-\udbff]$/u);
          expect(piece.text.isWellFormed()).toBe(true);
        }
      }
    }
  });

  test('a 100 000 character body is quick', () => {
    const started = Date.now();
    highlight('a'.repeat(100_000), [{ text: 'a', inside: true }, { text: 'aa', inside: true }, { text: 'zz', inside: false }]);
    highlight('مياه '.repeat(20_000), searchWords('مياه zzz'));
    highlight(`ب${'ـ'.repeat(100_000)}`, searchWords('ب'));
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test('is exported for sites', () => {
    expect(client.highlight).toBe(highlight);
    expect(client.searchWords).toBe(searchWords);
    expect(client.fold).toBe(fold);
  });
});

const secret = { read: () => false };
const hidden = (name) => ({ name, type: 'text', hidden: true });
const restricted = (name) => ({ name, type: 'textarea', access: secret });

function articles(search = true) {
  return {
    slug: 'articles',
    search,
    access: { read: anyone },
    fields: [
      { name: 'title', type: 'text', localized: true },
      { name: 'contact', type: 'email' },
      { name: 'kind', type: 'select', options: [{ value: 'news', label: { en: 'News', ar: 'أخبار' } }, 'note'] },
      { name: 'topics', type: 'select', hasMany: true, options: [{ value: 'w', label: 'Water' }, { value: 'a', label: 'Air' }] },
      { name: 'views', type: 'number' },
      hidden('token'),
      restricted('notes'),
      { type: 'row', fields: [{ name: 'intro', type: 'textarea' }] },
      { type: 'tabs', tabs: [{ label: 'Content', fields: [{ name: 'body', type: 'richText', localized: true }] }] },
      { type: 'collapsible', label: 'More', fields: [{ name: 'link', type: 'text' }] },
      {
        name: 'seo',
        type: 'group',
        fields: [{ name: 'description', type: 'textarea' }, { name: 'robots', type: 'select', options: ['index'] }, hidden('internal')]
      },
      { name: 'secrets', type: 'group', access: secret, fields: [{ name: 'code', type: 'text' }] },
      { name: 'numbers', type: 'group', fields: [{ name: 'n', type: 'number' }] },
      {
        name: 'layout',
        type: 'blocks',
        blocks: [
          {
            slug: 'quote',
            fields: [
              { name: 'text', type: 'text' },
              { name: 'style', type: 'select', options: ['left'] },
              restricted('private'),
              {
                name: 'people',
                type: 'array',
                fields: [{ name: 'name', type: 'text' }, hidden('phone'), { name: 'file', type: 'group', hidden: true, fields: [{ name: 'deep', type: 'text' }] }]
              }
            ]
          }
        ]
      },
      { name: 'vault', type: 'array', hidden: true, fields: [{ name: 'key', type: 'text' }] }
    ]
  };
}

const configure = (...collections) => sanitizeConfig({ db: testAdapter(), collections }, { env: {} });
const collection = (input) => configure(input).collectionsBySlug.get(input.slug);
const problems = (...collections) => {
  try {
    configure(...collections);
    return [];
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return /** @type {any} */ (error).problems ?? [error.message];
  }
};

describe('config', () => {
  test('is off unless asked for', () => {
    expect(collection(articles(false)).search).toBe(false);
    expect(collection({ slug: 'a', fields: [{ name: 'title', type: 'text' }] }).search).toBe(false);
  });

  test('by default the title and every field that is or holds text', () => {
    expect(collection(articles()).search).toEqual({ title: 'title', fields: ['intro', 'body', 'link', 'seo', 'layout'] });
  });

  test('upload collections add the file name, and nothing else Gluon keeps', () => {
    const media = { slug: 'media', search: true, upload: true, fields: [{ name: 'alt', type: 'text' }] };
    expect(collection(media).search).toEqual({ title: 'filename', fields: ['alt'] });
    expect(collection({ ...media, admin: { useAsTitle: 'alt' } }).search).toEqual({ title: 'alt', fields: ['filename'] });
  });

  test('a title that may not be indexed is left out', () => {
    const of = (field) => collection({ slug: 'a', search: true, admin: { useAsTitle: field.name }, fields: [field, { name: 'body', type: 'text' }] }).search.title;
    expect(of(hidden('secret'))).toBe(null);
    expect(of(restricted('secret'))).toBe(null);
    expect(of({ name: 'secret', type: 'text' })).toBe('secret');
  });

  test('named fields, with dotted paths into groups', () => {
    const search = { fields: ['contact', 'kind', 'seo.description', 'seo', 'seo.robots', 'layout', 'contact'] };
    expect(collection(articles(search)).search).toEqual({ title: 'title', fields: ['contact', 'kind', 'seo', 'seo.robots', 'layout'] });
  });

  test.each([
    ['an unknown path', ['missing'], 'not a field'],
    ['a path into an array', ['layout.text'], 'not a field'],
    ['a field without text', ['views'], 'no text'],
    ['a group without text', ['numbers'], 'no text'],
    ['a system field', ['id'], 'no text'],
    ['a hidden field', ['token'], 'hidden'],
    ['a read-restricted field', ['notes'], 'hidden'],
    ['a field inside a restricted group', ['secrets.code'], 'hidden'],
    ['a hidden field in a group', ['seo.internal'], 'hidden'],
    ['an empty list', [], 'non-empty'],
    ['something that is not a name', [1], 'non-empty']
  ])('refuses %s', (_name, fields, message) => {
    expect(problems(articles({ fields })).join('\n')).toContain(message);
  });

  test('refuses other options and a collection with no text', () => {
    expect(problems(articles({ weights: {} })).join()).toContain('unknown option');
    expect(problems(articles('yes')).join()).toContain('must be true or an object');
    expect(problems({ slug: 'a', search: true, fields: [{ name: 'n', type: 'number' }] }).join()).toContain('no text');
  });

  test('keeps the slug "search" free when something is searchable', () => {
    const other = { slug: 'search', fields: [{ name: 'title', type: 'text' }] };
    expect(problems(other)).toEqual([]);
    expect(problems(articles(), other).join()).toContain('"search" is reserved');
    expect(() => sanitizeConfig({ db: testAdapter(), collections: [articles()], globals: [other] }, { env: {} })).toThrow(/reserved/);
  });

  test('a slugField is only indexed when named', () => {
    const fields = [{ name: 'title', type: 'text' }, slugField(), { name: 'body', type: 'textarea' }];
    expect(collection({ slug: 'a', search: true, fields }).search.fields).toEqual(['body']);
    expect(collection({ slug: 'a', search: { fields: ['slug'] }, fields }).search.fields).toEqual(['slug']);
  });

  test('the fixture site can be searched', () => {
    const input = siteConfig();
    for (const c of input.collections) /** @type {any} */ (c).search = true;
    const config = sanitizeConfig({ db: testAdapter(), ...input }, { env: {} });
    expect(config.collectionsBySlug.get('pages').search).toEqual({ title: 'title', fields: ['slug', 'layout', 'tags'] });
  });
});

describe('extraction', () => {
  const view = {
    title: 'Spring water',
    contact: 'sara@example.com',
    kind: 'news',
    topics: ['w', 'a'],
    views: 3,
    token: 'LEAK',
    notes: 'LEAK',
    intro: 'An  intro\nhere',
    body: para('Rich body'),
    link: 'https://example.com/x',
    seo: { description: '/a/path', robots: 'index', internal: 'LEAK' },
    secrets: { code: 'LEAK' },
    layout: [
      { blockType: 'quote', blockName: 'Name of block', text: 'Quoted', style: 'left', private: 'LEAK', people: [{ name: 'Omar', phone: 'LEAK', file: { deep: 'LEAK' } }] },
      { blockType: 'quote', text: '#anchor' },
      { blockType: 'unknown', text: 'LEAK' },
      null
    ],
    vault: [{ key: 'LEAK' }]
  };

  test('collects the text in order, without links and without the title', () => {
    expect(extractText(collection(articles()), view, null)).toEqual({ title: 'Spring water', body: 'An intro here Rich body Quoted Omar' });
  });

  test('never includes what is hidden or has access.read, however deep, even when the view has it', () => {
    const config = collection(articles());
    expect(JSON.stringify(extractText(config, view, 'en'))).not.toContain('LEAK');
    // A sanitized list that names them anyway still yields nothing.
    const forced = { ...config, search: { title: 'token', fields: ['token', 'notes', 'secrets', 'secrets.code', 'vault', 'seo.internal'] } };
    expect(extractText(forced, view, 'en')).toEqual({ title: '', body: '' });
  });

  test('email and select only when named, with labels in the language', () => {
    const config = collection(articles({ fields: ['contact', 'kind', 'topics', 'seo.robots', 'title'] }));
    expect(extractText(config, view, 'en').body).toBe('sara@example.com News Water Air index');
    expect(extractText(config, view, 'ar-EG').body).toBe('sara@example.com أخبار Water Air index');
    expect(extractText(config, { kind: 'note' }, 'ar').body).toBe('note');
  });

  test('tolerates missing and empty values', () => {
    const config = collection(articles());
    expect(extractText(config, {}, 'en')).toEqual({ title: '', body: '' });
    expect(extractText(config, undefined, 'en')).toEqual({ title: '', body: '' });
    expect(extractText(config, { title: null, seo: null, layout: [{ blockType: 'quote', people: null }], body: null }, 'en')).toEqual({ title: '', body: '' });
  });

  test('reads the view of one language', () => {
    const input = articles();
    const config = sanitizeConfig({ db: testAdapter(), localization: { locales: ['en', 'ar'] }, collections: [input] }, { env: {} }).collectionsBySlug.get('articles');
    const stored = { title: { en: 'Water', ar: 'ماء' }, body: { en: para('Fresh') }, intro: 'Both' };
    expect(extractText(config, localizeDoc(config.fields, stored, 'ar', 'en'), 'ar')).toEqual({ title: 'ماء', body: 'Both Fresh' });
    expect(extractText(config, localizeDoc(config.fields, stored, 'ar', false), 'ar')).toEqual({ title: 'ماء', body: 'Both' });
  });

  test('cuts the body at 100 000 characters without splitting a pair', () => {
    const config = collection(articles());
    const { body } = extractText(config, { intro: `${'a'.repeat(99_999)}😀 more` }, 'en');
    expect(body).toHaveLength(99_999);
    expect(extractText(config, { intro: 'b'.repeat(200_000), link: 'c' }, 'en').body).toHaveLength(100_000);
  });
});

describe('search settings', () => {
  const of = (change = (_fields) => {}, search = /** @type {any} */ (true)) => {
    const input = articles(search);
    change(input.fields);
    return searchSettings(collection(input));
  };
  const blockFields = (fields) => fields.find((f) => f.name === 'layout').blocks[0].fields;

  test('are the same for the same config', () => {
    expect(of()).toBe(of());
    expect(JSON.parse(of()).version).toBe(INDEX_VERSION);
    expect(searchSettings(collection(articles(false)))).toBe('');
  });

  test('change with what reaches the index', () => {
    const before = of();
    expect(of((f) => blockFields(f).push({ name: 'more', type: 'text' }))).not.toBe(before);
    expect(of((f) => (blockFields(f)[0].access = secret))).not.toBe(before);
    expect(of((f) => (blockFields(f)[3].fields[0].hidden = true))).not.toBe(before);
    expect(of((f) => (blockFields(f)[0].type = 'textarea'))).not.toBe(before);
    expect(of((f) => (f[0].access = secret))).not.toBe(before);
    expect(of(undefined, { fields: ['intro'] })).not.toBe(before);
    const labelled = of(undefined, { fields: ['kind'] });
    expect(of((f) => (f[2].options[0].label = 'Latest'), { fields: ['kind'] })).not.toBe(labelled);
  });

  test('do not change with what never reaches it', () => {
    expect(of((f) => blockFields(f).push({ name: 'count', type: 'number' }, hidden('more')))).toBe(of());
  });
});
