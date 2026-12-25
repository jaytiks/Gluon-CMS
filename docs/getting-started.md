# Getting started

> The packages are on npm, in the [gluon-cms](https://www.npmjs.com/org/gluon-cms) organisation. To look
> around a finished site first, [run the example](README.md#run-the-example).

Gluon CMS installs inside a SvelteKit app. Your content structure lives in `cms.config.js`, and
your server code reads content with the **Local API**, straight from the database.

## Requirements

- Node 22 or newer (Bun 1.4 also works)
- To add Gluon to a site you have: a SvelteKit 3 app with Svelte 5

## A new site

```bash
npm create gluon-cms     # or: pnpm create gluon-cms
```

It asks for the folder, the site's name, its languages and **the database: SQLite or Postgres**. Then it
writes a working site with pages, an admin panel and the REST API, and prints the commands that install
and start it. To answer without questions, give the options:

```bash
npm create gluon-cms acme -- --db postgres --locales en,ar --yes
```

pnpm takes the same options without the `--` in the middle. `--help` lists them all.

The first content is in the default language only. Pages in the other languages, such as `/ar`, show
"not found" until you translate and publish them in the admin panel.

To try changes to Gluon itself, run it from a checkout of the repository. It then makes sites in `apps/`
only, which use the packages of that checkout:

```bash
node packages/create-gluon-cms/src/index.js apps/acme
```

The rest of this page adds Gluon to an app by hand, and explains the parts that the command writes.
Installing the packages asks nothing: there the database is the adapter you install.

## 1. Install

In the app's folder:

```bash
npm install gluon-cms @gluon-cms/db-sqlite     # or: pnpm add gluon-cms @gluon-cms/db-sqlite
```

Install `sharp` too if the site will process images.

`@gluon-cms/db-sqlite` is the SQLite database adapter. For Postgres, install `@gluon-cms/db-postgres`
instead: see [postgres.md](postgres.md).

These guides write commands for pnpm. With npm, use `npx gluon` for `pnpm exec gluon`, and `npm run` for
scripts such as `pnpm build`.

## 2. Write `cms.config.js`

Put it at the project root, next to `vite.config.js`.

```js
// cms.config.js
import { defineConfig, slugField } from 'gluon-cms';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';

const isAdmin = ({ user }) => Boolean(user?.roles?.includes('admin'));
const isEditor = ({ user }) => isAdmin({ user }) || Boolean(user?.roles?.includes('editor'));

export default defineConfig(({ env }) => ({
  secret: env.GLUON_SECRET,   // 32+ random characters; required in production
  db: sqliteAdapter({ url: env.DATABASE_URL ?? 'file:./data/cms.db', push: env.NODE_ENV !== 'production' }),
  localization: {
    locales: [{ code: 'en', label: 'English' }, { code: 'ar', label: 'العربية' }],
    defaultLocale: 'en'
  },
  collections: [
    {
      slug: 'users',
      auth: true,               // email + password sign-in; see docs/auth.md
      access: { read: isAdmin, create: isAdmin, update: isAdmin, delete: isAdmin },
      fields: [
        { name: 'name', type: 'text', required: true },
        {
          name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'],
          access: { create: isAdmin, update: isAdmin }
        }
      ]
    },
    {
      slug: 'insights',
      access: {
        // Anyone may read published insights; editors may read everything.
        read: ({ user }) => (isEditor({ user }) ? true : { status: { equals: 'published' } }),
        create: isEditor,
        update: isEditor,
        delete: isEditor
      },
      fields: [
        { name: 'title', type: 'text', required: true, localized: true },
        slugField({ from: 'title' }),
        { name: 'status', type: 'select', options: ['draft', 'published'], defaultValue: 'draft' },
        { name: 'excerpt', type: 'textarea', localized: true }
      ]
    }
  ]
}));
```

First registration assigns both roles. Give subsequent writers just `editor`. This small example
uses a manual `status` field and a read filter, not version history or per-language publication.
For those, use [built-in drafts](drafts.md) like the example site does.

The config is checked when the CMS starts. Every mistake (an unknown option, a typo in a field
type, a relationship to a collection that does not exist) is reported at once, with where it is.

## 3. Create the CMS in a server-only module

```js
// src/lib/server/cms.js  (imported as #lib/server/cms.js)
import { building } from '$app/env';
import { createCMS } from 'gluon-cms';
import config from '../../../cms.config.js';

export const cms = await createCMS(config, { building });
```

Because it lives in `src/lib/server/`, SvelteKit refuses to bundle it into browser code, so the
database and your secret never reach the browser. Never put secrets in `PUBLIC_` variables.

Pass `building`: `vite build` imports every route's server module to analyse it, and pages
import this file. While building, Gluon still checks the config but opens the database only if
something actually reads content (a prerendered page), so a build never connects to your
production database, migrates it or needs the secret.

SvelteKit 3 apps import from `src/lib` with `#lib/…`, through the `imports` field that
`sv create` adds to `package.json`:

```json
"imports": { "#lib/*": "./src/lib/*" }
```

## 3b. Add the hook and the REST API route

```js
// src/hooks.server.js
import { cms } from '#lib/server/cms.js';
export const handle = cms.handle;
```

`cms.handle` signs in the user from the session cookie (or an API key) on every request, sets
`event.locals.user`, and gives you `event.locals.cms`: the Local API acting as that user. With
localization on, it also sets `event.locals.locale` from the URL (`/ar/…`), and fills in the
page's language and direction if `src/app.html` asks for them:

```html
<html lang="%gluon.lang%" dir="%gluon.dir%">
```

```js
// src/routes/api/[...path]/+server.js
export { GET, POST, PATCH, DELETE, OPTIONS } from 'gluon-cms/sveltekit/rest';
```

That is the whole REST API: see [rest-api.md](rest-api.md).

## 3c. Mount the admin panel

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

Keep your site's pages in `src/routes/(site)/` with their own `+layout.svelte`, so the site's
layout does not wrap the admin panel. Open `/admin`: on an empty database it asks you to create
the first account. See [admin.md](admin.md) for the panel's options.

**In production with adapter-node**, set `ORIGIN` to the site's public URL
(`ORIGIN=https://example.com node build`). Without it SvelteKit refuses the admin's forms as
cross-site posts.

## 4. Read content in `load` functions

```js
// src/routes/insights/[slug]/+page.server.js
import { error } from '@sveltejs/kit';
import { cms } from '#lib/server/cms.js';

export async function load({ params }) {
  const { docs } = await cms.find({
    collection: 'insights',
    where: { slug: { equals: params.slug } },
    limit: 1
  });
  if (!docs.length) error(404);
  return { insight: docs[0] };
}
```

With no `user`, the call runs as an anonymous visitor, so access rules apply: this visitor only
sees published insights. Server code that must see everything passes `overrideAccess: true`.

For Arabic pages, pass the locale: `cms.find({ collection: 'insights', locale: 'ar', … })`.
Empty Arabic fields fall back to English unless you pass `fallbackLocale: 'none'`.

## 4b. Make the public pages static (optional)

SvelteKit can build your public pages into static files, and Gluon can keep them up to date while
the site runs. When an editor publishes, the app renders the static pages again: no new build, no
restart, no deploy hook. This is for a site that runs as one server with `@sveltejs/adapter-node` 6.

Switch it on in the config:

```js
// cms.config.js
rebuild: { inApp: true }
```

Prerender the public pages with `'auto'`, not `true`. SvelteKit leaves a `true` page out of the
server, so it cannot be updated without a build:

```js
// src/routes/(site)/+layout.server.js
export const prerender = 'auto';
```

Then build the site and start it with `gluon start` instead of `node build`. The build reads your
content, so the database must be ready first:

```bash
export ORIGIN=https://example.com
pnpm exec vite build
pnpm exec gluon start
```

`gluon start` does not read `.env` unless you ask it to: pass `--env-file .env`, or set the variables
in the environment.

To check it, publish a change and reload the page a few seconds later. The dashboard's **Website**
section shows the last update and has an **Update site** button. In `pnpm dev` pages are always
rendered on each visit, so there is nothing to update.

See [Updating pages inside the app](deployment.md#updating-pages-inside-the-app) for new and deleted
pages, failures and limits. For several servers or a static host, use
[a deploy hook](deployment.md#rebuilding-with-a-deploy-hook) instead.

## 5. The database: push in development, migrations in production

- **Development:** with `push: true` the database follows the config automatically when the CMS
  starts. If a change would delete stored values (removing or renaming a field that has data),
  push stops and lists them; pass `push: { acceptDataLoss: true }` once if that is what you want.
- **Production:** use migrations. Push is refused when `NODE_ENV=production`.

```bash
pnpm exec gluon migrate:create initial   # writes migrations/<timestamp>_initial.js — review it
pnpm exec gluon migrate                  # on an empty or migration-managed target
pnpm exec gluon migrate:status
```

Do not apply the initial migration to a database whose tables were already created by push.
See the [CLI guide](cli.md#schema-changes) for rollback and destructive reset commands.

**Renaming a field?** `migrate:create` sees a column removed and another added, and asks you to
say which it is rather than guessing:

```bash
pnpm exec gluon migrate:create rename_summary --rename posts.summary:excerpt   # keeps the data
pnpm exec gluon migrate:create remove_summary --accept-drops                   # deletes it
```

Names are database names: `posts.summary` is the `summary` field of `posts`; a localized field
is in `posts_locales`; a group field `seo.title` is the column `seo_title`.

Commit the `migrations/` folder. Once a database has applied migrations, push is skipped with a
warning. With push off, pending migrations block startup unless applied automatically.
Run `gluon migrate` as part of your deploy, or
set `sqliteAdapter({ migrate: 'onStartup' })` to apply them when the server starts.

The CLI loads `.env` from the project root if it exists.

## 6. Types for your content (optional)

```bash
pnpm exec gluon generate:types
```

writes `src/lib/cms-types.d.ts`, so editors complete and check field names. See [types.md](types.md).

## Next

- [Deployment](deployment.md)
- [Example site](../apps/example/README.md)
- [Config reference](config.md)
- [Field reference](fields.md)
- [Local API reference](local-api.md)
- [Media and uploads](media.md)
- [Drafts, versions and live preview](drafts.md)
- [Languages, Arabic and right to left](localization.md)
- [Architecture](architecture.md) — how it all fits together
