/**
 * The audit event catalogue. Every event Gluon records has one of these types; see
 * docs/audit-log.md for what each one carries.
 */
export const AUDIT_EVENTS = Object.freeze({
  // Authentication
  LOGIN_SUCCESS: 'auth.login.success',
  LOGIN_FAILURE: 'auth.login.failure',
  LOCKOUT: 'auth.lockout',
  LOGOUT: 'auth.logout',
  RESET_REQUESTED: 'auth.password.reset.requested',
  RESET_COMPLETED: 'auth.password.reset.completed',
  RESET_FAILED: 'auth.password.reset.failed',
  FIRST_USER: 'auth.first_user.registered',
  APIKEY_CREATED: 'auth.apikey.created',
  APIKEY_REVOKED: 'auth.apikey.revoked',
  APIKEY_INVALID: 'auth.apikey.invalid',
  SESSIONS_REVOKED: 'auth.sessions.revoked',
  UNLOCK: 'auth.unlock',
  MFA_CHALLENGE: 'auth.mfa.challenge',
  MFA_ENABLED: 'auth.mfa.enabled',
  MFA_DISABLED: 'auth.mfa.disabled',
  MFA_RESET: 'auth.mfa.reset',
  MFA_RECOVERY_CODES: 'auth.mfa.recovery_codes.regenerated',
  // Accounts and permissions (documents of auth collections)
  USER_CREATED: 'user.created',
  USER_UPDATED: 'user.updated',
  USER_DELETED: 'user.deleted',
  USER_PASSWORD_CHANGED: 'user.password.changed',
  USER_ROLES_CHANGED: 'user.roles.changed',
  // Content administration (other collections and globals)
  CONTENT_CREATE: 'content.create',
  CONTENT_UPDATE: 'content.update',
  CONTENT_DELETE: 'content.delete',
  CONTENT_PUBLISH: 'content.publish',
  CONTENT_UNPUBLISH: 'content.unpublish',
  CONTENT_RESTORE: 'content.restore',
  CONTENT_TRASH: 'content.trash',
  CONTENT_UNTRASH: 'content.untrash',
  CONTENT_SCHEDULE: 'content.schedule',
  // Site
  SITE_REBUILD: 'site.rebuild'
});

export const AUDIT_EVENT_TYPES = Object.freeze(Object.values(AUDIT_EVENTS));

/** @typedef {'success' | 'failure' | 'denied'} AuditOutcome */

/**
 * @typedef {Object} AuditActor
 * @property {'user' | 'apiKey' | 'system' | 'anonymous'} type
 *   `system`: server code with `overrideAccess` and no user; `anonymous`: nobody signed in
 * @property {string | null} id            user id
 * @property {string | null} [collection]  the user's auth collection
 * @property {string | null} [apiKeyId]    the API key used, for `apiKey`
 */

/**
 * @typedef {Object} AuditTarget
 * @property {string} [collection]
 * @property {string} [global]
 * @property {string | null} [id]
 * @property {string | null} [locale]
 * @property {string} [email]   auth events: the account's email, only when the account exists
 */

/**
 * @typedef {Object} AuditEvent
 * @property {string} id              UUIDv7 (sortable by time)
 * @property {string} timestamp       ISO 8601
 * @property {string} type            one of AUDIT_EVENT_TYPES
 * @property {AuditOutcome} outcome
 * @property {'rest' | 'admin' | 'local' | 'cli'} origin
 * @property {AuditActor} actor
 * @property {string | null} ip
 * @property {string | null} userAgent
 * @property {AuditTarget | null} target
 * @property {string[]} changes       names of the fields that changed (never their values)
 * @property {Record<string, any>} details  type-specific extras (reason, roles before/after, …)
 */
