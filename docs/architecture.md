# Gluon CMS — architecture (Phase 0 design)

> **Historical design document.** For the implemented architecture and supported interfaces, see
> the [project handbook](README.md#how-gluon-works). Decisions marked **[decide]** were proposals
> at the time of writing; they are also collected under [Open questions](#22-open-questions).
> The text is kept as it was written. It mentions CI jobs and a test app, `apps/dev`, that are no
> longer in the repository.
>
> Name: **Gluon CMS** (decided 2026-12-18). npm package `gluon-cms` (free on npm as of
> 2026-12-18), adapters under the `@gluon-cms/` scope (the npm organisation still has to be
> created), CLI `gluon`. Licence: MIT for now.

---

## 0. Summary

Gluon is a code-first CMS that installs inside a SvelteKit 3 app. A `cms.config.js` file describes
collections, globals, users and the database. From that one file Gluon derives:

1. a **database schema** (Drizzle, SQLite or Postgres) and migrations,
2. a **Local API** (`cms.find(...)`) that server code calls directly,
3. a **REST API** mounted at `/api`,
4. an **admin panel** mounted at `/admin`,
5. **types** (`.d.ts` + JSDoc typedefs) for every collection and global.

All five go through **one core**: a set of *operations* (`find`, `create`, `update`, …) that each
run the same pipeline of access control → hooks → validation → database → read-side processing.
The Local API is the core. The REST API and the admin panel are thin adapters on top of it, so a
rule written once in the config is enforced everywhere.

### Key decisions at a glance

| Area | Decision | Why |
|---|---|---|
| Language | Plain JS + JSDoc, checked with `tsc --checkJs`; `.d.ts` emitted at build | Matches the brief; TS users still get types |
| UI | Svelte 5 runes only, shipped as uncompiled `.svelte` via `@sveltejs/package` | The host app compiles it with its own Svelte version |
| Framework | SvelteKit 3 only (**decided** 2026-12-18; the brief said 2, but 3.0 shipped on 2026-10-01 and new apps get it) | One target to build and test; see §8.5 |
| ORM | Drizzle ORM; schema built **in memory** from the config | Config is the single source of truth, no drift |
| Migrations | Diff of the config-derived schema against the last snapshot, using `drizzle-kit`'s programmatic API | Same approach Payload 3 uses; SQL is reviewable and committed |
| SQLite driver | `@libsql/client` | Supports async transactions (needed by hooks that call the Local API); `better-sqlite3` does not |
| Postgres driver | `pg` (node-postgres) | Most mature, pooled, works with every host |
| IDs | UUIDv7 strings, generated in JS | Same on both databases, sortable by time, not guessable, safe to copy between environments |
| Arrays and blocks | Stored as **JSON columns**, with relationships inside them mirrored into a `_rels` table (**decided** 2026-12-18) | Far simpler than one table per block type; see §4.3 |
| Drafts | Main table = published state; versions table = full JSON snapshots; draft-mode queries run against the latest version | Public reads stay fast and can never leak drafts; see §14 |
| Passwords | `scrypt` from `node:crypto` (OWASP parameters), self-describing hash format | No native dependency; upgradeable later to argon2 |
| Sessions | Opaque random token in an `HttpOnly` cookie; only its SHA-256 hash is stored in the database | Revocable, no JWT pitfalls |
| Default access | Every operation requires a logged-in user unless the config says otherwise **[decide]** | Secure by default; public read is an explicit opt-in |
| Rich text | Tiptap 3 (ProseMirror) editor, stored as ProseMirror JSON, rendered by a Svelte component (no `{@html}`) (**decided** 2026-12-18) | Mature, framework-neutral, handles RTL; output is structured data |
| Live preview | Server-side: autosave a draft, then the preview iframe calls `invalidateAll()` | Works with any page's own `load` function; same-origin so no CORS |
| Runtime | A long-running Node server (adapter-node), Node 22+; Bun kept working by using only Node APIs Bun implements, checked in CI | First site runs on a regular Node server; Bun is being considered |
| Images | `sharp` (optional peer dependency) | The standard; fast; handles focal-point crops and format conversion |

---

## 1. Package layout

pnpm workspace monorepo:

```
gluon/
├─ package.json                 # private workspace root: scripts, dev tooling
├─ pnpm-workspace.yaml
├─ docs/                        # architecture, getting started, references, deployment
├─ packages/
│  ├─ gluon-cms/                # npm: gluon-cms   — what a site installs
│  │  ├─ src/
│  │  │  ├─ index.js            # server entry: defineConfig, createCMS, field helpers, errors
│  │  │  ├─ config/             # defineConfig, defaults, config checking ("sanitize")
│  │  │  ├─ fields/             # one module per field type: validate, defaults, storage, client shape
│  │  │  ├─ database/           # adapter interface + adapter-neutral "table model" built from config
│  │  │  ├─ operations/         # collections/, globals/, auth/, versions/ — the shared core
│  │  │  ├─ access/             # access evaluation, where-merging, field-level stripping
│  │  │  ├─ hooks/              # hook runner
│  │  │  ├─ validation/         # built-in validators (pure, browser-safe) + runner
│  │  │  ├─ query/              # where/sort/select parsing + checking, population (depth)
│  │  │  ├─ auth/               # passwords, sessions, reset tokens, API keys, rate limiting
│  │  │  ├─ uploads/            # storage adapter interface, local disk adapter, image pipeline
│  │  │  ├─ richtext/           # node schema, server-side JSON→HTML, plain text, rel extraction
│  │  │  ├─ localization/
│  │  │  ├─ rest/               # router, query-string parser, request/response mapping
│  │  │  ├─ sveltekit/          # handle(), admin load/actions, REST handlers, preview endpoint
│  │  │  ├─ typegen/            # config → .d.ts + JSDoc typedefs
│  │  │  ├─ cli/                # `gluon` bin: migrate*, generate:*
│  │  │  ├─ vite/               # tiny Vite plugin (server-only guard, dev reload)
│  │  │  ├─ client/             # BROWSER-SAFE: live preview, <RichText>, <Image>, srcset helper
│  │  │  └─ admin/              # BROWSER: Svelte 5 admin UI components + i18n strings (en, ar)
│  │  └─ package.json           # "exports" map, see below
│  ├─ drizzle/                  # npm: @gluon-cms/drizzle — shared Drizzle code for both dialects
│  ├─ db-sqlite/                # npm: @gluon-cms/db-sqlite   (libsql)
│  ├─ storage-s3/               # npm: @gluon-cms/storage-s3 (S3-compatible buckets, no dependencies)
│  └─ db-postgres/              # npm: @gluon-cms/db-postgres (pg)
└─ apps/
   └─ example/                  # SvelteKit corporate site (EN/AR) using the packages
```

**Why one main package and not ten?** The developer experience in the brief is
`npm install <name>`. Core, SvelteKit glue and the admin UI change together and are versioned
together. Database adapters are separate because they carry native drivers that a site only needs
one of. The storage adapter for S3 and similar services is a separate, optional package,
`@gluon-cms/storage-s3`; the local disk adapter ships in the main package.

### `gluon-cms` export map

| Import | Runs on | Contents |
|---|---|---|
| `gluon-cms` | server only | `defineConfig`, `createCMS`, errors, field/access helpers |
| `gluon-cms/sveltekit` | server only | `adminLoad`, `adminActions`, `restHandlers`, `previewHandler` |
| `gluon-cms/storage` | server only | `localDiskStorage()`, the storage adapter typedef |
| `gluon-cms/vite` | build | `gluon()` Vite plugin |
| `gluon-cms/admin` | browser + SSR | `<Admin>` root component |
| `gluon-cms/client` | browser + SSR | `livePreview()`, `<RichText>`, `<Image>`, `srcset()`, built-in validators |
| `gluon-cms/types` | types only | public typedefs |

Server-only entries begin with a guard that throws if `import.meta.env?.SSR === false`, and the
Vite plugin fails the build if `gluon-cms`, `gluon-cms/sveltekit`, a database adapter or
`cms.config.js` ever lands in a client chunk. This backs up SvelteKit's own `src/lib/server` rule,
which only protects files inside the app.

---

## 2. Config format

The config is a JS module at the project root. It may export an object or a function of `env`,
so that the same file works inside SvelteKit and in the CLI (where Gluon loads `.env` with
`process.loadEnvFile`). By default `env` is `process.env`; an app that declares its variables
with SvelteKit 3's `defineEnvVars` can pass them instead (`createCMS(config, { env })`). Secrets never use `PUBLIC_`
variables and never reach the browser: the admin panel receives a *client config* with every
function, secret and database detail removed (§8.2).

### 2.1 Full example (the example corporate site)

```js
// cms.config.js
import { defineConfig } from 'gluon-cms';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { localDiskStorage } from 'gluon-cms/storage';

import { Users } from './cms/collections/users.js';
import { Media } from './cms/collections/media.js';
import { Pages } from './cms/collections/pages.js';
import { Insights } from './cms/collections/insights.js';
import { Products } from './cms/collections/products.js';
import { Navigation } from './cms/globals/navigation.js';
import { Footer } from './cms/globals/footer.js';
import { SiteSettings } from './cms/globals/site-settings.js';

export default defineConfig(({ env }) => ({
  secret: env.GLUON_SECRET,                // ≥ 32 random bytes; startup fails without it in production
  serverURL: env.ORIGIN,                   // used for absolute URLs in emails and the REST API

  db: sqliteAdapter({
    url: env.DATABASE_URL ?? 'file:./data/cms.db',
    push: env.NODE_ENV !== 'production',   // dev only: sync schema without writing migrations
    migrationDir: './migrations'
  }),
  // production alternative:
  // db: postgresAdapter({ url: env.DATABASE_URL, pool: { max: 10 } }),

  routes: { admin: '/admin', api: '/api' }, // must match where the route files are mounted

  localization: {
    locales: [
      { code: 'en', label: 'English' },
      { code: 'ar', label: 'العربية', dir: 'rtl' }
    ],
    defaultLocale: 'en',
    fallback: true                         // missing Arabic text falls back to English on read
  },

  admin: {
    user: 'users',                         // which auth collection may log into the admin panel
    languages: ['en', 'ar'],               // admin interface language (separate from content locales)
    meta: { titleSuffix: ' · Example Co. CMS' },
    livePreview: {
      collections: ['pages', 'insights', 'products'],
      breakpoints: [
        { name: 'mobile', width: 375, height: 667 },
        { name: 'tablet', width: 768, height: 1024 }
      ]
    }
  },

  upload: {
    storage: localDiskStorage({ dir: './uploads' }), // outside /static; served through the API
    maxFileSize: 20 * 1024 * 1024
  },

  email: {
    from: 'Example Co. <no-reply@example.com>',
    // Gluon has no email dependency. Give it a function; in dev the default logs to the console.
    send: async ({ to, subject, html, text }) => { /* e.g. call your provider's HTTP API */ }
  },

  collections: [Users, Media, Pages, Insights, Products],
  globals: [Navigation, Footer, SiteSettings],

  typescript: { outputFile: './src/lib/cms-types.d.ts' }
}));
```

```js
// cms/access.js — access helpers are ordinary functions
/** @param {{ user?: { roles?: string[] } | null }} args */
export const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));
export const isEditor = ({ user }) => Boolean(user?.roles?.some((r) => r === 'admin' || r === 'editor'));
export const anyone = () => true;
/** Logged-in users see everything; the public sees only published entries. */
export const publishedOrEditor = ({ user }) =>
  isEditor({ user }) ? true : { _status: { equals: 'published' } };
```

```js
// cms/collections/users.js
import { isAdmin } from '../access.js';

/** @type {import('gluon-cms').CollectionConfig} */
export const Users = {
  slug: 'users',
  auth: {
    tokenExpiration: 60 * 60 * 24 * 7,     // session idle lifetime (seconds)
    maxLoginAttempts: 5,
    lockTime: 10 * 60,                     // seconds
    apiKeys: true                          // per-user API keys for REST clients outside the app
  },
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'email', 'roles'] },
  access: {
    admin: ({ user }) => Boolean(user?.roles?.length), // may log into /admin at all
    read: ({ user }) => (isAdmin({ user }) ? true : { id: { equals: user?.id } }),
    create: isAdmin,
    update: ({ user }) => (isAdmin({ user }) ? true : { id: { equals: user?.id } }),
    delete: isAdmin
  },
  fields: [
    // email and password fields are added automatically by `auth`
    { name: 'name', type: 'text', required: true },
    {
      name: 'roles', type: 'select', hasMany: true, required: true, defaultValue: ['editor'],
      options: ['admin', 'editor'],
      access: { update: isAdmin }          // field-level: only admins can change roles
    }
  ]
};
```

```js
// cms/collections/media.js
import { anyone, isEditor } from '../access.js';

/** @type {import('gluon-cms').CollectionConfig} */
export const Media = {
  slug: 'media',
  upload: {
    mimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'application/pdf'],
    imageSizes: [
      { name: 'thumbnail', width: 320, height: 320, fit: 'cover' }, // cropped around the focal point
      { name: 'small', width: 640 },
      { name: 'medium', width: 1024 },
      { name: 'large', width: 1920 }
    ],
    formats: ['webp'],                     // also write a WebP of every size
    focalPoint: true,
    placeholder: true                      // tiny blurred base64 preview for <Image>
  },
  access: { read: anyone, create: isEditor, update: isEditor, delete: isEditor },
  fields: [
    { name: 'alt', type: 'text', required: true, localized: true },
    { name: 'caption', type: 'textarea', localized: true }
  ]
};
```

```js
// cms/collections/insights.js
import { publishedOrEditor, isEditor } from '../access.js';
import { slugField } from 'gluon-cms';

/** @type {import('gluon-cms').CollectionConfig} */
export const Insights = {
  slug: 'insights',
  labels: { singular: { en: 'Insight', ar: 'مقال' }, plural: { en: 'Insights', ar: 'مقالات' } },
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'publishedAt', '_status'],
    listSearchableFields: ['title', 'excerpt'],
    preview: ({ doc, locale }) => `/${locale}/insights/${doc.slug}`
  },
  versions: { drafts: { autosave: { interval: 800 } }, maxPerDoc: 50 },
  access: { read: publishedOrEditor, create: isEditor, update: isEditor, delete: isEditor },
  hooks: {
    beforeChange: [
      ({ data, operation }) => {
        if (operation === 'create' && !data.publishedAt) data.publishedAt = new Date().toISOString();
        return data;
      }
    ],
    afterChange: [async ({ doc, req }) => { /* e.g. ping a search index */ }]
  },
  fields: [
    { name: 'title', type: 'text', required: true, localized: true, maxLength: 160 },
    slugField({ from: 'title' }),          // text, unique, indexed, auto-filled in the admin
    { name: 'publishedAt', type: 'date', required: true, admin: { position: 'sidebar' } },
    { name: 'author', type: 'relationship', relationTo: 'users', admin: { position: 'sidebar' } },
    { name: 'heroImage', type: 'upload', relationTo: 'media' },
    { name: 'excerpt', type: 'textarea', localized: true, maxLength: 300 },
    { name: 'body', type: 'richText', required: true, localized: true },
    { name: 'relatedProducts', type: 'relationship', relationTo: 'products', hasMany: true, maxRows: 4 },
    {
      name: 'seo', type: 'group',
      fields: [
        { name: 'title', type: 'text', localized: true, maxLength: 70 },
        { name: 'description', type: 'textarea', localized: true, maxLength: 160 },
        { name: 'image', type: 'upload', relationTo: 'media' }
      ]
    }
  ]
};
```

```js
// cms/collections/products.js
import { publishedOrEditor, isEditor } from '../access.js';
import { slugField } from 'gluon-cms';

const MINERALS = [
  { name: 'calcium', en: 'Calcium (Ca)', ar: 'الكالسيوم' },
  { name: 'magnesium', en: 'Magnesium (Mg)', ar: 'المغنيسيوم' },
  { name: 'sodium', en: 'Sodium (Na)', ar: 'الصوديوم' },
  { name: 'potassium', en: 'Potassium (K)', ar: 'البوتاسيوم' },
  { name: 'bicarbonate', en: 'Bicarbonate (HCO₃)', ar: 'البيكربونات' },
  { name: 'sulphate', en: 'Sulphate (SO₄)', ar: 'الكبريتات' },
  { name: 'chloride', en: 'Chloride (Cl)', ar: 'الكلوريد' },
  { name: 'nitrate', en: 'Nitrate (NO₃)', ar: 'النترات' },
  { name: 'fluoride', en: 'Fluoride (F)', ar: 'الفلوريد' },
  { name: 'silica', en: 'Silica (SiO₂)', ar: 'السيليكا' }
];

/** @type {import('gluon-cms').CollectionConfig} */
export const Products = {
  slug: 'products',
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'range', 'sizes'] },
  versions: { drafts: true },
  access: { read: publishedOrEditor, create: isEditor, update: isEditor, delete: isEditor },
  fields: [
    { name: 'name', type: 'text', required: true, localized: true },
    slugField({ from: 'name' }),
    { name: 'range', type: 'select', required: true, options: [
      { value: 'still', label: { en: 'Still', ar: 'طبيعية' } },
      { value: 'sparkling', label: { en: 'Sparkling', ar: 'فوارة' } }
    ] },
    { name: 'sizes', type: 'select', hasMany: true, options: ['330ml', '500ml', '1.5L', '5L'] },
    { name: 'image', type: 'upload', relationTo: 'media', required: true },
    { name: 'description', type: 'richText', localized: true },
    {
      // A fixed list of minerals, so plain number fields, not an array: each one becomes a real
      // column (minerals_calcium, …) that can be filtered, sorted and compared across products:
      // where: { 'minerals.calcium': { less_than: 10 } }, sort: '-minerals.magnesium'
      name: 'minerals', type: 'group',
      admin: { description: 'Typical analysis in mg/L. Leave empty if not on the label.' },
      fields: MINERALS.map(({ name, en, ar }) => ({
        name, type: 'number', min: 0, label: { en, ar }, admin: { step: 0.01, width: '33%' }
      }))
    },
    { name: 'ph', type: 'number', min: 0, max: 14, admin: { step: 0.1 } },
    { name: 'tds', type: 'number', min: 0, admin: { description: 'Total dissolved solids, mg/L' } }
  ]
};
```

```js
// cms/collections/pages.js
import { publishedOrEditor, isEditor } from '../access.js';
import { Hero, RichTextSection, ProductGrid, InsightList, CallToAction, MediaText } from '../blocks/index.js';

/** @type {import('gluon-cms').CollectionConfig} */
export const Pages = {
  slug: 'pages',
  admin: {
    useAsTitle: 'title',
    preview: ({ doc, locale }) => `/${locale}/${doc.slug === 'home' ? '' : doc.slug}`
  },
  versions: { drafts: { autosave: true } },
  access: { read: publishedOrEditor, create: isEditor, update: isEditor, delete: isEditor },
  fields: [
    { name: 'title', type: 'text', required: true, localized: true },
    { name: 'slug', type: 'text', required: true, unique: true, index: true,
      validate: (v) => /^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(v ?? '') || 'Lowercase letters, digits, - and /' },
    { name: 'layout', type: 'blocks', localized: true, minRows: 1,
      blocks: [Hero, RichTextSection, ProductGrid, InsightList, CallToAction, MediaText] },
    { name: 'seo', type: 'group', fields: [
      { name: 'title', type: 'text', localized: true },
      { name: 'description', type: 'textarea', localized: true }
    ] }
  ]
};

// cms/blocks/hero.js
/** @type {import('gluon-cms').Block} */
export const Hero = {
  slug: 'hero',
  labels: { singular: { en: 'Hero', ar: 'واجهة' }, plural: { en: 'Heroes', ar: 'واجهات' } },
  fields: [
    { name: 'heading', type: 'text', required: true },
    { name: 'subheading', type: 'textarea' },
    { name: 'image', type: 'upload', relationTo: 'media', required: true },
    { name: 'cta', type: 'group', fields: [
      { name: 'label', type: 'text' },
      { name: 'link', type: 'relationship', relationTo: ['pages', 'insights', 'products'] } // polymorphic
    ] }
  ]
};
```

```js
// cms/globals/navigation.js
import { anyone, isEditor } from '../access.js';

/** @type {import('gluon-cms').GlobalConfig} */
export const Navigation = {
  slug: 'navigation',
  access: { read: anyone, update: isEditor },
  fields: [
    { name: 'items', type: 'array', localized: true, maxRows: 8, fields: [
      { name: 'label', type: 'text', required: true },
      { name: 'type', type: 'select', defaultValue: 'internal', options: ['internal', 'external'] },
      { name: 'page', type: 'relationship', relationTo: 'pages',
        admin: { condition: { field: 'type', equals: 'internal' } } },
      { name: 'url', type: 'text',
        admin: { condition: { field: 'type', equals: 'external' } } },
      { name: 'children', type: 'array', fields: [ /* same shape, one level */ ] }
    ] }
  ]
};
// footer.js and site-settings.js follow the same pattern (columns of links, social links, contact
// details, default SEO image, analytics ID).
```

### 2.2 Config checking

`createCMS(config)` runs a **sanitize** step once at startup and throws one error listing every
problem, with the path in the config (`collections[3].fields[5].relationTo`). It checks, among
other things: unique slugs; field names are valid identifiers and not reserved (`id`, `_status`,
`createdAt`, …); `relationTo` targets exist; `upload` fields point at upload collections;
`useAsTitle` names a top-level text-like field; collection slugs avoid reserved REST path words
(`globals`, `preview`); `localized` is not set inside an `array` or
`blocks` field (v1 rule, §15.1); `admin.condition` references sibling fields; `localization`
locale codes are valid BCP 47 tags; the `secret` is present and long enough in production.

Sanitize fills defaults (labels from names, default access, timestamps, auth fields, upload fields,
`_status` when drafts are on) so the rest of the code works on one normalised shape.

### 2.3 Field types and options

Common field options: `name`, `label` (string or `{ en, ar }`), `required`, `unique`, `index`,
`localized`, `defaultValue` (value or `({ user, locale }) => value`), `validate`,
`access: { read, create, update }`, `hidden` (never sent from the API), and
`admin: { description, placeholder, position: 'main' | 'sidebar', readOnly, hidden, width, condition }`.

| Type | Type-specific options | Stored as (SQLite / Postgres) |
|---|---|---|
| `text` | `minLength`, `maxLength` | `text` / `varchar` |
| `textarea` | `minLength`, `maxLength`, `admin.rows` | `text` / `text` |
| `email` | — (lower-cased, syntax-checked) | `text` / `varchar` |
| `number` | `min`, `max`, `integer`, `admin.step` | `real` or `integer` / `double precision` or `integer` |
| `checkbox` | — | `integer` 0/1 / `boolean` |
| `select` | `options`, `hasMany` | `text` / `varchar`; `hasMany` → JSON array |
| `date` | `admin.date: { pickerAppearance: 'dayOnly' \| 'dayAndTime' \| 'timeOnly' }` | ISO-8601 UTC `text` / `timestamptz(3)` |
| `richText` | `features` (marks, headings, lists, links, uploads, relationships) | JSON |
| `upload` | `relationTo` (upload collection), `hasMany`, `filterOptions` | same as `relationship` |
| `relationship` | `relationTo` (string or array = polymorphic), `hasMany`, `minRows`, `maxRows`, `filterOptions` | FK column or `_rels` rows (§4.3) |
| `array` | `fields`, `minRows`, `maxRows`, `labels` | JSON |
| `group` | `fields` | flattened into parent columns (`seo_title`) |
| `blocks` | `blocks`, `minRows`, `maxRows` | JSON |
| `row`, `collapsible`, `tabs` | layout only, no data | — |

`admin.condition` is **declarative** in v1 (`{ field, equals | notEquals | in | exists }`, combinable
with `and`/`or`) so it can be sent to the browser as data. Function conditions would need the
config in the browser bundle; that is a later, plugin-era feature.

---

## 3. How a site wires it up

```
my-site/
├─ cms.config.js
├─ cms/                               # collections, globals, blocks, access helpers
├─ migrations/                        # generated, committed
├─ uploads/                           # local disk storage (git-ignored)
├─ vite.config.js                     # plugins: [sveltekit(), gluon()]
└─ src/
   ├─ app.html                        # <html lang="%gluon.lang%" dir="%gluon.dir%">
   ├─ hooks.server.js
   ├─ lib/server/cms.js
   └─ routes/
      ├─ (site)/+layout.svelte        # the website's header/footer live here, not in the root
      ├─ (site)/[[lang=locale]]/insights/[slug]/+page.server.js
      ├─ (cms)/admin/[...path]/+page.server.js
      ├─ (cms)/admin/[...path]/+page.svelte
      └─ api/[...path]/+server.js
```

```js
// src/lib/server/cms.js   — src/lib/server: SvelteKit refuses to bundle it for the browser
import { createCMS } from 'gluon-cms';
import config from '../../../cms.config.js';

export const cms = await createCMS(config); // reads process.env
```

```js
// src/hooks.server.js
import { sequence } from '@sveltejs/kit/hooks';
import { cms } from '#lib/server/cms.js';

export const handle = sequence(cms.handle /* , your own handles */);
```

`cms.handle` does four things per request: reads the session cookie or API key (only when one is
present) and sets `event.locals.user`; sets `event.locals.cms`, a Local API bound to this request
(its user, locale and draft mode); resolves `lang`/`dir` and replaces `%gluon.lang%` and
`%gluon.dir%` in `app.html`; and adds security headers on admin and API responses.
*(Built in Phase 2: user, `locals.cms`, sliding-session cookie refresh and headers. The
`lang`/`dir` replacement, `locals.locale` and preview (draft) mode in Phase 5.)*

```js
// src/routes/(cms)/admin/[...path]/+page.server.js
export { load, actions } from 'gluon-cms/sveltekit/admin';
```

```svelte
<!-- src/routes/(cms)/admin/[...path]/+page.svelte -->
<script>
  import { Admin } from 'gluon-cms/admin';
  let { data, form } = $props();
</script>

<Admin {data} {form} />
```

```js
// src/routes/api/[...path]/+server.js
export { GET, POST, PATCH, DELETE, OPTIONS } from 'gluon-cms/sveltekit/rest';
```

The handlers find the CMS through `event.locals.cms`, so the route files stay one line and never
import the config. A site's own routes under `/api` (e.g. `/api/contact/+server.js`) still work:
SvelteKit prefers the more specific route. That also means a collection cannot share a slug with
such a route; sanitize cannot see routes, so the docs call this out.

Why the `(site)` / `(cms)` route groups: the root `+layout.svelte` applies to every page, so the
website's chrome must live in a group layout, or the admin would render inside the site header.

Reading content, exactly as in the brief:

```js
// src/routes/(site)/[[lang=locale]]/insights/[slug]/+page.server.js
import { error } from '@sveltejs/kit';
import { cms } from '#lib/server/cms.js';

export async function load({ params }) {
  const { docs } = await cms.find({
    collection: 'insights',
    where: { slug: { equals: params.slug } },
    locale: params.lang ?? 'en',
    depth: 1,
    limit: 1
  });
  if (!docs.length) error(404);
  return { insight: docs[0] };
}
```

Called on the imported `cms` with no `user`, this runs as an **anonymous visitor**: access control
applies, so only what the config makes public comes back, and drafts never do. Use
`locals.cms.find(...)` instead to act as the logged-in user and to honour preview/draft mode
(§16). Pass `overrideAccess: true` only for trusted system work such as a sitemap or a seed script.

---

## 4. Database: schema generation and migrations

### 4.1 Adapter-neutral table model

Sanitized config → **table model**: a plain description of tables, columns (abstract types such as
`text`, `number`, `bool`, `timestamp`, `json`, `id`), indexes, unique constraints and foreign keys.
The model is built in `gluon-cms/src/database/`, independent of dialect, and is unit-tested on its
own. `@gluon-cms/drizzle` turns it into real Drizzle tables for the dialect (`sqliteTable` or
`pgTable`). Both happen in memory at startup; there is no generated schema file to drift out of
date. (`gluon generate:db-schema` can still write one, for people who want raw Drizzle queries.)

### 4.2 Tables per collection

Example for `insights` (localized fields, drafts on, relationships):

| Table | Columns |
|---|---|
| `insights` | `id` (PK), `slug` (unique), `published_at`, `author_id` → `users.id` (set null), `hero_image_id` → `media.id` (set null), `seo_image_id` → `media.id`, `created_at`, `updated_at` |
| `insights_locales` | `id`, `_parent_id` → `insights.id` (cascade), `_locale`, `_status`, `_published_at` (per-locale publishing, §14), `title`, `excerpt`, `body` (json), `seo_title`, `seo_description`; unique(`_parent_id`, `_locale`) |
| `insights_rels` | `id`, `parent_id` → `insights.id` (cascade), `path`, `locale`, `order`, `products_id` → `products.id` (cascade), `pages_id`, `media_id`, … one nullable FK column per target collection used anywhere in the collection |
| `_insights_v` | `id`, `parent_id` → `insights.id` (cascade), `version` (json), `status`, `autosave`, `latest`, `created_by`, `created_at`, `updated_at`; index(`parent_id`, `latest`) |

Rules:

- **Scalar top-level fields** → columns. **Group** sub-fields → flattened columns
  (`seo_title`). These are filterable, sortable and indexable.
- **Localized** scalar fields → columns in `<slug>_locales`, one row per locale.
- **hasOne, single-target relationship/upload** at top level or in a group → FK column
  `<name>_id`, `ON DELETE SET NULL`.
- **hasMany or polymorphic relationships**, and **every relationship inside rich text, arrays and
  blocks** → rows in `<slug>_rels` with a `path` like `layout.2.cta.link` and `locale`. Deleting a
  target removes the row (`CASCADE`); a sweep then removes the dangling reference from the JSON in
  the same transaction.
- **Arrays, blocks, rich text** → JSON columns (`text` with JSON in SQLite, `jsonb` in Postgres).
  Every array row and block gets a stable `id` (UUIDv7) for keyed editing and diffing.
- **Globals** → the same layout with a single row (`navigation`, `navigation_locales`, …).
- **System tables**: `_gluon_sessions`, `_gluon_migrations`, `_gluon_preferences` (per-user admin
  settings: list columns, sort, admin language), `_gluon_api_keys`; `_gluon_schedules` when a
  collection or global has [scheduled publishing](#147-scheduled-publishing-added-later).
- Auth collections get `email` (unique, lower-cased), `password_hash`, `login_attempts`,
  `lock_until`, `reset_token_hash`, `reset_token_expires`. `password_hash` and the reset columns
  are never selected by read operations.

### 4.3 Why JSON for arrays and blocks (decided)

Payload's SQL adapters store each array and each block type in its own table. That makes every
read a multi-table join, every write a delete-and-reinsert across many tables, and multiplies the
work for drafts, versions and locales. For a corporate site the content inside blocks is almost
never filtered or sorted on; it is read whole and rendered.

So Gluon stores arrays and blocks as JSON and keeps the two things JSON loses:

- **Referential integrity and reverse lookups** come from the `_rels` mirror (every relationship
  anywhere in the document has a row with a real foreign key).
- **Querying inside them**, when needed, uses dotted paths compiled to `json_extract` (SQLite) or
  `->>` (Postgres): `where: { 'layout.blockType': { equals: 'productGrid' } }` ("pages that use
  the product grid") becomes an `EXISTS` over `json_each`/`jsonb_array_elements`. v1 supports
  `equals`, `in`, `exists` on these paths.

The cost: no SQL-level `unique` inside arrays/blocks (a custom `validate` covers it), no range
filters or sorting on values inside them, and filtering inside JSON is slower than on a column.

**Modelling rule that follows:** data you will filter, sort or compare on belongs in top-level
fields, groups (flattened to columns) or its own collection, not in an array. Product minerals are
the example: a fixed list, so a group of number fields (§2.1), not an array of rows.

**Kept open for later:** the storage of each field goes through one interface in
`database/`, so a per-field `storage: 'table'` option (relational storage for the few arrays that
need real queries) can be added after v1 without migrating existing JSON content.

### 4.4 Migrations

```
migrations/
├─ 20261218T101500_initial.js      # up() / down(): SQL statements, editable
└─ 20261218T101500_initial.json    # snapshot of the schema after this migration
```

```js
// migrations/20261218T101500_initial.js (generated)
export async function up({ execute }) {
  await execute("CREATE TABLE `insights` ( ... )");
}
export async function down({ execute }) {
  await execute("DROP TABLE `insights`");
}
```

`execute(sql)` queues statements; they run together in one transaction after `up`/`down`
returns, with foreign-key checks off so SQLite can rebuild tables without cascading deletes.
Migrations are loaded from the folder at run time by the CLI; a generated `index.js` for bundlers
is deferred until a deploy target needs it.

**Renames.** drizzle-kit cannot tell a rename from "drop one column, add another" and stops to
ask in an interactive prompt, which fails in scripts and CI and would hang a dev server. Gluon
never lets it get there (`@gluon-cms/drizzle` `plan.js`): renames the developer names are
applied first (`ALTER TABLE … RENAME COLUMN`), then the rest is split into a drops-only diff and an
additions-only diff, neither of which is ambiguous. When a table has columns both removed and
added (or tables are both removed and added) `migrate:create` refuses and explains the two ways
forward: `--rename table.old:new` to keep the data, or `--accept-drops`. Rename specs use
database names: a localized field lives in `<table>_locales`, a group field is `group_field`.

Commands (the `gluon` CLI loads `cms.config.js` and `.env` itself):

| Command | What it does |
|---|---|
| `gluon migrate:create [name]` | Builds the schema from the config, diffs it against the latest snapshot with `drizzle-kit`'s API, writes the SQL as a migration plus a new snapshot. Refuses drop+add pairs that could be renames until `--rename table.old:new` or `--accept-drops` says which. |
| `gluon migrate` | Applies pending migrations in order, each in a transaction, recorded in `_gluon_migrations`. |
| `gluon migrate:status` | Lists applied and pending migrations. |
| `gluon migrate:down` | Rolls back the last batch. |
| `gluon migrate:fresh` | Drops everything and re-applies (refuses when `NODE_ENV=production`). |
| `gluon backup`, `backup:verify`, `restore` | Encrypted backups of the database and local uploads, restore drills and restores; see [deployment.md](deployment.md#backups). |

**Development**: with `push: true`, startup syncs the database to the config directly, without
writing migrations. The schema last pushed is kept in the `_gluon_schema` table and the change is
planned from it like a migration (so push never prompts either). If the change would delete
stored values (a removed field that has data, which includes a renamed one) it stops and lists
them; `push: { acceptDataLoss: true }` applies it anyway. Push refuses a database that already
has tables it did not create. Mixing push and migrations on one database is refused: once `migrate` has run against a
database, push is disabled for it.

**Production**: run `gluon migrate` as a deploy step before the new version starts, or set
`db.migrate: 'onStartup'`. Startup refuses to serve if the database is behind the migrations it
knows about.

**Data migrations**: `up({ execute, db, cms })` also receives the Drizzle database and a Local API
instance, for backfills. The docs warn that `cms` reflects the *current* config, not the config at the time the
migration was written.

### 4.5 As built in Phase 6: two databases

- **One implementation, two dialects.** The document store, query compiler, migrator and push live
  in `@gluon-cms/drizzle`; a dialect file holds column types, JSON operators and error mapping, and
  an adapter package holds the connection. The unit test suite runs on SQLite, PGlite and Postgres.
- **Dates** are `timestamp(3) with time zone` on Postgres, always read as ISO strings.
- **JSON comparisons** on Postgres compare `jsonb` values, so numbers inside arrays compare as
  numbers (10 > 9) and not as text.
- **drizzle-kit's SQL is adjusted** (`cleanStatements`): it writes `"public".` into foreign keys,
  which breaks other schemas, and leaves out the `USING` that a type change needs.
- **Names over 63 bytes** would be cut silently by Postgres: table and column names that long are
  refused, index names are shortened with a hash.
- **SQLite's folder** is made when missing; SQLite's own error does not say that is the problem.

---

## 5. One core for every entry point

```mermaid
flowchart LR
  subgraph Entry points
    L["Local API<br/>cms.find() in +page.server.js"]
    R["REST API<br/>/api/[...path]/+server.js"]
    A["Admin panel<br/>load + form actions"]
  end
  L --> O
  R -->|parse request, auth from cookie/API key| L
  A -->|load data, save via actions| L
  subgraph Core
    O["Operation<br/>find · findByID · create · update · delete · count<br/>findGlobal · updateGlobal · login · versions …"]
    O --> AC["Access control<br/>collection + field"]
    AC --> H1["beforeValidate hooks"]
    H1 --> V["Validation<br/>built-in + custom"]
    V --> H2["beforeChange hooks"]
    H2 --> DB[("Database adapter<br/>Drizzle · SQLite / Postgres")]
    DB --> H3["afterChange hooks"]
    H3 --> RD["Read pipeline<br/>field read access · depth population · afterRead hooks"]
  end
```

The REST API and the admin panel **call the Local API**; they never touch the database adapter.
Their only jobs are translating HTTP into operation arguments (including who the user is) and
translating results and errors back into HTTP or UI state.

### 5.1 The request context (`req`)

Every operation receives a `req` object that travels through access functions, hooks and nested
calls:

```js
/** @typedef {Object} GluonRequest
 * @property {User|null} user
 * @property {string} locale          // 'en' | 'ar' | 'all'
 * @property {string|false} fallbackLocale
 * @property {boolean} draft          // read latest drafts instead of published state
 * @property {Transaction} [transaction]  // set while inside a write
 * @property {Record<string, unknown>} context  // free-form bag shared by hooks of one operation tree
 * @property {import('@sveltejs/kit').RequestEvent} [event]  // present for HTTP/admin calls
 * @property {GluonCMS} cms
 */
```

A hook that calls `cms.update({ ..., req })` **joins the current transaction**. This matters most
on SQLite, which allows one writer at a time: the adapter makes the writes of one process wait their
turn (`packages/db-sqlite/src/write-queue.js`), so a call without `req` would wait for the very
transaction it was made in, and fails with `SQLITE_BUSY` after `busyTimeout`. Outside a transaction,
calls without `req` start their own.

### 5.2 The write pipeline (`create` / `update`)

1. Resolve collection, locale, `req`. Start a transaction (or join `req.transaction`).
2. **Collection access** (`create`/`update`). A `Where` result on update is added to the query that
   loads the original document; no match → `403`/`404`.
3. Load `originalDoc` (update only).
4. **Field write access**: values for fields the user may not create/update are dropped silently
   (Payload behaviour); unknown keys and system fields are dropped.
5. Fill `defaultValue`s (top-level on create only; new array rows and blocks always), so hooks
   see the defaults.
6. `beforeValidate` hooks.
7. **Validate** every field (required, type, min/max, lengths, options, relationship targets
   exist, unique pre-check, custom `validate`). Targets are checked for existence, not for the
   user's read access, so an editor may link to a draft they can see in the admin but a visitor
   cannot; population on read applies read access. All errors are
   collected, not just the first. Drafts skip `required` (§14).
8. `beforeChange` hooks (auth collections: password hashing happens here, internally).
9. Write: main row, locale rows, `_rels` rows, version row. Unique constraint violations from the
   database are mapped back to the field (covers races the pre-check missed).
10. Commit, then `afterChange` hooks with the final document. (`afterChange` runs after commit so
    hooks that send emails or ping webhooks never act on a rolled-back write; a hook needing
    atomicity uses `beforeChange`.)
11. Run the read pipeline on the result and return it.

`delete`: access → `beforeDelete` → delete in a transaction (FK cascades, JSON reference sweep,
file deletion is queued until commit) → `afterDelete`.

### 5.3 The read pipeline (`find` / `findByID` / `findGlobal`)

1. **Collection read access** → `true`, `false` (`403`), or a `Where` that is **AND-ed** with the
   caller's `where`.
2. Check the caller's `where`, `sort` and `select`: only known fields, and **only fields the user
   can read** (otherwise filtering becomes an oracle for hidden values).
3. Query (main table in published mode, latest versions in draft mode).
4. **Population** to `depth` (default 1, hard cap `maxDepth`, default 3). IDs are collected per
   target collection per level and loaded with one `IN` query each, **through the read operation
   of the target collection**, so its access control and hooks apply. A per-request cache avoids
   loading the same document twice. Unreadable targets come back as the bare ID.
5. **Field read access**: fields the user may not read are removed (also inside groups, arrays,
   blocks).
6. `afterRead` hooks.
7. Locale handling: one locale with fallback, or `locale: 'all'` returns `{ en, ar }` objects for
   localized fields (used by the admin panel and versions).

### 5.4 Errors

One error hierarchy, mapped consistently by each entry point:

| Error | REST status | Admin panel |
|---|---|---|
| `ValidationError` `{ errors: [{ path, message }] }` | 400 | messages under each field, summary at top, focus moves to the first |
| `Forbidden` | 403 | "You don't have access" view |
| `NotFound` | 404 | 404 view |
| `Unauthorized` | 401 | redirect to login |
| `LockedAccount`, `RateLimited` | 423 / 429 | message on the login form |
| anything else | 500, no internals in production | generic error, details logged server-side |

---

## 6. Local API

```js
const cms = await createCMS(config, { env });

await cms.find({ collection, where, sort, limit, page, depth, select, locale, fallbackLocale,
                 draft, user, overrideAccess, req, pagination });
// → { docs, totalDocs, limit, page, totalPages, hasPrevPage, hasNextPage, prevPage, nextPage }
await cms.findByID({ collection, id, depth, select, locale, draft, user, overrideAccess, req });
await cms.count({ collection, where, user, overrideAccess, req, draft });   // → { totalDocs }
await cms.create({ collection, data, draft, locale, file, user, overrideAccess, req });
await cms.update({ collection, id, data, draft, locale, autosave, user, overrideAccess, req });
await cms.delete({ collection, id, user, overrideAccess, req });
await cms.findGlobal({ slug, depth, locale, draft, user, overrideAccess, req });
await cms.updateGlobal({ slug, data, draft, locale, user, overrideAccess, req });

// versions (Phase 5)
await cms.findVersions({ collection, where: { parent: { equals: id } }, ... });
await cms.restoreVersion({ collection, id: versionId, user, req });
await cms.publish({ collection, id, locale: 'en' | 'all', user, req });   // publish one language or all
await cms.unpublish({ collection, id, locale: 'ar' | 'all', user, req });

// auth (Phase 2)
await cms.login({ collection: 'users', email, password });  // → { user, token, expiresAt }
await cms.forgotPassword({ collection: 'users', email });
await cms.resetPassword({ collection: 'users', token, password });

cms.handle;              // SvelteKit handle
cms.forRequest(event);   // request-bound Local API (what locals.cms is)
cms.config;              // sanitized config
cms.db;                  // the Drizzle instance, for raw queries (bypasses everything)
```

**Access defaults** (from the brief): access control is **enforced** on every Local API call
unless `overrideAccess: true` is passed. With no `user` and no `req`, the call runs as an
anonymous visitor. (This differs from Payload, which skips access in the Local API by default.)

**`where`** (Payload-compatible shape):

```js
{
  and: [
    { _status: { equals: 'published' } },
    { or: [{ title: { like: 'water' } }, { 'seo.title': { like: 'water' } }] },
    { publishedAt: { less_than_equal: new Date().toISOString() } },
    { relatedProducts: { in: [id1, id2] } },
    { 'author.name': { equals: 'Sara' } }          // one hop across a hasOne relationship
  ]
}
```

Operators: `equals`, `not_equals`, `in`, `not_in`, `like` (case-insensitive substring),
`contains` (for `hasMany`), `greater_than`, `greater_than_equal`, `less_than`, `less_than_equal`,
`exists`. Sort: `'-publishedAt'` or `['-publishedAt', 'title']`. `select: { title: true,
slug: true }`. `limit: 0` with `pagination: false` returns everything (Local API only; REST caps
`limit`).

---

## 7. REST API

Mounted at `routes.api` (default `/api`). Same operations, same access control: the user comes
from the session cookie or an `Authorization: users API-Key <key>` header.

| Method & path | Operation |
|---|---|
| `GET /api/:collection` | `find` (query: `where`, `sort`, `limit`, `page`, `depth`, `select`, `locale`, `fallback-locale`, `draft`) |
| `GET /api/:collection/count` | `count` |
| `GET /api/:collection/:id` | `findByID` |
| `POST /api/:collection` | `create` (JSON, or `multipart/form-data` for uploads: `file` + `_payload` JSON) |
| `PATCH /api/:collection/:id` | `update` |
| `DELETE /api/:collection/:id` | `delete` |
| `POST /api/:collection/:id/publish?locale=en` · `…/unpublish?locale=en` | publish / unpublish one language (`locale=all` for every language) |
| `GET /api/:collection/versions` · `GET …/versions/:id` · `POST …/versions/:id` | list / read / restore versions |
| `GET /api/globals/:slug` · `POST /api/globals/:slug` | `findGlobal` / `updateGlobal` |
| `GET /api/globals/:slug/versions` … | global versions |
| `POST /api/:auth/login` (`:auth` = an auth collection, e.g. `users`) · `/logout` · `GET /api/:auth/me` | session login/logout/current user |
| `POST /api/:auth/forgot-password` · `/reset-password` · `/first-register` | password reset, first admin |
| `GET /api/:upload/file/:filename` | serve a stored file (honours the collection's read access) |

Query strings use bracket notation (`?where[slug][equals]=hello&depth=0`), parsed by a small
built-in parser that refuses `__proto__`/`constructor`/`prototype` keys and limits nesting depth.
`?where=<url-encoded JSON>` is accepted too. REST caps `limit` (default max 100) and `depth`
(`maxDepth`). Responses are JSON; errors are `{ errors: [{ message, path? }] }`.

CORS: off by default (same-origin app). `cors: ['https://other.example']` enables it for listed
origins, never `*` with credentials.

Bulk update/delete by `where` is **not** in v1.

---

## 8. Admin panel

### 8.1 Mounting and routing

The admin panel is an ordinary SvelteKit page at `src/routes/(cms)/admin/[...path]`. The exported
`load` parses `params.path` into a view:

| URL | View |
|---|---|
| `/admin` | dashboard (collections, globals, recent changes) |
| `/admin/login`, `/logout`, `/forgot-password`, `/reset-password?token=…`, `/create-first-user` | auth views |
| `/admin/collections/:slug` | list view (table; grid for upload collections = media library) |
| `/admin/collections/:slug/create` · `/:id` | edit view |
| `/admin/collections/:slug/:id/versions` · `/versions/:versionId` | history, compare, restore |
| `/admin/globals/:slug` (+ `/versions`) | global edit view |
| `/admin/account` | own profile, password, API key, admin language |

So the panel gets SvelteKit's SSR, routing, link prefetching, focus management and route
announcements for free, and it lives on the same origin as the site (which is what makes live
preview simple). The admin code is only in the `/admin` chunk; site pages never load it. The rich
text editor is imported dynamically in the edit view only.

Data loading: `load` checks the session (`access.admin` on the user's collection), runs the
Local API as that user, and returns the view's data plus the **client config**.

Saving: form actions (`?/save`, `?/publish` (current language or all), `?/unpublish`, `?/delete`, `?/restore`,
`?/validate`, `?/autosave`), always through `use:enhance`. The edit form posts the document as one
JSON field, because nested arrays/blocks do not map cleanly to form fields. Simple forms (login,
forgot password, delete confirmation) are plain HTML forms and work without JavaScript.
SvelteKit's built-in origin check on form actions applies.

### 8.2 Client config

`sanitizeForClient(config)` produces a JSON-safe copy: slugs, labels, field shapes, options,
declarative conditions, admin settings, locales. It strips functions (`access`, `hooks`,
`validate`, `defaultValue` functions), `db`, `email`, `secret`, `upload.storage`. It is computed
once at startup. Per-request permissions (which collections/fields this user can read, create,
update) are computed by evaluating access functions and sent alongside, so the UI hides or
disables what the user cannot do (the server enforces it regardless).

### 8.3 Components and state

- `<Admin>` → shell (skip link, header with admin-language and content-locale switchers, nav,
  main) → the view component.
- Edit view: a single `$state` document object (deep reactive proxy); a recursive
  `<FieldRenderer>` picks the component for each field type from a registry (keeps a plugin
  system possible later). Errors are a `$state` map keyed by path (`layout.2.heading`).
  `$derived` tracks dirtiness; unsaved changes are protected by `beforeNavigate` and
  `beforeunload`.
- Validation feedback: built-in rules run instantly in the browser using the **same pure
  validator functions** the server uses (exported from `gluon-cms/client`). Custom `validate`
  functions run on the server, through a debounced `?/validate` action that runs the full
  server-side validation without saving. The save itself always validates on the server.
- Styling: plain component CSS with CSS custom properties for theming (colours, radius, font);
  no CSS framework is imposed on the host site. **Logical properties only** (`margin-inline-start`,
  `inset-inline-end`), so RTL works without a second stylesheet.

### 8.4 Accessibility (WCAG 2.1 AA) and tablet use

- Landmarks, one `h1` per view, skip link, visible focus styles, colour tokens checked for 4.5:1
  contrast (3:1 for UI parts), no information by colour alone, `prefers-reduced-motion` respected.
- Dialogs use the native `<dialog>` element with `showModal()` (focus containment and `Esc` built
  in); popovers use the `popover` attribute.
- The relationship/upload picker is a combobox following the WAI-ARIA Authoring Practices pattern
  (built in-house, see §21).
- Arrays and blocks: every row has keyboard-operable "move up", "move down", "duplicate",
  "remove" buttons; drag-to-reorder (pointer events) is an extra, not the only way.
- Errors are linked to inputs with `aria-describedby` and `aria-invalid`; an error summary
  receives focus on a failed save.
- Shortcuts: `Ctrl/⌘+S` save. No single-key shortcuts (WCAG 2.1.4).
- Tablet: layouts reflow from 768 px; the sidebar collapses; touch targets ≥ 44×44 px; the live
  preview pane becomes a toggle below 1024 px.
- Checked automatically with axe-core in the Playwright tests, plus a manual keyboard pass per
  phase.

### 8.5 As built in Phase 3

**SvelteKit 3.** Apps import `src/lib` as `#lib/…` (a `package.json` `imports` entry) instead of
`$lib`, the Kit config lives in `vite.config.js` (`sveltekit({ adapter })`), and environment
variables come from `$app/env/private` when declared with `defineEnvVars`. Gluon itself uses
`$app/state`, `$app/forms` (`enhance`), `$app/navigation` (`goto`, `beforeNavigate`) and the
`fail` / `redirect` / `isRedirect` helpers from `@sveltejs/kit`; it does not use remote functions
(still experimental in 3.5).

**adapter-node needs `ORIGIN`.** SvelteKit compares a form post's `Origin` header with the URL it
thinks it is serving. Behind adapter-node that URL comes from `ORIGIN` (or `PROTOCOL_HEADER` and
`HOST_HEADER`); without it every admin form is refused with 403. Gluon's own origin check
(`checkOrigin`) also runs in development, where SvelteKit's does not.

Differences from §8.1–8.4:

| Design | As built | Why / when |
|---|---|---|
| `/admin/reset-password?token=…` | `/admin/reset/:token` | The token is not in a query string that tools log as "parameters"; same reset email link format as the REST API |
| `/admin/logout` route | `?/logout` form action (a POST) | Signing out by GET can be triggered by any image tag on another site |
| `?/validate` action for custom `validate` functions while typing | Not built; the browser runs the built-in rules, the server runs everything on save | Still not built after Phase 5 (autosave did not need it); later |
| Field components from a registry (plugin-ready) | A `switch` in `Field.svelte` | The registry comes with the plugin work after v1; the switch is in one file |
| Dashboard shows recent changes | Cards per collection and global | Still not built after Phase 5; later, from the versions table |
| Admin-language switcher | English only; the interface text goes through `t()` | Built in Phase 5 (§15.2) |
| `.d.ts` via `@sveltejs/package` | Source `.svelte` and `.js` are exported directly | Packaging was done in Phase 6: §17.1 |
| End-to-end tests also run on Bun | Node only | Bun is not installed here; the CI e2e job uses Node 24 |

Other Phase 3 decisions:

- **Edit forms need JavaScript.** The document is posted as one JSON field so arrays, groups and
  conditional fields round-trip exactly. Sign-in, password reset and sign-out work without it.
- **List filters are AND-only**, in the URL (`where[field][op]=value`, at most 20), so every list
  can be bookmarked and shared. OR filters are possible through the REST API.
- **Field permissions inside arrays and blocks** are evaluated once per field with the whole
  document, not once per row. Per-row rules are still enforced by the server on save.
- **Account tools:** API keys and "sign out other sessions" live on `/admin/account`; unlocking an
  account and signing out all of another user's sessions live on that user's edit page, for
  users with update access to it.
- **`gluon-cms/client`** exists from Phase 3 with the shared validators, conditions and
  `slugify`; rich-text rendering, images and live preview join it in Phases 4–5.

---

## 9. Auth and sessions

### 9.1 Users and roles

Any collection with `auth: true` is an auth collection; `admin.user` names the one that may log
into the admin panel. Roles are an ordinary `select` field with `hasMany` (as in the `Users`
example), so access functions read `user.roles`. Gluon adds helpers, not a role engine. On an empty
database, `/admin` sends you to **create-first-user**, which creates the first user with every
role listed in the `roles` field's options; that route then stops working.

### 9.2 Passwords

- `scrypt` from `node:crypto`, OWASP parameters (N=2¹⁷, r=8, p=1, 16-byte salt, 64-byte key).
- Stored as `$scrypt$n=131072,r=8,p=1$<salt>$<hash>`. Parameters are read from the stored value, so
  they can be raised later; a successful login re-hashes when the stored parameters are older.
- Comparison with `crypto.timingSafeEqual`. For unknown emails Gluon still hashes a dummy password,
  so response time does not reveal whether the account exists.
- Hashing is memory-heavy (128 MiB each), so a small semaphore limits concurrent hashes (default 4)
  to bound memory and blunt denial-of-service.
- Policy: min length 12 (configurable), max 256; no composition rules (NIST 800-63B).

### 9.3 Sessions

- On login: 32 random bytes → base64url token. The database stores only
  `HMAC-SHA256(secret, token)` (plain SHA-256 when there is no secret, development only) in
  `_gluon_sessions` (`id`, `user_id`, `collection`, `expires_at`, `created_at`, `last_used_at`,
  `user_agent`). A stolen database copy does not contain usable sessions.
- Cookie: `__Host-gluon_session` in production (`Secure`, `Path=/`, no `Domain`), `HttpOnly`,
  `SameSite=Lax`. In dev over plain `http://localhost` the name drops the `__Host-` prefix.
- Sliding expiry: idle lifetime `tokenExpiration` (default 7 days), extended when less than half
  remains; absolute maximum 30 days.
- A new session on every login (no fixation). Logout deletes the row. Resetting a password
  deletes **all** of that user's sessions; changing it while signed in deletes all *other*
  sessions and keeps the one that made the change. Admins revoking another user's sessions comes
  with the admin account views (Phase 3).
- The token is only ever in the cookie: the login response body does not contain it.
- `cms.handle` only queries sessions when the cookie is present.

### 9.4 Password reset

`forgot-password` always answers "if that account exists, we sent an email" (no enumeration). The
reset token is 32 random bytes; only its hash is stored, it expires after 1 hour and works once.
Emails go through `config.email.send`.

### 9.5 API keys

For REST clients outside the app. Generated from a signed-in session (REST now, the account view
in Phase 3), shown once, stored as an HMAC like sessions in `_gluon_api_keys`, sent as
`Authorization: users API-Key gk_<token>`; the collection in the header must match the key's. The
request runs as that user, so the user's access rules apply. Keys can be revoked, and cannot be
used to manage keys.

---

## 10. Access control

```js
access: {
  read:   (args) => boolean | Where,   // Where is ANDed into every query
  create: (args) => boolean,
  update: (args) => boolean | Where,
  delete: (args) => boolean | Where,
  admin:  (args) => boolean,           // auth collections only: may use the admin panel
  readVersions: (args) => boolean | Where   // when versions are on; defaults to update
}
// args: { req, user, id?, data? }
```

Field level: `access: { read, create, update }`, returning booleans only.

Defaults **[decide]**: collection and global operations default to "logged-in user" (`({ user }) =>
Boolean(user)`); field-level access defaults to allowed. So nothing is public until the config says
so, which is why the example uses `anyone` and `publishedOrEditor` explicitly.

Where it is enforced: in the operations, which are the only path to the database adapter apart from
the raw `cms.db` escape hatch. A shared test suite runs the same access scenarios through the Local
API, REST and admin form actions (§20).

---

## 11. Hooks

On collections: `beforeValidate`, `beforeChange`, `afterChange`, `beforeDelete`, `afterDelete`,
`afterRead`. On globals: the same minus the delete hooks. Each is an array of functions that run
in order, may be async, and receive:

```js
{ data, originalDoc, doc, operation /* 'create'|'update'|'read'|'delete' */, req, collection | global, context }
```

`before*` hooks may return modified `data` (returning `undefined` keeps it). Throwing a
`ValidationError` from `beforeValidate`/`beforeChange` produces field errors; any other throw aborts
the operation and rolls back. `req.context` is shared across the whole operation tree, e.g. to stop
an `afterChange` hook that updates the same document from looping
(`if (req.context.skipSync) return`).

Field-level hooks are not in v1 (the brief asks for collection/global hooks); the hook runner is
written so they can be added without changing the operations.

---

## 12. Media uploads

- Any collection with `upload: {...}` is an upload collection. Gluon adds `filename`, `mimeType`,
  `filesize`, `width`, `height`, `focalX`, `focalY` (0–100, default 50), `sizes` (JSON:
  `{ thumbnail: { filename, width, height, mimeType, filesize }, … }`), `placeholder`, and `url`
  (computed on read).
- Upload flow: multipart request → **checks** (size limit while streaming; MIME type from the
  file's **magic bytes**, not the client's claim or extension, against the collection's
  `mimeTypes` allowlist) → filename sanitized and made unique → `sharp` pipeline (auto-orient,
  **strip EXIF/GPS metadata**, `limitInputPixels` against decompression bombs) → original plus each
  configured size, plus extra formats → stored via the storage adapter → document created. Files
  written before a failed database write are deleted.
- **Focal point**: editors click or use arrow keys on the image in the admin panel. Sizes with both
  `width` and `height` are cropped around the focal point (resize to cover, then `extract` a
  window centred on the point, clamped to the edges). Changing the focal point regenerates the
  cropped sizes. Sites can also use `object-position: {focalX}% {focalY}%` for CSS crops.
- `srcset`: `gluon-cms/client` exports `srcset(media, { format: 'webp' })` and an `<Image>`
  component (`srcset`, `sizes`, `width`/`height` to prevent layout shift, blurred placeholder,
  `loading="lazy"` unless `priority`).
- If `sharp` is not installed, uploads still work without resizing; the server logs a warning once (as built: the admin panel does not show one yet).

**As built (Phase 4)** — where the implementation differs from or settles the plan above:
- **One output format per size**, not extra formats: `format: 'webp'` (default), `'avif'`,
  `'jpeg'`, `'png'` or `'original'`. Every browser Gluon's admin supports shows WebP, and one
  format halves storage and keeps `srcset` simple. More formats can be added later as an option.
- **Names**: the original is `<safe-name>.<ext>` (`-1`, `-2` added until unique; the storage
  adapter refuses to overwrite). Sizes are `<original stem>-<size>-<8 hex of the content
  hash>.<ext>`, so a re-crop gives new names and sizes can be cached as immutable.
- **Size limit**: checked on the whole body (SvelteKit and the REST API read it with a cap of
  `maxFileSize` + 1 MiB) rather than while streaming to disk; files are at most tens of MB.
- **Types**: JPEG, PNG, GIF, WebP, AVIF, SVG and PDF are recognised by content. `image/*` means the
  raster types. GIFs are stored as uploaded (no EXIF; re-encoding would lose quality).
- **Files and transactions**: files are written before the database transaction and deleted if it
  rolls back; replaced or deleted files are removed only after the commit
  (`afterCommit`/`onRollback` on the request's transaction).
- **Serving**: a user who may not read the document gets `404`, not `403`. The `<Image>` component
  is in `gluon-cms/components` (Svelte files cannot live in the browser-safe `gluon-cms/client`
  entry, which only has the `srcset()` helper); it has no `priority` prop, use
  `loading="eager" fetchpriority="high"`. The blurred placeholder is stored but not yet used by
  `<Image>`.
- **Builds**: `createCMS(config, { building })` opens the database lazily while SvelteKit builds,
  because route modules that import the CMS are evaluated during `vite build`.

**Storage adapter interface** (as built; the optional members are described in
[media.md](media.md#writing-a-storage-adapter)):

```js
/** @typedef {Object} StorageAdapter
 * @property {string} name
 * @property {(args: { key: string, body: Uint8Array, contentType: string, cacheControl?: string,
 *   contentDisposition?: string, overwrite?: boolean }) => Promise<void>} put   // EEXIST when taken
 * @property {(key: string, range?: { start: number, end: number }) => Promise<{ body: ReadableStream,
 *   size: number, totalSize: number, etag: string | null, lastModified: Date | null } | null>} get
 * @property {(key: string) => Promise<boolean>} has
 * @property {(key: string) => Promise<void>} delete
 * @property {(key: string) => string | null} [publicURL]   // link there and skip the app
 * @property {(key: string) => Promise<{ totalSize: number, etag: string | null, lastModified: Date | null } | null>} [stat]
 * @property {(args: { prefix: string }) => AsyncIterable<{ key: string, size: number }>} [list]
 * @property {string} [location]   // the place, without secrets
 * @property {() => void} [prepare]   // throws on missing settings
 */
```

`s3Storage(options)` from `@gluon-cms/storage-s3` implements all of it with `fetch` and AWS
Signature Version 4. The bucket can stay private: Gluon serves the files, so the rules below apply.
With `publicURL` they do not. See [media.md](media.md#s3-compatible-storage).

`localDiskStorage({ dir })` writes outside `static/` and serves files through
`/api/<collection>/file/<filename>`, applying the collection's read access, with `ETag`,
`Cache-Control`, range requests, `X-Content-Type-Options: nosniff`, and `Content-Disposition:
attachment` for non-image types. **SVG is not in any default allowlist**: SVG can carry scripts. If
a site enables it, Gluon serves SVGs with `Content-Security-Policy: sandbox`.

---

## 13. Rich text, blocks and relationships

**Rich text** (decided 2026-12-18): the editor is Tiptap 3 (on ProseMirror), loaded only in the admin
edit view. Storage is ProseMirror JSON (`{ type: 'doc', content: [...] }`). Enabled features come
from the field's `features` option (headings levels, bold/italic/underline/strike, lists, quote,
links, internal links to documents, inline uploads, horizontal rule). Tables and embedded media (video, maps) are not in v1; Tiptap has extensions
for both, so they can be added as new `features` later without changing stored content. Gluon validates
incoming rich text against that schema on the server, so the API cannot store node types the
field does not allow, and link `href`s are restricted to `http(s):`, `mailto:`, `tel:` and
relative URLs (no `javascript:`).

Rendering: `<RichText value={doc.body} internalHref={…} />` from `gluon-cms/components`
walks the JSON and renders Svelte elements, so there is **no `{@html}` and no HTML sanitiser
needed**. `richTextToHTML()` (escaped) and `richTextToPlainText()` (excerpts, search, meta
descriptions) are in `gluon-cms/client`. Internal links and inline uploads are relationships:
mirrored in `_rels` (path `<field>#richText`) and populated by `depth`.

**As built (Phase 4):**
- The stored format uses Tiptap's names: marks `bold`, `italic`, `underline`, `strike`, `code`,
  `link {href, newTab}`, `internalLink {relationTo, value, newTab}`; nodes `paragraph`,
  `heading {level}`, `bulletList`, `orderedList {start}`, `listItem`, `blockquote`,
  `horizontalRule`, `hardBreak`, `upload {relationTo, value}`. Everything is rebuilt on save
  keeping only known attributes; limits are 24 levels of nesting, 50,000 nodes and 1,000,000
  characters.
- Customising rendering is by an `upload` snippet and an `internalHref` function rather than a
  `components` map; a map can be added when blocks inside rich text arrive.
- Deleting a linked document turns its links into plain text and removes embedded files, in
  every language and inside arrays and blocks.
- The editor's toolbar is one Tab stop (roving tabindex); dialogs close before the editor command
  runs, because the page is inert while a modal is open.

RTL in rich text: each block-level node gets `dir="auto"` in the editor and output, so mixed
Arabic/English paragraphs lay out correctly; the editor's own `dir` follows the content locale.

**Blocks**: a `blocks` field holds an array of `{ id, blockType, blockName?, ...fields }`.
Admin: "Add block" opens a dialog listing block types (label, optional image, description);
each block is a collapsible row with the same keyboard reordering as arrays. Site: render with a
component map, so the CMS owns composition and the site owns presentation:

```svelte
<script>
  import Hero from '#lib/blocks/Hero.svelte';
  import ProductGrid from '#lib/blocks/ProductGrid.svelte';
  const registry = { hero: Hero, productGrid: ProductGrid /* … */ };
  let { blocks } = $props();
</script>

{#each blocks as block (block.id)}
  {@const Block = registry[block.blockType]}
  {#if Block}<Block {...block} />{/if}
{/each}
```

**Relationships**: stored as ID (single target) or `{ relationTo, value }` (polymorphic).
With `depth ≥ 1` the ID is replaced by the document. `filterOptions` (a `Where` or a function
returning one) limits what the picker offers and what validation accepts.

**As built (Phase 4):** the picker is an ARIA 1.2 combobox that searches the target's
`listSearchableFields` through a `search` form action (12 results a page, "Show more"); the
function form of `filterOptions` receives `{ relationTo, data, siblingData, user, req }` and may
return `true` (anything) or `false` (nothing). Validation checks the chosen ids with one `count`
per collection, ignoring read access (the rule is about what may be linked, not who can see it).
Upload fields offer **Upload new** (a create form in a dialog). Blocks reuse the array row editor;
the block chooser is a dialog with each block's label and `admin.description` (no images yet).

---

## 14. Drafts and versions

Config: `versions: true` (history only) or `versions: { drafts: true | { autosave }, maxPerDoc }`.

**Editors publish one language at a time** (decided 2026-12-18). On a localized site, every
document with drafts has a publication status **per locale**: English can be live while Arabic is
still a draft, and vice versa.

### 14.1 Storage

- **Main table + `<slug>_locales` = the published state.** The main row holds the published
  values of shared (non-localized) fields. Each `<slug>_locales` row holds one locale's published
  localized values **and that locale's `_status`** (`draft` | `published`) plus
  `_published_at`. With drafts and localization on, the locales table always exists, even for a
  collection with no localized fields, because it carries the per-locale status.
- A document that has never been published still has a main row (so relationships can point at
  it) and locale rows with `_status = 'draft'`.
- **`_<slug>_v` = every saved version** as a full JSON snapshot of all locales, with `status`,
  `published_locale` (which locale a publish was for), `autosave` and a `latest` flag. With drafts
  on, *every* save writes a version; autosaves update the latest autosave version in place instead
  of piling up rows.
- Sites without localization keep a single `_status` on the main row; everything below then
  applies with one locale.

### 14.2 Reads

- **Published mode** (default, and always for the public): reads the main table joined to the
  locale row of the requested locale, and Gluon adds "`_status = 'published'` **in that locale**"
  automatically. So `/ar/insights/x` is a 404 until the Arabic version is published, even if the
  English one is live, and public pages can never see a draft, even if an access function is
  careless. In access functions and `where`, `_status` always means the status in the query's
  locale, so `{ _status: { equals: 'published' } }` keeps working.
- Field fallback (`fallback: true`) only fills **empty fields of a published locale** from the
  default locale. It never shows English content under an unpublished Arabic version. (A
  `localization.fallbackUnpublished: true` option could allow that later; it is off and not in v1.)
- **Draft mode** (`draft: true`, which requires the `readVersions`/update permission): reads the
  latest version of each document. The same `where`/`sort` is compiled against the JSON in the
  versions table, so the admin list view and preview show and filter on draft values.
- `locale: 'all'` returns `_localeStatus: { en: 'published', ar: 'draft' }`.

### 14.3 Writes

- **Save draft**: validation skips `required`, so unfinished work can be saved; types, min/max and
  custom validators still run. The published state is untouched.
- **Publish a locale** (`cms.publish({ collection, id, locale: 'en' })`): takes the latest draft
  and runs full validation on the **shared fields plus that locale's localized fields** (so
  `required` on a localized field means "required in the language being published"). It then
  writes the shared fields to the main row, that locale's values to its locale row,
  sets that locale's `_status = 'published'`, replaces the matching `_rels` rows (shared and that
  locale only) and adds a version row with `published_locale = 'en'`. Other locales' published
  values are not touched.
- **Publish all** (`locale: 'all'`): the same for every locale in one transaction.
- **Shared fields are shared.** Publishing English also publishes the current draft of
  non-localized fields (slug, images, related products…), which the live Arabic page uses too.
  When an editor publishes one locale and shared fields have changed while another locale is
  live, the admin lists those fields in the confirmation dialog ("These changes will also appear
  on the Arabic page: Hero image, Related products").
- **Unpublish** a locale or all: that locale's `_status = 'draft'` (keeps the data, hides it).
- **Restore**: copies an old snapshot into a new draft; publishing it is a separate step.
- **History view**: list with author, date and status ("Published · English"); side-by-side field
  diff of any two versions.
- Old versions beyond `maxPerDoc` are pruned (versions that are currently published in any locale
  are never pruned).

### 14.4 Admin panel

- The edit view header shows a status chip per language (Draft, Published, or Changed =
  published with newer draft edits) and a **Publish ‹current language›** button, with "Publish all
  languages" and "Unpublish" in its menu.
- List views show the per-language status as a column and can filter on it.
- Live preview always shows the draft in the language being edited.

### 14.5 As built in Phase 5

| Design | As built | Why |
|---|---|---|
| Main tables hold the published state; drafts read from JSON in the versions table | **Main tables hold the latest state (drafts included)**; a published copy (`<table>_published`, `_published_locales`, `_published_rels`, same columns and indexes) holds what is live, one locale row per published language | Draft reads, the admin list, `where`, sorting and relationships reuse the normal query compiler instead of a second one over JSON. Public reads switch tables, so they still cannot reach a draft whatever an access function returns. |
| `_<slug>_v` with a `latest` flag | `_<table>_versions`: snapshot (all locales), `status`, `published_locale`, `autosave`, author | Latest state is the main table, so no flag is needed. |
| `_localeStatus` with `locale: 'all'` | `_status` becomes `{ en, ar }` with `locale: 'all'`; draft reads add `_changed` | One name for one concept. |
| `readVersions` | Built; defaults to the `update` rule. Asking for `draft: true` without it is `Forbidden`; a nested or inherited draft read (preview, relationships) falls back to published quietly | An explicit request should fail loudly; preview should never break a page. |
| History: diff of any two versions | A version against the current draft, built from access-checked reads (field `read` rules apply) and only for versions of the document in the URL | Enough for "what did this change"; comparing two old versions can come later. |
| Restore | Replaces the whole draft (every language) with the snapshot; does not publish; skips `beforeValidate`/`beforeChange`; links to deleted documents are dropped | A version is a whole-document snapshot. Restoring one language at a time is a possible refinement. |
| Unpublish | Not recorded as a version | It changes no content. |
| Unique values | Checked against latest drafts, and again at publish against the published copy (its own unique index, reported on the field) | |
| `_status` filter in draft mode | Implemented by loading the published ids first | Simple; slow only for very large collections. |

---

### 14.6 Trash (added later)

Collections with `trash` have a `deleted_at` column, set on the draft (main) row only, which is the
single truth: reads of the published copy check it with a subquery on the main table, so a publish
that commits just after a move to the trash cannot put a document back on the site. Database reads
exclude trashed rows unless asked, so a caller that forgets is safe. Moving to the trash keeps
versions, links and files; permanent deletion removes them. See [config.md](config.md#trash).

### 14.7 Scheduled publishing (added later)

`versions.drafts.schedule` adds `_gluon_schedules`, at most one row per document, language and
action. The app looks for due rows on an unreferenced timer (`scheduler`), or `gluon schedule:run`
does. No lock or leader is needed: each entry runs in one transaction that first deletes its row,
on condition that its date is the one read and it has not failed, and then publishes. Of several
servers only one gets the row; an error rolls the delete back with the publish, and the failure is
then recorded under the same condition. The publish reads the latest draft at that moment and runs
with no user. See [drafts.md](drafts.md#scheduled-publishing).

### 14.8 Built-in search (added later)

Collections with `search` share one table, `_gluon_search`: a row per document, language and stage
(draft tables and published copy) holding the title and text already folded (capitals, accents,
Arabic letter forms). It is written in the transaction of the write, so it never lags. A query is
`like` on those two columns, so SQLite and Postgres behave the same and nothing needs installing; the
price is a scan, and no typo tolerance. Ranking is computed in SQL over all collections at once. The
index only narrows a read that already carries access control, drafts, published languages and trash,
and fields that are hidden or read-restricted are never put in it. A full rebuild runs one document per
transaction, at start when the settings changed or by `gluon search:reindex`. See
[search.md](search.md).

### 14.9 Media folders (added later)

`upload.folders` adds an ordinary collection, `<slug>-folders` (hidden in the panel's navigation), and a
relationship `folder` on the upload collection, so migrations, backups, types, the audit log and the APIs
need no code of their own. The rules (names, nesting, depth) are built-in hooks on that collection. They
read all its folders under a named lock, so two simultaneous changes cannot break a rule together.
`folder` is never populated: a file may be public while its folder is not. Deleting a folder deletes the
contents in one transaction through the normal delete of each file, so hooks, trash, search and stored
files behave as always; the caller must state the totals, which are compared inside the transaction. A
file added after the count is not deleted: the foreign key empties its `folder`. See
[media.md](media.md#folders).

## 15. Localization and right-to-left

### 15.1 Content localization

- `localization.locales` lists content locales with `dir`. A field with `localized: true` stores
  one value per locale in the `<slug>_locales` table (localized arrays, blocks and rich text are
  JSON columns in that table).
- v1 rule: `localized` is set on **top-level fields** (including whole `array`/`blocks`/`group`
  fields), not on fields nested inside arrays or blocks. Localizing the whole `layout` is the
  common pattern anyway, and it lets the Arabic page have a different block structure from the
  English one.
- Reads: `locale: 'ar'` returns Arabic values, with fallback to `defaultLocale` when empty and
  `fallback` is on. `locale: 'all'` returns `{ en, ar }` per localized field.
- Writes: `update({ locale: 'ar', data })` writes only the Arabic values of localized fields and
  the shared value of non-localized ones.
- `required` on a localized field is checked for the locale being published (§14.3); publishing
  all locales requires it in every locale. (Collections without drafts check it for the locale
  being saved.)

### 15.2 RTL in the admin panel

- **Admin interface language** (`en`/`ar`, per-user preference) sets `<html lang dir>` for the
  whole panel; all chrome strings ship in English and Arabic.
- **Content locale** (switcher in the edit view) sets `lang` and `dir` on each *localized* input,
  so an editor working in the English interface types Arabic into right-to-left fields.
  Non-localized text inputs use `dir="auto"`.
- CSS uses logical properties throughout; direction-dependent icons (chevrons, arrows) flip via
  `:dir(rtl)`; tables, the sidebar and the live preview pane mirror.
- Dates and numbers use `Intl` with the admin language and **Western digits (0–9) everywhere**
  (decided 2026-12-18): Gluon formats with `numberingSystem: 'latn'` (e.g. `ar-u-nu-latn`), in the
  admin and in the `gluon-cms/client` date/number helpers used by sites.
- A system font stack with Arabic fallbacks (no remote fonts by default, for privacy and speed).

**As built (Phase 5):**

- The interface language is a cookie (`gluon_admin_lang`, admin path only, one year), with
  `admin.language` as the default, rather than a field on the user: it also works on the sign-in
  pages, and needs no schema change.
- The current language is module state in `ui/i18n.js`, set by `Admin.svelte` before its children
  render. This relies on Svelte's synchronous server rendering; if Svelte's asynchronous SSR is
  adopted, this must move to context.
- Gluon's own server messages (validation, sign-in, errors) are translated in the panel by
  matching the English text (`ui/messages-ar.js`: exact strings and patterns), so the core and
  the APIs stay English. Messages from site code are shown as written.
- Labels written only in English are isolated in the Arabic panel (`<bdi>`, or FSI/PDI marks
  inside translated strings) so punctuation does not jump sides.
- Rich text: paragraphs and headings are `dir="auto"`; lists and quotes take the direction of
  their first strong character (a ProseMirror decoration in the editor, the same rule in
  `richTextToHTML` and `<RichText>`), so mixed English/Arabic content lays out the same in the
  editor and on the site. Tested in Chrome with Playwright (`rtl-editor.spec.js`).

### 15.3 RTL on the site

`cms.handle` resolves the locale from the URL (`/ar/...`) by default, or from a
`resolveLocale(event)` function you provide, and replaces `%gluon.lang%`/`%gluon.dir%` in
`app.html`. The example site uses a `[[lang=locale]]` optional parameter with a param matcher.

**URLs use the same slug in every language** (decided 2026-12-18): `/insights/water-quality` and
`/ar/insights/water-quality`. So `slug` is a shared (non-localized) unique field, `slugField()`
fills it from the default-locale title and only allows lowercase Latin letters, digits and
hyphens. This also makes `hreflang` alternate links and the language switcher trivial: same path,
different prefix. Since the slug is shared, a slug change goes live with the next publish in any
language (§14.3).

**As built (Phase 5):** the locale comes from the URL prefix only (`resolveLocale` is not built).
`locals.locale` is set, and `locals.cms` reads default to it. In SvelteKit 3 the example's matcher
is a Standard Schema object exported from `src/params.js` (named `lang` in `apps/dev`).

---

## 16. Live preview

Approach: **server-side refresh** (the page re-runs its real `load` with draft data).

1. The edit view (for collections listed in `admin.livePreview`) shows a resizable side panel with
   an `<iframe>` of `admin.preview({ doc, locale })`, plus breakpoint presets.
2. As the editor types, the form **autosaves a draft** (debounced, default 800 ms; the
   `autosave` version is updated in place).
3. After each autosave the admin posts `{ type: 'gluon:refresh' }` to the iframe.
4. The site's root layout includes `livePreview()` from `gluon-cms/client`. Inside an iframe, it
   listens for that message, checks `event.origin === location.origin`, and calls
   `invalidateAll()`. Outside an iframe it does nothing.
5. The page's `load` uses `locals.cms`, which is in **draft mode** because the request carries the
   editor's session and a short-lived preview cookie set by `/api/preview` (signed with
   `secret`, `HttpOnly`, scoped to the preview). The page renders the latest draft.

Why this design: it needs nothing special in each page beyond using `locals.cms`; relationships,
depth and computed data are resolved by the real `load`. Because the admin and the site share an
origin, there is no CORS and no cross-origin trust problem. Trade-off: about a second of latency
and it requires drafts with autosave on previewable collections. A client-side variant
(postMessage the unsaved document and merge it into page data) is possible later.

Security: admin pages send `frame-ancestors 'none'`; site pages send `frame-ancestors 'self'`, so
only the admin on the same origin can frame them.

**As built (Phase 5):**

- Config: `admin.livePreview: { url: ({ data, locale }) => path, breakpoints }` per collection or
  global. The URL must be a same-site path.
- The preview cookie (`gluon_preview`, `__Host-` prefixed over HTTPS) is set by the admin's
  `?/preview` form action, not an `/api/preview` route. Its value is an HMAC of the session id
  keyed with `secret`, so it is worthless without that session; `HttpOnly`, `SameSite=Strict`,
  one hour, cleared by closing the panel or signing out. While valid, `locals.preview` is `true`,
  `locals.cms` reads pass `preview: true` (drafts if the user has `readVersions`, else published),
  and responses get `Cache-Control: private, no-store` and `frame-ancestors 'self'`.
- Autosave is not required: while the panel is open the form saves drafts as autosaves after
  each change (debounced: the collection's autosave interval, else 800 ms).
- The site side is a component, `<LivePreview />` from `gluon-cms/components`, which calls
  `invalidateAll()` on a same-origin `gluon:refresh` message and tells the admin it is there
  (`gluon:ready`). Without it the admin reloads the frame.

---

## 17. Type generation

`gluon generate:types` (also run by the Vite plugin in dev when the config changes) writes:

- `src/lib/cms-types.d.ts`: one interface per collection, global and block, a `Config` map, and a
  module augmentation so the Local API is typed in JS with `// @ts-check` / `checkJs`:

  ```ts
  export interface Insight { id: string; title: string; slug: string; publishedAt: string;
    author?: string | User | null; body: RichTextValue; seo?: { title?: string | null; … };
    _status?: 'draft' | 'published'; createdAt: string; updatedAt: string; }
  export interface Config { collections: { insights: Insight; pages: Page; … };
    globals: { navigation: Navigation; … }; locale: 'en' | 'ar'; }
  declare module 'gluon-cms' { export interface GeneratedTypes extends Config {} }
  ```

- `src/lib/cms-types.js`: the same names as JSDoc `@typedef`s re-exported from the `.d.ts`, for
  people who prefer `/** @type {import('#lib/cms-types.js').Insight} */`.

Relationship fields are typed as `string | Target` because the shape depends on `depth`.

The package itself is plain JS + JSDoc; its own `.d.ts` files are produced at publish time by
`@sveltejs/package` (which runs TypeScript over JS and Svelte files).

### 17.1 As built in Phase 6

- The module to extend is `gluon-cms/types`, not `gluon-cms`, and it is the package's one
  hand-written declaration file: JSDoc cannot declare an interface that an app extends.
- It also exports `GluonLocals`, for `App.Locals`.
- The command is run by hand (or in a script). Running it from a Vite plugin is not built.
- The JSDoc format writes complete `@typedef`s, not re-exports, and cannot type the Local API.
- Packages export their source in this repository; `publishConfig` points at the built files
  (`dist/` from `@sveltejs/package`, and `types/` from `tsc` for the adapters) when published.

---

## 18. Security approach

| Threat | Measure |
|---|---|
| Secrets reaching the browser | Server code only in `src/lib/server`/`*.server.js` and server-only package entries with a runtime guard; Vite plugin fails the build if they enter a client chunk; client config strips functions and secrets; no `PUBLIC_` secrets. |
| CSRF | Session cookie is `SameSite=Lax` (not sent on cross-site POST/fetch). Additionally every state-changing request authenticated by cookie must carry an `Origin` header matching the app (or `Sec-Fetch-Site: same-origin`), for all content types including JSON. SvelteKit's form-action origin check stays on. `GET` never changes state. API-key requests carry no ambient credentials, so they skip this. |
| Password cracking | scrypt (OWASP parameters), per-password salt, re-hash on parameter change. |
| Brute force | Per-account lockout (`maxLoginAttempts`, `lockTime`, stored in the database so it works across instances) + rate limits on login, forgot-password and reset per IP, per /24 or /64 network and per account (in memory by default; `store: 'database'` or a pluggable store for multi-instance; unknown addresses share one bucket instead of passing). Behind a proxy, set `trustedProxies` or adapter-node's `ADDRESS_HEADER`/`XFF_DEPTH`; the deployment docs cover this. |
| Account enumeration | Same response and similar timing for unknown emails in login and forgot-password. |
| Session theft | `HttpOnly`, `Secure`, `__Host-` prefix, hashed at rest, sliding + absolute expiry, revoked on password change. |
| Clickjacking | `frame-ancestors 'none'` on admin, `'self'` on site pages. |
| XSS | Svelte escapes by default; rich text rendered from JSON without `{@html}`; link protocols restricted; SVG off by default and sandboxed if on; uploads served with `nosniff`. Recommend SvelteKit's `kit.csp` with `mode: 'auto'`; the admin works under a strict CSP (no inline scripts or `eval`). |
| Mass assignment | Only configured fields are written; system fields (`id`, `_status` outside publish actions, `password_hash`, timestamps) are not writable from input; field `update` access enforced. |
| Data leaks through queries | `where`/`sort` only on fields the user can read; `password_hash` and reset tokens never selected; `hidden` fields never returned. |
| Injection | All SQL through Drizzle's parameterised builder; field and table names only from the sanitized config, never from input. Query-string parser blocks prototype-pollution keys. |
| Malicious uploads | Size limit while streaming; magic-byte MIME check against an allowlist; random safe filenames (no path traversal); `limitInputPixels`; metadata stripped; non-images served as attachments. |
| Denial of service | `depth` and `limit` caps on REST, hashing concurrency limit, body size limits. Note: adapter-node's default `BODY_SIZE_LIMIT` is 512 KB, too small for uploads; the docs explain how to raise it. |
| Error leakage | Production errors return generic messages; details go to the server log. |
| Auditing | Every version row records `created_by`; login successes/failures and lockouts are logged through a pluggable logger. |

---

## 19. Phases (as agreed in the brief)

| Phase | Delivers | Proven by |
|---|---|---|
| 1 Core | monorepo, config + sanitize, field definitions, table model, Drizzle mapping, SQLite adapter, push + migrations, Local API (all v1 operations), validation, hooks, access control, depth population, `where`/sort/select | Vitest against in-memory SQLite |
| 2 Auth + REST | auth collections, passwords, sessions, lockout/rate limit, reset, API keys, `cms.handle`, REST router | Vitest (operations + HTTP handlers via `Request` objects) |
| 3 Admin | mounting, login, dashboard, list views (search, filters, sort, pagination), edit forms for every field type, globals, account | Playwright + axe |
| 4 Media, rich text, blocks, relationships | upload pipeline, sharp, focal point, media library, Tiptap editor, `<RichText>`, block editor, relationship picker, `_rels` | Vitest + Playwright |
| 5 Drafts, versions, localization, RTL, live preview | versions table, draft-mode queries, history/restore, locales, Arabic admin, RTL, preview iframe | Vitest + Playwright (incl. RTL screenshots) |
| 6 Postgres, types, docs, example | Postgres adapter (full core suite re-run on it), typegen, docs, example site EN/AR | Vitest on both databases + Playwright on the example site |

Note on Phase 1/4 ordering: relationship *storage* (FK columns, `_rels`, population) must exist in
Phase 1 because `depth` is a Phase 1 Local API feature; Phase 4 adds the admin UI for them.
Likewise, localized storage (`_locales` tables, fallback, `locale: 'all'`) was built in Phase 1
because the query compiler depends on it; Phase 5 adds per-locale publishing, the Arabic admin
and RTL.

---

## 20. Testing strategy

- **Vitest, core**: each test file gets a fresh in-memory SQLite database (`file::memory:`) built
  from a fixture config. Field validators and the table model are tested as pure functions.
- **One access/hook/validation suite, three entry points**: the same scenarios are run through the
  Local API, through the REST handlers (constructing `Request`s, no server needed) and through the
  admin form actions, so "enforced everywhere" is tested, not assumed.
- **Both databases**: in Phase 6 the whole core suite runs against Postgres too, using PGlite
  (Postgres compiled to WebAssembly, a dev-only dependency) locally and a real Postgres service in
  CI.
- **Playwright**: admin flows (login, CRUD for every field type, drafts, restore, upload with focal
  point, Arabic/RTL editing, keyboard-only runs) and the example site (EN/AR pages, preview).
  `@axe-core/playwright` runs on every admin view.
- **Type checks**: `tsc --noEmit` with `checkJs` and `svelte-check` in CI.

---

## 21. Dependencies

Runtime, `gluon-cms`:

| Package | Why |
|---|---|
| `svelte` ^5, `@sveltejs/kit` ^3 | peer dependencies: the host app's versions |
| `drizzle-orm` | query builder and schema; peer of the adapters |
| `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit` (3.x) | rich text editor (admin only, lazy-loaded). Maintained, MIT, framework-neutral. As built: StarterKit already includes the link and underline extensions; internal links and embedded files are two small extensions in Gluon, so no other Tiptap packages are needed |
| `sharp` | **optional** peer dependency (`>=0.34`): image resizing, cropping, format conversion, metadata stripping. Prebuilt binaries for macOS, Linux and Windows; checked on Node 25 and Bun 1.4 (0.35.6) |

Runtime, adapters: `@libsql/client` (SQLite), `pg` (Postgres), `drizzle-kit` (schema diffing for
`migrate:create` and dev push).

Deliberately **not** added, done with Node built-ins or small in-house code: password hashing
(`node:crypto` scrypt), tokens and UUIDv7 (`node:crypto`), CLI parsing (`node:util` `parseArgs`),
`.env` loading (`process.loadEnvFile`), query-string parsing, magic-byte sniffing for the allowed
types, multipart parsing (the platform's `Request.formData()`), email (user-supplied function), UI
primitives (native `<dialog>`, in-house combobox), rich text rendering (Svelte snippets, no HTML
sanitiser).

Dev only: `vitest`, `@playwright/test`, `@axe-core/playwright`, `typescript`, `svelte-check`,
`@sveltejs/package`, `@electric-sql/pglite`, `eslint`, `prettier`, `@changesets/cli`.

Environment: **Node 22 LTS or newer** (this machine has Node 25; pnpm is not installed yet:
`corepack enable` provides it).

### 21.1 Hosting and Bun

Target (decided 2026-12-18): a **regular long-running Node server** running SvelteKit's
adapter-node output, typically behind a reverse proxy. That makes local disk uploads, `sharp` and
SQLite all valid choices for production. (The S3-style storage adapter was at first left out of
v1; it was added later as `@gluon-cms/storage-s3`.) The deployment docs cover: process manager or container, reverse proxy with
`ADDRESS_HEADER`/`XFF_DEPTH`, `BODY_SIZE_LIMIT` for uploads, `ORIGIN`, running `gluon migrate` on
deploy, and backups of the database and `uploads/` directory (SQLite in WAL mode on one server is
fine for a corporate site; Postgres when there are several app servers).

**Bun** (being considered): Bun can run adapter-node's output (`bun ./build/index.js`). To keep
that option open at no cost:

- Gluon uses only standard and `node:` APIs that Bun implements (`node:crypto`, `node:fs`, web
  streams, `fetch`), never Bun-only APIs such as `Bun.sql` or `bun:sqlite`.
- `.env` loading is guarded: Bun loads `.env` itself, so the CLI only calls `process.loadEnvFile`
  where it exists.
- CI gets a Bun job from Phase 1 for the core test suite. Since Phase 6 the example site's
  end-to-end tests also pass with the built server on Bun 1.4.5, on SQLite and on Postgres. The
  admin panel's own suite (`apps/dev`) runs on Node only.
- Things to verify early in Phase 1, since they involve native code: `@libsql/client`, `sharp`,
  `scrypt` memory limits, `drizzle-kit`. **Verified in Phase 1:** the whole core suite, including
  `@libsql/client`, `drizzle-kit` and the CLI, passes on Bun 1.4.5. `sharp` and `scrypt` are
  checked in Phases 2 and 4. If the libsql client misbehaves under Bun, the fallback
  is a `bun:sqlite` driver inside `@gluon-cms/db-sqlite`, used only when running on Bun, with
  transactions serialised by Gluon (Bun's SQLite transactions are synchronous).

Running the package manager or test runner with Bun (`bun install`, `bun test`) is a separate
matter; the repo uses pnpm and Vitest.

---

## 22. Open questions

Decided on 2026-12-18:

- ~~Name~~ → **Gluon CMS**, package `gluon-cms`.
- ~~Arrays and blocks~~ → JSON (option A), product minerals as a group of number fields;
  per-field table storage possible after v1 (§4.3).
- ~~Hosting~~ → regular Node server; Bun kept possible (§21.1). S3 storage added later, as a
  separate package.
- ~~Arabic URLs~~ → same slug as English (§15.3).
- ~~Publishing per locale~~ → yes, one language at a time (§14).
- ~~Required on localized fields~~ → required in the language being published (follows from §14).
- ~~Digits~~ → Western digits everywhere (§15.2).
- ~~Licence~~ → MIT for now.
- ~~Rich text editor~~ → Tiptap; no tables or embeds in v1 (§13).

Still open:

1. **Default access**: logged-in only for every operation unless configured (§10). Recommended.
2. **Admin interface translation.** I will write the Arabic strings for the admin chrome; they need
   review by a native speaker before the first real site goes live.
3. **Live preview** via autosave + refresh (§16): acceptable that previewable collections must
   have drafts with autosave on?
4. ~~API keys~~ → in v1 (built in Phase 2, default applied when Phase 2 started).
5. ~~Email provider~~ → none bundled: `config.email.send` is a plain function, so any provider
   works; development prints reset links to the console.
6. **Example site branding**: the example uses a fictional bottled-water company ("Example Co.")
   rather than a real brand. OK, or is there a real brand you own and want to use?
7. **Copyright holder** for the MIT licence file (your name, a company, or "Gluon CMS
   contributors").
8. **Form actions vs SvelteKit remote functions** for admin saves. Form actions are stable;
   remote functions would be neater but I will only use them if they are stable in the SvelteKit
   version we target.

---

## 23. Main risks

| Risk | Impact | Mitigation |
|---|---|---|
| **Scope.** Payload took a funded team years. Six phases of this size will take many sessions, and v1 features interlock (drafts × locales × relationships × access). | Slips, half-finished features | Phase gates with tests; the cuts listed in §22; no feature enters a phase without tests. |
| **`drizzle-kit` programmatic API** is less documented than its CLI and has changed between versions; rename detection needs care. | Migration generation breaks on upgrade | Pin exact versions; wrap it behind our own `diff()` interface with snapshot tests; fallback is an in-house diff for the column/table changes we generate. |
| **SQLite vs Postgres differences** (case-insensitive `LIKE`, JSON functions, booleans, timestamps, transaction semantics). | Bugs that appear only in production | The full core suite runs on both since Phase 6 (PGlite locally, real Postgres in CI); keep dialect code inside `@gluon-cms/drizzle` and the adapter packages. Bringing Postgres forward was considered after Phase 1 and declined (2026-12-18): it stays in Phase 6. |
| **Draft-mode queries on JSON** are slower and dialect-specific. | Slow admin lists on large collections | Fine at corporate-site scale (thousands of entries); Postgres expression/GIN indexes later; published reads unaffected. |
| **Transactions and nested hook calls on SQLite**: a nested Local API call that forgets `req` waits on the writer lock. | Deadlocks/timeouts | Such a call fails after `busyTimeout` with an error that names `req`, without blocking the process; document the `req` rule prominently. |
| **Accessible custom widgets** (combobox, reorderable lists, focal-point picker, rich text toolbar). | Fails WCAG audits | Follow WAI-ARIA APG patterns; axe in CI; manual keyboard and screen-reader checks (VoiceOver) each phase. |
| **Bidirectional text in rich text** (cursor movement, mixed Arabic/English, lists and quotes in RTL). | Poor Arabic editing experience | Prototype Tiptap with Arabic content early in Phase 4; per-block `dir="auto"`. |
| **Native binaries** (`sharp`, libsql) on some hosts. | Deploy failures | `sharp` optional; deployment docs per host; the example deploys with adapter-node in a container. |
| **Bun compatibility** (native drivers, Node API gaps). | Site cannot move to Bun later | Node APIs only, a Bun CI job from Phase 1, `bun:sqlite` fallback (§21.1). |
| **Per-locale publishing with shared fields**: publishing one language changes shared fields on the other live language. | Editors surprised by changes appearing on the other page | Confirmation dialog listing affected shared fields (§14.3); docs advise localizing fields that should differ per language. |
| **SvelteKit/Svelte evolution** (remote functions, async SSR). | Rework of admin data flow | Use only stable APIs; keep the admin's data flow in one module. |
| **Security of a home-grown auth system.** | Account takeover | Small, well-tested surface; follow OWASP cheat sheets; a dedicated security review at the end of Phase 2 and before the first real launch. |
