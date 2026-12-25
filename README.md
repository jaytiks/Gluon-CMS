<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/gluon-logo-dark.svg">
  <img src="docs/brand/gluon-logo.svg" alt="Gluon" height="72">
</picture>

# Gluon CMS

A code-first, self-hosted CMS that installs inside a SvelteKit app. One project, one deploy: the admin panel, the content API and the public site
live in the same SvelteKit app.

- Content structure is defined in `cms.config.js`, not by clicking in a UI.
- Server code reads content straight from the database with the Local API
  (`await cms.find(...)` in `+page.server.js`).
- Validation, access control and hooks run the same way for every caller.
- English and Arabic (right-to-left) from the start.
- Built-in [search](docs/search.md), including Arabic, with no search service.
- For teams: [edit conflict protection](docs/admin.md#when-two-people-edit-the-same-entry), a
  [trash](docs/config.md#trash) and [scheduled publishing](docs/drafts.md#scheduled-publishing).
- Public pages can be static and still follow the content: the running app updates them itself when
  something is published ([how it works](docs/deployment.md#updating-pages-inside-the-app)).

> **Status: early release.** The packages are on npm, in the [gluon-cms](https://www.npmjs.com/org/gluon-cms)
> organisation. No real site has run on Gluon in production yet, and minor versions may contain
> breaking changes. Known gaps: no testing with screen readers yet, and no CI. S3-compatible storage
> has only been tested against a fake server in this repository, not with MinIO, Amazon S3 or
> Cloudflare R2.

## Install

A new site, with pages, an admin panel and a REST API:

```bash
npm create gluon-cms
```

In a SvelteKit 3 app you have, with SQLite (for Postgres, `@gluon-cms/db-postgres`):

```bash
npm install gluon-cms @gluon-cms/db-sqlite
```

Then follow [Getting started](docs/getting-started.md).

## Documentation

**[HTML documentation](docs/html/index.html)** — open locally in a browser. No server or JavaScript
required. To refresh the pages after editing the Markdown sources, use an isolated Python
environment with `mistune==3.2.0` and run `python docs/build_html.py`.

**[Project handbook](docs/README.md)** — run the example, publish a translation, trace a request,
extend the content model and operate a site. Includes the current architecture and troubleshooting.

- [CLI and maintenance commands](docs/cli.md)
- [Getting started](docs/getting-started.md)
- [Deployment](docs/deployment.md)
- [Config reference](docs/config.md)
- [Field reference](docs/fields.md)
- [Local API reference](docs/local-api.md)
- [Admin panel](docs/admin.md)
- [Media and uploads](docs/media.md)
- [Drafts, versions and live preview](docs/drafts.md)
- [Search](docs/search.md)
- [Languages, Arabic and right to left](docs/localization.md)
- [Authentication](docs/auth.md)
- [Audit log](docs/audit-log.md)
- [REST API reference](docs/rest-api.md)
- [Postgres](docs/postgres.md)
- [Payments](docs/payments.md)
- [Types for your content](docs/types.md)
- [Roadmap](docs/roadmap.md): what is planned, proposed and still to check
- [Dependency maintenance](docs/dependencies.md) and [security policy](SECURITY.md)
- [Original architecture proposal](docs/architecture.md) (historical)

## Repository layout

| Path | Package | What it is |
|---|---|---|
| `packages/gluon-cms` | [`gluon-cms`](https://www.npmjs.com/package/gluon-cms) | Config, fields, validation, access, hooks, Local API, `gluon` CLI |
| `packages/create-gluon-cms` | [`create-gluon-cms`](https://www.npmjs.com/package/create-gluon-cms) | `npm create gluon-cms`: asks for the database and languages, and writes a new site |
| `packages/drizzle` | [`@gluon-cms/drizzle`](https://www.npmjs.com/package/@gluon-cms/drizzle) | Shared Drizzle layer: table mapping, query compiler, document store, migrations |
| `packages/db-sqlite` | [`@gluon-cms/db-sqlite`](https://www.npmjs.com/package/@gluon-cms/db-sqlite) | SQLite adapter (libSQL) |
| `packages/db-postgres` | [`@gluon-cms/db-postgres`](https://www.npmjs.com/package/@gluon-cms/db-postgres) | Postgres adapter (node-postgres, or PGlite for development) |
| `packages/storage-s3` | [`@gluon-cms/storage-s3`](https://www.npmjs.com/package/@gluon-cms/storage-s3) | Optional: uploads in Amazon S3, Cloudflare R2, MinIO or another S3-compatible bucket |
| `packages/payments` | [`@gluon-cms/payments`](https://www.npmjs.com/package/@gluon-cms/payments) | Optional: one-time payments, with a Stripe adapter and a test gateway |
| `apps/example` | — | [Example corporate site](apps/example/README.md) in English and Arabic |

## Development

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm test        # Vitest
pnpm typecheck   # JSDoc types (TypeScript) and Svelte components (svelte-check)
pnpm test:e2e    # Playwright + axe-core against a production build of the example
```

The source is plain JavaScript with JSDoc types.

The unit tests use SQLite. To run them on Postgres:

```bash
GLUON_TEST_DB=pglite pnpm test
GLUON_TEST_DB=postgres GLUON_TEST_PG_URL=postgres://user@localhost:5432/a_test_database pnpm test
```

`pnpm test:e2e` uses the installed Google Chrome (`channel: 'chrome'`), or Playwright's Chromium when
`CI` is set. The example is served on port 4198; `E2E_PORT` changes it.

### Publishing to npm

Raise the `version` of each package that changed. If `@gluon-cms/drizzle` changed, raise both database
adapters too: they need that exact version. After a new minor version of `gluon-cms` or an adapter (0.1 to
0.2), raise `create-gluon-cms`, `@gluon-cms/storage-s3` and `@gluon-cms/payments` too: their `^0.1.0` does
not include 0.2. Run the tests and commit, then:

```bash
pnpm install
pnpm -r publish --dry-run   # shows what would be published
pnpm -r publish
```

This publishes the packages in the right order and skips versions that npm already has. Use `pnpm
publish`, not `npm publish`: only pnpm replaces the `workspace:` versions and the entry points that
serve this repository with the published ones.

## Licence

[MIT](LICENSE)
