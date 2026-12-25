# Search

Visitors and editors can find documents by the words in them, best match first, in every language of
the site. Arabic works with the spellings people really type. The index is a table in your own
database: there is no search service to run.

It searches **collections**, not globals. There is no typo tolerance, and it is made for tens of
thousands of documents, not millions (see [Limits](#limits)).

## Turn it on

Add `search` to each collection to search:

```js
collections: [
  { slug: 'pages', search: true, fields: [/* … */] },
  { slug: 'media', upload: true, search: { fields: ['credit', 'filename'] }, fields: [/* … */] }
]
```

| `search` | Effect |
|---|---|
| `false` (default) | Not searched. No table is added. |
| `true` | The title and every field with text. |
| `{ fields: [...] }` | The title and the fields you name. |

- **The title** is the [`admin.useAsTitle`](admin.md#collection-options) field, when it may be
  indexed and is a `text`, `textarea`, `email` or single `select` field. It counts for more than other
  text, and you need not name it in `fields`.
- **By default** the other fields are every top-level field that is, or contains, a `text`,
  `textarea` or `richText` field, except fields made with `slugField()`: a slug repeats the title.
  Upload collections also get `filename`.
- **In `fields`** a dot reaches into a group (`seo.description`), not into arrays or blocks.
- **`email` and `select` fields** are indexed only when you name them themselves. Naming the group,
  array or blocks field around them is not enough. A `select` is indexed by its option labels in each
  language.
- Groups, arrays and blocks are read all the way down.
- A value that is only a web address, a path or an `#anchor` is left out.
- At most 100,000 characters of a document are indexed in each language, the title not counted.

The config is refused for a path that does not exist, a field type without text, a hidden or
read-restricted field, an empty list, or `search: true` on a collection without any text. When any
collection has `search`, no collection or global may have the slug `search`: the REST API uses that
address.

### Migration and existing content

The first collection with `search` adds one table, `_gluon_search`, so production needs a migration:

```bash
pnpm exec gluon migrate:create add_search
pnpm exec gluon migrate
```

In development, `push` adds it for you.

The documents you already have are indexed when the app next starts, in the background, with a line in
the log for each collection. The same happens after you change what goes into the index: the searched
fields, `useAsTitle`, the labels of an indexed `select`, the languages or their fallback, or turning
drafts on or off. Until it has finished, a search can miss documents or still match what you took out.
An interrupted run starts again at the next start. You can also do it yourself:

```bash
pnpm exec gluon search:reindex            # every searchable collection
pnpm exec gluon search:reindex pages      # only these
```

```js
const { collections } = await cms.reindexSearch({ collections: ['pages'] }); // { pages: 214 }
```

After that the index follows every change by itself. It is written in the same transaction as the
save, so a search never lags behind.

**Run `search:reindex` yourself** when content changed without going through Gluon: raw SQL, an import
straight into the database, or `cms.adapter.updateIf`.

## Search from code

```js
const result = await cms.search({ query: 'mineral water', collections: ['pages', 'posts'], user });
```

| Argument | Default | Description |
|---|---|---|
| `query` | **required** | A string: what the person typed. Only the first 200 characters and 8 different words are used. |
| `collections` | every searchable one the user may read | Slugs to search. |
| `locale`, `fallbackLocale` | the default locale | The language searched and read. |
| `draft` | `false` | `true`: the latest drafts where the user may read them, what is published elsewhere. |
| `limit` | `10` | 1 to 100. |
| `page` | `1` | |
| `depth` | `0` | Relationship depth of `doc`. |
| `user`, `req`, `overrideAccess` | | As in every [Local API](local-api.md#options-shared-by-every-call) call. |

`locals.cms.search` acts as the visitor, in the language of the URL.

The result is one ranked list over all the collections:

```js
{
  docs: [
    {
      collection: 'pages',
      id: '…',
      title: 'Mineral water',                        // the useAsTitle value, else the id
      titleParts: [{ text: 'Mineral', hit: true }, { text: ' ', hit: false }, { text: 'water', hit: true }],
      excerpt: [{ text: '… from the ', hit: false }, { text: 'water', hit: true }, { text: ' of the hills …', hit: false }],
      score: 37,
      doc: { /* the document, as this user reads it */ }
    }
  ],
  totalDocs: 1, limit: 10, page: 1, totalPages: 1, hasPrevPage: false, hasNextPage: false, prevPage: null, nextPage: null
}
```

`titleParts` and `excerpt` are pieces of plain text; `hit` marks the pieces that matched. Render them
as text inside your own elements, never as HTML. `excerpt` is the part of the text around the first
match (the beginning of the text when only the title matched), and is empty for a document without
text.

- A query with no letters or digits returns an empty page. A `limit`, `page` or `locale: 'all'` that
  is not allowed is a `GluonError` with status 400.
- A collection you name that is unknown or not searchable is a `GluonError` with status 400. One the
  user may not read is `Forbidden`, as with `find`.
- Auth collections and collections with `admin.hidden` are searched only when you name them.

`score` orders results within one search. Do not compare scores between searches or store them.

## A search page

This page searches `pages` in the language of the URL, with a form that works without JavaScript.

```js
// src/routes/(site)/search/+page.server.js
export const prerender = false; // the answer depends on the query

export async function load({ url, locals }) {
  const q = (url.searchParams.get('q') ?? '').slice(0, 200);
  const asked = Math.trunc(Number(url.searchParams.get('page')));
  const page = asked >= 1 && asked <= 1000 ? asked : 1;
  if (!q.trim()) return { q, result: null };

  // As the visitor: only what is published and what they may read.
  const found = await locals.cms.search({ query: q, collections: ['pages'], page });
  return {
    q,
    // Send the browser only what the page shows, not the documents.
    result: {
      docs: found.docs.map(({ id, doc, titleParts, excerpt }) => ({ id, slug: doc.slug, titleParts, excerpt })),
      totalDocs: found.totalDocs,
      page: found.page,
      totalPages: found.totalPages,
      prevPage: found.prevPage,
      nextPage: found.nextPage
    }
  };
}
```

```svelte
<!-- src/routes/(site)/search/+page.svelte -->
<script>
  let { data } = $props();
  const pageHref = (page) => `?${new URLSearchParams({ q: data.q, page: String(page) })}`;
</script>

<svelte:head><title>Search</title></svelte:head>

{#snippet pieces(parts)}
  {#each parts as part, i (i)}{#if part.hit}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}
{/snippet}

<h1>Search</h1>

<form method="get" role="search">
  <label for="q">Search pages</label>
  <input id="q" name="q" type="search" value={data.q} maxlength="200" dir="auto" />
  <button type="submit">Search</button>
</form>

<p role="status">
  {#if data.result}{data.result.totalDocs} {data.result.totalDocs === 1 ? 'page' : 'pages'} found{/if}
</p>

{#if data.result?.docs.length}
  <ol>
    {#each data.result.docs as hit (hit.id)}
      <li>
        <h2 dir="auto"><a href="/pages/{hit.slug}">{@render pieces(hit.titleParts)}</a></h2>
        {#if hit.excerpt.length}<p dir="auto">{@render pieces(hit.excerpt)}</p>{/if}
      </li>
    {/each}
  </ol>
{/if}

{#if data.result && data.result.totalPages > 1}
  <nav aria-label="Result pages">
    {#if data.result.prevPage}<a href={pageHref(data.result.prevPage)}>Previous</a>{/if}
    <span>Page {data.result.page} of {data.result.totalPages}</span>
    {#if data.result.nextPage}<a href={pageHref(data.result.nextPage)}>Next</a>{/if}
  </nav>
{/if}
```

For two languages, put the page under `[[lang=lang]]/` and translate the text and the links: see
[localization.md](localization.md) and `apps/example` in the repository.

## In a `where`

To narrow an ordinary list by words, use `_search`:

```js
await cms.find({
  collection: 'posts',
  where: { _search: { like: 'mineral water' }, featured: { equals: true } },
  sort: '-publishedAt'
});
```

- It matches words as `cms.search` does, but **does not rank**: the order is your `sort`.
- It works in `find`, `count`, the REST API and access constraints, and combines with `and` and `or`.
- It searches the version and language being read.
- It looks only at the queried collection itself. It does not work through a relationship: a path
  into a collection whose `read` constraint uses `_search` is refused.
- A value without letters or digits matches nothing. On a collection without `search` it is a
  `QueryError`.

## REST

```
GET /api/search?q=mineral+water&collections=pages,posts&locale=ar&limit=10&page=1
```

`q`, `collections` (comma-separated), `locale`, `fallback-locale`, `limit`, `page`, `depth` and `draft`
work as above.
The answer is the same object as `cms.search` returns, with each result's whole `doc` as the caller
may read it. The endpoint exists only when a collection has `search`. See
[rest-api.md](rest-api.md#search).

## In the admin panel

Every page has a search box in the header (<kbd>/</kbd> moves to it) and there is a results page.
List, trash and picker search boxes use the index too. See [admin.md](admin.md#search).

## How words match

Every word of the query must be in the document, in the title or the text. Words need not be next to
each other or in order.

- A word matches the **beginning** of a word: `min` finds *mineral*.
- An **Arabic** word of 3 letters or more also matches **inside** a word, because "and", "the", "for"
  and similar are written joined to it. The same is true for scripts written without spaces (Chinese
  and Japanese, Thai, Lao, Khmer, Myanmar).
- Capitals, accents and punctuation are ignored. So are `ß` and `ss`, `æ` and `ae`, `ø` and `o`, and
  similar pairs.

Arabic is compared after removing what people often leave out or type differently:

| Typed | Also finds | Why |
|---|---|---|
| `اهمية` | `أهمية` | hamza forms are ignored |
| `مياه` | `مِيَاه` | vowel signs are ignored |
| `جميل` | `جمـــيل` | tatweel (the stretching line) is ignored |
| `المعدنيه` | `المعدنية` | ة and ه are the same |
| `مستشفي` | `مستشفى` | ى and ي are the same |
| `کتاب` (Persian keyboard) | `كتاب` | Persian ک and ی are Arabic ك and ي |
| `٢٠٢٧` | `2027` | Arabic and Persian digits are ordinary digits |
| `مياه` | `المياه`, `والمياه` | a word matches inside a word |
| `المياه` | `مياه` | a leading "the", "and the", "for the" and similar is dropped from the query |

This also works the other way round: the text is compared in the same way as the query.

With `localization.fallback` on, a document without a translation holds the default language's text in
that language's index too, so a search there finds it by those words.

It is not a dictionary. It does not find broken plurals (`كتب` for `كتاب`), verb forms or synonyms. In
English only one final *s* is dropped from a query word of 4 letters or more, so `springs` finds
*spring*, but `companies` does not find *company*.

Being forgiving means some extra matches: a short Arabic word can be found inside an unrelated longer
one, and `art` finds *article*. Ranking puts whole words first.

## Order of results

1. A match in the title before a match in the text.
2. A whole word before the beginning of a word, and that before the inside of a word.
3. A title with several of your words together, as typed, moves up.
4. Otherwise the newest document first (by when it was created).

Each word adds to the score, so with several words a document that matches them well in the text can
pass one with a weaker match in the title. How often a word appears does not count.

## What is never indexed

Fields with `hidden: true` or with `access.read`, and everything inside them, are never indexed, even
if the person searching may read them. The index is shared by everyone, so otherwise a visitor could
guess a secret value by searching for parts of it and seeing whether a document comes back. For the
same reason, naming such a field in `search.fields` is a config error.

Relationships and uploads are not followed: the text of a linked document is found under that
document. Numbers, dates and checkboxes are not indexed.

## Access

A search uses the same rules as `find`: `read` access and its constraints, `readVersions` for drafts,
published languages only, and nothing from the [trash](config.md#trash). The index only narrows what
those rules allow. Titles and excerpts are made from the document as the user reads it.

**An `afterRead` hook that hides or rewrites text does not hide it from matching.** The index holds
the stored text, so a search can still find a document by words the hook removes. To keep text from
being searched, put `access: { read }` on the field, or leave it out of `search.fields`.

## A public endpoint

When visitors may read a searchable collection, anyone can search it, through your page and through
`/api/search`. A search reads the whole index, so it costs more than an ordinary page. Gluon does not
rate-limit it: put a limit in your proxy ([deployment.md](deployment.md#search)), or in the app's
`handle` hook as the [example site](../apps/example/README.md) does in `src/lib/server/limits.js`.

**Static sites** need a running server for search: a prerendered page cannot answer a query.

## Your own matching

The two functions behind the matching are safe to use in the browser:

```js
import { searchWords, highlight } from 'gluon-cms/client';

const words = searchWords('المياه المعدنية');  // [{ text, inside }]
const parts = highlight('أهمية المياه', words); // [{ text, hit }]
```

`highlight(text, words, { around })` returns the part around the first match, with `around`
characters of context (default 70), and marks exactly what a search would match. Use it to mark words
in your own lists, for example on the page a result opens.

## Limits

- Every search scans the index of the collections searched. That is fine for tens of thousands of
  documents: with 20,000 of about 450 words in one language, a search took 0.1 to 0.2 seconds on
  SQLite and 0.2 to 0.3 on Postgres (on a developer's Mac). For millions, or for typo tolerance,
  word forms and weighting, send your content to a search service from [hooks](config.md#hooks).
- No phrase search, no "or", no excluding words.
- The index takes roughly as much room as the text itself, once per language, and twice with drafts.
