import { isPlainObject } from '../utils/index.js';

/** The system collection the database sink writes to. */
export const AUDIT_COLLECTION = 'gluon-audit-log';

const AUDIT_KEYS = ['enabled', 'sinks', 'permissionFields', 'onError'];
const DATABASE_KEYS = ['type', 'retentionDays', 'access'];
const CONSOLE_KEYS = ['type', 'write'];
const DEFAULT_RETENTION_DAYS = 365;

/** Default read access to the stored audit log: users with the `admin` role. */
export const isAdminRole = ({ user }) =>
  Boolean(Array.isArray(user?.roles) ? user.roles.includes('admin') : user?.roles === 'admin');

/**
 * @typedef {{ type: 'console', name: string, write: ((line: string) => void) | null }
 *   | { type: 'database', name: string, retentionDays: number, access: { read: Function } }
 *   | { type: 'function', name: string, fn: (event: any) => any }} AuditSink
 */

/**
 * Check `config.audit`. Without it, the audit log is on in production (JSON lines on the
 * console) and off otherwise.
 *
 *   audit: false
 *   audit: true                                    // console sink
 *   audit: {
 *     enabled: true,
 *     sinks: ['console', { type: 'database', retentionDays: 365 }, (event) => send(event)],
 *     permissionFields: ['roles'],
 *     onError: (err, { sink, event }) => {}
 *   }
 *
 * @param {any} input
 * @param {{ env: Record<string, string | undefined>, problem: (where: string, msg: string) => void }} ctx
 * @returns {{ enabled: boolean, sinks: AuditSink[], permissionFields: string[], onError: Function | null }}
 */
export function sanitizeAudit(input, { env, problem }) {
  const production = env.NODE_ENV === 'production';
  const defaults = { enabled: production, sinks: [consoleSink()], permissionFields: ['roles'], onError: null };
  if (input === undefined || input === null) return defaults;
  if (input === false) return { ...defaults, enabled: false };
  if (input === true) return { ...defaults, enabled: true };
  if (!isPlainObject(input)) {
    problem('audit', 'must be true, false or an object such as { sinks: ["console"] }.');
    return { ...defaults, enabled: false };
  }
  for (const key of Object.keys(input)) if (!AUDIT_KEYS.includes(key)) problem('audit', `unknown option "${key}".`);

  const enabled = input.enabled ?? true;
  if (typeof enabled !== 'boolean') problem('audit.enabled', 'must be true or false.');

  /** @type {AuditSink[]} */
  const sinks = [];
  const list = input.sinks ?? ['console'];
  if (!Array.isArray(list)) {
    problem('audit.sinks', 'must be an array, e.g. ["console", "database", (event) => {}].');
  } else {
    list.forEach((s, i) => {
      const sink = sanitizeSink(s, `audit.sinks[${i}]`, problem);
      if (sink) sinks.push(sink);
    });
    if (sinks.filter((s) => s.type === 'database').length > 1) problem('audit.sinks', 'can include the database sink only once.');
  }

  const permissionFields = input.permissionFields ?? ['roles'];
  if (!Array.isArray(permissionFields) || permissionFields.some((f) => typeof f !== 'string')) {
    problem('audit.permissionFields', 'must be an array of field names, e.g. ["roles"].');
  }
  if (input.onError !== undefined && typeof input.onError !== 'function') problem('audit.onError', 'must be a function.');

  return {
    enabled: enabled === true,
    sinks,
    permissionFields: Array.isArray(permissionFields) ? permissionFields : ['roles'],
    onError: typeof input.onError === 'function' ? input.onError : null
  };
}

/** @param {any} s @param {string} where @param {(where: string, msg: string) => void} problem @returns {AuditSink | null} */
function sanitizeSink(s, where, problem) {
  if (s === 'console') return consoleSink();
  if (s === 'database') return databaseSink({});
  if (typeof s === 'function') return { type: 'function', name: s.name || 'function', fn: s };
  if (isPlainObject(s) && s.type === 'console') {
    for (const key of Object.keys(s)) if (!CONSOLE_KEYS.includes(key)) problem(where, `unknown option "${key}".`);
    if (s.write !== undefined && typeof s.write !== 'function') problem(`${where}.write`, 'must be a function (line) => void.');
    return consoleSink(typeof s.write === 'function' ? s.write : null);
  }
  if (isPlainObject(s) && s.type === 'database') {
    for (const key of Object.keys(s)) if (!DATABASE_KEYS.includes(key)) problem(where, `unknown option "${key}".`);
    const days = s.retentionDays ?? DEFAULT_RETENTION_DAYS;
    if (days !== 0 && (!Number.isInteger(days) || days < 1)) {
      problem(`${where}.retentionDays`, 'must be a whole number of days ≥ 1, or 0 to keep events forever.');
    }
    if (s.access !== undefined && (!isPlainObject(s.access) || (s.access.read !== undefined && typeof s.access.read !== 'function'))) {
      problem(`${where}.access`, 'must be { read: ({ user }) => boolean }.');
    }
    return databaseSink(s);
  }
  problem(where, 'must be "console", "database", a function (event) => void, or { type: "console" | "database", … }.');
  return null;
}

