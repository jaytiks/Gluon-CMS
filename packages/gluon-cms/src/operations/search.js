import { Forbidden, GluonError } from '../errors.js';
import { andNodes } from '../query/where.js';
import { extractText, searchSettings } from '../search/extract.js';
import { highlight, indexText, searchWords } from '../search/text.js';
import { logger } from '../logging/logger.js';
import { createReq, withTransaction } from './context.js';
import { idCond, localesToLoad, queryLocale, readScope, resolveDepth } from './collections.js';
import { getPath, statusMeta } from './drafts.js';
import { localizeDoc, readDocs } from './read.js';

/**
 * Built-in search (`search` on a collection): the index is written in the transaction of each
 * write, and a search is a read, with the read's access, that the index narrows.
 */

const STAGES = ['main', 'published'];
/** The locale of the index rows of a site without localization. */
const NO_LOCALE = '*';
const MAX_LIMIT = 100;
/** After this many documents failing one after another, the database is taken to be away. */
const GIVE_UP_AFTER = 10;

/** @param {any} entity */
const isSearched = (entity) => entity.kind === 'collection' && Boolean(entity.config.search);

/** @param {any} cms @returns {any[]} */
const searchedEntities = (cms) => [...cms.model.collections.values()].filter(isSearched);

/** The fallback of the site, which is what the index is built with. */
const fallbackOf = (cms) => (cms.config.localization?.fallback ? cms.config.localization.defaultLocale : false);

// --- writing the index -----------------------------------------------------------------------

/**
 * Lock a document whose text is indexed, until the transaction ends. Whoever indexes it next
 * then reads what this one wrote. Every transaction takes this before it writes anything else
 * of the document, so two of them cannot deadlock over it.
 */
export async function lockDocument(cms, entity, id, tx) {
  if (isSearched(entity)) await cms.adapter.lock({ entity, id, tx });
}

/** Remove a deleted document from the index. */
export async function unindexDocument(cms, entity, id, tx) {
  if (isSearched(entity)) await cms.adapter.search.remove({ collection: entity.slug, documentId: id, tx });
}

/**
 * Rewrite the index rows of a document from what the tables hold, in every locale. Call in the
 * transaction of the write, after it. Does nothing for an entity without search.
 *
 * @param {any} cms
 * @param {any} entity  the entity storage (not its published copy)
 * @param {any} req
 * @param {string} id
 * @param {string[]} [stages]  the ones whose tables this transaction may have changed
 * @returns {Promise<boolean>} whether the document exists
 */
export async function indexDocument(cms, entity, req, id, stages = STAGES) {
  if (!isSearched(entity)) return false;
  const tx = req.transaction;
  const collection = entity.slug;
  await cms.adapter.lock({ entity, id, tx });
  const codes = cms.config.localization?.localeCodes ?? [];
  const locales = codes.length ? codes : [null];
  /** @type {{ locale: string, stage: string, title: string, body: string }[]} */
  const rows = [];
  for (const stage of stages) {
    const tables = stage === 'published' ? entity.published : entity;
    if (!tables) continue;
    const [stored] = await cms.adapter.findByIDs({ entity: tables, ids: [id], locales: codes, tx });
    if (!stored) {
      if (stage !== 'main') continue;
      await cms.adapter.search.remove({ collection, documentId: id, tx });
      return false;
    }
    for (const locale of locales) {
      // A published copy says nothing about the languages that are not live.
      if (stage === 'published' && !(locale === null ? stored._publishedAt : stored._publishedAt?.[locale])) continue;
      const view = localizeDoc(entity.config.fields, stored, locale, fallbackOf(cms));
      const { title, body } = extractText(entity.config, view, locale);
      rows.push({ locale: locale ?? NO_LOCALE, stage, title: indexText(title), body: indexText(body) });
    }
  }
  await cms.adapter.search.set({ collection, documentId: id, stages, rows, tx });
  return true;
}

// --- reindexing ------------------------------------------------------------------------------

/** @type {WeakMap<any, { stopped: boolean, runs: Set<Promise<any>> }>} */
const states = new WeakMap();

function stateOf(cms) {
  let state = states.get(cms);
  if (!state) states.set(cms, (state = { stopped: false, runs: new Set() }));
  return state;
}

/** Keep a run where `close` and `settle` find it. */
function track(cms, run) {
  const { runs } = stateOf(cms);
  const done = run.catch(() => {});
  runs.add(done);
  done.then(() => runs.delete(done));
  cms.background(done);
  return run;
}

/**
 * Changes when the index of a collection must be built again: what is read from a document, the
 * languages and fallback of the site, and whether there is a published copy.
 */
