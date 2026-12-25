import { GluonError, ValidationError } from '../errors.js';
import { outsideRequest } from '../audit/context.js';
import { auditWrite } from '../audit/index.js';
import { AUDIT_EVENTS } from '../audit/events.js';
import { logger } from '../logging/logger.js';
import { redactString } from '../logging/redact.js';
import { uuidv7 } from '../utils/index.js';
import { createReq, evaluateAccess, forbidden, withTransaction } from './context.js';
import { getCollection } from './collections.js';
import { getGlobal } from './globals.js';
import { targetLocales, validateForPublish } from './drafts.js';
import { SCHEDULED, publish, target, unpublish } from './versions.js';
import { lockDocument } from './search.js';

/**
 * Scheduled publishing (`versions.drafts.schedule`): planned publishes and unpublishes, and the
 * job that carries them out.
 *
 * @typedef {Object} ScheduleEntry
 * @property {string | null} locale  null on a site without localization
 * @property {'publish' | 'unpublish'} action
 * @property {string} at             ISO 8601, UTC
 * @property {{ collection: string, id: string } | null} author
 * @property {string | null} failedAt  set: it failed and is not tried again until rescheduled
 * @property {Array<{ path: string, message: string, locale?: string }> | null} errors  why it failed
 *
 * @typedef {{ done: number, failed: number, retrying: number }} ScheduleRun
 */

/** The locale of the entries of a site without localization. */
const NO_LOCALE = '*';
/** Waits before an entry that failed is tried again; after the last one it has failed. */
const RETRY_MINUTES = [1, 5, 15, 60];
const FIRST_RUN_MS = 1000;
const INTERNAL_ERROR = 'Something went wrong on the server.';

const DATE_MESSAGE = 'Enter a date and time.';
const FUTURE_MESSAGE = 'Choose a time in the future.';
const ORDER_MESSAGE = 'Must be after the publish date.';

/** @param {any} entity */
export const hasSchedule = (entity) => Boolean(entity.config.versions && entity.config.versions.drafts?.schedule);

/** The collection or global of `args`, which must have scheduling. */
function scheduledEntity(cms, args) {
  const entity = args.global ? getGlobal(cms, args.global) : getCollection(cms, args.collection);
  if (!hasSchedule(entity)) {
    throw new GluonError(`"${entity.slug}" has no scheduled publishing: add versions: { drafts: { schedule: true } }.`, 400);
  }
  return entity;
}

function storeOf(cms) {
  const store = cms.adapter.schedules;
  if (!store) throw new GluonError(`The "${cms.config.db.name}" database adapter has no scheduled publishing.`, 500);
  return store;
}

/** A stored entry as the Local API returns it. @returns {ScheduleEntry} */
export function toScheduleEntry(row) {
  return {
    locale: row.locale === NO_LOCALE ? null : row.locale,
    action: row.action,
    at: row.runAt,
    author: row.authorId ? { collection: row.authorCollection, id: row.authorId } : null,
    failedAt: row.failedAt,
    errors: row.failedAt ? row.errors : null
  };
}

/** Every entry of a document in the site's languages, by date. */
async function entriesOf(cms, entity, id, tx) {
  const codes = cms.config.localization?.localeCodes ?? [NO_LOCALE];
  const rows = await storeOf(cms).find({ kind: entity.kind, slug: entity.slug, documentId: id, tx });
  return rows.filter((r) => codes.includes(r.locale)).map(toScheduleEntry);
}

/** A date with a time and a zone, as the milliseconds it means; NaN for anything else. */
function parseDate(value) {
  const m = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2}):?(\d{2}))$/.exec(value);
  if (!m) return NaN;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((x) => Number(x ?? 0));
  const [offsetHours, offsetMinutes] = [Number(m[9] ?? 0), Number(m[10] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59 || offsetHours > 23 || offsetMinutes > 59) return NaN;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  // A day or month that does not exist would roll over into another date.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return NaN;
  date.setUTCHours(hour, minute, second, Number((m[7] ?? '').padEnd(3, '0').slice(0, 3)));
  const offset = (offsetHours * 60 + offsetMinutes) * 60_000;
  return date.getTime() - (m[8] === '-' ? -offset : offset);
}

