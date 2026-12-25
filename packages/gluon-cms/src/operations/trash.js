import { outsideRequest } from '../audit/context.js';
import { logger } from '../logging/logger.js';

/**
 * Retention of the trash: documents that have been there longer than their collection's
 * `retentionDays` are deleted permanently. (Moving to the trash and restoring are in
 * collections.js, with delete.)
 */

const DAY_MS = 86_400_000;
const PURGE_INTERVAL_MS = 3_600_000;
/** After the start, so that it does not compete with the first requests. */
const FIRST_PURGE_MS = 10_000;

/**
 * An argument of `delete` that only Gluon passes: delete only if the document was moved to the
 * trash before this date, so that one restored and trashed again since the list was made stays.
 */
export const TRASHED_BEFORE = Symbol('gluon.trash.before');

/** The where condition "moved to the trash before `date`". */
export const olderThan = (/** @type {string} */ date) => ({
  type: 'cond',
  target: { kind: 'column', table: 'main', column: 'deleted_at', valueType: 'scalar' },
  op: 'less_than',
  value: date
});

/**
 * @type {WeakMap<any, { last: number, run: Promise<any> | null, stopped: boolean,
 *   first?: ReturnType<typeof setTimeout>, timer?: ReturnType<typeof setInterval> }>}
 */
const states = new WeakMap();

function stateOf(cms) {
  let state = states.get(cms);
  if (!state) states.set(cms, (state = { last: 0, run: null, stopped: false }));
  return state;
}

/** @param {any} entity */
const retention = (entity) => (entity.config.trash ? entity.config.trash.retentionDays : 0);

/**
 * Permanently delete everything past its retention, each document as `delete` does it, in its
 * own transaction. One that fails is logged and left for the next time.
 * @param {any} cms
 * @returns {Promise<number>} how many were deleted
 */
export async function purgeTrash(cms) {
  const state = stateOf(cms);
  state.last = Date.now();
  let total = 0;
  for (const entity of cms.model.collections.values()) {
    const days = retention(entity);
    if (!days) continue;
    const before = new Date(Date.now() - days * DAY_MS).toISOString();
    // Read once, so that a document that cannot be deleted is not tried again and again.
    const ids = await cms.adapter.findIds({ entity, where: olderThan(before), trash: 'only' });
    let deleted = 0;
    for (const id of ids) {
      if (state.stopped) break;
      try {
        await cms.delete({ collection: entity.slug, id, trash: true, overrideAccess: true, [TRASHED_BEFORE]: before });
        deleted++;
      } catch (err) {
        // Restored or deleted by someone else in the meantime: nothing went wrong.
        const self = { type: 'cond', target: { kind: 'column', table: 'main', column: 'id', valueType: 'scalar' }, op: 'equals', value: id };
        const still = await cms.adapter.findIds({ entity, where: { type: 'and', items: [self, olderThan(before)] }, trash: 'only' });
        if (still.length) logger.error(`Gluon: could not delete "${id}" of "${entity.slug}" from the trash:`, err);
      }
    }
    if (deleted) logger.info(`Gluon: deleted ${deleted} document(s) of "${entity.slug}" that were in the trash for over ${days} days.`);
    total += deleted;
  }
  return total;
}

/** @param {any} cms */
const hasRetention = (cms) => [...cms.model.collections.values()].some(retention);

/** Run `purgeTrash` in the background. */
function purgeInBackground(cms, state) {
  state.last = Date.now();
  // In the audit log this is the system's doing, not that of whoever trashed something.
  state.run = outsideRequest(() => purgeTrash(cms)).catch((err) => logger.error('Gluon: emptying old documents from the trash failed:', err));
  cms.background(state.run);
}

/**
 * After a move to the trash: run `purgeTrash` in the background, at most once an hour.
 * @param {any} cms
 */
export function schedulePurge(cms) {
  const state = stateOf(cms);
  if (state.stopped || Date.now() - state.last < PURGE_INTERVAL_MS || !hasRetention(cms)) return;
  purgeInBackground(cms, state);
}

/**
 * Run `purgeTrash` shortly after the start and then every hour, so that a site where nothing else
 * is deleted keeps to its retention too. The timers do not keep the process alive.
 * @param {any} cms
 */
export function startPurge(cms) {
  if (!hasRetention(cms)) return;
  const state = stateOf(cms);
  const tick = () => purgeInBackground(cms, state);
  state.first = setTimeout(() => {
    tick();
    state.timer = setInterval(tick, PURGE_INTERVAL_MS);
    state.timer.unref?.();
  }, FIRST_PURGE_MS);
  state.first.unref?.();
}

/** For `cms.close()`: no further automatic run, and wait for the one in progress. */
export async function stopPurge(cms) {
  const state = stateOf(cms);
  state.stopped = true;
  clearTimeout(state.first);
  clearInterval(state.timer);
  await state.run;
}
