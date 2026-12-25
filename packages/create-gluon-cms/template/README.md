# __SITE_NAME__

A SvelteKit site with [Gluon CMS](__DOCS__): the public site, the admin panel (`/admin`) and the
REST API (`/api`) are one app.

```bash
pnpm seed    # fill an empty database with the first content and administrator
pnpm dev     # the site; sign in at /admin with SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD from .env
pnpm types   # after every change to cms.config.js
pnpm check   # type and Svelte checks
```

- `cms.config.js`: the content model and who may do what
- `src/lib/locales.js`: the site's languages
- `src/lib/blocks/`: one component for each page section
- `scripts/seed.js`: the first content
- Database: __DATABASE__

In development the database follows `cms.config.js` by itself. Production uses migrations: run
`pnpm gluon migrate:create <name>`, then review and commit `migrations/`.
