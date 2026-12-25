import { and, asc, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';

export const SCHEDULES = '_gluon_schedules';

/**
 * Planned publishes and unpublishes (entities with `versions.drafts.schedule`). There is at most
 * one entry per document, locale and action (`'*'` is the locale of a site without
 * localization). Dates cross this boundary as ISO 8601 UTC strings with milliseconds, which is
 * how both dialects return them, so a date read here can be compared with the stored one.
 *
 * `claim` and `fail` are single conditional statements: they change the entry only while it is
 * still the one that was read, which is what makes each entry run once on several servers.
 *
 * @typedef {Object} ScheduleRow
 * @property {string} id
 * @property {'collection' | 'global'} kind
 * @property {string} slug
 * @property {string} documentId
 * @property {string} locale
 * @property {'publish' | 'unpublish'} action
 * @property {string} runAt
 * @property {string} createdAt
 * @property {string | null} authorCollection
 * @property {string | null} authorId
 * @property {number} attempts
 * @property {string | null} retryAt
 * @property {string | null} failedAt
 * @property {Array<{ path: string, message: string, locale?: string }> | null} errors
 *
 * @param {{ db: any, schema: Record<string, any> }} options
 */
export function createScheduleStore({ db, schema }) {
  const t = schema[SCHEDULES];
  const conn = (/** @type {any} */ tx) => tx ?? db;

  /** @returns {ScheduleRow} */
  const toEntry = (/** @type {any} */ r) => ({
    id: r.id,
    kind: r.entity_kind,
    slug: r.entity_slug,
    documentId: r.document_id,
    locale: r.locale,
    action: r.action,
    runAt: r.run_at,
    createdAt: r.created_at,
    authorCollection: r.author_collection ?? null,
    authorId: r.author_id ?? null,
    attempts: Number(r.attempts),
    retryAt: r.retry_at ?? null,
    failedAt: r.failed_at ?? null,
    errors: typeof r.error === 'string' ? JSON.parse(r.error) : (r.error ?? null)
  });

  /** The entry, only while it is as it was read and has not failed. */
  const unchanged = (/** @type {ScheduleRow} */ entry) =>
    and(eq(t.id, entry.id), eq(t.run_at, entry.runAt), eq(t.attempts, entry.attempts), isNull(t.failed_at));

  return {
    /**
     * The entries of one document, or of several (`documentIds`), by date.
     * @param {{ kind: string, slug: string, documentId?: string, documentIds?: string[], locale?: string, tx?: any }} args
     * @returns {Promise<ScheduleRow[]>}
     */
    async find({ kind, slug, documentId, documentIds, locale, tx }) {
      const ids = documentIds ?? [documentId];
      if (!ids.length) return [];
      const conds = [eq(t.entity_kind, kind), eq(t.entity_slug, slug), inArray(t.document_id, ids)];
      if (locale !== undefined) conds.push(eq(t.locale, locale));
      const rows = await conn(tx).select().from(t).where(and(...conds)).orderBy(asc(t.run_at), asc(t.locale), asc(t.action));
      return rows.map(toEntry);
    },

    /**
     * Plan an entry, replacing the one of the same document, locale and action: a replaced entry
     * starts again, with no attempts and no failure.
     * @param {{ entry: Pick<ScheduleRow, 'id' | 'kind' | 'slug' | 'documentId' | 'locale' | 'action' | 'runAt' | 'createdAt' | 'authorCollection' | 'authorId'>, tx?: any }} args
     */
    async set({ entry, tx }) {
      const values = {
        run_at: entry.runAt,
        created_at: entry.createdAt,
        author_collection: entry.authorCollection,
        author_id: entry.authorId,
        attempts: 0,
        retry_at: null,
        failed_at: null,
        error: null
      };
      await conn(tx)
        .insert(t)
        .values({
          id: entry.id,
          entity_kind: entry.kind,
          entity_slug: entry.slug,
          document_id: entry.documentId,
          locale: entry.locale,
          action: entry.action,
          ...values
        })
        .onConflictDoUpdate({ target: [t.entity_kind, t.entity_slug, t.document_id, t.locale, t.action], set: values });
    },

    /**
     * Remove entries of one document: all of them, or those of an action, of some locales, or
     * planned for before a date.
     * @param {{ kind: string, slug: string, documentId: string, action?: string, locales?: string[], before?: string, tx?: any }} args
     */
    async remove({ kind, slug, documentId, action, locales, before, tx }) {
      const conds = [eq(t.entity_kind, kind), eq(t.entity_slug, slug), eq(t.document_id, documentId)];
      if (action) conds.push(eq(t.action, action));
      if (locales) conds.push(inArray(t.locale, locales));
      if (before) conds.push(lt(t.run_at, before));
      await conn(tx).delete(t).where(and(...conds));
    },

    /**
     * What should run at `now`, in the order of the planned dates: entries of `entities` whose
     * date has passed, that have not failed and are not waiting for a later retry.
     * @param {{ entities: Array<{ kind: string, slug: string }>, now: string, tx?: any }} args
     * @returns {Promise<ScheduleRow[]>}
     */
    async due({ entities, now, tx }) {
      if (!entities.length) return [];
      const rows = await conn(tx)
        .select()
        .from(t)
        .where(
          and(
            lte(t.run_at, now),
            isNull(t.failed_at),
            or(isNull(t.retry_at), lte(t.retry_at, now)),
            or(...entities.map((e) => and(eq(t.entity_kind, e.kind), eq(t.entity_slug, e.slug))))
          )
        )
        .orderBy(asc(t.run_at), asc(t.created_at), asc(t.id));
      return rows.map(toEntry);
    },

    /**
     * Take an entry to carry it out: delete it if it is unchanged. Resolves to whether it was.
     * In the transaction that does the work, so that a rollback puts it back.
     * @param {{ entry: ScheduleRow, tx?: any }} args
     */
    async claim({ entry, tx }) {
      const rows = await conn(tx).delete(t).where(unchanged(entry)).returning({ id: t.id });
      return rows.length > 0;
    },

    /**
     * Record that an entry failed, if it is unchanged (not rescheduled meanwhile). With
     * `retryAt` it is tried again then; with `failedAt` it is not.
     * @param {{ entry: ScheduleRow, attempts: number, retryAt: string | null, failedAt: string | null, errors: any[], tx?: any }} args
     */
    async fail({ entry, attempts, retryAt, failedAt, errors, tx }) {
      const rows = await conn(tx)
        .update(t)
        .set({ attempts, retry_at: retryAt, failed_at: failedAt, error: errors })
        .where(unchanged(entry))
        .returning({ id: t.id });
      return rows.length > 0;
    }
  };
}
