import { isPlainObject } from '../utils/index.js';
import { logger } from '../logging/logger.js';
import { redact } from '../logging/redact.js';
import { afterCommit, createReq, evaluateAccess } from '../operations/context.js';
import { AUDIT_COLLECTION } from '../audit/config.js';
import { AUDIT_EVENTS } from '../audit/events.js';
import { bridgeState } from '../refresh/bridge.js';

/**
 * Rebuild triggers for statically generated sites (`config.rebuild`, see docs/deployment.md).
 *
 * A prerendered site shows the content it was built with, so publishing in the admin panel
 * changes nothing until the site is built again. With `rebuild` configured, every write that
 * changes what visitors see (publish, unpublish, delete, or a save of something without drafts)
 * schedules one call to a deploy hook URL or a `trigger` function, once its transaction commits.
 * Changes close together are sent as one rebuild. The admin panel's "Rebuild site" button calls
 * `cms.rebuild.now()` for users that `rebuild.access` allows.
 *
 * With `rebuild.inApp`, the running app renders its static pages again instead, through the bridge
 * that `gluon start` sets up. A failed refresh is retried until one succeeds.
 */

const KEYS = ['url', 'method', 'headers', 'body', 'trigger', 'inApp', 'delay', 'maxDelay', 'collections', 'globals', 'timeout', 'onError', 'access'];
const DEFAULT_DELAY = 10_000;
const DEFAULT_MAX_DELAY = 5 * 60_000;
const DEFAULT_TIMEOUT = 15_000;
// A refresh inside the app is cheap, so it waits much less.
const IN_APP_DELAY = 1000;
const IN_APP_MAX_DELAY = 10_000;
/** Waits before retrying a failed refresh; the last one repeats. */
const RETRY_DELAYS = [10_000, 30_000, 60_000, 300_000];
/** The options that describe a call to a deploy hook. */
const HTTP_KEYS = ['method', 'headers', 'body', 'timeout'];
/** Changes listed for `trigger` and `body`; `count` stays exact beyond it. */
const MAX_LISTED_CHANGES = 100;

/**
 * Check `config.rebuild`. Returns null when it is off: not set, `false`, or set without a `url`,
 * `trigger` or `inApp: true` (so `url: env.DEPLOY_HOOK_URL` is simply off where the variable is unset).
 * @param {any} input
 * @param {{ problem: (where: string, message: string) => void, collections: any[], globals: any[] }} ctx
 */