/**
 * The two dates of a `schedule` call: undefined leaves, null cancels, a string sets (as UTC ISO).
 * @returns {{ publishAt?: string | null, unpublishAt?: string | null }}
 */
function readDates(args) {
  /** @type {Record<string, string | null>} */
  const out = {};
  const errors = [];
  for (const path of ['publishAt', 'unpublishAt']) {
    const value = args[path];
    if (value === undefined) continue;
    if (value === null) {
      out[path] = null;
      continue;
    }
    const time = parseDate(value);
    if (Number.isNaN(time)) errors.push({ path, message: DATE_MESSAGE });
    else if (time <= Date.now()) errors.push({ path, message: FUTURE_MESSAGE });
    else out[path] = new Date(time).toISOString();
  }
  if (errors.length) throw new ValidationError(errors);
  if (!Object.keys(out).length) throw new GluonError('schedule needs publishAt or unpublishAt.', 400);
  return out;
}

/**
 * Plan (or cancel) when a document is published and taken off the site, in one locale or, with
 * `locale: 'all'`, in each one. Needs `update` access, as publishing does.
 * @param {any} cms
 * @param {{ collection?: string, id?: string, global?: string, locale?: string, publishAt?: string | null, unpublishAt?: string | null, user?: any, req?: any, overrideAccess?: boolean }} args
 * @returns {Promise<{ entries: ScheduleEntry[], problems: Array<{ path: string, message: string, locale?: string }> }>}
 *   problems: what would stop the draft from being published now (only with a publish date)
 */
export async function schedule(cms, args) {
  const entity = scheduledEntity(cms, args);
  const req = createReq(cms, args);
  const overrideAccess = Boolean(args.overrideAccess);
  const { result } = await withTransaction(cms, req, async () => {
    const t = await target(cms, args, req, 'update');
    const store = storeOf(cms);
    const dates = readDates(args);
    const tx = req.transaction;
    const key = { kind: entity.kind, slug: entity.slug, documentId: t.id };
    const targets = targetLocales(cms, req.locale);
    const locales = targets ?? [NO_LOCALE];

    // Unpublishing must come after publishing, also when only one of the two is given.
    const stored = await store.find({ ...key, tx });
    for (const locale of locales) {
      const effective = (/** @type {string} */ action, /** @type {string | null | undefined} */ given) =>
        // A failed entry does not run, so it does not count.
        given !== undefined ? given : stored.find((r) => r.locale === locale && r.action === action && !r.failedAt)?.runAt;
      const from = effective('publish', dates.publishAt);
      const to = effective('unpublish', dates.unpublishAt);
      const given = dates.publishAt || dates.unpublishAt;
      if (given && from && to && to <= from) throw new ValidationError([{ path: 'unpublishAt', message: ORDER_MESSAGE }]);
    }

    const author = req.user
      ? { authorCollection: req.user.collection ?? null, authorId: req.user.id ?? null }
      : { authorCollection: null, authorId: null };
    const createdAt = new Date().toISOString();
    for (const [path, action] of /** @type {const} */ ([['publishAt', 'publish'], ['unpublishAt', 'unpublish']])) {
      const runAt = dates[path];
      if (runAt === undefined) continue;
      if (runAt === null) await store.remove({ ...key, action, locales, tx });
      else for (const locale of locales) await store.set({ entry: { ...key, id: uuidv7(), locale, action, runAt, createdAt, ...author }, tx });
    }

    let problems = [];
    if (dates.publishAt) {
      try {
        await validateForPublish(cms, entity, req, t.stored, targets);
      } catch (err) {
        if (!(err instanceof ValidationError)) throw err;
        problems = err.errors;
      }
    }
    auditWrite(cms, { entity, req, operation: 'schedule', id: t.id, overrideAccess, details: { ...dates } });
    return { entries: await entriesOf(cms, entity, t.id, tx), problems };
  });
  return /** @type {any} */ (result);
}

/**
 * What is planned for a document, in every language, by date. Needs `readVersions` access.
 * @param {any} cms
 * @param {{ collection?: string, id?: string, global?: string, user?: any, req?: any, overrideAccess?: boolean }} args
 * @returns {Promise<ScheduleEntry[]>}
 */