/** @param {((line: string) => void) | null} [write] */
function consoleSink(write = null) {
  return /** @type {AuditSink} */ ({ type: 'console', name: 'console', write });
}

/** @param {any} s */
function databaseSink(s) {
  return /** @type {AuditSink} */ ({
    type: 'database',
    name: 'database',
    retentionDays: Number.isInteger(s.retentionDays) ? s.retentionDays : DEFAULT_RETENTION_DAYS,
    access: { read: s.access?.read ?? isAdminRole }
  });
}

const never = () => false;
const ro = { readOnly: true };

/**
 * The system collection for the database sink, as a collection config (checked like any
 * other). Append-only through the API: nobody may create, update or delete through access
 * control; Gluon writes and purges it directly. Readable by admins (configurable).
 * @param {ReturnType<typeof sanitizeAudit>} audit
 */
export function auditCollections(audit) {
  const sink = audit.sinks.find((s) => s.type === 'database');
  if (!sink || sink.type !== 'database') return [];
  return [
    {
      slug: AUDIT_COLLECTION,
      labels: { singular: { en: 'Audit event', ar: 'حدث تدقيق' }, plural: { en: 'Audit log', ar: 'سجل التدقيق' } },
      access: { read: sink.access.read, create: never, update: never, delete: never },
      defaultSort: '-timestamp',
      admin: {
        useAsTitle: 'type',
        group: { en: 'System', ar: 'النظام' },
        defaultColumns: ['timestamp', 'type', 'outcome', 'actorId', 'targetCollection', 'targetId'],
        listSearchableFields: ['type', 'actorId', 'targetId', 'ip'],
        description: 'Append-only record of sign-ins, permission changes and content changes.'
      },
      fields: [
        { name: 'timestamp', type: 'date', required: true, index: true, admin: { ...ro, date: { pickerAppearance: 'dayAndTime' } } },
        { name: 'type', type: 'text', required: true, index: true, admin: ro },
        { name: 'outcome', type: 'text', required: true, admin: ro },
        { name: 'origin', type: 'text', admin: ro },
        { name: 'actorType', type: 'text', admin: ro },
        { name: 'actorId', type: 'text', index: true, admin: ro },
        { name: 'actorCollection', type: 'text', admin: ro },
        { name: 'apiKeyId', type: 'text', admin: ro },
        { name: 'ip', type: 'text', admin: ro },
        { name: 'userAgent', type: 'textarea', admin: ro },
        { name: 'targetCollection', type: 'text', index: true, admin: ro },
        { name: 'targetGlobal', type: 'text', admin: ro },
        { name: 'targetId', type: 'text', index: true, admin: ro },
        { name: 'targetLocale', type: 'text', admin: ro },
        { name: 'changes', type: 'textarea', admin: { ...ro, description: 'Names of the fields that changed.' } },
        { name: 'details', type: 'textarea', admin: { ...ro, description: 'Extra information, as JSON.' } }
      ]
    }
  ];
}

/**
 * An audit event as a document of the audit collection.
 * @param {import('./events.js').AuditEvent} e
 */
export function eventToDoc(e) {
  return {
    timestamp: e.timestamp,
    type: e.type,
    outcome: e.outcome,
    origin: e.origin,
    actorType: e.actor?.type ?? null,
    actorId: e.actor?.id ?? null,
    actorCollection: e.actor?.collection ?? null,
    apiKeyId: e.actor?.apiKeyId ?? null,
    ip: e.ip,
    userAgent: e.userAgent,
    targetCollection: e.target?.collection ?? null,
    targetGlobal: e.target?.global ?? null,
    targetId: e.target?.id ?? null,
    targetLocale: e.target?.locale ?? null,
    changes: e.changes.length ? e.changes.join(', ') : null,
    details: Object.keys(e.details).length ? JSON.stringify(e.details) : null
  };
}
