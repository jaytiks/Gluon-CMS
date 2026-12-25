import { Conflict, Forbidden, GluonError, NotFound, ValidationError } from '../errors.js';
import { isPlainObject } from '../utils/index.js';
import { logger } from '../logging/logger.js';

/**
 * The request context (`req`) shared by an operation, its access functions, hooks and any
 * nested Local API calls that pass it on. Passing `req` to a nested call joins the current
 * transaction.
 *
 * @param {any} cms
 * @param {Record<string, any>} args  Local API arguments
 */
export function createReq(cms, args) {
  const parent = args.req ?? null;
  const localization = cms.config.localization;
  let locale = args.locale ?? parent?.locale ?? localization?.defaultLocale ?? null;
  let fallbackLocale = args.fallbackLocale ?? parent?.fallbackLocale;
  if (localization) {
    if (locale !== 'all' && !localization.localeCodes.includes(locale)) {
      throw new GluonError(`Unknown locale "${locale}".`, 400);
    }
    if (fallbackLocale === undefined) fallbackLocale = localization.fallback ? localization.defaultLocale : false;
    if (fallbackLocale === 'none' || fallbackLocale === null) fallbackLocale = false;
    if (fallbackLocale && !localization.localeCodes.includes(fallbackLocale)) {
      throw new GluonError(`Unknown fallback locale "${fallbackLocale}".`, 400);
    }
  } else {
    locale = null;
    fallbackLocale = false;
  }
  return {
    user: 'user' in args ? (args.user ?? null) : (parent?.user ?? null),
    locale,
    fallbackLocale,
    /** The session the request was signed in with, if any (so a password change can keep it). */
    session: parent?.session ?? args.session ?? null,
    transaction: parent?.transaction,
    /** Callbacks to run once the outermost transaction commits or rolls back (shared by nested calls). */
    txState: parent?.txState,
    context: parent?.context ?? args.context ?? {},
    /**
     * Read drafts (entities with drafts), inherited by nested reads such as population.
     * `preview: true` asks for drafts where the user may read them and quietly reads what is
     * published elsewhere (live preview), instead of refusing like an explicit `draft: true`.
     */
    draft: args.draft ?? (args.preview === true ? true : undefined) ?? parent?.draft ?? false,
    event: parent?.event ?? args.event,
    populationCache: parent?.populationCache,
    cms
  };
}

/**
 * Run `fn` inside a transaction. Joins `req.transaction` when there is one (nested calls);
 * otherwise starts one. Returns { result, owned } so callers know whether it has committed.
 */
export async function withTransaction(cms, req, fn) {
  if (req.transaction) return { result: await fn(), owned: false };
  const state = { commit: /** @type {Array<() => any>} */ ([]), rollback: /** @type {Array<() => any>} */ ([]) };
  req.txState = state;
  let result;
  try {
    result = await cms.adapter.transaction(async (tx) => {
      req.transaction = tx;
      try {
        return await fn();
      } finally {
        req.transaction = undefined;
      }
    });
  } catch (err) {
    req.txState = undefined;
    await runAll(state.rollback);
    throw err;
  }
  req.txState = undefined;
  await runAll(state.commit);
  return { result, owned: true };
}

/**
 * Run `fn` after the current transaction commits (at once if there is none). Used for work that
 * cannot be rolled back, such as deleting stored files.
 */
export function afterCommit(req, fn) {
  if (req.txState) req.txState.commit.push(fn);
  else return runAll([fn]);
}

/** Run `fn` if the current transaction rolls back (never, if there is none). */
export function onRollback(req, fn) {
  if (req.txState) req.txState.rollback.push(fn);
}

async function runAll(fns) {
  for (const fn of fns) {
    try {
      await fn();
    } catch (err) {
      logger.error('Gluon: a cleanup step failed:', err);
    }
  }
}

/**
 * Evaluate a collection/global access function.
 * @returns {Promise<true | false | Record<string, any>>} true, false, or a where constraint
 */
export async function evaluateAccess(fn, args, overrideAccess) {
  if (overrideAccess) return true;
  const result = await fn(args);
  if (isPlainObject(result)) return result;
  return Boolean(result);
}

/** A date with a time and a zone: without them the moment meant would depend on the server. */
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/**
 * `expectedUpdatedAt`: refuse a write when the document changed since the caller read it. Call
 * inside the write transaction, before anything is written.
 *
 * @param {any} cms
 * @param {any} req
 * @param {any} entity
 * @param {Record<string, any>} original  the stored (draft) document; `updatedAt` null: a global never saved
 * @param {unknown} expected  undefined (no check), an ISO date, or null (globals: never saved)
 */
export async function checkUnchanged(cms, req, entity, original, expected) {
  if (expected === undefined) return;
  const current = original.updatedAt;
  if (expected === null && entity.kind === 'global') {
    if (current !== null) throw new Conflict(current);
    return;
  }
  const time = typeof expected === 'string' && ISO_DATE_TIME.test(expected) ? Date.parse(expected) : NaN;
  if (Number.isNaN(time)) throw new GluonError('expectedUpdatedAt must be an ISO date, such as 2026-01-31T12:00:00.000Z.', 400);
  if (current === null || Date.parse(current) !== time) throw new Conflict(current);
  // Another transaction may have saved since the read above (Postgres, READ COMMITTED). Writing
  // the row only while it is unchanged locks it until this transaction ends, or tells us we lost.
  const tx = req.transaction;
  if (await cms.adapter.updateIf({ entity, id: original.id, expect: { updatedAt: current }, values: {}, tx })) return;
  const [latest] = await cms.adapter.findByIDs({ entity, ids: [original.id], locales: [], tx });
  throw new Conflict(latest?.updatedAt ?? null);
}

/**
 * The `updatedAt` of a new save: now, but always later than the previous one, so that two saves
 * within a millisecond (or a clock set back) cannot leave `expectedUpdatedAt` matching both.
 * @param {string | null} [previous]
 */
export function nextUpdatedAt(previous) {
  const after = previous ? Date.parse(previous) + 1 : 0;
  return new Date(Math.max(Date.now(), after)).toISOString();
}

export function forbidden() {
  return new Forbidden();
}

export function notFound(label, id) {
  return new NotFound(id ? `${label} "${id}" was not found.` : `${label} was not found.`);
}

/** Map a unique-constraint error from the adapter to a field error. */
export function mapWriteError(err, entity) {
  if (err?.gluonCode === 'unique') {
    const column = (err.columns ?? []).filter((c) => c !== '_locale')[0];
    const loc = [...entity.locations.values()].find((l) => l.kind === 'column' && l.column === column);
    return new ValidationError([
      { path: loc?.path ?? column ?? '', message: 'This value is already used by another document.' }
    ]);
  }
  if (err?.gluonCode === 'foreignKey') {
    return new ValidationError([{ path: '', message: 'A referenced document does not exist.' }]);
  }
  return err;
}