const settingsOf = (cms, entity) => {
  const localization = cms.config.localization;
  return JSON.stringify([
    searchSettings(entity.config),
    localization?.localeCodes ?? null,
    localization?.defaultLocale ?? null,
    fallbackOf(cms),
    Boolean(entity.published)
  ]);
};

/**
 * Index every document of one collection, those in the trash included, and forget those that are
 * gone. One document per transaction, so that writes are not held up.
 * @returns {Promise<number>} how many documents were indexed
 */
async function reindexCollection(cms, entity) {
  const state = stateOf(cms);
  const store = cms.adapter.search;
  const collection = entity.slug;
  if (state.stopped) return 0;
  // Until it has finished, the index counts as out of date: an interrupted run starts again.
  await store.setSettings({ collection, value: null });
  const ids = await cms.adapter.findIds({ entity, trash: 'include' });
  const have = new Set(ids);
  const gone = (await store.documentIds({ collection })).filter((id) => !have.has(id));
  let done = 0;
  let failed = 0;
  let inARow = 0;
  let first;
  for (const id of [...ids, ...gone]) {
    // Let requests in between, also with a database that answers at once.
    await new Promise((resolve) => setImmediate(resolve));
    if (state.stopped) return done;
    const req = createReq(cms, { user: null });
    try {
      const { result } = await withTransaction(cms, req, () => indexDocument(cms, entity, req, id));
      if (result) done++;
      inARow = 0;
    } catch (err) {
      first ??= err;
      failed++;
      if (++inARow >= GIVE_UP_AFTER) break;
    }
  }
  if (failed) throw new Error(`${failed} document(s) of "${collection}" could not be indexed. The first error: ${first?.message ?? first}`, { cause: first });
  await store.setSettings({ collection, value: settingsOf(cms, entity) });
  return done;
}

/**
 * Rebuild the index, of every searchable collection or some.
 * @param {any} cms
 * @param {{ collections?: string[] }} [args]
 * @returns {Promise<{ collections: Record<string, number> }>} the documents indexed in each
 */
export async function reindexSearch(cms, args) {
  const entities = args?.collections === undefined ? searchedEntities(cms) : named(cms, args.collections);
  return track(
    cms,
    (async () => {
      /** @type {Record<string, number>} */
      const collections = {};
      for (const entity of entities) collections[entity.slug] = await reindexCollection(cms, entity);
      return { collections };
    })()
  );
}

/**
 * At start: index in the background each collection whose index was built with other settings, or
 * never. Resolves once it is known which; errors are logged, never thrown.
 * @param {any} cms
 */
export async function startSearchIndex(cms) {
  const entities = searchedEntities(cms);
  const store = cms.adapter?.search;
  if (!store || !entities.length) return;
  /** @type {any[]} */
  const stale = [];
  try {
    // A collection whose search was turned off has rows that would be wrong when it is back on.
    await store.prune({ keep: entities.map((e) => e.slug) });
    for (const entity of entities) {
      const collection = entity.slug;
      const value = settingsOf(cms, entity);
      if ((await store.settings({ collection })) === value) continue;
      // Nothing to index: done at once, without a transaction.
      if ((await cms.adapter.count({ entity, trash: 'include' })) || (await store.documentIds({ collection })).length) stale.push(entity);
      else await store.setSettings({ collection, value });
    }
  } catch (err) {
    logger.error('Gluon: could not check the search index:', err);
    return;
  }
  if (!stale.length) return;
  track(
    cms,
    (async () => {
      for (const entity of stale) {
        try {
          const n = await reindexCollection(cms, entity);
          if (stateOf(cms).stopped) return;
          logger.info(`Gluon: indexed ${n} document(s) of "${entity.slug}" for search.`);
        } catch (err) {
          logger.error(`Gluon: indexing "${entity.slug}" for search failed:`, err);
        }
      }
    })()
  );
}

/** For `cms.close()`: index no further document, and wait for the one in progress. */
export async function stopSearchIndex(cms) {
  const state = stateOf(cms);
  state.stopped = true;
  await Promise.all(state.runs);
}

// --- searching -------------------------------------------------------------------------------

/** The entities of a `collections` argument, each of them searchable. */
function named(cms, collections) {
  if (!Array.isArray(collections) || collections.some((c) => typeof c !== 'string')) {
    throw new GluonError('collections must be a list of collection slugs.', 400);
  }
  return [...new Set(collections)].map((slug) => {
    const entity = cms.model.collections.get(slug);
    if (!entity) throw new GluonError(`Unknown collection "${slug}".`, 400);
    if (!entity.config.search) throw new GluonError(`"${slug}" cannot be searched: add search: true to the collection.`, 400);
    return entity;
  });
}

