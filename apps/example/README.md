# Gluon Springs: the example site

The website of an invented mineral water company, in English and Arabic, built with Gluon CMS. The
company and its products are made up; the pictures and lab reports are drawn by the seed script.

```bash
pnpm install
cd apps/example
pnpm seed   # fills an empty database; prints the development account
pnpm dev    # the site at http://localhost:5173, the admin at /admin
```

## Where to see each CMS feature

| Feature | On the site | In the admin |
|---|---|---|
| Pages built from sections | Every page; the home page uses the most | Pages → Content |
| Tabs, groups and collapsible fields | | Products: Description, Analysis, Bottles |
| Rich text with pictures, quotes, lists and links to entries | `/insights/the-long-way-down` | Insights → Article |
| Pictures with cropped sizes and a focal point | Product cards, article covers | Media |
| Several pictures in one field | Gallery on `/visit` | Pages → Visit us |
| PDF files | Lab report on each product | Products → Analysis |
| Relationships with a filtered list | "Read next", the featured waters | Insights → Read next |
| Hooks | Reading time on articles | Insights: worked out on save |
| Fields only staff can read | Not shown, and left out of the public API | Products → Internal notes |
| Two languages, published separately | `/` and `/ar` | Content language |
| Drafts, versions, live preview | `/preview/...` for signed-in editors | Pages and Insights |
| Globals | Menu, footer, notice bar, opening hours | Navigation, Footer, Site settings |
| Links chosen from a list | Menu and footer | Navigation, Footer |
| Forms stored in the CMS | `/contact` | Contact messages |
| Payments | `/donate`, `/ar/donate` | Payments: read only, for administrators |
| Customer accounts, separate from staff | `/login`, `/account`, favorites | Customers |
| Roles | | Users: admin and editor |
| Two-factor sign-in | | Your account → two-factor ([docs](../../docs/auth.md#two-factor-authentication)) |
| Update site button | Built pages are updated | Dashboard, in production |
| Audit log | | On in production, written to the console; [docs](../../docs/audit-log.md) show how to keep it in the admin |
| Search, Arabic included | `/search`, `/ar/search`, `/api/search?q=deep` | The search box on every page (press `/`) |
| Edit conflicts | Favorites pressed on two devices are all kept | Open one product in two tabs and save both |
| Trash | An entry in the trash is off the site | Insights → Trash: "A seventh water?" |
| Scheduled publishing | "An evening at the spring house" appears a week after the seed | Insights → An evening at the spring house → Schedule |
| Files in an S3-compatible bucket | Pictures and reports keep their addresses | Set `S3_BUCKET` and the other `S3_` variables |
| REST API | `/api/products` | |

"A day at the spring" is published in English only; its Arabic version is an unfinished draft. Finish
and publish it in the admin to see it appear at `/ar/insights/a-day-at-the-spring`.

## Try the editing features

After `pnpm seed` and `pnpm dev`, sign in at `/admin`:

- **Edit conflicts.** Open the same product in two tabs. Change the summary in one and *Goes well with*
  in the other, and save both. The second save lists what changed and keeps both when you choose **Save
  my changes**. It needs no setting. In code, `src/routes/favorites/+server.js` does the same with
  `expectedUpdatedAt`. [Docs](../../docs/admin.md#when-two-people-edit-the-same-entry)
- **Trash.** Deleting a page, insight, product, author, file or contact message moves it to the trash.
  Restore it from the **Trash** link above the list. What nobody restores is deleted for good after 30 days.
  Only administrators can delete, except media, which editors can too.
  Staff and customer accounts have no trash. [Docs](../../docs/config.md#trash)
- **Folders.** In **Media**, choose **New folder**, then tick some files and choose **Move to…**. Deleting a
  folder also deletes the files in it: they go to the trash. [Docs](../../docs/admin.md#media-folders)
- **Scheduled publishing.** Under **Schedule** on a page or insight, choose when it goes on the site and
  when it is taken off, for one language or both. The site looks for due dates every 30 seconds, and
  `gluon start` then updates the built pages. [Docs](../../docs/drafts.md#scheduled-publishing)
- **Search.** The box at the top finds pages, insights, products and media, drafts included. Visitors
  only find what is published. Try `اول الثلج` without its hamza at `/ar/search`. The internal notes of a
  product are never found: Gluon does not index fields that not everybody may read.
  [Docs](../../docs/search.md)
- **Files in a bucket.** Uploads are kept on disk unless `S3_BUCKET` is set. Check the settings with
  `pnpm gluon uploads:check`, then copy the files you have with `pnpm gluon uploads:import .data/uploads`.
  [Docs](../../docs/media.md#s3-compatible-storage)

### Upgrading an earlier copy of this example

The `schedule_trash_search` migration adds tables and columns and removes nothing. `pnpm dev` updates a
development database by itself; restart it after pulling. In production the migration runs when the
site starts, and the entries you have are indexed for search in the background. The two entries that
show scheduling and the trash come from the seed, so a database that already has content does not get them.

The `media_folders` migration adds a table and a column. The files you have start at the top level.

## Where things are

| Where | What it holds |
|---|---|
| `cms.config.js` | Collections, globals, sections, roles, hooks, and choosing SQLite or Postgres from `DATABASE_URL` |
| `src/routes/(site)/[[lang=lang]]/` | Pages in two languages with one set of routes |
| `src/lib/blocks/` | One component for each section editors can use |
| `src/lib/site.css` | Colours, type and shared styles; each water has its own colour, chosen on the product |
| `src/lib/ProductList.svelte` | Filtering and sorting by mineral in the browser, with a server-rendered fallback (`products/filter/`) when JavaScript is off |
| `preview/[...path]/` | Live preview of pages that are prerendered |
| `src/lib/server/limits.js` | Rate limits for the contact form, sign-up and search |
| `src/lib/server/payments.js` | Connecting the payments to the CMS, and closing both |
| `src/routes/(site)/[[lang=lang]]/donate/` | The donation form, and the page donors come back to |
| `src/routes/payments/` | The webhook address for gateways, and the test gateway's payment page |
| `src/lib/server/content.js` | Loading an entry, and finding out which languages it is published in |
| `src/lib/server/search.js` | Site search with `locals.cms.search`: published waters, articles and pages |
| `src/routes/favorites/+server.js` | A customer's favorites, saved with `expectedUpdatedAt` so that none is lost |
| `src/lib/Seo.svelte` | Titles, sharing pictures, canonical and `hreflang` links only for published languages |
| `scripts/seed.js`, `scripts/seed/` | The content, pictures and PDF reports, added with the Local API |
| `migrations/` | Migrations for each kind of database |
| `src/lib/cms-types.d.ts` | Types made by `pnpm types`, checked by `pnpm check` |

## Donations

`/donate` works at once, with a **test gateway** that takes no money. Its page lets you pay, fail or
cancel. No menu leads to the form: add a custom link to `/donate` under Navigation if you want one. The
example has no `config.email`, so receipts stay queued.

**On a live site, set `NODE_ENV=production`**, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. With
`NODE_ENV=production` the site refuses to start with a test gateway, also beside a real one. Without it, a site
that has no Stripe key serves the test gateway to the public: donors are thanked, and no money is taken. To try
a production build on your own machine, set `GLUON_ALLOW_TEST_PAYMENTS=true`.

If you don't want donations,
remove `payments` from `cms.config.js` and `hooks.server.js`, and the routes and files listed above.
Read [docs/payments.md](../../docs/payments.md) before you take money.

## Building and testing

The public pages are prerendered, so build the site **after** seeding, with `ORIGIN` and `DATABASE_URL`
set. Start it with `pnpm start` (`gluon start`): changes to built pages, menus and lists appear within
seconds. `pnpm start` reads no `.env` file, so set the variables in the environment.

On Windows, `vite build` can stop without a message, with exit code 3221225477. If it does, set
`RAYON_NUM_THREADS=1` and `TOKIO_WORKER_THREADS=1` and build again.

To deploy a site like this one, see [docs/deployment.md](../../docs/deployment.md). Settings are
listed in `.env.example`. `pnpm dev` and `pnpm seed` read them from `.env`; restart `pnpm dev` after
changing it.

The `sample_site` migration removes the articles' old author name field, along with its contents:
authors are now entries of their own. If you deployed an earlier version of this example, note the
names first and choose the authors again afterwards.

`pnpm test:e2e` builds the site and tests it in production mode. `E2E_DATABASE_URL` runs the tests on
an empty Postgres database, and `E2E_RUNTIME=bun` runs the built server on Bun.
