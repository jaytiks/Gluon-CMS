import { and, eq, isNull, ne, sql } from 'drizzle-orm';

const SESSIONS = '_gluon_sessions';
const API_KEYS = '_gluon_api_keys';

/** Credential columns on an auth collection's main table, by property name. */
const CREDENTIAL_COLUMNS = {
  passwordHash: 'password_hash',
  loginAttempts: 'login_attempts',
  lockUntil: 'lock_until',
  resetTokenHash: 'reset_token_hash',
  resetExpiresAt: 'reset_expires_at',
  mfaSecret: 'mfa_secret',
  mfaPendingSecret: 'mfa_pending_secret',
  mfaEnabledAt: 'mfa_enabled_at',
  mfaLastStep: 'mfa_last_step',
  mfaRecoveryCodes: 'mfa_recovery_codes',
  mfaChallengeHash: 'mfa_challenge_hash',
  mfaChallengeExpiresAt: 'mfa_challenge_expires_at'
};

const TIMESTAMP_CREDENTIALS = new Set(['lockUntil', 'resetExpiresAt', 'mfaEnabledAt', 'mfaChallengeExpiresAt']);

/**
 * Storage for credentials, sessions and API keys. These never pass through the document
 * pipeline: credential columns are not fields, so documents can neither read nor write them.
 *
 * @param {{ db: any, schema: Record<string, any>, dialect: any }} options
 */
