import { lte, sql } from 'drizzle-orm';

export const RATE_LIMITS = '_gluon_rate_limits';

/**
 * Rate limit counters in Gluon's own database, so every server that shares the database shares
 * the counts (Postgres for several servers; SQLite for one).
 *
 * Each key is a fixed window: the first hit starts it, `reset_at` says when it ends. A hit is one
 * `INSERT … ON CONFLICT DO UPDATE … RETURNING` statement, which both SQLite and Postgres run
 * atomically, so concurrent hits from several servers are all counted. Expired rows are deleted
 * now and then (at most once a minute per process) and by `cleanup()`.
 *
 * @param {{ db: any, schema: Record<string, any>, cleanupEvery?: number }} options
 *   cleanupEvery: ms between automatic cleanups (default 60 000)
 */
export function createRateLimitStore({ db, schema, cleanupEvery = 60_000 }) {
  const t = schema[RATE_LIMITS];
  let lastCleanup = Date.now();
  /** @type {Promise<void> | null} */
  let cleaning = null;

  async function cleanup() {
    await db.delete(t).where(lte(t.reset_at, Date.now()));
  }

  return {
    /**
     * Record a hit and return how many hits the key has in its current window.
     * @param {string} key @param {number} windowSeconds
     */
    async hit(key, windowSeconds) {
      const now = Date.now();
      const resetAt = now + windowSeconds * 1000;
      const expired = sql`${t.reset_at} <= ${now}`;
      const [row] = await db
        .insert(t)
        .values({ key, count: 1, reset_at: resetAt })
        .onConflictDoUpdate({
          target: t.key,
          set: {
            count: sql`case when ${expired} then 1 else ${t.count} + 1 end`,
            reset_at: sql`case when ${expired} then ${resetAt} else ${t.reset_at} end`
          }
        })
        .returning({ count: t.count });
      if (now - lastCleanup > cleanupEvery && !cleaning) {
        lastCleanup = now;
        cleaning = cleanup()
          .catch(() => {})
          .finally(() => (cleaning = null));
      }
      return Number(row.count);
    },
    /** Delete expired keys. */
    cleanup,
    /** Wait for a cleanup started by `hit` (for tests and shutdown). */
    async settle() {
      await cleaning;
    }
  };
}
