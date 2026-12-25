import { dataFields } from '../fields/index.js';
import { parseQuery } from '../http/query-string.js';

/**
 * The list view's query, read from the URL so every list is a link that can be shared,
 * bookmarked and reloaded:
 *
 *   ?q=water&where[status][equals]=published&where[price][greater_than]=2&sort=-updatedAt&page=2&limit=25
 *
 * `where` uses the REST API's bracket syntax; conditions are combined with AND. `q` searches the
 * collection's `admin.listSearchableFields` (default: the title field) with `like`, and with
 * `search` on also the words of the whole document.
 */

const SORTABLE_TYPES = new Set(['text', 'textarea', 'email', 'number', 'date', 'select', 'checkbox']);

/**
 * @param {URL} url
 * @param {any} collection  sanitized collection config
 * @param {any} clientCollection  the collection's client config
 */
export function readListQuery(url, collection, clientCollection) {
  const params = url.searchParams;
  const q = (params.get('q') ?? '').trim().slice(0, 200);
  const pageNum = Number(params.get('page') ?? '1');
  const page = Number.isInteger(pageNum) && pageNum >= 1 && pageNum <= 1_000_000 ? pageNum : 1;
  const { defaultLimit, limits } = clientCollection.admin.pagination;
  const limitNum = Number(params.get('limit'));
  const limit = limits.includes(limitNum) ? limitNum : defaultLimit;

  const sortable = sortableFields(collection);
  const requested = params.get('sort') ?? '';
  const sort = sortable.has(requested.replace(/^-/, '')) ? requested : collection.defaultSort;

  /** @type {{ field: string, op: string, value: string }[]} */
  let filters = [];
  let error = null;
  try {
    filters = whereToFilters(parseQuery(params).where);
  } catch (err) {
    error = /** @type {Error} */ (err).message;
  }

  /** @type {any[]} */
  const and = [];
  for (const f of filters) and.push({ [f.field]: { [f.op]: f.value } });
  const matches = q ? searchConditions(clientCollection, q) : [];
  if (matches.length) and.push({ or: matches });
  const where = and.length === 0 ? undefined : and.length === 1 ? and[0] : { and };

  return { q, page, limit, sort, filters, where, error };
}

/**
 * What a search box matches, any of which will do: the search index when the collection has
 * `search` (it finds nothing for text without words, such as "???"), and the listed fields.
 * @param {any} clientCollection
 * @param {string} q
 * @returns {Record<string, any>[]}
 */
export function searchConditions(clientCollection, q) {
  const fields = clientCollection.admin.listSearchableFields.map((/** @type {string} */ name) => ({ [name]: { like: q } }));
  return clientCollection.search ? [{ _search: { like: q } }, ...fields] : fields;
}

/**
 * Top-level fields the list can sort by (one value per document, stored in a column).
 * @param {any} collection
 */
export function sortableFields(collection) {
  return new Set(
    dataFields(collection.fields)
      .filter((f) => SORTABLE_TYPES.has(f.type) && !f.hasMany && !f.hidden)
      .map((f) => f.name)
  );
}

/**
 * `{ title: { like: 'x' }, price: { greater_than: '2', less_than: '9' } }` → filter rows. Only
 * that flat AND form is shown in the filter editor; anything else is refused.
 * @param {unknown} where
 */
function whereToFilters(where) {
  if (where === undefined) return [];
  if (!where || typeof where !== 'object' || Array.isArray(where)) throw new Error('Filters are not valid.');
  const rows = [];
  for (const [field, ops] of Object.entries(where)) {
    if (field === 'and' || field === 'or' || !ops || typeof ops !== 'object' || Array.isArray(ops)) {
      throw new Error('Filters are not valid.');
    }
    for (const [op, value] of Object.entries(ops)) {
      if (typeof value !== 'string') throw new Error('Filters are not valid.');
      rows.push({ field, op, value });
    }
  }
  if (rows.length > 20) throw new Error('Use at most 20 filters.');
  return rows;
}