export function sanitizeRebuild(input, { problem, collections, globals }) {
  if (input === undefined || input === null || input === false) return null;
  if (!isPlainObject(input)) {
    problem('rebuild', 'must be an object such as { url: env.DEPLOY_HOOK_URL }.');
    return null;
  }
  for (const key of Object.keys(input)) {
    if (!KEYS.includes(key)) problem(`rebuild.${key}`, `unknown option (allowed: ${KEYS.join(', ')}).`);
  }
  const { url, trigger } = input;
  const hasUrl = url !== undefined && url !== null && url !== '';
  if (hasUrl && (typeof url !== 'string' || !isHttpUrl(url))) {
    problem('rebuild.url', "must be an http:// or https:// URL (your host's deploy hook).");
  }
  if (trigger !== undefined && typeof trigger !== 'function') {
    problem('rebuild.trigger', 'must be a function ({ reason, count, changes }) => Promise.');
  }
  const inApp = input.inApp ?? false;
  if (typeof inApp !== 'boolean') problem('rebuild.inApp', 'must be true or false.');
  if (inApp === true) {
    if (hasUrl || trigger !== undefined) problem('rebuild', 'give only one of url, trigger and inApp.');
    for (const key of HTTP_KEYS) if (input[key] !== undefined) problem(`rebuild.${key}`, 'has no effect with inApp.');
  } else if (hasUrl && trigger !== undefined) problem('rebuild', 'give either url or trigger, not both.');
  const method = input.method ?? 'POST';
  if (typeof method !== 'string' || !/^[A-Z]+$/.test(method)) problem('rebuild.method', 'must be an HTTP method such as "POST".');
  if (input.headers !== undefined && !isPlainObject(input.headers)) problem('rebuild.headers', 'must be an object of header names and values.');
  if (input.body !== undefined && !isPlainObject(input.body) && typeof input.body !== 'string' && typeof input.body !== 'function') {
    problem('rebuild.body', 'must be an object (sent as JSON), a string, or a function returning one.');
  }
  const delay = input.delay ?? (inApp === true ? IN_APP_DELAY : DEFAULT_DELAY);
  const maxDelay = input.maxDelay ?? Math.max(inApp === true ? IN_APP_MAX_DELAY : DEFAULT_MAX_DELAY, isMs(delay) ? delay : 0);
  const timeout = input.timeout ?? DEFAULT_TIMEOUT;
  if (!isMs(delay)) problem('rebuild.delay', 'must be a whole number of milliseconds ≥ 0.');
  else if (!isMs(maxDelay) || maxDelay < delay) problem('rebuild.maxDelay', 'must be a whole number of milliseconds ≥ delay.');
  if (!isMs(timeout) || timeout === 0) problem('rebuild.timeout', 'must be a whole number of milliseconds > 0.');
  if (input.onError !== undefined && typeof input.onError !== 'function') {
    problem('rebuild.onError', 'must be a function (error, { reason, count, changes }) => void.');
  }
  if (input.access !== undefined && typeof input.access !== 'function') {
    problem('rebuild.access', 'must be a function ({ req, user }) => boolean.');
  }

  const collectionSlugs =
    slugList(input.collections, 'rebuild.collections', 'collection', collections, problem) ??
    collections.filter((c) => !c.auth && c.slug !== AUDIT_COLLECTION && c.rebuild !== false).map((c) => c.slug);
  const globalSlugs = slugList(input.globals, 'rebuild.globals', 'global', globals, problem) ?? globals.map((g) => g.slug);

  if (!hasUrl && typeof trigger !== 'function' && inApp !== true) return null;
  return {
    inApp: inApp === true,
    url: hasUrl ? url : null,
    method,
    headers: input.headers ?? {},
    body: input.body,
    trigger: trigger ?? null,
    delay,
    maxDelay,
    timeout,
    collections: new Set(collectionSlugs),
    globals: new Set(globalSlugs),
    onError: input.onError ?? null,
    access: input.access ?? null
  };
}

/**
 * @param {any} value @param {string} where @param {string} noun @param {any[]} known
 * @param {(where: string, message: string) => void} problem
 */
function slugList(value, where, noun, known, problem) {
  if (value === undefined) return null;
  if (!Array.isArray(value)) {
    problem(where, 'must be an array of slugs.');
    return [];
  }
  const slugs = new Set(known.map((e) => e.slug));
  for (const slug of value) if (!slugs.has(slug)) problem(where, `"${slug}" is not a ${noun}.`);
  return value;
}

const isMs = (/** @type {unknown} */ n) => Number.isInteger(n) && /** @type {number} */ (n) >= 0;

/** @param {string} url */
function isHttpUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * @typedef {{ collection?: string, global?: string, id: string | null, operation: string, locale: string | null }} RebuildChange
 * @typedef {'content' | 'manual' | 'start' | 'retry'} RebuildReason
 * @typedef {{ reason: RebuildReason, count: number, changes: RebuildChange[] }} RebuildBatch
 * @typedef {{ at: string, reason: RebuildReason, count: number, ok: boolean }} RebuildRun
 */

/**
 * The rebuild scheduler of one CMS (`cms.rebuild`). Never throws into a request: a failed
 * trigger is logged and passed to `rebuild.onError`.
 * @param {any} cms
 */
