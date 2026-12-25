// Fills an empty database with the example content: `pnpm seed`.
// Everything goes through the Local API, so it is validated like an editor's work. The words and
// pictures are in ./seed.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCMS } from 'gluon-cms';
import config from '../cms.config.js';
import { authors, pictures, products } from './seed/catalogue.js';
import { articles, planned, withdrawn } from './seed/journal.js';
import { pages, settings } from './seed/pages.js';
import { draw, pictureNames } from './seed/pictures.js';
import { reportPDF } from './seed/report.js';
import { rich } from './seed/rich-text.js';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
if (existsSync('.env')) process.loadEnvFile('.env');

// For trying the example on your own computer only.
const DEV_ADMIN = { email: 'admin@example.test', password: 'spring-water-for-development' };
const admin = { email: process.env.SEED_ADMIN_EMAIL || DEV_ADMIN.email, password: process.env.SEED_ADMIN_PASSWORD || DEV_ADMIN.password };
if (process.env.NODE_ENV === 'production' && (!process.env.SEED_ADMIN_EMAIL || !process.env.SEED_ADMIN_PASSWORD)) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD: the development account is never created in production.');
  process.exit(1);
}

const cms = await createCMS(config);
try {
  const { totalDocs } = await cms.count({ collection: 'users', overrideAccess: true });
  if (totalDocs > 0) console.log('This database already has users, so nothing was added.');
  else {
    await seed();
    console.log(`Added the example content. Sign in at /admin as ${admin.email}${process.env.SEED_ADMIN_PASSWORD ? '' : ' (the development password is in scripts/seed.js)'}.`);
  }
} finally {
  await cms.close();
}

