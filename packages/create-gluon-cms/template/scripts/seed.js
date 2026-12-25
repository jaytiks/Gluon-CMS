// Fills an empty database with the site's first content: `pnpm seed`.
// Everything goes through the Local API, so it is checked like an editor's work.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createCMS } from 'gluon-cms';
import config from '../cms.config.js';
import { defaultLocale, localeCodes } from '../src/lib/locales.js';
import { rich } from './rich-text.js';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
if (existsSync('.env')) process.loadEnvFile('.env');

const { SEED_ADMIN_EMAIL: email, SEED_ADMIN_PASSWORD: password } = process.env;
if (!email || !password) {
  console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in .env: the first administrator.');
  process.exit(1);
}

const cms = await createCMS(config);
const all = { overrideAccess: true };

/**
 * Create an entry in the default language, then add and publish the others. A language without
 * words is left out, so it stays unpublished.
 * @param {string} collection
 * @param {Record<string, any>} shared  the fields that are not localized
 * @param {Record<string, Record<string, any>>} words  the localized fields, by language
 * @param {{ data: Uint8Array, name: string }} [file]  for `media`
 * @returns {Promise<string>} the entry's id
 */
async function entry(collection, shared, words, file) {
  const doc = await cms.create(/** @type {any} */ ({ collection, data: { ...shared, ...words[defaultLocale] }, locale: defaultLocale, ...(file ? { file } : {}), ...all }));
  await translate((locale) => cms.update(/** @type {any} */ ({ collection, id: doc.id, data: words[locale], locale, ...all })), words);
  return doc.id;
}

/** @param {string} slug @param {Record<string, Record<string, any>>} words */
async function global(slug, words) {
  const save = (/** @type {string} */ locale) => cms.updateGlobal(/** @type {any} */ ({ slug, data: words[locale], locale, ...all }));
  await save(defaultLocale);
  await translate(save, words);
}

/** @param {(locale: string) => Promise<unknown>} save @param {Record<string, any>} words */
async function translate(save, words) {
  for (const locale of localeCodes) if (locale !== defaultLocale && words[locale]) await save(locale);
}

async function seed() {
  const siteName = __SITE_NAME_JSON__;

  // Pages that others link to come first, so that their ids are known.
  const about = await entry('pages', { slug: 'about' }, {
    [defaultLocale]: {
      title: 'About',
      layout: [{ blockType: 'text', content: rich(`${siteName} is a new site.\n## What to do next\n- Replace this text in **/admin**\n- Add sections, pages and pictures`) }]
    }
  });
  await entry('pages', { slug: 'home' }, {
    [defaultLocale]: {
      title: 'Home',
      layout: [
        { blockType: 'hero', heading: siteName, text: 'Say in one sentence what this is and who it is for.', link: { label: 'About us', entry: { relationTo: 'pages', value: about } } },
        {
          blockType: 'features',
          heading: 'What we do',
          items: [
            { title: 'First', text: 'Describe the first thing.' },
            { title: 'Second', text: 'Describe the second thing.' },
            { title: 'Third', text: 'Describe the third thing.' }
          ]
        }
      ]
    }
  });

  const menu = { items: [{ label: 'About', entry: { relationTo: 'pages', value: about } }] };
  await global('navigation', { [defaultLocale]: menu });
  await global('footer', { [defaultLocale]: { text: '', ...menu } });
  await global('site-settings', { [defaultLocale]: { siteName } });
}

// Last in the file, so that every helper above is ready.
try {
  const { totalDocs } = await cms.count({ collection: 'users', ...all });
  if (totalDocs) console.log('This database already has users, so nothing was added.');
  else {
    await seed();
    // Last: an administrator marks a finished seed.
    await cms.create({ collection: 'users', data: { email, password, name: 'Administrator', roles: ['admin'] }, ...all });
    console.log(`Added the first content. Sign in at /admin as ${email}; the password is in .env.`);
  }
} finally {
  await cms.close();
}
