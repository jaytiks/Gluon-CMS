import { Forbidden, Unauthorized } from '../errors.js';
import { uuidv7 } from '../utils/index.js';
import { logger } from '../logging/logger.js';
import { redact } from '../logging/redact.js';
import { viewToStorage } from '../operations/write.js';
import { afterCommit } from '../operations/context.js';
import { AUDIT_COLLECTION, eventToDoc } from './config.js';
import { currentRequestContext } from './context.js';
import { changedFieldNames, permissionChanges } from './diff.js';
import { AUDIT_EVENTS as E } from './events.js';

export { AUDIT_EVENTS, AUDIT_EVENT_TYPES } from './events.js';
export { AUDIT_COLLECTION } from './config.js';
export { runWithRequestContext, currentRequestContext } from './context.js';

const PURGE_INTERVAL_MS = 60 * 60 * 1000;
const PURGE_BATCH = 500;

/**
 * The audit log of one CMS (`cms.audit`). `record` never throws and never waits for sinks: each
 * sink runs in the background (tracked by `cms.settle()`), and a sink that fails is reported to
 * the server log and to `audit.onError`, without affecting the request.
 * @param {any} cms
 */
export function createAuditLog(cms) {
  const config = cms.config.audit;
  let lastPurge = 0;

  const log = {
    enabled: Boolean(config?.enabled && config.sinks.length),
    /** Sink failures since start. */
    failures: 0,

    /**
     * Record an event. Fills in id, timestamp, origin, address, user agent and actor from the
     * request context, removes secrets, and hands it to every sink.
     * @param {Partial<import('./events.js').AuditEvent> & { type: string, user?: any, overrideAccess?: boolean }} input
     * @returns {import('./events.js').AuditEvent | null}
     */
    record(input) {
      if (!log.enabled) return null;
      let event;
      try {
        event = buildEvent(input);
      } catch (err) {
        report(err, 'build', null);
        return null;
      }
      for (const sink of config.sinks) {
        try {
          const result = writeTo(sink, event);
          if (result && typeof result.then === 'function') {
            cms.background(Promise.resolve(result).catch((/** @type {unknown} */ err) => report(err, sink.name, event)));
          }
        } catch (err) {
          report(err, sink.name, event);
        }
      }
      return event;
    },

    /**
     * Delete stored events older than the database sink's `retentionDays`. Runs by itself at
     * most once an hour while events are written; call it from a scheduled job if the site is
     * quiet. Returns how many events were deleted.
     */
    async purge() {
      const sink = config?.sinks.find((/** @type {any} */ s) => s.type === 'database');
      if (!sink || !sink.retentionDays) return 0;
      await cms.ready();
      lastPurge = Date.now();
      const entity = cms.model.collections.get(AUDIT_COLLECTION);
      const cutoff = new Date(Date.now() - sink.retentionDays * 86_400_000).toISOString();
      let total = 0;
      for (;;) {
        const { docs } = await cms.find({
          collection: AUDIT_COLLECTION,
          where: { timestamp: { less_than: cutoff } },
          limit: PURGE_BATCH,
          depth: 0,
          sort: 'timestamp',
          overrideAccess: true
        });
        for (const doc of docs) await cms.adapter.delete({ entity, id: doc.id });
        total += docs.length;
        if (docs.length < PURGE_BATCH) break;
      }
      if (total) logger.info(`Gluon: removed ${total} audit event(s) older than ${sink.retentionDays} days.`);
      return total;
    }
  };

  /** @param {any} sink @param {import('./events.js').AuditEvent} event */
  function writeTo(sink, event) {
    if (sink.type === 'console') {
      const line = JSON.stringify({ log: 'gluon.audit', ...event });
      return sink.write ? sink.write(line) : console.log(line);
    }
    if (sink.type === 'function') return sink.fn(event);
    if (sink.type === 'database') return writeDatabase(sink, event);
  }

  /** @param {any} sink @param {import('./events.js').AuditEvent} event */
  async function writeDatabase(sink, event) {
    await cms.ready();
    const entity = cms.model.collections.get(AUDIT_COLLECTION);
    const storage = { ...viewToStorage(entity.config.fields, null, eventToDoc(event), null), id: event.id, createdAt: event.timestamp, updatedAt: event.timestamp };
    await cms.adapter.create({ entity, doc: storage });
    if (sink.retentionDays && Date.now() - lastPurge > PURGE_INTERVAL_MS) {
      lastPurge = Date.now();
      await log.purge();
    }
  }

  /** @param {unknown} err @param {string} sink @param {any} event */
  function report(err, sink, event) {
    log.failures++;
    logger.error(`Gluon: the audit log sink "${sink}" failed${event ? ` to record ${event.type} (${event.id})` : ''}:`, err);
    if (config?.onError) {
      try {
        const r = config.onError(err, { sink, event });
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch {
        // An onError handler that throws is not reported again.
      }
    }
  }

  return log;
}

/**
 * @param {Partial<import('./events.js').AuditEvent> & { type: string, user?: any, overrideAccess?: boolean }} input
 * @returns {import('./events.js').AuditEvent}
 */
function buildEvent(input) {
  const ctx = currentRequestContext();
  const event = {
    id: uuidv7(),
    timestamp: new Date().toISOString(),
    type: input.type,
    outcome: input.outcome ?? 'success',
    origin: input.origin ?? ctx?.origin ?? 'local',
    actor: input.actor ?? actorOf(input.user ?? null, ctx, Boolean(input.overrideAccess)),
    ip: input.ip ?? ctx?.ip ?? null,
    userAgent: truncate(input.userAgent ?? ctx?.userAgent ?? null, 300),
    target: input.target ?? null,
    changes: input.changes ?? [],
    details: input.details ?? {}
  };
  return /** @type {any} */ (redact(event));
}

const truncate = (/** @type {string | null} */ s, /** @type {number} */ n) => (typeof s === 'string' ? s.slice(0, n) : null);

/**
 * Who did it: the user (through an API key if the request was signed with one), server code
 * acting with overrideAccess, or nobody.
 * @param {any} user @param {import('./context.js').RequestContext | null} ctx @param {boolean} overrideAccess
 * @returns {import('./events.js').AuditActor}
 */
export function actorOf(user, ctx, overrideAccess) {
  if (user?.id) {
    const auth = ctx?.auth;
    const viaKey = auth?.via === 'apiKey' && auth.user?.id === user.id;
    return {
      type: viaKey ? 'apiKey' : 'user',
      id: String(user.id),
      collection: user.collection ?? null,
      ...(viaKey ? { apiKeyId: /** @type {any} */ (auth).apiKey?.id ?? null } : {})
    };
  }
  return { type: overrideAccess ? 'system' : 'anonymous', id: null };
}

// --- hook-ins used by the operations -----------------------------------------------------------

/**
 * Record an authentication event (login, logout, reset, API keys…).
 * @param {any} cms
 * @param {string} type
 * @param {{ outcome?: import('./events.js').AuditOutcome, user?: any, actor?: any, target?: any, details?: Record<string, any>, userAgent?: string | null }} [data]
 */
export function auditAuth(cms, type, data = {}) {
  if (!cms.audit?.enabled) return;
  cms.audit.record({ type, ...data });
}

/**
 * Record a successful write to a collection or global, once its transaction commits. Auth
 * collections get `user.*` events (and `user.roles.changed` / `user.password.changed`), the rest
 * `content.*` events. Only the names of changed fields are recorded.
 *
 * @param {any} cms
 * @param {{ entity: any, req: any, operation: 'create' | 'update' | 'delete' | 'publish' | 'unpublish' | 'restore' | 'trash' | 'untrash' | 'schedule',
 *   id: string | null, before?: Record<string, any> | null, after?: Record<string, any> | null,
 *   password?: boolean, overrideAccess?: boolean, details?: Record<string, any> }} w
 */
export function auditWrite(cms, w) {
  if (!cms.audit?.enabled || w.entity?.slug === AUDIT_COLLECTION) return;
  const { entity, req } = w;
  const isUser = entity.kind !== 'global' && Boolean(entity.config.auth);
  const fields = entity.config.fields;
  const changes =
    w.operation === 'create' || w.operation === 'update' || w.operation === 'restore'
      ? changedFieldNames(fields, w.operation === 'create' ? null : (w.before ?? null), w.after ?? null)
      : [];
  if (w.password && !changes.includes('password')) changes.push('password');
  const target = {
    ...(entity.kind === 'global' ? { global: entity.slug } : { collection: entity.slug }),
    id: w.id ?? null,
    locale: req?.locale ?? null
  };
  const base = { user: req?.user ?? null, overrideAccess: w.overrideAccess, target };
  /** @type {any[]} */
  const events = [];
  const type = isUser ? USER_TYPES[w.operation] : CONTENT_TYPES[w.operation];
  events.push({ ...base, type, changes, details: { ...(w.details ?? {}) } });
  if (isUser && w.operation !== 'delete') {
    const permissions = permissionChanges(changes, cms.config.audit.permissionFields, w.operation === 'create' ? null : w.before ?? null, w.after ?? null);
    if (permissions.length) events.push({ ...base, type: E.USER_ROLES_CHANGED, changes: permissions.map((p) => p.field), details: { changes: permissions } });
    if (w.password && w.operation === 'update') events.push({ ...base, type: E.USER_PASSWORD_CHANGED, changes: ['password'] });
  }
  const emit = () => {
    for (const e of events) cms.audit.record(e);
  };
  if (req) afterCommit(req, emit);
  else emit();
}

const USER_TYPES = /** @type {Record<string, string>} */ ({
  create: E.USER_CREATED,
  update: E.USER_UPDATED,
  restore: E.USER_UPDATED,
  delete: E.USER_DELETED,
  publish: E.USER_UPDATED,
  unpublish: E.USER_UPDATED
});
const CONTENT_TYPES = /** @type {Record<string, string>} */ ({
  create: E.CONTENT_CREATE,
  update: E.CONTENT_UPDATE,
  delete: E.CONTENT_DELETE,
  publish: E.CONTENT_PUBLISH,
  unpublish: E.CONTENT_UNPUBLISH,
  restore: E.CONTENT_RESTORE,
  trash: E.CONTENT_TRASH,
  untrash: E.CONTENT_UNTRASH,
  schedule: E.CONTENT_SCHEDULE
});

const DENIED = Symbol('gluon.audit.denied');
const WRITE_OPERATIONS = /** @type {Record<string, string>} */ ({
  create: 'create',
  update: 'update',
  delete: 'delete',
  restore: 'untrash',
  updateGlobal: 'update',
  publish: 'publish',
  unpublish: 'unpublish',
  restoreVersion: 'restore',
  schedule: 'schedule'
});

/**
 * Wrap the Local API's write methods so refused writes (Forbidden / Unauthorized) are recorded
 * with outcome `denied`. Successful writes are recorded by the operations themselves.
 * @param {any} cms
 */
export function wrapWritesForAudit(cms) {
  for (const [name, operation] of Object.entries(WRITE_OPERATIONS)) {
    const fn = cms[name];
    cms[name] = async (/** @type {any} */ args) => {
      try {
        return await fn(args);
      } catch (err) {
        if (cms.audit?.enabled && (err instanceof Forbidden || err instanceof Unauthorized) && !(/** @type {any} */ (err))[DENIED]) {
          try {
            Object.defineProperty(err, DENIED, { value: true });
          } catch {
            // frozen error: may be recorded twice
          }
          recordDenied(cms, operation, args ?? {}, err);
        }
        throw err;
      }
    };
  }
}

/** @param {any} cms @param {string} operation @param {any} args @param {Error} err */
function recordDenied(cms, operation, args, err) {
  const global = args.global ?? args.slug;
  const isGlobal = Boolean(global) && !args.collection;
  const slug = isGlobal ? global : args.collection;
  const entity = isGlobal ? cms.model.globals?.get?.(slug) : cms.model.collections.get(slug);
  const isUser = !isGlobal && Boolean(entity?.config?.auth);
  const user = args.req?.user ?? args.user ?? null;
  // In a collection with trash, a plain delete is a move to the trash.
  if (operation === 'delete' && !isGlobal && entity?.config?.trash && args.trash !== true) operation = 'trash';
  cms.audit.record({
    type: isUser ? USER_TYPES[operation] : CONTENT_TYPES[operation],
    outcome: 'denied',
    user,
    target: {
      ...(isGlobal ? { global: slug } : { collection: slug }),
      id: isGlobal || operation === 'restore' ? null : typeof args.id === 'string' ? args.id : null
    },
    details: {
      reason: err instanceof Unauthorized ? 'unauthenticated' : 'forbidden',
      ...(operation === 'restore' && typeof args.id === 'string' ? { versionId: args.id } : {})
    }
  });
}
