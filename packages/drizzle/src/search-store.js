import { and, eq, exists, inArray, ne, notInArray, or, sql } from 'drizzle-orm';

export const SEARCH = '_gluon_search';

/** The locale of the settings row, and of the text of a site without localization. */
const NO_LOCALE = '*';
const SETTINGS = { document_id: '', locale: NO_LOCALE, stage: 'settings' };

/**
 * `column like pattern`. The stored text and the words are both folded by the core, so this is a
 * plain LIKE, and the words hold letters and digits only.
 */
const like = (/** @type {any} */ column, /** @type {string} */ pattern) => sql`${column} like ${pattern} escape '\\'`;
const escape = (/** @type {string} */ text) => text.replace(/[\\%_]/g, '\\$&');

/** A word matches the beginning of a word, or anywhere with `inside`. */
const pattern = (/** @type {{ text: string, inside: boolean }} */ word) => `${word.inside ? '%' : '% '}${escape(word.text)}%`;

/**
 * Every word must be in the title or the body of a row.
 * @param {any} s  the search table or an alias of it
 * @param {{ text: string, inside: boolean }[]} words
 */
export function wordConds(s, words) {
  return words.map((w) => or(like(s.title, pattern(w)), like(s.body, pattern(w))));
}

/**
 * How good a row is: title before body, whole words before beginnings before insides, and more
 * for several words that stand in the title as they were typed.
 * @param {any} s @param {{ text: string, inside: boolean }[]} words @param {string} phrase
 */
function score(s, words, phrase) {
  const points = (/** @type {any} */ column, /** @type {any} */ word, /** @type {number[]} */ [whole, start, inside]) => {
    const within = word.inside ? sql` when ${like(column, pattern(word))} then ${sql.raw(String(inside))}` : sql``;
    return sql`case when ${like(column, `% ${escape(word.text)} %`)} then ${sql.raw(String(whole))} when ${like(column, `% ${escape(word.text)}%`)} then ${sql.raw(String(start))}${within} else 0 end`;
  };
  const parts = words.flatMap((w) => [points(s.title, w, [12, 8, 5]), points(s.body, w, [3, 2, 1])]);
  if (words.length > 1 && phrase) {
    parts.push(sql`case when ${like(s.title, `${words[0].inside ? '%' : '% '}${escape(phrase)}%`)} then 10 else 0 end`);
  }
  return sql`(${sql.join(parts, sql` + `)})`;
}

/**
 * `_search` in a where: the document has a row, in this locale and in the stage of the tables
 * read, that holds every word.
 * @param {{ type: 'search', words: { text: string, inside: boolean }[], locale: string }} node
 * @param {any} ctx  QueryContext
 */
export function searchCond(node, ctx) {
  if (!node.words.length) return sql`1 = 0`;
  const s = ctx.dialect.alias(ctx.schema[SEARCH], `s${++ctx.aliases.n}`);
  return exists(
    ctx.db
      .select({ one: sql`1` })
      .from(s)
      .where(
        and(
          eq(s.collection, ctx.entity.slug),
          eq(s.document_id, ctx.main.id),
          eq(s.locale, node.locale),
          // A published copy knows the entity it copies.
          eq(s.stage, ctx.entity.draft ? 'published' : 'main'),
          ...wordConds(s, node.words)
        )
      )
  );
}

/**
 * The search index: one row per document, locale and stage ('main': the normal tables,
 * 'published': the published copy) with folded text, and one row per collection with the
 * settings its index was built with.
 *
 * @param {{ db: any, schema: Record<string, any>, dialect: any, documents: { selectIds: (args: any) => any } }} options
 */