export async function findSchedule(cms, args) {
  const entity = scheduledEntity(cms, args);
  const req = createReq(cms, args);
  if (args.global) {
    // A global never saved has nothing planned.
    const access = await evaluateAccess(entity.config.access.readVersions, { req, user: req.user }, Boolean(args.overrideAccess));
    if (access === false) throw forbidden();
    const stored = await cms.adapter.findGlobal({ entity, locales: [], tx: req.transaction });
    return stored ? entriesOf(cms, entity, stored.id, req.transaction) : [];
  }
  const t = await target(cms, args, req, 'readVersions');
  return entriesOf(cms, entity, t.id, req.transaction);
}

// --- the job ---------------------------------------------------------------------------------

/**
 * @type {WeakMap<any, { run: Promise<ScheduleRun> | null, stopped: boolean,
 *   first?: ReturnType<typeof setTimeout>, timer?: ReturnType<typeof setInterval> }>}
 */
const states = new WeakMap();

function stateOf(cms) {
  let state = states.get(cms);
  if (!state) states.set(cms, (state = { run: null, stopped: false }));
  return state;
}

/** The entities whose entries are carried out. */
function scheduledEntities(cms) {
  return [...cms.model.collections.values(), ...cms.model.globals.values()].filter(hasSchedule);
}

/**
 * Carry out every entry that is due, each in its own transaction, so that it happens once also
 * with several servers. A call during a run gets that run's result.
 * @param {any} cms
 * @returns {Promise<ScheduleRun>}
 */
export function runSchedules(cms) {
  const state = stateOf(cms);
  if (state.stopped) return Promise.resolve({ done: 0, failed: 0, retrying: 0 });
  if (!state.run) {
    // Gluon's own work, not part of the request that happened to start it.
    state.run = outsideRequest(() => runDue(cms, state)).finally(() => {
      state.run = null;
    });
    cms.background(state.run.catch(() => {}));
  }
  return state.run;
}

/** @returns {Promise<ScheduleRun>} */
async function runDue(cms, state) {
  const result = { done: 0, failed: 0, retrying: 0 };
  const store = cms.adapter.schedules;
  if (!store) return result;
  const entities = scheduledEntities(cms);
  const due = await store.due({ entities: entities.map((e) => ({ kind: e.kind, slug: e.slug })), now: new Date().toISOString() });
  for (const entry of due) {
    if (state.stopped) break;
    const entity = entities.find((e) => e.kind === entry.kind && e.slug === entry.slug);
    try {
      await runEntry(cms, store, entity, entry, result);
    } catch (err) {
      // Recording a failure failed too, or the database is away: the entry is still there.
      logger.error(`Gluon: the planned ${entry.action} of ${describeEntry(entry)} could not be handled:`, err);
    }
  }
  if (result.done) logger.info(`Gluon: carried out ${result.done} planned publish(es) and unpublish(es).`);
  return result;
}

const describeEntry = (entry) =>
  `${entry.kind} "${entry.slug}"${entry.kind === 'collection' ? ` document ${entry.documentId}` : ''}${entry.locale === NO_LOCALE ? '' : ` (${entry.locale})`}`;

/** The document of an entry (trashed ones included), or null when it is gone. */
async function documentOf(cms, entity, entry, tx) {
  if (entity.kind === 'global') {
    const stored = await cms.adapter.findGlobal({ entity, locales: [], tx });
    return stored?.id === entry.documentId ? stored : null;
  }
  const [doc] = await cms.adapter.findByIDs({ entity, ids: [entry.documentId], locales: [], tx });
  return doc ?? null;
}

/** Thrown to roll back a claim of a document that went to the trash meanwhile. */
const TRASHED = Symbol('gluon.schedule.trashed');

