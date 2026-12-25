import { sanitizeConfig } from './config/sanitize.js';
import { buildTableModel, SEARCH_TABLE } from './database/model.js';
import { count, create, deleteDoc, find, findByID, hasDocAccess, restore, update } from './operations/collections.js';
import { purgeTrash, startPurge, stopPurge } from './operations/trash.js';
import { findGlobal, updateGlobal } from './operations/globals.js';
import { findSchedule, runSchedules, schedule, startScheduler, stopScheduler } from './operations/schedule.js';
import { reindexSearch, search, startSearchIndex, stopSearchIndex } from './operations/search.js';
import * as auth from './auth/operations.js';
import * as mfa from './auth/mfa.js';
import { findVersionByID, findVersions, publish, restoreVersion, unpublish } from './operations/versions.js';
import { createRateLimiter } from './auth/rate-limit.js';
import { createAddressResolver } from './http/client-address.js';
import { createRestHandler } from './http/rest.js';
import { createHandle } from './http/handle.js';
import { authenticate } from './http/authenticate.js';
import { createAuditLog, wrapWritesForAudit } from './audit/index.js';
import { checkEmailDelivery } from './email/delivery.js';
import { createRebuild } from './rebuild/index.js';
import { createReq, withTransaction } from './operations/context.js';
import { bridgeState, NOT_STARTED } from './refresh/bridge.js';
import { logger } from './logging/logger.js';

/**
 * Create the CMS: check the config, build the table model, connect the database and return the
 * Local API.
 *
 * While SvelteKit builds the app (`building` from `$app/env`), it imports every route's
 * server module to analyse it. With `building: true` the config is still checked, but the
 * database is opened only when something first reads or writes (a prerendered page), so
 * building never connects to the database, migrates or pushes the schema just by importing.
 *
 * @param {Record<string, any> | ((args: { env: Record<string, string | undefined> }) => any)} userConfig
 * @param {Object} [options]
 * @param {Record<string, string | undefined>} [options.env]  environment (default process.env)
 * @param {boolean} [options.push]       override the adapter's push setting (the CLI passes false)
 * @param {boolean} [options.checkMigrations]  refuse to start with pending migrations (default true)
 * @param {boolean} [options.building]  SvelteKit is building: open the database on first use
 * @param {boolean} [options.cli]  run by the `gluon` command line (the public address is optional)
 * @returns {Promise<import('./types.js').CMS>}  typed by the types `gluon generate:types` writes
 */
