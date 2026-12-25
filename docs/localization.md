# Languages, Arabic and right to left

Gluon has two kinds of language:

- **Content languages** (locales): the languages your site's content is written in, such as
  English and Arabic. Fields marked `localized: true` hold one value per locale.
- **The admin interface language**: the language of the admin panel's own buttons and messages,
  English or Arabic, chosen by each editor.

They are independent: an editor can use the panel in English while writing Arabic content.

## Content languages

```js
// cms.config.js
localization: {
  locales: [
    { code: 'en', label: 'English' },
    { code: 'ar', label: 'العربية' } // dir: 'rtl' is worked out from the language code
  ],
  defaultLocale: 'en',
  fallback: true // empty values in another locale fall back to the default locale (default true)
}
```

```js
{ name: 'title', type: 'text', localized: true }   // one value per language
{ name: 'slug', type: 'text' }                     // one value shared by every language
```

- Reads take `locale` (default: the default locale) or `'all'` for every language at once:
  `{ title: { en: 'Water', ar: 'مياه' } }`.
- Writes take one `locale`: the localized fields are written in that language, the shared ones
  for everyone.
- Mark whole `array`, `blocks` and `group` fields as localized, not fields inside them, so each
  language can have its own sections.
- With drafts, each language is **published separately**: see [drafts.md](drafts.md).

### URLs: `/ar/…`

URLs use the same slug in every language: `/pages/about` and `/ar/pages/about`. `cms.handle`
reads the language from the first part of the path: a locale code there (`/ar/…`) means that
locale, anything else means the default locale. It then sets:

- `locals.locale`: `'ar'` or `'en'` (`null` on admin and API paths, or without localization);
- `locals.cms`: reads default to that locale, so a page's `load` needs no `locale` argument;
- `%gluon.lang%` and `%gluon.dir%` in `app.html`.

```html
<!-- src/app.html -->
<html lang="%gluon.lang%" dir="%gluon.dir%">
```

Give your routes an optional language parameter. In SvelteKit 3, parameter matchers are Standard
Schema validators exported from `src/params.js`; a small one can be written by hand:

```js
// src/params.js
export const params = {
  lang: {
    '~standard': {
      version: 1,
      vendor: 'my-site',
      validate: (value) => (value === 'ar' ? { value } : { issues: [{ message: 'Not a site language.' }] })
    }
  }
};
```

```js
// src/routes/(site)/[[lang=lang]]/pages/[slug]/+page.server.js
import { error } from '@sveltejs/kit';

export async function load({ params, locals }) {
  const { docs } = await locals.cms.find({ collection: 'pages', where: { slug: { equals: params.slug } }, limit: 1 });
  if (!docs.length) error(404);
  return { page: docs[0] };
}
```

### Right-to-left content

- With `dir="rtl"` on `<html>`, write your site's CSS with logical properties
  (`margin-inline-start`, `padding-inline`, `text-align: start`) and it mirrors by itself.
- Rich text from `<RichText>` and `richTextToHTML()` marks paragraphs and headings
  `dir="auto"` and gives lists and quotes the direction of their first letter, so an English
  sentence inside Arabic content (or the reverse) lays out correctly.
- Numbers and dates: Gluon's admin always shows Western digits (0–9). On your site, format with
  `Intl` and the `-u-nu-latn` extension to do the same: `new Intl.DateTimeFormat('ar-u-nu-latn')`.

## The admin panel in Arabic

Each editor chooses the interface language with the button in the panel's header (also on the
sign-in pages). The choice is kept in a cookie (`gluon_admin_lang`, one year, for the admin path
only). The default for everyone else:

```js
admin: { language: 'ar' } // 'en' (default) or 'ar'
```

In Arabic the whole panel is right to left: navigation on the right, mirrored layout and
direction-dependent icons (undo, redo, lists), and every built-in text translated, including
Gluon's own validation and sign-in messages. Dates use Arabic month names with Western digits.

**Your labels are shown as you write them.** Give collections, fields, options and descriptions
both languages:

```js
{
  slug: 'products',
  labels: { singular: { en: 'Product', ar: 'منتج' }, plural: { en: 'Products', ar: 'المنتجات' } },
  fields: [
    { name: 'name', type: 'text', label: { en: 'Name', ar: 'الاسم' }, localized: true },
    {
      name: 'range',
      type: 'select',
      label: { en: 'Range', ar: 'المجموعة' },
      options: [{ value: 'still', label: { en: 'Still', ar: 'مياه راكدة' } }]
    }
  ]
}
```

A label written only in English is shown in English in the Arabic panel. Gluon isolates it from
the Arabic around it (with `<bdi>` or Unicode isolate marks), so punctuation stays in place.
Messages from your own `validate` functions and hooks are shown as written; to translate them,
use `req.locale` or return text in both languages.

**Content language in the panel.** The "Content language" menu chooses which locale an edit form
writes. Localized inputs take that language's direction, so Arabic is typed right to left even in
the English interface.

## Limits in this version

- The panel's interface is available in English and Arabic only.
- The language is read from the URL prefix only; a custom `resolveLocale` function is
  [planned](roadmap.md#planned).
- The current interface language is module state on the server, set at the start of each admin
  page render. This is safe because Svelte renders a page synchronously. If you turn on Svelte's
  experimental asynchronous server rendering, check the admin panel's language under concurrent
  requests.
