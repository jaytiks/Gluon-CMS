# Gluon CMS

A code-first CMS that installs inside your SvelteKit app. Describe your content in `cms.config.js`
and get a database schema, a Local API for server code, a REST API and an admin panel.

> **Early release.** No real site has run on Gluon in production yet, and minor versions may contain
> breaking changes. See the
> [roadmap](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/roadmap.md) for known gaps.

## Requirements

- Node 22 or newer (Bun 1.4 also works)
- To add it to a site you have: a SvelteKit 3 app with Svelte 5

## A new site

```bash
npm create gluon-cms
```

It asks which database to use, SQLite or Postgres, and writes a working site.

## Install in an existing app

```bash
npm install gluon-cms @gluon-cms/db-sqlite
```

For Postgres, install `@gluon-cms/db-postgres` instead. Add `sharp` if the site processes images.

## Set up

**1. Describe the content**, in the project root:

```js
// cms.config.js
import { defineConfig, slugField } from 'gluon-cms';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';

const signedIn = ({ user }) => Boolean(user);

export default defineConfig(({ env }) => ({
  secret: env.GLUON_SECRET, // 32+ random characters; required in production
  db: sqliteAdapter({
    url: env.DATABASE_URL ?? 'file:./data/cms.db',
    push: env.NODE_ENV !== 'production'
  }),
  collections: [
    {
      slug: 'users',
      auth: true,
      access: { read: signedIn, create: signedIn, update: signedIn, delete: signedIn },
      fields: [{ name: 'name', type: 'text', required: true }]
    },
    {
      slug: 'posts',
      access: { read: () => true, create: signedIn, update: signedIn, delete: signedIn },
      fields: [
        { name: 'title', type: 'text', required: true },
        slugField({ from: 'title' }),
        { name: 'excerpt', type: 'textarea' }
      ]
    }
  ]
}));
```

Here every signed-in user may do everything. Use roles in `access` when that is too much.

**2. Create the CMS** in a server-only module, and add its hook:

```js
// src/lib/server/cms.js
import { building } from '$app/env';
import { createCMS } from 'gluon-cms';
import config from '../../../cms.config.js';

export const cms = await createCMS(config, { building });
```

```js
// src/hooks.server.js
import { cms } from '#lib/server/cms.js';
export const handle = cms.handle;
```

**3. Add the REST API and the admin panel:**

```js
// src/routes/api/[...path]/+server.js
export { GET, POST, PATCH, DELETE, OPTIONS } from 'gluon-cms/sveltekit/rest';
```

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

Open `/admin`. On an empty database it asks you to create the first account.

**4. Read content** in your pages:

```js
// src/routes/+page.server.js
import { cms } from '#lib/server/cms.js';

export async function load() {
  const { docs } = await cms.find({ collection: 'posts' });
  return { posts: docs };
}
```

## In production

`push` is for development only. In production, use migrations:

```bash
npx gluon migrate:create initial   # review the file it writes
npx gluon migrate
npx gluon create-admin --email you@example.com --name "Your Name"
```

In production the `/admin` screen that creates the first account is locked. `create-admin` makes that
account instead, and asks for its password.

With `@sveltejs/adapter-node`, set `ORIGIN` to the site's public URL, or SvelteKit refuses the admin
panel's forms.

## Packages

| Package                                                                          |                                                       |
| -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| [`@gluon-cms/db-sqlite`](https://www.npmjs.com/package/@gluon-cms/db-sqlite)     | SQLite database (libSQL)                              |
| [`@gluon-cms/db-postgres`](https://www.npmjs.com/package/@gluon-cms/db-postgres) | Postgres database                                     |
| [`@gluon-cms/storage-s3`](https://www.npmjs.com/package/@gluon-cms/storage-s3)   | Uploads in Amazon S3, Cloudflare R2, MinIO and others |
| [`@gluon-cms/payments`](https://www.npmjs.com/package/@gluon-cms/payments)       | One-time payments                                     |

## Documentation

- [Getting started](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/getting-started.md)
- [Config reference](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/config.md)
- [Project handbook](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/README.md)

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
