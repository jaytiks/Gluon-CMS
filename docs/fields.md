# Field reference

Every field has a `name` (letters, digits and `_`, starting with a letter) and a `type`.

## Options every data field accepts

| Option | Description |
|---|---|
| `label` | Shown in the admin. Default: from the name (`publishedAt` → "Published at"). String or `{ en, ar }`. |
| `required` | Must have a value. Empty strings, empty arrays and empty rich text count as missing. A checkbox set to `false` counts as a value. |
| `unique` | No two documents may share the value. Checked before saving and enforced by a database index. For a `localized` field, uniqueness is per locale. Not allowed inside arrays and blocks, or on `hasMany` fields. |
| `index` | Add a database index (for fields you filter or sort on often). |
| `localized` | One value per locale (see below). |
| `defaultValue` | A value, or a function `({ user, locale }) => value`. Applied on create, and to new array rows and blocks. |
| `validate` | `(value, { data, siblingData, path, field, operation, id, user, req }) => true \| 'message'`. May be async. Runs after the built-in checks pass. |
| `access` | `{ read, create, update }`, functions returning `true` / `false`. See [config.md](config.md#access-control). |
| `hidden` | Never returned by any API and cannot be queried. |
| `admin` | Admin panel options: description, placeholder, sidebar position, width in rows, conditions and more. See [admin.md](admin.md#field-options). |
| `custom` | Your own data. |

Validation runs the same way everywhere: Local API, REST API and admin panel. All errors in a
document are reported together, each with a dotted `path` such as `layout.2.heading`.

## Types

### `text`, `textarea`
Strings. Options: `minLength`, `maxLength`. Surrounding whitespace counts toward the length.
A required text field rejects whitespace-only values.

### `email`
A string, trimmed and lowercased when saved, and checked for a valid shape.

### `number`
Options: `min`, `max`, `integer: true` for whole numbers only. Strings like `"5"` are rejected,
not converted.

### `checkbox`
`true` or `false`.

### `select`
```js
{ name: 'range', type: 'select', options: ['still', 'sparkling'] }
{ name: 'range', type: 'select', options: [{ value: 'still', label: { en: 'Still', ar: 'طبيعية' } }] }
{ name: 'sizes', type: 'select', hasMany: true, options: [...], maxRows: 3 }
```
With `hasMany`, the value is an array of distinct options; `minRows` / `maxRows` limit its
length.

### `date`
Accepts an ISO 8601 string or a `Date`; stored and returned as an ISO string in UTC.

### `richText`
A structured document (`{ type: 'doc', content: [...] }`, the Tiptap/ProseMirror format), never
raw HTML. Required means at least some text.

```js
{
  name: 'body',
  type: 'richText',
  localized: true,
  features: {
    headings: [2, 3],              // allowed heading levels, or false (default [2, 3, 4])
    bold: true, italic: true, underline: true, strike: true,   // default true
    code: false,                   // inline code (default false)
    lists: true, blockquote: true, horizontalRule: true,       // default true
    links: true,                   // links to web addresses (default true)
    internalLinks: ['pages', 'insights'],  // collections editors can link to (default none)
    uploads: ['media']             // upload collections whose files can be placed in the text (default none)
  }
}
```

`features` decides both what the editor's toolbar offers and what the server accepts: a value with
a heading level, mark or element the field does not allow is a validation error, in the Local
API and the REST API as well as the admin panel. Unknown attributes are dropped when saving.

- **Links** must start with `http://`, `https://`, `mailto:` or `tel:`, or be a path on the site
  (`/contact`, `#top`). `javascript:`, `data:` and protocol-relative (`//…`) links are refused.
  A link is stored as `{ type: 'link', attrs: { href, newTab? } }`.
- **Links to documents** are stored as `{ type: 'internalLink', attrs: { relationTo, value: id } }`
  marks; **embedded files** as `{ type: 'upload', attrs: { relationTo, value: id } }` nodes. Both
  must point to documents that exist, are loaded by `depth` like relationships (the populated
  document replaces the id, subject to read access), and are cleaned up when the target is
  deleted permanently: the link becomes plain text, the embedded file is removed. A target in the
  [trash](config.md#trash) stays linked.
- **Direction:** the format stores no direction. Gluon's renderers and the editor set
  `dir="auto"` on every paragraph, heading and list item, so each line follows its own language.

Showing rich text on the site — the `RichText` Svelte component (no `{@html}` needed):

```svelte
<script>
  import { RichText } from 'gluon-cms/components';
  let { data } = $props();
</script>

<RichText value={data.insight.body} internalHref={(ref) => `/${ref.relationTo}/${ref.value.slug}`} />
```

`internalHref` turns a link to a document into a URL (`ref.value` is the populated document when
the page loaded it with `depth: 1` or more); return `null` to leave the text unlinked. Pass an
`upload` snippet to render embedded files yourself; by default images render with `<Image>` and
other files as a link. Outside Svelte, `richTextToHTML(value, { internalHref })` and
`richTextToPlainText(value, { maxLength })` from `gluon-cms/client` do the same (all text is
escaped).

### `relationship`
A link to entries in other collections.

```js
{ name: 'author', type: 'relationship', relationTo: 'users' }                   // one
{ name: 'related', type: 'relationship', relationTo: 'products', hasMany: true } // many, ordered
{ name: 'link', type: 'relationship', relationTo: ['pages', 'insights'] }        // polymorphic
{ name: 'category', type: 'relationship', relationTo: 'categories',
  filterOptions: { active: { equals: true } } }                                  // limited choices
```

- Single target: the value is the target's `id`.
- Polymorphic (`relationTo` is an array): the value is `{ relationTo: 'pages', value: id }`.
- Saving a missing target is a validation error. You may pass populated documents back in; their
  ids are stored.
- Reading: `depth` decides how far relationships are loaded (see
  [local-api.md](local-api.md#depth)).
- Deleting a target permanently: single links become `null`, and the id is removed from `hasMany`
  lists, in arrays and blocks too. Moving it to the [trash](config.md#trash) keeps the links.
- `filterOptions` limits which documents may be chosen: a `where` object, or a function
  `({ relationTo, data, siblingData, user, req }) => where | true | false` (`true`: anything,
  `false`: nothing). It is enforced when saving (choosing anything else is the error "This
  choice is not allowed here.") and applied to the admin panel's search, so editors are only
  offered allowed documents. With several target collections the function runs once per
  collection.

In the admin panel, a relationship is a list of the chosen documents (each linking to its own
edit page) and a search box: type to search the target's `listSearchableFields`, then Down/Up
and Enter to choose. `hasMany` lists can be reordered with the move buttons.

### `upload`
Like a single or `hasMany` relationship (including `filterOptions`), but `relationTo` must be an
upload collection. The admin panel shows thumbnails and offers **Upload new**, which uploads a
file into the target collection without leaving the page. See [media.md](media.md) for upload
collections, and the `Image` component for showing images on the site.

### `group`
Nests fields under one name: `{ name: 'minerals', type: 'group', fields: [...] }` gives
`doc.minerals.calcium`. Group fields are real database columns (`minerals_calcium`), so you can
filter and sort on them. A `localized` group makes every field inside it localized.

### `array`
Repeating rows of fields: `{ name: 'links', type: 'array', fields: [...], minRows, maxRows }`.
Each row gets an `id` that stays stable as rows are reordered. Arrays are stored as JSON.

### `blocks`
A list of sections the editor picks from:

```js
{
  name: 'layout',
  type: 'blocks',
  localized: true,
  blocks: [
    { slug: 'hero', fields: [{ name: 'heading', type: 'text', required: true }] },
    { slug: 'productGrid', fields: [{ name: 'products', type: 'relationship', relationTo: 'products', hasMany: true }] }
  ]
}
```

Each item is `{ id, blockType: 'hero', blockName?, ...fields }`. Blocks are stored as JSON.
A block may have `labels: { singular, plural }` and `admin: { description }`, which the admin
panel shows when an editor adds a block. In the admin panel, blocks are edited like array rows
(move, duplicate, remove, collapse), and **Add block** asks which kind to add.

**Inside arrays and blocks:** `localized` and `unique` are not allowed on individual fields
(localize the whole array or blocks field instead), and the names `id`, `blockType` and
`blockName` are reserved. You can filter on scalar values inside them
(`where: { 'layout.blockType': { equals: 'hero' } }`), but not sort.

> **Modelling rule.** Anything you will filter, sort or compare across documents belongs in
> top-level fields, groups or its own collection, not in an array or block. Example: product
> minerals are a group of number fields, not an array of rows.

## Layout fields

`row`, `collapsible` and `tabs` only arrange the admin form. Their fields are stored as if they
were at the same level.

```js
{ type: 'row', fields: [...] }
{ type: 'collapsible', label: 'Advanced', fields: [...] }
{ type: 'tabs', tabs: [{ label: 'Content', fields: [...] }, { label: 'SEO', fields: [...] }] }
```

## Localized fields

With `localized: true`, each locale has its own value. Writes go to one locale at a time
(`locale` in the call; default: the default locale). Reads return one locale, falling back to the
default locale for empty values, or every locale with `locale: 'all'`:

```js
await cms.findByID({ collection: 'insights', id, locale: 'all' });
// { title: { en: 'Water', ar: 'الماء' }, slug: 'water', ... }
```

`required` is checked in the locale being saved.

## Helpers

### `slugField(options)`
```js
slugField({ name: 'slug', from: 'title', required: true })
```
A unique, indexed text field that only accepts lowercase `a–z`, digits and single hyphens. The
admin fills it from `from` while you type, on new entries in the default language (it stops once you edit the slug yourself). It is not localized: Arabic pages use the same slug as
English (`/ar/insights/water-quality`).