export function createAuthStore({ db, schema, dialect }) {
  const conn = (tx) => tx ?? db;
  const ts = (v) => (v === null || v === undefined ? null : dialect.normalizeTimestamp(v));
  const sessions = () => schema[SESSIONS];
  const apiKeys = () => schema[API_KEYS];

  function readCredentials(row) {
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      passwordHash: row.password_hash ?? null,
      loginAttempts: Number(row.login_attempts ?? 0),
      lockUntil: ts(row.lock_until),
      resetTokenHash: row.reset_token_hash ?? null,
      resetExpiresAt: ts(row.reset_expires_at),
      mfaSecret: row.mfa_secret ?? null,
      mfaPendingSecret: row.mfa_pending_secret ?? null,
      mfaEnabledAt: ts(row.mfa_enabled_at),
      mfaLastStep: row.mfa_last_step === null || row.mfa_last_step === undefined ? null : Number(row.mfa_last_step),
      mfaRecoveryCodes: row.mfa_recovery_codes ?? null,
      mfaChallengeHash: row.mfa_challenge_hash ?? null,
      mfaChallengeExpiresAt: ts(row.mfa_challenge_expires_at)
    };
  }

  /** Column values for credential properties (unknown properties are ignored). */
  function credentialSet(values) {
    /** @type {Record<string, any>} */
    const set = {};
    for (const [key, column] of Object.entries(CREDENTIAL_COLUMNS)) {
      if (key in values) set[column] = values[key];
    }
    return set;
  }

  const sessionRow = (r) =>
    r && {
      id: r.id,
      collection: r.collection,
      userId: r.user_id,
      createdAt: ts(r.created_at),
      lastUsedAt: ts(r.last_used_at),
      expiresAt: ts(r.expires_at),
      absoluteExpiresAt: ts(r.absolute_expires_at),
      userAgent: r.user_agent ?? null
    };

  const apiKeyRow = (r) =>
    r && {
      id: r.id,
      prefix: r.prefix,
      name: r.name,
      collection: r.collection,
      userId: r.user_id,
      createdAt: ts(r.created_at),
      lastUsedAt: ts(r.last_used_at)
    };

  return {
    /**
     * Look up a user's credentials by email, id, reset-token hash or MFA challenge hash.
     * @param {{ entity: any, email?: string, id?: string, resetTokenHash?: string, mfaChallengeHash?: string, tx?: any }} args
     */
    async getCredentials({ entity, email, id, resetTokenHash, mfaChallengeHash, tx }) {
      const t = schema[entity.main];
      const emailColumn = entity.locations.get('email').column;
      const cond =
        id !== undefined
          ? eq(t.id, id)
          : email !== undefined
            ? eq(t[emailColumn], email)
            : mfaChallengeHash !== undefined
              ? eq(t.mfa_challenge_hash, mfaChallengeHash)
              : eq(t.reset_token_hash, resetTokenHash);
      /** @type {Record<string, any>} */
      const columns = { id: t.id, email: t[emailColumn] };
      for (const column of Object.values(CREDENTIAL_COLUMNS)) columns[column] = t[column];
      const [row] = await conn(tx)
        .select(columns)
        .from(t)
        .where(cond)
        .limit(1);
      return readCredentials(row);
    },

    /**
     * @param {{ entity: any, id: string, values: Partial<Record<keyof typeof CREDENTIAL_COLUMNS, any>>, tx?: any }} args
     */
    async setCredentials({ entity, id, values, tx }) {
      const t = schema[entity.main];
      const set = credentialSet(values);
      if (Object.keys(set).length) await conn(tx).update(t).set(set).where(eq(t.id, id));
    },

    /**
     * Set credentials only if others still have the expected values (compare-and-set, in one
     * UPDATE), so two requests cannot both use the same one-time code or challenge. Expected
     * timestamps are not supported. Returns whether the row was updated.
     * @param {{ entity: any, id: string, expect: Partial<Record<keyof typeof CREDENTIAL_COLUMNS, any>>, values: Partial<Record<keyof typeof CREDENTIAL_COLUMNS, any>>, tx?: any }} args
     */
    async compareAndSetCredentials({ entity, id, expect, values, tx }) {
      const t = schema[entity.main];
      const conds = [eq(t.id, id)];
      for (const [key, value] of Object.entries(expect)) {
        const column = CREDENTIAL_COLUMNS[/** @type {keyof typeof CREDENTIAL_COLUMNS} */ (key)];
        if (!column || TIMESTAMP_CREDENTIALS.has(key)) throw new Error(`compareAndSetCredentials: cannot compare "${key}".`);
        conds.push(value === null || value === undefined ? isNull(t[column]) : eq(t[column], value));
      }
      const set = credentialSet(values);
      if (!Object.keys(set).length) return false;
      const rows = await conn(tx).update(t).set(set).where(and(...conds)).returning({ id: t.id });
      return rows.length > 0;
    },

    /**
     * Count a failed sign-in in one UPDATE, so that guesses sent at the same moment all count.
     * Returns how many there have been since the last success or lockout, this one included.
     * @param {{ entity: any, id: string, tx?: any }} args
     */
    async countLoginFailure({ entity, id, tx }) {
      const t = schema[entity.main];
      const [row] = await conn(tx)
        .update(t)
        .set({ login_attempts: sql`coalesce(${t.login_attempts}, 0) + 1` })
        .where(eq(t.id, id))
        .returning({ n: t.login_attempts });
      return Number(row?.n ?? 0);
    },

    // --- sessions ---------------------------------------------------------------------------

    /** @param {{ row: Record<string, any>, tx?: any }} args */
    async createSession({ row, tx }) {
      await conn(tx).insert(sessions()).values({
        id: row.id,
        token_hash: row.tokenHash,
        collection: row.collection,
        user_id: row.userId,
        created_at: row.createdAt,
        last_used_at: row.lastUsedAt,
        expires_at: row.expiresAt,
        absolute_expires_at: row.absoluteExpiresAt,
        user_agent: row.userAgent ?? null
      });
    },

    /** @param {{ tokenHash: string, tx?: any }} args */
    async findSession({ tokenHash, tx }) {
      const [r] = await conn(tx).select().from(sessions()).where(eq(sessions().token_hash, tokenHash)).limit(1);
      return sessionRow(r) ?? null;
    },

    /** @param {{ id: string, values: { expiresAt?: string, lastUsedAt?: string }, tx?: any }} args */
    async touchSession({ id, values, tx }) {
      /** @type {Record<string, any>} */
      const set = {};
      if (values.expiresAt) set.expires_at = values.expiresAt;
      if (values.lastUsedAt) set.last_used_at = values.lastUsedAt;
      await conn(tx).update(sessions()).set(set).where(eq(sessions().id, id));
    },

    /** @param {{ id: string, tx?: any }} args */
    async deleteSession({ id, tx }) {
      await conn(tx).delete(sessions()).where(eq(sessions().id, id));
    },

    /**
     * Delete every session of a user, optionally keeping one (the caller's own).
     * @param {{ collection: string, userId: string, exceptId?: string | null, tx?: any }} args
     */
    async deleteUserSessions({ collection, userId, exceptId, tx }) {
      const s = sessions();
      const base = [eq(s.collection, collection), eq(s.user_id, userId)];
      if (exceptId) base.push(ne(s.id, exceptId));
      await conn(tx).delete(s).where(and(...base));
    },

    /** @param {{ collection: string, userId: string, tx?: any }} args */
    async listSessions({ collection, userId, tx }) {
      const s = sessions();
      const rows = await conn(tx).select().from(s).where(and(eq(s.collection, collection), eq(s.user_id, userId)));
      return rows.map(sessionRow);
    },

    // --- API keys ---------------------------------------------------------------------------

    /** @param {{ row: Record<string, any>, tx?: any }} args */
    async createApiKey({ row, tx }) {
      await conn(tx).insert(apiKeys()).values({
        id: row.id,
        key_hash: row.keyHash,
        prefix: row.prefix,
        name: row.name,
        collection: row.collection,
        user_id: row.userId,
        created_at: row.createdAt,
        last_used_at: null
      });
    },

    /** @param {{ keyHash: string, tx?: any }} args */
    async findApiKey({ keyHash, tx }) {
      const [r] = await conn(tx).select().from(apiKeys()).where(eq(apiKeys().key_hash, keyHash)).limit(1);
      return apiKeyRow(r) ?? null;
    },

    /** @param {{ collection: string, userId: string, tx?: any }} args */
    async listApiKeys({ collection, userId, tx }) {
      const k = apiKeys();
      const rows = await conn(tx).select().from(k).where(and(eq(k.collection, collection), eq(k.user_id, userId)));
      return rows.map(apiKeyRow).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    },

    /** @param {{ id: string, lastUsedAt: string, tx?: any }} args */
    async touchApiKey({ id, lastUsedAt, tx }) {
      await conn(tx).update(apiKeys()).set({ last_used_at: lastUsedAt }).where(eq(apiKeys().id, id));
    },

    /**
     * Delete one key of a user. Returns whether it existed.
     * @param {{ id: string, collection: string, userId: string, tx?: any }} args
     */
    async deleteApiKey({ id, collection, userId, tx }) {
      const k = apiKeys();
      const where = and(eq(k.id, id), eq(k.collection, collection), eq(k.user_id, userId));
      const [found] = await conn(tx).select({ id: k.id }).from(k).where(where).limit(1);
      if (!found) return false;
      await conn(tx).delete(k).where(where);
      return true;
    },

    /** @param {{ collection: string, userId: string, tx?: any }} args */
    async deleteUserApiKeys({ collection, userId, tx }) {
      const k = apiKeys();
      await conn(tx).delete(k).where(and(eq(k.collection, collection), eq(k.user_id, userId)));
    }
  };
}