export async function createCMS(userConfig, options = {}) {
  const env = options.env ?? process.env;
  const raw = typeof userConfig === 'function' ? await userConfig({ env }) : userConfig;
  const config = sanitizeConfig(raw, { env, building: Boolean(options.building), cli: Boolean(options.cli) });
  const model = buildTableModel(config);
  // Refreshing inside the app needs `gluon start`. Builds and the CLI never do it, and neither does
  // development, where pages are rendered on each visit. In production it stays on, to say why not.
  if (config.rebuild?.inApp) {
    const inDevelopment = bridgeState().problem === NOT_STARTED && env.NODE_ENV !== 'production';
    if (options.building || options.cli || inDevelopment) config.rebuild = null;
  }

  /** Work started but not awaited (e.g. sending email), so close() and tests can wait for it. */
  const pending = new Set();

  /** Opens the database once; every operation waits for it. */
  /** @type {Promise<void> | null} */
  let opening = null;
  const ready = () => (opening ??= open(cms, config, model, env, options));

  const cms = {
    config,
    model,
    /** @type {any} the database adapter (set once the database is open) */
    adapter: null,
    env,
    /** @type {any} The Drizzle database, for raw queries. Bypasses access control, hooks and validation. */
    db: null,
    /** Open the database if it is not open yet (only needed with `building: true`). */
    ready,

    /** @param {any} args */
    find: (args) => find(cms, args),
    /** @param {any} args */
    findByID: (args) => findByID(cms, args),
    /** @param {any} args */
    count: (args) => count(cms, args),
    /** @param {any} args */
    create: (args) => create(cms, args),
    /** @param {any} args */
    update: (args) => update(cms, args),
    /** @param {any} args */
    delete: (args) => deleteDoc(cms, args),
    /** Take a document out of the trash. @param {any} args */
    restore: (args) => restore(cms, args),
    /**
     * Permanently delete what has been in the trash longer than its collection's
     * `retentionDays`. Resolves to how many documents were deleted.
     */
    purgeTrash: () => purgeTrash(cms),
    /** @param {any} args */
    findGlobal: (args) => findGlobal(cms, args),
    /** @param {any} args */
    updateGlobal: (args) => updateGlobal(cms, args),

    /**
     * Run `fn({ req })` in one database transaction: pass `req` to every call inside it. Joins
     * the transaction of `options.req` when it has one.
     * @param {(args: { req: any }) => any} fn
     * @param {{ req?: any }} [options]
     */
    async transaction(fn, { req } = {}) {
      await ready();
      const inner = createReq(cms, { req });
      const { result } = await withTransaction(cms, inner, () => fn({ req: inner }));
      return result;
    },

    // --- drafts and versions (see docs/drafts.md) ----------------------------------------------
    /** @param {any} args */
    publish: (args) => publish(cms, args),
    /** @param {any} args */
    unpublish: (args) => unpublish(cms, args),
    /** @param {any} args */
    findVersions: (args) => findVersions(cms, args),
    /** @param {any} args */
    findVersionByID: (args) => findVersionByID(cms, args),
    /** @param {any} args */
    restoreVersion: (args) => restoreVersion(cms, args),

    // --- scheduled publishing (see docs/drafts.md) ---------------------------------------------
    /**
     * Plan when a document is published or taken off the site (`publishAt`, `unpublishAt`; null
     * cancels).
     * @param {any} args
     */
    schedule: (args) => schedule(cms, args),
    /** @param {any} args */
    findSchedule: (args) => findSchedule(cms, args),
    /** Carry out what is due now, as the background run does. */
    runSchedules: () => runSchedules(cms),

    // --- search (see docs/search.md) -----------------------------------------------------------
    /** Documents that hold every word of `query`, best match first. @param {any} args */
    search: (args) => search(cms, args),
    /** Rebuild the search index, of every searchable collection or some. @param {any} [args] */
    reindexSearch: (args) => reindexSearch(cms, args),

    // --- auth (see docs/auth.md) ------------------------------------------------------------
    /** @param {{ collection: string, email: string, password: string, userAgent?: string }} args */
    login: (args) => auth.login(cms, args),
    /** @param {{ token: string }} args */
    logout: (args) => auth.logout(cms, args),
    /** @param {string} token */
    verifySession: (token) => auth.verifySession(cms, token),
    /** @param {{ collection: string, email: string, origin?: string, locale?: string }} args */
    forgotPassword: (args) => auth.forgotPassword(cms, args),
    /** @param {{ collection: string, token: string, password: string, userAgent?: string }} args */
    resetPassword: (args) => auth.resetPassword(cms, args),
    needsFirstUser: () => auth.needsFirstUser(cms),
    /** @param {{ data: Record<string, any>, userAgent?: string, setupToken?: string, overrideAccess?: boolean }} args */
    registerFirstUser: (args) => auth.registerFirstUser(cms, args),
    /** @param {{ user: any, name: string }} args */
    createApiKey: (args) => auth.createApiKey(cms, args),
    /** @param {{ user: any }} args */
    listApiKeys: (args) => auth.listApiKeys(cms, args),
    /** @param {{ user: any, id: string }} args */
    revokeApiKey: (args) => auth.revokeApiKey(cms, args),
    /** @param {{ collection: string, id: string, user: any }} args */
    lockStatus: (args) => auth.lockStatus(cms, args),
    /** @param {{ collection: string, id: string, user: any }} args */
    unlock: (args) => auth.unlock(cms, args),
    /** @param {{ collection: string, id: string, user: any, keepSessionId?: string | null }} args */
    revokeSessions: (args) => auth.revokeSessions(cms, args),
    /** @param {{ collection: string, id: string, user: any }} args */
    countSessions: (args) => auth.countSessions(cms, args),

    // --- two-factor authentication (see docs/auth.md) -----------------------------------------
    /** @param {{ collection: string, token: string, code: string, userAgent?: string }} args */
    verifyMfaLogin: (args) => mfa.verifyMfaLogin(cms, args),
    /** @param {{ user: any }} args */
    mfaStatus: (args) => mfa.mfaStatus(cms, args),
    /** @param {{ user: any }} args */
    beginMfaSetup: (args) => mfa.beginMfaSetup(cms, args),
    /** @param {{ user: any }} args */
    getMfaSetup: (args) => mfa.getMfaSetup(cms, args),
    /** @param {{ user: any, code: string, keepSessionId?: string | null }} args */
    enableMfa: (args) => mfa.enableMfa(cms, args),
    /** @param {{ user: any, password: string, code: string }} args */
    disableMfa: (args) => mfa.disableMfa(cms, args),
    /** @param {{ user: any, code: string }} args */
    regenerateRecoveryCodes: (args) => mfa.regenerateRecoveryCodes(cms, args),
    /** @param {{ collection: string, id: string, user: any }} args */
    resetMfa: (args) => mfa.resetMfa(cms, args),
    /** @param {any} user */
    mfaSetupRequired: (user) => mfa.mfaSetupRequired(cms, user),

    /** @param {{ collection: string, id: string, operation: 'read' | 'update' | 'delete', user?: any }} args */
    hasDocAccess: (args) => hasDocAccess(cms, args),
    /** Who is making a request (session cookie or API key). @param {Request} request */
    authenticate: (request) => authenticate(cms, request),

    // --- HTTP --------------------------------------------------------------------------------
    rateLimiter: createRateLimiter(config.rateLimit, {
      secret: config.secret,
      production: env.NODE_ENV === 'production',
      adapterName: config.db.name,
      getAdapter: async () => {
        await ready();
        return cms.adapter;
      }
    }),
    /**
     * The visitor's IP address for a SvelteKit request event, from `trustedProxies` (see
     * docs/deployment.md#behind-a-reverse-proxy), or null when unknown.
     * @type {(event: any) => string | null}
     */
    clientAddress: createAddressResolver(config.trustedProxies),
    /** @type {ReturnType<typeof createAuditLog>} the audit log (see docs/audit-log.md) */
    audit: /** @type {any} */ (null),
    /** @type {ReturnType<typeof createRebuild>} rebuilds of a statically generated site (see docs/deployment.md) */
    rebuild: /** @type {any} */ (null),
    /** @type {(request: Request, ctx?: any) => Promise<Response>} */
    rest: /** @type {any} */ (null),
    /** The SvelteKit handle hook: `export const handle = cms.handle` in hooks.server.js. */
    handle: /** @type {any} */ (null),

    /** @param {Promise<any>} promise */
    background(promise) {
      pending.add(promise);
      promise.finally(() => pending.delete(promise));
    },
    /** Wait for background work (such as emails being sent) to finish. */
    async settle() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
    async close() {
      // Told to stop first, so that indexing ends with the document it is on.
      const indexing = stopSearchIndex(cms);
      // Before the rebuild: what is published and what the trash deletes are changes to the site.
      await stopScheduler(cms);
      await stopPurge(cms);
      await indexing;
      await cms.rebuild.close();
      await cms.settle();
      if (opening) {
        await opening.catch(() => {});
        await cms.adapter?.close();
      }
    }
  };

  // Every operation waits until the database is open (immediately, unless building).
  const LAZY = [
    'find', 'findByID', 'count', 'create', 'update', 'delete', 'restore', 'purgeTrash', 'findGlobal', 'updateGlobal',
    'publish', 'unpublish', 'findVersions', 'findVersionByID', 'restoreVersion', 'schedule', 'findSchedule', 'runSchedules',
    'search', 'reindexSearch',
    'login', 'logout', 'verifySession', 'forgotPassword', 'resetPassword', 'needsFirstUser',
    'registerFirstUser', 'createApiKey', 'listApiKeys', 'revokeApiKey', 'lockStatus', 'unlock',
    'revokeSessions', 'countSessions', 'hasDocAccess', 'authenticate',
    'verifyMfaLogin', 'mfaStatus', 'beginMfaSetup', 'getMfaSetup', 'enableMfa', 'disableMfa',
    'regenerateRecoveryCodes', 'resetMfa', 'mfaSetupRequired'
  ];
  for (const name of LAZY) {
    const fn = /** @type {any} */ (cms)[name];
    /** @type {any} */ (cms)[name] = async (/** @type {any} */ arg) => {
      await ready();
      return fn(arg);
    };
  }
  // Audit log: successful writes are recorded by the operations, refused ones by this wrapper.
  cms.audit = createAuditLog(cms);
  wrapWritesForAudit(cms);
  cms.rebuild = createRebuild(cms);
  if (!options.building) {
    checkEmailDelivery(config, env);
    const { problem } = bridgeState();
    if (config.rebuild?.inApp && problem) {
      logger.warn(`Gluon: config.rebuild.inApp is on, but ${problem}, so content changes made here do not update the static pages.`);
    }
    if (raw?.rebuild && raw.rebuild.inApp !== true && !config.rebuild && env.NODE_ENV === 'production') {
      logger.warn('Gluon: config.rebuild has no url or trigger (is the deploy hook variable set?), so content changes will not rebuild the site.');
    }
  }
  cms.rest = createRestHandler(cms);
  cms.handle = createHandle(cms);

  if (!options.building) {
    await ready();
    // The command line does its one run with `gluon schedule:run`, and indexes with
    // `gluon search:reindex`.
    if (!options.cli) {
      startScheduler(cms);
      startPurge(cms);
      // Returns once it knows what is out of date; the indexing itself runs on in the background.
      await startSearchIndex(cms);
    }
  }
  return /** @type {any} */ (cms);
}

