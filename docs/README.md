# Gluon CMS project handbook

Gluon is a code-first, self-hosted CMS for SvelteKit. The public site, admin panel and REST API
live in the same application. Developers define the content model in `cms.config.js`; editors
manage content without changing the site's code.

## Run the example

From the repository root, using Node.js 22 or newer and pnpm 10:

```bash
pnpm install --frozen-lockfile
cd apps/example
pnpm seed
pnpm dev
```

Use a fresh development database. The seed skips databases that already contain user accounts.
Open the URL Vite prints, normally `http://localhost:5173`. Visit `/` for English, `/ar` for
Arabic and `/admin` for the editor. See the [example README](../apps/example/README.md)
for the development account and seed details.

## Start your own site

`create-gluon-cms` asks for a folder, a name, the languages and the database (SQLite or Postgres), and
writes a working site:

```bash
npm create gluon-cms
```

[Getting started](getting-started.md#a-new-site) has its options, and explains how to add Gluon to an app
you already have. All packages are on npm, in the [gluon-cms](https://www.npmjs.com/org/gluon-cms) organisation.

## Publish a translation

1. Open **Insights → A day at the spring** in the example admin. The English version is
   published; Arabic starts as a draft.
2. Select Arabic as the content locale, then complete **Summary** and **Article**. The admin
   interface language is a separate setting.
3. Save a draft or select **Publish العربية** to go live. Verify the result at
   `/ar/insights/a-day-at-the-spring` in a signed-out window.

Use **Preview** on a page to see unpublished edits. Shared fields, such as a slug, can affect
other languages when published. In the example, pages and insights use drafts; products and
globals go live when saved. See [Admin](admin.md), [Drafts](drafts.md) and
[Localization](localization.md).

## How Gluon works

1. `createCMS` validates the config, derives a database model and initializes the chosen storage
   adapter. During a SvelteKit build, the database opens only if content is actually read.
2. The SvelteKit request hook resolves the caller, locale and preview context. Server loaders
   use `locals.cms`; admin actions and REST routes call the same underlying operations.
3. Access rules, hooks and validation apply to those operations. The shared Drizzle layer
   compiles queries for SQLite or Postgres. Upload metadata is in the database; file bytes
   are in the configured storage.

| Surface | Use it for |
| --- | --- |
| `create-gluon-cms` | Making a new site, from a template |
| `gluon-cms` | Server configuration and programmatic operations |
| `gluon-cms/sveltekit/admin` and `gluon-cms/admin` | Admin server actions and Svelte UI |
| `gluon-cms/sveltekit/rest` | HTTP endpoints |
| `gluon-cms/client` and `gluon-cms/components` | Browser-safe helpers and site components |
| `@gluon-cms/db-sqlite` and `@gluon-cms/db-postgres` | Database adapters |
| `@gluon-cms/storage-s3` | Optional: uploaded files in an S3-compatible bucket |
| `@gluon-cms/payments` | Optional: one-time payments through a payment gateway |

See [Local API](local-api.md), [REST API](rest-api.md), [Config](config.md) and the
[original architecture proposal](architecture.md), which is historical.

## Keep static pages up to date

The example's public pages are prerendered: the build turns them into static files. Its config sets
`rebuild: { inApp: true }` and `pnpm start` runs `gluon start`, so a published change reaches those
pages within a few seconds, without a new build. The admin dashboard's **Website** section shows the
last update and has an **Update site** button. To set it up in your own app, see
[Getting started](getting-started.md#4b-make-the-public-pages-static-optional); for how it behaves
and its limits, see [Deployment](deployment.md#updating-pages-inside-the-app).

## Edit safely as a team

The example has all of this turned on; its [README](../apps/example/README.md#try-the-editing-features)
says where to click.

| Feature | Turn it on | Details |
| --- | --- | --- |
| A save never silently undoes someone else's | Always on in the admin; `expectedUpdatedAt` in code | [Admin](admin.md#when-two-people-edit-the-same-entry) |
| Deleted entries can be restored | `trash: true` or `trash: { retentionDays: 30 }` | [Config](config.md#trash) |
| Publish and unpublish on a date | `versions: { drafts: { schedule: true } }` | [Drafts](drafts.md#scheduled-publishing) |
| Search for editors and visitors | `search: true` | [Search](search.md) |
| Files sorted into folders | `upload: { folders: true }` | [Media](media.md#folders) |
| Uploads in an S3-compatible bucket | `upload: { storage: s3Storage({ … }) }` | [Media](media.md#s3-compatible-storage) |

The trash, scheduling, search and folders need a migration each time you turn them on for a collection that
needs a new column or table: run `gluon migrate:create` and review what it made. One migration can
cover them all.

## Let people search

Add `search: true` to a collection, create the migration, and visitors and editors can find documents
by their words, Arabic included, without a search service. The admin panel gets a search box; your
site calls `cms.search`. See [Search](search.md) for a complete search page and for its limits.

## Take payments

`@gluon-cms/payments` is an optional package for one-time payments, such as donations. The payer pays on
the gateway's page; Gluon confirms the payment, sends a receipt and compares its records with the
gateway's. The example has a donation page at `/donate` and `/ar/donate`, with a test gateway that takes
no money. See [Payments](payments.md), and read its notes on Stripe and SQLite before going live.

## Extend the content model

Add fields in `cms.config.js`; regenerate the example's declarations with `pnpm types` from
`apps/example`. Update any site loaders that project fields and the rendering component.
For a new page section, register the block in the example's `Blocks.svelte` renderer as well
as in the config. Test old and new content in both languages. Review and commit migration pairs
for each supported database dialect. See [Fields](fields.md), [Types](types.md) and the
[CLI guide](cli.md#schema-changes).

From the workspace root, `pnpm test` runs package tests, `pnpm typecheck` checks JavaScript and
Svelte, and `pnpm test:e2e` runs the browser suites. See the
[workspace README](../README.md#development) for database and browser options.

## Operate a site

Build with the production adapter, supply a fresh secret and HTTPS origin, keep data and uploads
on persistent storage, and create the first administrator before opening the site. Review and
apply migrations, configure mail delivery, and store verified backups away from the host.
See [Deployment](deployment.md), [Authentication](auth.md), [Audit log](audit-log.md),
[Postgres](postgres.md) and [CLI maintenance](cli.md).

## See what is planned

The [roadmap](roadmap.md) lists planned and proposed features, what to do without them today, and the
checks that are still to do.

## Troubleshooting

| Symptom | Check first |
| --- | --- |
| Seed ran without adding content | The target database already has a user. Verify the database URL and upload directory. |
| An article appears in admin but not on the site | Check publish status, locale, access and the site's query. |
| A published change doesn't reach a static page | Start the site with `gluon start`, set `ORIGIN`, and use `prerender = 'auto'`, not `true`. The server log names the cause. |
| Admin forms return 403 | Confirm `ORIGIN` matches the public HTTPS origin and check access and MFA requirements. |
| Upload fails or disappears | Compare the limits at the proxy, Node adapter and collection; verify persistent storage. |
| Startup reports pending migrations | Apply reviewed migrations to the intended database; don't push the production schema. |
| Production refuses the `"test"` payment gateway | Set the Stripe variables. The [test gateway](payments.md#trying-it-without-a-gateway) takes no money. |
| A donation form does nothing when sent | Check the site's [`form-action` policy](payments.md#if-you-use-a-content-security-policy). |
| Password reset mail doesn't arrive | Check the provider configuration and logs with `gluon email:test`. |