export function createRebuild(cms) {
  const config = cms.config.rebuild;
  /** @type {RebuildChange[]} */
  let changes = [];
  let count = 0;
  let firstAt = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  /** @type {Promise<boolean> | null} */
  let running = null;
  /** @type {Promise<boolean> | null} */
  let manual = null;
  /** @type {RebuildRun | null} */
  let last = null;
  const inApp = Boolean(config?.inApp);
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retry = null;
  /** Failed refreshes since the last one that succeeded. */
  let attempts = 0;
  let closed = false;

  /** False while there is no one to do the work. Read each time: the bridge may change. */
  const connected = () => !inApp || Boolean(bridgeState().bridge);

  const rebuild = {
    enabled: Boolean(config),
    inApp,
    /** Whether a change can be acted on: always for `url` and `trigger`. */
    get connected() {
      return Boolean(config) && connected();
    },
    /** How many changes are waiting for the next rebuild. */
    get pending() {
      return count;
    },
    /** Whether a rebuild request is in flight. */
    get busy() {
      return Boolean(running || manual);
    },
    /** The last rebuild request of this process: when, why, and whether it succeeded. */
    get last() {
      return last;
    },
    /** Rebuild requests that failed since start. */
    failures: 0,

    /**
     * Queue a change. The rebuild is requested `delay` ms after the last change, and no later
     * than `maxDelay` ms after the first one.
     * @param {RebuildChange} change
     */
    schedule(change) {
      if (!config || closed || !connected()) return;
      count++;
      if (changes.length < MAX_LISTED_CHANGES) changes.push(change);
      if (!firstAt) firstAt = Date.now();
      arm();
    },

    /**
     * Request a rebuild now, whether or not anything changed (for a button or a script). Pending
     * changes are included. Calls made while one is in flight share its request. Resolves to
     * whether the request succeeded. Recorded in the audit log as `site.rebuild`, with `user`
     * as the actor. This does not check `rebuild.access`; see `canRebuild`.
     * @param {{ user?: any }} [options]
     * @returns {Promise<boolean>}
     */
    async now({ user } = {}) {
      if (!config) return false;
      if (manual) return manual;
      const run = (async () => {
        while (running) await running;
        const included = count;
        const ok = await send('manual');
        cms.audit?.record({
          type: AUDIT_EVENTS.SITE_REBUILD,
          outcome: ok ? 'success' : 'failure',
          user: user ?? null,
          overrideAccess: !user,
          details: { pending: included }
        });
        return ok;
      })().finally(() => {
        manual = null;
      });
      manual = run;
      return run;
    },

    /** Send pending changes at once instead of waiting (`cms.close()` does this). */
    async flush() {
      if (!config) return;
      while (running) await running;
      if (count) await send('content');
    },

    /**
     * For `cms.close()`. Sends what is pending to a deploy hook or `trigger`. With `inApp` it only
     * waits for a running refresh: the next start refreshes everything anyway.
     */
    async close() {
      if (!inApp) return rebuild.flush();
      closed = true;
      stopTimers();
      changes = [];
      count = 0;
      while (running) await running;
    }
  };

  // `gluon start` calls this once the app is ready.
  const { bridge } = bridgeState();
  if (inApp && bridge) {
    bridge.run = async () => {
      while (running) await running;
      return send('start');
    };
  }

  function stopTimers() {
    if (timer) clearTimeout(timer);
    if (retry) clearTimeout(retry);
    timer = null;
    retry = null;
  }

  function retryLater() {
    const wait = RETRY_DELAYS[Math.min(attempts, RETRY_DELAYS.length - 1)];
    attempts++;
    retry = setTimeout(() => {
      retry = null;
      if (!running) cms.background(send('retry'));
    }, wait);
    /** @type {any} */ (retry).unref?.();
  }

  function arm() {
    if (timer) clearTimeout(timer);
    timer = null;
    // While a request is in flight, the changes wait for it (see send).
    if (running) return;
    const wait = Math.max(0, Math.min(config.delay, firstAt + config.maxDelay - Date.now()));
    timer = setTimeout(() => {
      timer = null;
      cms.background(send('content'));
    }, wait);
    // A pending rebuild alone does not keep the process alive; cms.close() sends it.
    /** @type {any} */ (timer).unref?.();
  }

  /** @param {RebuildReason} reason */
  function send(reason) {
    // This one covers a waiting retry too.
    stopTimers();
    /** @type {RebuildBatch} */
    const batch = { reason, count, changes };
    changes = [];
    count = 0;
    firstAt = 0;
    const run = deliver(batch).finally(() => {
      running = null;
      if (count) arm();
    });
    running = run;
    return run;
  }

  /** @param {RebuildBatch} batch */
  async function deliver(batch) {
    // Without a bridge (the startup warning has said why) or after close(), there is nothing to do.
    const bridge = inApp && !closed ? bridgeState().bridge : null;
    if (inApp && !bridge) return false;
    try {
      if (bridge) {
        await bridge.refresh();
      } else if (config.trigger) {
        await config.trigger(batch);
      } else {
        const body = typeof config.body === 'function' ? await config.body(batch) : config.body;
        const json = isPlainObject(body);
        const res = await fetch(config.url, {
          method: config.method,
          headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...config.headers },
          body: body === undefined ? undefined : json ? JSON.stringify(body) : body,
          signal: AbortSignal.timeout(config.timeout)
        });
        if (!res.ok) throw new Error(`the deploy hook answered ${res.status} ${res.statusText}`.trim());
      }
      last = { at: new Date().toISOString(), reason: batch.reason, count: batch.count, ok: true };
      attempts = 0;
      const why = { content: `${batch.count} change(s)`, manual: 'manually', start: 'at start', retry: 'retry' }[batch.reason];
      logger.info(`Gluon: ${inApp ? 'static pages updated' : 'site rebuild requested'} (${why}).`);
      return true;
    } catch (err) {
      // A refresh given up as the server closes is no failure: the next start updates every page.
      if (bridge && err?.gluonCode === 'closing') return false;
      last = { at: new Date().toISOString(), reason: batch.reason, count: batch.count, ok: false };
      rebuild.failures++;
      // A deploy hook URL is a secret: keep it out of the log.
      logger.error(`Gluon: ${inApp ? 'updating the static pages' : 'requesting a site rebuild'} failed:`, redact(withoutUrl(err)));
      if (inApp && !closed) retryLater();
      if (config.onError) {
        try {
          const r = config.onError(err, batch);
          if (r && typeof r.catch === 'function') r.catch(() => {});
        } catch {
          // An onError handler that throws is not reported again.
        }
      }
      return false;
    }
  }

  /** @param {any} err */
  function withoutUrl(err) {
    if (!config.url || !(err instanceof Error)) return err;
    const clean = new Error(err.message.split(config.url).join('[deploy hook]'));
    clean.name = err.name;
    return clean;
  }

  return rebuild;
}

