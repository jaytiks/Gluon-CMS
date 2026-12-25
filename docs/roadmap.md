# Roadmap

What may come next for Gluon CMS. Nothing on this page is built yet, unless it says so, and there are no
dates. For what works today, start with the [project handbook](README.md).

- **Planned** means the design or the reference already names it as coming later.
- **Proposed** means it would fill a known gap, but nobody has decided to build it.

## Still to check

Gluon is an early release [on npm](https://www.npmjs.com/org/gluon-cms), and no real site has run on it in
production. These checks are still to do:

| To do | Why |
| --- | --- |
| Set up CI | There is none. Tests run by hand; Bun, Postgres 16 and 17, and S3 storage against MinIO need a regular run too. |
| Widen the admin panel's browser tests | They cover the main editing tasks, in Chrome at desktop size. See [Admin panel](admin.md#what-it-is-tested-with). |
| Try S3 storage with a real bucket | So far it has only been tested against a fake server. See [Media](media.md#s3-compatible-storage). |
| Try payments with a real gateway | The Stripe adapter has only been tried against a stand-in, not Stripe itself. See [Payments](payments.md). |
| Test behind a real proxy | Client addresses and rate limits depend on it. See [Deployment](deployment.md). |
| Test with screen readers | The automated checks cover the example's public pages only, and cannot replace this. |
| Have a native speaker review the Arabic interface | The design asks for it before the first real site goes live. |
| Get an independent security test | The [security review](security-review.md) was done inside the project. |

## Planned

| Feature | What it adds | Today |
| --- | --- | --- |
| Plugins | Packages that add collections, fields and admin components. The `plugins` option is already reserved. | Using `plugins` is an error. Share plain JavaScript functions that return config instead. |
| Tables in rich text | A table feature for the editor. Stored content would not change. | Not available. |
| Video and maps in rich text | Embedded media as an editor feature. | Not available in rich text. |
| Custom language detection | A `resolveLocale` function, for example to choose the language by domain. | The language comes from the [URL prefix](localization.md) only. |
| Field-level hooks | Hooks on one field, reusable between collections. | Use [collection and global hooks](config.md#hooks). |
| Recent changes on the dashboard | The latest edits, taken from the version history. | The dashboard shows a card for each collection and global. |
| Custom validation while typing | Runs a field's own `validate` function before saving. | Built-in rules run in the browser; custom ones run on save. |

## Proposed

### For editors

| Feature | What it would add | Today |
| --- | --- | --- |
| Bulk actions | Publish, delete or restore several entries at once, and empty the trash. | One entry at a time; files can be [moved together](admin.md#media-folders). |
| Review and approval | A step between writing and publishing, with a reviewer. | Anyone who may edit an entry may also [publish it](drafts.md#access). |
| Managed redirects | Editors add redirects, and changing a slug can create one. | Developers write redirects in the site's code. |
| Messages about failed schedules | An email when a planned publish fails. | Failures appear in the panel, the server log and the audit log. |
| Who else is editing | Shows that someone has the same entry open. | You are told [when you save](admin.md#when-two-people-edit-the-same-entry). |

### For developers and operators

| Feature | What it would add | Today |
| --- | --- | --- |
| Update by `where` | Change many documents in one Local API call. | Find them, then update each one. |
| Rate limits for public search | A built-in limit for each address. | Set it in your proxy, or in your site as the example does. |
| Conflict checks beyond saving | The same protection for delete, unpublish and restoring a version. | Only saves are checked. |
| Revoke API keys on a password change | Ends every way into an account at once. | Keys keep working; revoke them by hand. |
| Phrases and excluded words in search | More exact searches. | Every word must match. See the [search limits](search.md#limits). |

## Not planned

- **Search over millions of documents, or typo correction.** Send your content to a search service from
  [hooks](config.md#hooks).
- **Subscriptions, saved cards and carts.** [Payments](payments.md#limits) covers one-time payments only.

## Recently added

These used to be gaps: [a command that makes a new site](getting-started.md#a-new-site), [edit conflict protection](admin.md#when-two-people-edit-the-same-entry),
[trash and restore](config.md#trash), [scheduled publishing](drafts.md#scheduled-publishing),
[S3-compatible storage](media.md#s3-compatible-storage), [media folders](media.md#folders), [search, including Arabic](search.md), and
[asking for the current password](auth.md#passwords) when you change your own password or email address.

## Keeping this page current

When a feature is built, move it to "Recently added" with a link to its documentation, and correct the
sentence in the reference that called it missing.