/**
 * Connect the database and bring its schema up to date (push in development, or check and run
 * migrations).
 * @param {any} cms @param {any} config @param {any} model @param {Record<string, string | undefined>} env @param {any} options
 */
async function open(cms, config, model, env, options) {
  // A site without its storage settings should not start. Builds have no secrets, and the command
  // line reports a missing setting when it needs the storage.
  if (!options.building && !options.cli) {
    const storages = new Set(config.collections.filter((c) => c.upload).map((c) => c.upload.storage));
    for (const storage of storages) await storage.prepare?.();
  }
  const adapter = await config.db.init({
    model,
    localeCodes: config.localization?.localeCodes ?? []
  });
  cms.adapter = adapter;
  cms.db = adapter.drizzle;
  try {
    await prepareSchema(cms, config, model, env, options);
  } catch (error) {
    // A site that cannot start lets go of its database: nothing can close it later, and on Windows
    // an open file cannot be deleted or replaced.
    cms.adapter = null;
    await adapter.close().catch(() => {});
    throw error;
  }
}

/**
 * @param {any} cms @param {any} config @param {any} model @param {Record<string, string | undefined>} env @param {any} options
 */
async function prepareSchema(cms, config, model, env, options) {
  const adapter = cms.adapter;
  if (model.tables.has(SEARCH_TABLE) && !adapter.search) {
    throw new Error(`Gluon: the "${config.db.name}" database adapter has no search, which a collection with search needs.`);
  }

  const production = env.NODE_ENV === 'production';
  const dbOptions = config.db.options ?? {};
  const push = options.push ?? dbOptions.push ?? false;
  const migrator = adapter.migrator;

  if (push && production) {
    throw new Error('Gluon: push is a development tool and is refused when NODE_ENV=production. Use migrations.');
  }
  if (push) {
    if (await migrator.hasMigrations()) {
      logger.warn('Gluon: this database is managed by migrations, so push is skipped. Run `gluon migrate`.');
    } else {
      await adapter.push(typeof push === 'object' ? push : {});
    }
  } else {
    if (dbOptions.migrate === 'onStartup') await migrator.migrate({ cms });
    if (options.checkMigrations !== false) {
      const { pending } = await migrator.status();
      if (pending.length) {
        throw new Error(
          `Gluon: ${pending.length} migration(s) have not been applied (${pending.join(', ')}). Run \`gluon migrate\`.`
        );
      }
    }
  }
}