/**
 * May this user request a rebuild (the admin panel's button)? `rebuild.access` when set;
 * otherwise anyone who may update at least one collection or global that triggers rebuilds.
 * False when rebuilds are off.
 * @param {any} cms
 * @param {any} user
 */
export async function canRebuild(cms, user) {
  const config = cms.config.rebuild;
  if (!config || !user) return false;
  const req = createReq(cms, { user });
  if (config.access) return Boolean(await config.access({ req, user }));
  for (const c of cms.config.collections) {
    if (config.collections.has(c.slug) && (await evaluateAccess(c.access.update, { req, user }, false)) !== false) return true;
  }
  for (const g of cms.config.globals) {
    if (config.globals.has(g.slug) && (await evaluateAccess(g.access.update, { req, user }, false)) !== false) return true;
  }
  return false;
}

/**
 * After a successful write, once its transaction commits: schedule a rebuild if the write
 * changed what the site shows. Draft saves, and restoring a version into a draft, do not.
 * @param {any} cms
 * @param {{ entity: any, req: any, operation: 'create' | 'update' | 'delete' | 'publish' | 'unpublish' | 'restore' | 'trash' | 'untrash', id: string | null, draft?: boolean }} w
 */
export function rebuildOnWrite(cms, w) {
  const config = cms.config.rebuild;
  if (!config || !cms.rebuild) return;
  const { entity, req } = w;
  const isGlobal = entity.kind === 'global';
  if (!(isGlobal ? config.globals : config.collections).has(entity.slug)) return;
  const drafts = Boolean(entity.published);
  const live = !drafts || ['publish', 'unpublish', 'delete', 'trash', 'untrash'].includes(w.operation) || (w.operation !== 'restore' && !w.draft);
  if (!live) return;
  /** @type {RebuildChange} */
  const change = {
    ...(isGlobal ? { global: entity.slug } : { collection: entity.slug }),
    id: w.id ?? null,
    operation: w.operation,
    locale: req?.locale ?? null
  };
  const schedule = () => cms.rebuild.schedule(change);
  if (req) afterCommit(req, schedule);
  else schedule();
}