export function createSearchStore({ db, schema, dialect, documents }) {
  const t = schema[SEARCH];
  const conn = (/** @type {any} */ tx) => tx ?? db;
  const target = [t.collection, t.document_id, t.locale, t.stage];
  const settingsRow = (/** @type {string} */ collection) =>
    and(eq(t.collection, collection), eq(t.document_id, ''), eq(t.stage, SETTINGS.stage));

  return {
    /**
     * Make `rows` the rows of one document in `stages`.
     * @param {{ collection: string, documentId: string, stages: string[],
     *   rows: { locale: string, stage: string, title: string, body: string }[], tx?: any }} args
     */
    async set({ collection, documentId, stages, rows, tx }) {
      const c = conn(tx);
      for (const stage of stages) {
        const keep = rows.filter((r) => r.stage === stage).map((r) => r.locale);
        const conds = [eq(t.collection, collection), eq(t.document_id, documentId), eq(t.stage, stage)];
        if (keep.length) conds.push(notInArray(t.locale, keep));
        await c.delete(t).where(and(...conds));
      }
      for (const { locale, stage, title, body } of rows) {
        await c
          .insert(t)
          .values({ collection, document_id: documentId, locale, stage, title, body })
          .onConflictDoUpdate({ target, set: { title, body } });
      }
    },

    /** Every row of one document. @param {{ collection: string, documentId: string, tx?: any }} args */
    async remove({ collection, documentId, tx }) {
      await conn(tx).delete(t).where(and(eq(t.collection, collection), eq(t.document_id, documentId)));
    },

    /** The documents of a collection that have rows. @param {{ collection: string, tx?: any }} args */
    async documentIds({ collection, tx }) {
      const rows = await conn(tx)
        .selectDistinct({ id: t.document_id })
        .from(t)
        .where(and(eq(t.collection, collection), ne(t.document_id, '')));
      return rows.map((/** @type {any} */ r) => r.id);
    },

    /** @param {{ collection: string, tx?: any }} args @returns {Promise<string | null>} */
    async settings({ collection, tx }) {
      const [row] = await conn(tx).select({ body: t.body }).from(t).where(settingsRow(collection));
      return row?.body ?? null;
    },

    /** Null: the index of the collection is not known to be complete. @param {{ collection: string, value: string | null, tx?: any }} args */
    async setSettings({ collection, value, tx }) {
      if (value === null) {
        await conn(tx).delete(t).where(settingsRow(collection));
        return;
      }
      await conn(tx)
        .insert(t)
        .values({ collection, ...SETTINGS, title: '', body: value })
        .onConflictDoUpdate({ target, set: { body: value } });
    },

    /** Remove the rows of collections that are no longer searched. @param {{ keep: string[], tx?: any }} args */
    async prune({ keep, tx }) {
      if (keep.length) await conn(tx).delete(t).where(notInArray(t.collection, keep));
    },

    /**
     * One ranked list over several collections. Each part is what a read of its collection sees;
     * the index only narrows that.
     * @param {{ parts: { collection: string, entity: any, where: any, locale: string | null, requireLocale: boolean, trash: string }[],
     *   words: { text: string, inside: boolean }[], phrase: string, limit: number, offset: number, tx?: any }} args
     * @returns {Promise<{ rows: { collection: string, id: string, score: number }[], total: number }>}
     */
    async search({ parts, words, phrase, limit, offset, tx }) {
      if (!parts.length || !words.length) return { rows: [], total: 0 };
      const selects = parts.map((part, i) => {
        const s = dialect.alias(t, 's');
        const found = conn(tx)
          .select({
            collection: sql`cast(${part.collection} as text)`.as('collection'),
            id: sql`${s.document_id}`.as('id'),
            score: score(s, words, phrase).as('score')
          })
          .from(s)
          .where(
            and(
              eq(s.collection, part.collection),
              eq(s.stage, part.entity.draft ? 'published' : 'main'),
              eq(s.locale, part.locale ?? NO_LOCALE),
              ...wordConds(s, words),
              inArray(s.document_id, documents.selectIds({ ...part, tx }))
            )
          );
        // SQLite takes no parentheses around the parts of a union, so each is a table of its own.
        return sql`select * from ${found} as ${sql.raw(`p${i}`)}`;
      });
      const all = sql`(${sql.join(selects, sql` union all `)}) as found`;
      const rows = await dialect.all(
        conn(tx),
        sql`select collection, id, score, count(*) over () as total from ${all} order by score desc, id desc limit ${limit} offset ${offset}`
      );
      let total = Number(rows[0]?.total ?? 0);
      // Past the last page there is no row to carry the total.
      if (!rows.length && offset > 0) {
        const [row] = await dialect.all(conn(tx), sql`select count(*) as total from ${all}`);
        total = Number(row.total);
      }
      return { rows: rows.map((/** @type {any} */ r) => ({ collection: r.collection, id: r.id, score: Number(r.score) })), total };
    }
  };
}