async function seed() {
  const all = { overrideAccess: true };
  /** Ids by collection and name, for links between entries. @type {Record<string, Record<string, string>>} */
  const ids = { media: {}, products: {}, authors: {}, insights: {}, pages: {} };
  const find = (/** @type {string} */ ref) => {
    const [relationTo, name] = ref.split('/');
    if (!ids[relationTo]?.[name]) throw new Error(`The seed links to ${ref}, which does not exist yet.`);
    return { relationTo, value: ids[relationTo][name] };
  };
  const text = (/** @type {string} */ source) => /** @type {any} */ (rich(source, find));
  /** Create an entry in English, then add its Arabic words. */
  const entry = async (collection, name, shared, en, ar, /** @type {any} */ { draft = false, ...options } = {}) => {
    const created = await cms.create({ collection, data: { ...shared, ...en }, ...options, ...all });
    ids[collection][name] = created.id;
    if (ar) await cms.update({ collection, id: created.id, data: ar, locale: 'ar', ...(draft ? { draft } : {}), ...all });
  };

  /* ---------- pictures ---------- */
  for (const name of pictureNames) {
    const { alt, focal } = pictures[name];
    await entry('media', name, focal ? { focalX: focal[0], focalY: focal[1] } : {}, { alt: alt[0] }, { alt: alt[1] }, { file: { data: await draw(name), name: `${name}.png` } });
  }

  /* ---------- laboratory reports (PDF) and products ---------- */
  const sampledOn = '2026-12-01T00:00:00.000Z';
  const label = (/** @type {string} */ name) => name[0].toUpperCase() + name.slice(1);
  const report = (/** @type {any} */ data, /** @type {string} */ name, /** @type {string} */ en, /** @type {string} */ ar) =>
    entry('media', name, {}, { alt: en }, { alt: ar }, { file: { data: reportPDF(data), name: `${name}.pdf` } });
  for (const { title, summary, description, pairsWith, ...shared } of products) {
    const name = `${shared.slug}-report`;
    await report(
      {
        title: title[0],
        subtitle: 'Certificate of analysis',
        facts: [['Sampled on', '1 December 2026, 05:40'], ['Source', `Orlay valley, ${shared.sourceDepth} m below ground`], ['Total dissolved solids', `${shared.tds} mg/L`], ['pH at the source', String(shared.ph)]],
        table: { head: ['Mineral', 'mg/L'], rows: Object.entries(shared.minerals).map(([mineral, value]) => [label(mineral), String(value)]) },
        notes: ['Values are the mean of three samples taken on the same morning.', 'Example document. Gluon Springs and its products are invented.']
      },
      name,
      `Laboratory report for ${title[0]}, December 2026`,
      `تقرير مختبر ${title[1]}، ديسمبر 2026 (بالإنجليزية)`
    );
    await entry(
      'products',
      shared.slug,
      { ...shared, image: ids.media[shared.slug], labReport: ids.media[name], sampledOn },
      { title: title[0], summary: summary[0], pairsWith: pairsWith[0], description: text(description[0]) },
      { title: title[1], summary: summary[1], pairsWith: pairsWith[1], description: text(description[1]) }
    );
  }
  await report(
    {
      title: 'Six waters, December 2026',
      subtitle: 'Summary of the monthly analysis. All values in milligrams per litre.',
      facts: [['Sampled on', '1 December 2026, 05:40'], ['Laboratory', 'The Spring House, Valley Road 11, Orlay']],
      table: {
        head: ['Water', 'Calcium', 'Magnesium', 'Sodium', 'Total solids', 'pH'],
        rows: products.map((p) => [p.title[0], String(p.minerals.calcium), String(p.minerals.magnesium), String(p.minerals.sodium), String(p.tds), String(p.ph)])
      },
      notes: ['The full analysis of each water is on its own page.', 'Example document. Gluon Springs and its products are invented.']
    },
    'report',
    'Laboratory summary, December 2026',
    'ملخص المختبر، ديسمبر 2026 (بالإنجليزية)'
  );

  /* ---------- pages: created first with a title only, so articles can link to them ---------- */
  const site = pages({ media: ids.media, products: ids.products, rich: (source) => ({ source }) });
  for (const { slug, en, ar } of site) await entry('pages', slug, { slug }, { title: en.title }, { title: ar.title });

  /* ---------- the journal ---------- */
  for (const [name, { name: names, role, bio }] of Object.entries(authors))
    await entry('authors', name, {}, { name: names[0], role: role[0], bio: bio[0] }, { name: names[1], role: role[1], bio: bio[1] });
  // Articles link to each other too, so their texts follow once all of them exist.
  for (const { slug, category, publishedAt, title, excerpt, author, cover, arabicDraft } of articles) {
    const waiting = text(excerpt[0]);
    await entry(
      'insights',
      slug,
      { slug, category, publishedAt: `${publishedAt}T00:00:00.000Z`, author: ids.authors[author], coverImage: ids.media[cover] },
      { title: title[0], excerpt: excerpt[0], body: waiting },
      arabicDraft ? { title: title[1] } : { title: title[1], excerpt: excerpt[1], body: text(excerpt[1]) },
      { draft: arabicDraft }
    );
  }
  for (const { slug, body, related = [], arabicDraft } of articles) {
    const at = /** @type {any} */ ({ collection: 'insights', id: ids.insights[slug], ...all });
    await cms.update({ ...at, data: { body: text(body[0]), related: related.map((r) => ids.insights[r]) } });
    if (!arabicDraft) await cms.update({ ...at, data: { body: text(body[1]) }, locale: 'ar' });
  }

  /* ---------- an article that goes on the site by itself in a week, and one in the trash ---------- */
  for (const { slug, category, title, excerpt, author, cover, body } of /** @type {any[]} */ ([planned, withdrawn])) {
    const inAWeek = new Date();
    inAWeek.setUTCDate(inAWeek.getUTCDate() + 7);
    inAWeek.setUTCHours(6, 0, 0, 0);
    const doc = await cms.create({
      collection: 'insights',
      data: { slug, category, publishedAt: inAWeek.toISOString(), author: ids.authors[author], coverImage: ids.media[cover], title: title[0], excerpt: excerpt[0], body: text(body[0]) },
      draft: true,
      ...all
    });
    await cms.update({ collection: 'insights', id: doc.id, data: { title: title[1], excerpt: excerpt[1], body: text(body[1]) }, locale: 'ar', draft: true, ...all });
    if (slug === planned.slug) await cms.schedule({ collection: 'insights', id: doc.id, locale: 'all', publishAt: inAWeek.toISOString(), ...all });
    else await cms.delete({ collection: 'insights', id: doc.id, ...all });
  }

  /* ---------- the pages' sections ---------- */
  const built = /** @type {any[]} */ (pages({ media: ids.media, products: ids.products, rich: text }));
  for (const { slug, en, ar } of built) {
    await cms.update({ collection: 'pages', id: ids.pages[slug], data: en, ...all });
    await cms.update({ collection: 'pages', id: ids.pages[slug], data: ar, locale: 'ar', ...all });
  }

  /* ---------- globals ---------- */
  const global = async (slug, en, ar) => {
    await cms.updateGlobal({ slug, data: en, ...all });
    await cms.updateGlobal({ slug, data: ar, locale: 'ar', ...all });
  };
  const to = (/** @type {string} */ ref) => ({ linkTo: 'entry', entry: find(ref) });
  const menu = (/** @type {number} */ l) => [
    { label: ['Our waters', 'مياهنا'][l], linkTo: 'products' },
    { label: ['The source', 'المصدر'][l], ...to('pages/source') },
    { label: ['Journal', 'المجلة'][l], linkTo: 'insights' },
    { label: ['Visit us', 'زورونا'][l], ...to('pages/visit') },
    { label: ['Contact us', 'اتصل بنا'][l], ...to('pages/contact') }
  ];
  await global('navigation', { items: menu(0) }, { items: menu(1) });
  const links = (/** @type {number} */ l) => [
    { label: ['Sustainability', 'الاستدامة'][l], ...to('pages/sustainability') },
    { label: ['Questions', 'أسئلة'][l], ...to('pages/questions') },
    { label: ['How to read a water label', 'كيف تقرأ ملصق المياه'][l], ...to('insights/how-to-read-a-water-label') }
  ];
  await global(
    'footer',
    { text: 'Rain, rock and time. Bottled in the Orlay valley since 1962.', links: links(0), legal: 'An example site. The company and its products are invented.' },
    { text: 'مطر وصخر ووقت. نعبّئها في وادي أورلاي منذ عام 1962.', links: links(1), legal: 'موقع تجريبي. الشركة ومنتجاتها خيالية.' }
  );
  await global('site-settings', settings.en, settings.ar);

  /* ---------- the first administrator, last: its presence marks a finished seed ---------- */
  await cms.create({ collection: 'users', data: { ...admin, name: 'Example Admin', roles: ['admin'] }, ...all });
}