/**
 * One ranked list of the documents that hold every word of `query`, over several collections.
 * Each collection is searched in what `find` would read for this user; `draft: true` means drafts
 * where the user may read them and what is published elsewhere.
 *
 * @param {any} cms
 * @param {{ query: string, collections?: string[], locale?: string, fallbackLocale?: string | false, draft?: boolean,
 *   limit?: number, page?: number, depth?: number, user?: any, req?: any, overrideAccess?: boolean }} args
 */
export async function search(cms, args) {
  if (typeof args?.query !== 'string') throw new GluonError('search needs query (a string).', 400);
  const limit = Number(args.limit ?? 10);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new GluonError(`limit must be a whole number from 1 to ${MAX_LIMIT}.`, 400);
  const page = Number(args.page ?? 1);
  if (!Number.isInteger(page) || page < 1 || !Number.isSafeInteger(page * limit)) throw new GluonError('page must be a whole number ≥ 1.', 400);
  const asked = args.collections === undefined ? null : named(cms, args.collections);
  // `draft` is inherited by the read scope, not asked of it: without `readVersions` it reads
  // what is published.
  const req = createReq(cms, args);
  if (req.locale === 'all') throw new GluonError('search needs a single locale.', 400);
  const overrideAccess = Boolean(args.overrideAccess);
  const depth = resolveDepth(cms, args.depth ?? 0);
  const words = searchWords(args.query);

  /** @type {Map<string, { entity: any, mode: any }>} */
  const scopes = new Map();
  if (words.length) {
    // Left out, the accounts and what the panel hides are not searched: ask for them by name.
    const entities = asked ?? searchedEntities(cms).filter((e) => !e.config.auth && !e.config.admin?.hidden);
    for (const entity of entities) {
      try {
        scopes.set(entity.slug, { entity, mode: await readScope(cms, entity, req, {}, overrideAccess) });
      } catch (err) {
        if (asked || !(err instanceof Forbidden)) throw err;
      }
    }
  }

  const locale = queryLocale(cms, req);
  const { rows, total } = scopes.size
    ? await cms.adapter.search.search({
        parts: [...scopes.values()].map(({ entity, mode }) => ({
          collection: entity.slug,
          entity: mode.storage,
          where: mode.constraint,
          locale,
          requireLocale: mode.requireLocale,
          trash: mode.trash
        })),
        words,
        phrase: indexText(args.query.slice(0, 200)).trim(),
        limit,
        offset: (page - 1) * limit,
        tx: req.transaction
      })
    : { rows: [], total: 0 };

  /** `collection/id` → the document as this user reads it. */
  const found = new Map();
  for (const [slug, { entity, mode }] of scopes) {
    const ids = rows.filter((r) => r.collection === slug).map((r) => r.id);
    if (!ids.length) continue;
    const { docs: stored } = await cms.adapter.find({
      entity: mode.storage,
      where: andNodes(idCond('in', ids), mode.constraint),
      locale,
      locales: localesToLoad(cms, req),
      countTotal: false,
      requireLocale: mode.requireLocale,
      trash: mode.trash,
      tx: req.transaction
    });
    const docs = await readDocs(entity, stored, {
      req,
      cms,
      depth,
      overrideAccess,
      meta: await statusMeta(cms, entity, stored, req, mode.draft)
    });
    stored.forEach((s, i) => found.set(`${slug}/${s.id}`, docs[i]));
  }

  const docs = [];
  for (const { collection, id, score } of rows) {
    const doc = found.get(`${collection}/${id}`);
    // Changed between the two reads.
    if (!doc) continue;
    const { entity } = /** @type {any} */ (scopes.get(collection));
    // From the document that was read, so that nothing the user may not see is shown.
    const text = extractText(entity.config, doc, req.locale);
    const useAsTitle = entity.config.admin?.useAsTitle;
    const value = useAsTitle ? getPath(doc, useAsTitle) : null;
    const title = text.title || (typeof value === 'string' || typeof value === 'number' ? String(value) : '') || id;
    docs.push({
      collection,
      id,
      title,
      titleParts: highlight(title, words, { around: title.length }),
      excerpt: highlight(text.body, words),
      score,
      doc
    });
  }

  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    docs,
    totalDocs: total,
    limit,
    page,
    totalPages,
    hasPrevPage: page > 1,
    hasNextPage: page < totalPages,
    prevPage: page > 1 ? page - 1 : null,
    nextPage: page < totalPages ? page + 1 : null
  };
}