async function runEntry(cms, store, entity, entry, result) {
  const codes = cms.config.localization?.localeCodes ?? [NO_LOCALE];
  const doc = codes.includes(entry.locale) ? await documentOf(cms, entity, entry) : null;
  if (!doc) {
    // The language or the document is gone: there is nothing left to do.
    await store.claim({ entry });
    return;
  }
  // Waits until the document is restored.
  if (doc.deletedAt) return;

  const locale = entry.locale === NO_LOCALE ? undefined : entry.locale;
  const req = createReq(cms, { user: null, locale });
  try {
    const { result: ran } = await withTransaction(cms, req, async () => {
      const tx = req.transaction;
      // Before the claim, in the order a save takes the two (see lockTarget in versions.js).
      await lockDocument(cms, entity, entry.documentId, tx);
      // Another server has it, or it was changed.
      if (!(await store.claim({ entry, tx }))) return false;
      const current = await documentOf(cms, entity, entry, tx);
      if (!current) return false;
      if (current.deletedAt) throw TRASHED;
      const operation = entry.action === 'publish' ? publish : unpublish;
      const what = entity.kind === 'global' ? { global: entity.slug } : { collection: entity.slug, id: entry.documentId };
      const input = { ...what, locale, req, overrideAccess: true, [SCHEDULED]: true };
      await operation(cms, input);
      // So that a late retry of an earlier entry of the other kind cannot undo this one.
      await store.remove({
        kind: entry.kind,
        slug: entry.slug,
        documentId: entry.documentId,
        action: entry.action === 'publish' ? 'unpublish' : 'publish',
        locales: [entry.locale],
        before: entry.runAt,
        tx
      });
      return true;
    });
    if (ran) result.done++;
  } catch (err) {
    if (err !== TRASHED) await recordFailure(cms, store, entry, err, result);
  }
}

/**
 * After the rollback: a draft that does not pass validation fails at once, anything else is
 * tried again a few times. Nothing is recorded if the entry was rescheduled or taken meanwhile.
 */
async function recordFailure(cms, store, entry, err, result) {
  const invalid = err instanceof ValidationError;
  const attempts = entry.attempts + 1;
  const wait = invalid ? undefined : RETRY_MINUTES[attempts - 1];
  const now = Date.now();
  // What an editor may see: messages meant for the caller, not those of the database or a library.
  const errors = invalid ? err.errors : [{ path: '', message: err instanceof GluonError ? redactString(err.message) : INTERNAL_ERROR }];
  const recorded = await store.fail({
    entry,
    attempts,
    retryAt: wait === undefined ? null : new Date(now + wait * 60_000).toISOString(),
    failedAt: wait === undefined ? new Date(now).toISOString() : null,
    errors
  });
  if (!recorded) return;
  if (wait === undefined) result.failed++;
  else result.retrying++;
  logger.error(
    `Gluon: the planned ${entry.action} of ${describeEntry(entry)} failed${wait === undefined ? '' : ` and is tried again in ${wait} minute(s)`}:`,
    err
  );
  cms.audit?.record({
    type: entry.action === 'publish' ? AUDIT_EVENTS.CONTENT_PUBLISH : AUDIT_EVENTS.CONTENT_UNPUBLISH,
    outcome: 'failure',
    overrideAccess: true,
    target: {
      ...(entry.kind === 'global' ? { global: entry.slug } : { collection: entry.slug }),
      id: entry.documentId,
      locale: entry.locale === NO_LOCALE ? null : entry.locale
    },
    details: { scheduled: true, attempts, error: redactString(String(/** @type {any} */ (err)?.message ?? err)) }
  });
}

/**
 * Start the background run of this process: every `scheduler.interval`, and once shortly after
 * start. Its timers do not keep the process alive.
 * @param {any} cms
 */
export function startScheduler(cms) {
  const config = cms.config.scheduler;
  if (!config || !cms.adapter?.schedules || !scheduledEntities(cms).length) return;
  const state = stateOf(cms);
  const tick = () => {
    if (state.run) return;
    runSchedules(cms).catch((err) => logger.error('Gluon: carrying out planned publishes failed:', err));
  };
  state.first = setTimeout(tick, Math.min(FIRST_RUN_MS, config.interval));
  state.timer = setInterval(tick, config.interval);
  state.first.unref?.();
  state.timer.unref?.();
}

/** For `cms.close()`: no further run, and wait for the one in progress, which takes no more entries. */
export async function stopScheduler(cms) {
  const state = stateOf(cms);
  state.stopped = true;
  clearTimeout(state.first);
  clearInterval(state.timer);
  await state.run?.catch(() => {});
}
