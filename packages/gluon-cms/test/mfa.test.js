import { describe, test, expect, afterEach, vi } from 'vitest';
import { makeCMS, authSiteConfig, seedUser, PASSWORD } from './fixtures.js';
import { ConfigError, Forbidden, Unauthorized, ValidationError } from '../src/index.js';
import { sanitizeConfig } from '../src/config/sanitize.js';
import { base32Decode, base32Encode, hotp, otpauthURI, totp, totpStep, verifyTotp } from '../src/auth/totp.js';
import { _internal } from '../src/auth/mfa.js';
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { load } from '../src/admin/load.js';
import { actions } from '../src/admin/actions.js';
import { parseAdminPath } from '../src/admin/shared/paths.js';

/** @type {any} */
let cms;
/** @type {any[]} */
let outbox;
afterEach(async () => {
  vi.useRealTimers();
  await cms?.close();
  cms = null;
});

const users = () => cms.model.collections.get('users');
const creds = (id) => cms.adapter.auth.getCredentials({ entity: users(), id });
const raw = (sql) => cms.adapter.query(sql);

async function setup(options) {
  const built = authSiteConfig(options);
  outbox = built.outbox;
  cms = await makeCMS(built.config);
}

const asUser = (doc) => ({ ...doc, collection: 'users' });

/** Enrol a user; returns the TOTP key and recovery codes. */
async function enrol(user) {
  const setupInfo = await cms.beginMfaSetup({ user });
  const key = base32Decode(setupInfo.secret);
  const { recoveryCodes } = await cms.enableMfa({ user, code: totp(key) });
  return { key, recoveryCodes, setupInfo };
}

/** A code for the next time step (the current one is used up by enrolment). */
const nextCode = (key, steps = 1) => totp(key, { time: Date.now() + steps * 30_000 });

/** Six digits that are not a valid code right now. */
function wrongCode(key) {
  const valid = new Set([-1, 0, 1].map((s) => nextCode(key, s)));
  let n = 0;
  while (valid.has(String(n).padStart(6, '0'))) n++;
  return String(n).padStart(6, '0');
}

describe('TOTP (RFC 6238 / RFC 4226)', () => {
  // RFC 6238 appendix B, SHA-1, 8 digits, key "12345678901234567890".
  const key = Buffer.from('12345678901234567890');
  test.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130']
  ])('T=%i → %s', (seconds, expected) => {
    expect(totp(key, { time: seconds * 1000, digits: 8 })).toBe(expected);
  });

  test('RFC 6238 SHA-256 and SHA-512 vectors', () => {
    expect(totp(Buffer.from('12345678901234567890123456789012'), { time: 59_000, digits: 8, algorithm: 'sha256' })).toBe('46119246');
    expect(
      totp(Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'), { time: 59_000, digits: 8, algorithm: 'sha512' })
    ).toBe('90693936');
  });

  test('RFC 4226 HOTP vectors (6 digits)', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expect(expected.map((_, i) => hotp(key, i))).toEqual(expected);
  });

  test('base32 round trip and RFC 4648 vectors', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('mzxw 6ytb-oi======')?.toString()).toBe('foobar');
    expect(base32Decode('not base32!')).toBeNull();
    const bytes = Buffer.from(Array.from({ length: 20 }, (_, i) => i * 13));
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  test('verify allows ±1 step, refuses used steps and junk', () => {
    const t = 1_700_000_000_000;
    const step = totpStep(t);
    const code = (s) => hotp(key, s);
    expect(verifyTotp(key, code(step), { time: t })).toBe(step);
    expect(verifyTotp(key, code(step - 1), { time: t })).toBe(step - 1);
    expect(verifyTotp(key, code(step + 1), { time: t })).toBe(step + 1);
    expect(verifyTotp(key, code(step - 2), { time: t })).toBeNull();
    expect(verifyTotp(key, code(step), { time: t, afterStep: step })).toBeNull();
    expect(verifyTotp(key, code(step + 1), { time: t, afterStep: step })).toBe(step + 1);
    expect(verifyTotp(key, ` ${code(step).slice(0, 3)} ${code(step).slice(3)} `, { time: t })).toBe(step);
    expect(verifyTotp(key, '12345', { time: t })).toBeNull();
    expect(verifyTotp(key, /** @type {any} */ (123456), { time: t })).toBeNull();
  });

  test('otpauth URI', () => {
    expect(otpauthURI({ secret: 'ABC', issuer: 'Example Co.', account: 'sara@example.com' })).toBe(
      'otpauth://totp/Example%20Co.:sara%40example.com?secret=ABC&issuer=Example%20Co.&algorithm=SHA1&digits=6&period=30'
    );
  });
});

describe('MFA config', () => {
  const db = { init: async () => ({}) };
  const sanitize = (mfa) => sanitizeConfig({ db, collections: [{ slug: 'u', auth: { mfa }, fields: [] }] }).collectionsBySlug.get('u').auth.mfa;

  test('defaults, false and validation', () => {
    expect(sanitize(undefined)).toMatchObject({ required: false, issuer: null, challengeExpiration: 300 });
    expect(sanitize(false)).toBe(false);
    const m = sanitize({ required: 'admins' });
    expect(m.isAdmin({ user: { roles: ['admin'] } })).toBe(true);
    expect(m.isAdmin({ user: { roles: ['editor'] } })).toBe(false);
    expect(m.isAdmin({ user: { roles: 'admin' } })).toBe(true);
    let err;
    try {
      sanitize({ required: 'yes', isAdmin: 1, issuer: 'a:b', bogus: true, challengeExpiration: 5 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const p = err.problems.join('\n');
    expect(p).toMatch(/mfa\.required/);
    expect(p).toMatch(/mfa\.isAdmin/);
    expect(p).toMatch(/mfa\.issuer/);
    expect(p).toMatch(/mfa: unknown option "bogus"/);
    expect(p).toMatch(/mfa\.challengeExpiration/);
  });
});

describe('MFA enrolment', () => {
  test('secret encrypted at rest, confirmed with a code, recovery codes hashed', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    expect(await cms.mfaStatus({ user })).toMatchObject({ available: true, enabled: false, required: false, pending: false });
    const info = await cms.beginMfaSetup({ user });
    expect(info.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(info.uri).toBe(
      `otpauth://totp/Gluon%20CMS:sara%40example.com?secret=${info.secret}&issuer=Gluon%20CMS&algorithm=SHA1&digits=6&period=30`
    );
    expect(await cms.getMfaSetup({ user })).toEqual(info);
    expect((await cms.mfaStatus({ user })).pending).toBe(true);

    const [row] = await raw(`select mfa_pending_secret, mfa_secret, mfa_enabled_at from users where id = '${user.id}'`);
    expect(row.mfa_pending_secret).toMatch(/^v1\.[\w-]{16}\.[\w-]+\.[\w-]{22}$/);
    expect(row.mfa_pending_secret).not.toContain(info.secret);
    expect(row.mfa_secret).toBeNull();
    expect(row.mfa_enabled_at).toBeNull();

    // A wrong code does not turn it on.
    const key = base32Decode(info.secret);
    const wrong = await cms.enableMfa({ user, code: totp(key, { time: Date.now() - 120_000 }) }).catch((e) => e);
    expect(wrong).toBeInstanceOf(ValidationError);
    expect((await cms.mfaStatus({ user })).enabled).toBe(false);

    const { recoveryCodes } = await cms.enableMfa({ user, code: totp(key) });
    expect(recoveryCodes).toHaveLength(10);
    for (const c of recoveryCodes) expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(new Set(recoveryCodes).size).toBe(10);
    const status = await cms.mfaStatus({ user });
    expect(status).toMatchObject({ enabled: true, pending: false, recoveryCodesLeft: 10 });

    const [after] = await raw(`select mfa_pending_secret, mfa_secret, mfa_recovery_codes from users where id = '${user.id}'`);
    expect(after.mfa_pending_secret).toBeNull();
    expect(after.mfa_secret).toMatch(/^v1\./);
    for (const c of recoveryCodes) expect(after.mfa_recovery_codes).not.toContain(c.replace('-', ''));
    // The user document never shows any of it.
    const doc = await cms.findByID({ collection: 'users', id: user.id, overrideAccess: true });
    expect(Object.keys(doc).filter((k) => /mfa/i.test(k))).toEqual([]);
    // Starting again needs turning it off first.
    await expect(cms.beginMfaSetup({ user })).rejects.toThrow(/already on/);
  });

  test('the ciphertext is bound to its account and to config.secret', async () => {
    await setup();
    const entity = users();
    const key = Buffer.from('0123456789abcdefghij');
    const stored = _internal.encryptSecret(cms, entity, 'a', key);
    expect(_internal.decryptSecret(cms, entity, 'a', stored)).toEqual(key);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(_internal.decryptSecret(cms, entity, 'b', stored)).toBeNull();
    const other = { config: { ...cms.config, secret: 'another-secret-that-is-at-least-32-chars' } };
    expect(_internal.decryptSecret(other, entity, 'a', stored)).toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  test('enabling ends the other sessions; mfa can be turned off per collection', async () => {
    await setup();
    const doc = await seedUser(cms);
    const user = asUser(doc);
    const a = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const b = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const info = await cms.beginMfaSetup({ user });
    await cms.enableMfa({ user, code: totp(base32Decode(info.secret)), keepSessionId: a.sessionId });
    expect(await cms.verifySession(a.token)).not.toBeNull();
    expect(await cms.verifySession(b.token)).toBeNull();
    await cms.close();

    await setup({ auth: { mfa: false } });
    const u2 = asUser(await seedUser(cms));
    expect(await cms.mfaStatus({ user: u2 })).toMatchObject({ available: false });
    await expect(cms.beginMfaSetup({ user: u2 })).rejects.toThrow(/turned off/);
  });
});

describe('MFA sign-in', () => {
  test('two steps: password gives a pending sign-in, not a session; a code finishes it', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);

    const first = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    expect(first).toMatchObject({ user: null, mfaRequired: true });
    expect(first).not.toHaveProperty('token');
    expect(first.mfaToken).toMatch(/^[\w-]{43}$/);
    // The challenge token is not a session.
    expect(await cms.verifySession(first.mfaToken)).toBeNull();
    const [row] = await raw(`select mfa_challenge_hash from users where id = '${user.id}'`);
    expect(row.mfa_challenge_hash).not.toBe(first.mfaToken);

    const done = await cms.verifyMfaLogin({ collection: 'users', token: first.mfaToken, code: nextCode(key) });
    expect(done).toMatchObject({ user: { id: user.id }, usedRecoveryCode: false, recoveryCodesLeft: 10 });
    expect(await cms.verifySession(done.token)).toMatchObject({ user: { id: user.id } });

    // Single use: the same challenge cannot be exchanged again, even with a fresh code.
    const again = await cms.verifyMfaLogin({ collection: 'users', token: first.mfaToken, code: nextCode(key, 0) }).catch((e) => e);
    expect(again.status).toBe(401);
    expect(again.code).toBe('mfa_expired');
  });

  test('a TOTP code works once (replay is refused)', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const code = nextCode(key);
    const one = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.verifyMfaLogin({ collection: 'users', token: one.mfaToken, code });
    const two = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const replay = await cms.verifyMfaLogin({ collection: 'users', token: two.mfaToken, code }).catch((e) => e);
    expect(replay).toBeInstanceOf(Unauthorized);
    // An older code in the window is refused too: it is before the last used step.
    const older = await cms.verifyMfaLogin({ collection: 'users', token: two.mfaToken, code: nextCode(key, -1) }).catch((e) => e);
    expect(older).toBeInstanceOf(Unauthorized);
  });

  test('two requests with the same code at once: only one succeeds', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const code = nextCode(key);
    const a = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const results = await Promise.allSettled([
      cms.verifyMfaLogin({ collection: 'users', token: a.mfaToken, code }),
      cms.verifyMfaLogin({ collection: 'users', token: a.mfaToken, code })
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  test('recovery codes work once each', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { recoveryCodes } = await enrol(user);
    const one = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const done = await cms.verifyMfaLogin({ collection: 'users', token: one.mfaToken, code: recoveryCodes[3].toUpperCase().replace('-', ' ') });
    expect(done).toMatchObject({ usedRecoveryCode: true, recoveryCodesLeft: 9 });
    const two = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await expect(cms.verifyMfaLogin({ collection: 'users', token: two.mfaToken, code: recoveryCodes[3] })).rejects.toBeInstanceOf(Unauthorized);
    expect((await cms.verifyMfaLogin({ collection: 'users', token: two.mfaToken, code: recoveryCodes[0] })).recoveryCodesLeft).toBe(8);
    expect((await cms.mfaStatus({ user })).recoveryCodesLeft).toBe(8);
  });

  test('wrong codes count toward the lockout; the password step does not reset the count', async () => {
    await setup(); // maxLoginAttempts: 3
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const login = () => cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const wrong = (token) => cms.verifyMfaLogin({ collection: 'users', token, code: wrongCode(key) });

    let c = await login();
    await expect(wrong(c.mfaToken)).rejects.toBeInstanceOf(Unauthorized);
    await expect(wrong(c.mfaToken)).rejects.toBeInstanceOf(Unauthorized);
    expect((await creds(user.id)).loginAttempts).toBe(2);
    // Signing in with the password again does not clear the count...
    c = await login();
    expect((await creds(user.id)).loginAttempts).toBe(2);
    // ...so the third wrong code locks the account and ends the pending sign-in.
    await expect(wrong(c.mfaToken)).rejects.toBeInstanceOf(Unauthorized);
    const locked = await creds(user.id);
    expect(locked.lockUntil).not.toBeNull();
    expect(locked.mfaChallengeHash).toBeNull();
    await expect(cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: nextCode(key) })).rejects.toMatchObject({ code: 'mfa_expired' });
    // Locked: even the right password fails.
    await expect(login()).rejects.toBeInstanceOf(Unauthorized);
  });

  test('a successful code clears the failure count', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const c = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: 'abcde-fghjk' }).catch(() => {});
    expect((await creds(user.id)).loginAttempts).toBe(1);
    await cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: nextCode(key) });
    expect((await creds(user.id)).loginAttempts).toBe(0);
  });

  test('the pending sign-in expires', async () => {
    await setup({ auth: { mfa: { challengeExpiration: 60 } } });
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const c = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    expect(Date.parse(c.expiresAt) - Date.now()).toBeLessThanOrEqual(60_000);
    await cms.adapter.auth.setCredentials({ entity: users(), id: user.id, values: { mfaChallengeExpiresAt: new Date(Date.now() - 1000).toISOString() } });
    await expect(cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: nextCode(key) })).rejects.toMatchObject({
      code: 'mfa_expired'
    });
    await expect(cms.verifyMfaLogin({ collection: 'users', token: 'short', code: '123456' })).rejects.toMatchObject({ code: 'mfa_expired' });
  });

  test('password reset does not bypass the second factor', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const before = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const info = await cms.beginMfaSetup({ user });
    const key = base32Decode(info.secret);
    await cms.enableMfa({ user, code: totp(key), keepSessionId: before.sessionId });
    expect(await cms.verifySession(before.token)).not.toBeNull();

    await cms.forgotPassword({ collection: 'users', email: 'sara@example.com' });
    await cms.settle();
    const token = /\/admin\/reset\/([\w-]+)/.exec(outbox[0].text)[1];
    const result = await cms.resetPassword({ collection: 'users', token, password: 'a brand new passphrase' });
    expect(result).toMatchObject({ user: null, mfaRequired: true });
    expect(result).not.toHaveProperty('token');
    // Every session ended; the reset link is used up.
    expect(await cms.verifySession(before.token)).toBeNull();
    await expect(cms.resetPassword({ collection: 'users', token, password: 'another new passphrase' })).rejects.toThrow(/invalid or has expired/);
    const done = await cms.verifyMfaLogin({ collection: 'users', token: result.mfaToken, code: nextCode(key) });
    expect(done.user.id).toBe(user.id);
    // The new password works, but only together with a code.
    const next = await cms.login({ collection: 'users', email: 'sara@example.com', password: 'a brand new passphrase' });
    expect(next).toMatchObject({ mfaRequired: true, user: null });
  });

  test('API keys are not affected', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await cms.createApiKey({ user, name: 'Build' });
    await enrol(user);
    const res = await cms.rest(new Request('http://localhost/api/users/me', { headers: { authorization: `users API-Key ${key}` } }));
    expect((await res.json()).user.id).toBe(user.id);
  });
});

describe('MFA management', () => {
  test('turning it off needs the password and a current code', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const noPassword = await cms.disableMfa({ user, password: 'wrong wrong wrong', code: nextCode(key) }).catch((e) => e);
    expect(noPassword).toBeInstanceOf(ValidationError);
    expect(noPassword.errors[0].path).toBe('password');
    const noCode = await cms.disableMfa({ user, password: PASSWORD, code: wrongCode(key) }).catch((e) => e);
    expect(noCode.errors[0].path).toBe('code');
    expect((await creds(user.id)).loginAttempts).toBe(2);
    expect((await cms.mfaStatus({ user })).enabled).toBe(true);

    await cms.disableMfa({ user, password: PASSWORD, code: nextCode(key) });
    expect(await cms.mfaStatus({ user })).toMatchObject({ enabled: false, recoveryCodesLeft: 0 });
    const c = await creds(user.id);
    expect(c.mfaSecret).toBeNull();
    expect(c.loginAttempts).toBe(0);
    const login = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    expect(login.token).toBeTruthy();
  });

  test('new recovery codes replace the old ones (needs an app code)', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key, recoveryCodes } = await enrol(user);
    await expect(cms.regenerateRecoveryCodes({ user, code: recoveryCodes[0] })).rejects.toBeInstanceOf(ValidationError);
    const fresh = await cms.regenerateRecoveryCodes({ user, code: nextCode(key) });
    expect(fresh.recoveryCodes).toHaveLength(10);
    const c = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    await expect(cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: recoveryCodes[1] })).rejects.toBeInstanceOf(Unauthorized);
    expect((await cms.verifyMfaLogin({ collection: 'users', token: c.mfaToken, code: fresh.recoveryCodes[1] })).recoveryCodesLeft).toBe(9);
  });

  test('admins reset another user; not themselves; editors cannot', async () => {
    await setup();
    const ada = asUser(await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' }));
    const sara = asUser(await seedUser(cms));
    const omar = asUser(await seedUser(cms, { email: 'omar@example.com', roles: ['editor'], name: 'Omar' }));
    await enrol(sara);
    await enrol(ada);
    await expect(cms.resetMfa({ collection: 'users', id: sara.id, user: omar })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.resetMfa({ collection: 'users', id: ada.id, user: ada })).rejects.toBeInstanceOf(Forbidden);
    await expect(cms.resetMfa({ collection: 'users', id: sara.id, user: null })).rejects.toBeInstanceOf(Unauthorized);

    await cms.resetMfa({ collection: 'users', id: sara.id, user: ada });
    expect((await cms.mfaStatus({ user: sara })).enabled).toBe(false);
    expect((await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD })).token).toBeTruthy();
  });
});

describe('MFA policy', () => {
  test("required: 'admins' applies to admins only, with a custom predicate", async () => {
    await setup({ auth: { mfa: { required: 'admins' } } });
    const ada = asUser(await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' }));
    const sara = asUser(await seedUser(cms));
    expect(await cms.mfaSetupRequired(ada)).toBe(true);
    expect(await cms.mfaSetupRequired(sara)).toBe(false);
    expect((await cms.mfaStatus({ user: ada })).required).toBe(true);
    // Signing in still works (to enrol); the session is limited until then (see admin tests).
    expect((await cms.login({ collection: 'users', email: 'ada@example.com', password: PASSWORD })).token).toBeTruthy();
    await enrol(ada);
    expect(await cms.mfaSetupRequired(ada)).toBe(false);
    await cms.close();

    await setup({ auth: { mfa: { required: 'admins', isAdmin: ({ user }) => user?.roles?.includes('editor') } } });
    const s2 = asUser(await seedUser(cms));
    expect(await cms.mfaSetupRequired(s2)).toBe(true);
  });

  test("required: 'all' and the REST API refuses cookie sessions until enrolled", async () => {
    await setup({ auth: { mfa: { required: 'all' } } });
    const sara = asUser(await seedUser(cms));
    expect(await cms.mfaSetupRequired(sara)).toBe(true);
    const { token } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const cookie = `gluon_session=${token}`;
    const blocked = await cms.rest(new Request('http://localhost/api/products', { headers: { cookie } }));
    expect(blocked.status).toBe(403);
    // Auth routes still work, so the user can enrol over REST.
    const me = await cms.rest(new Request('http://localhost/api/users/me', { headers: { cookie } }));
    expect(me.status).toBe(200);
    const setupRes = await cms.rest(new Request('http://localhost/api/users/mfa/setup', { method: 'POST', headers: { cookie } }));
    const { secret } = await setupRes.json();
    const enable = await cms.rest(
      new Request('http://localhost/api/users/mfa/enable', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ code: totp(base32Decode(secret)) })
      })
    );
    expect(enable.status).toBe(200);
    expect((await enable.json()).recoveryCodes).toHaveLength(10);
    expect((await cms.rest(new Request('http://localhost/api/products', { headers: { cookie } }))).status).toBe(200);
  });
});

describe('MFA over REST', () => {
  test('login returns a challenge without a cookie; /mfa/verify signs in', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);
    const post = (path, body, headers = {}) =>
      cms.rest(
        new Request(`http://localhost/api/users/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
        { clientAddress: '10.0.0.9' }
      );
    const res = await post('login', { email: 'sara@example.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    const body = await res.json();
    expect(body).toMatchObject({ mfaRequired: true, user: null });

    const bad = await post('mfa/verify', { token: body.mfaToken, code: 'zzzzz-zzzzz' });
    expect(bad.status).toBe(401);
    const expired = await post('mfa/verify', { token: 'x'.repeat(43), code: nextCode(key) });
    expect((await expired.json()).errors[0]).toMatchObject({ code: 'mfa_expired' });
    const ok = await post('mfa/verify', { token: body.mfaToken, code: nextCode(key) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(/^gluon_session=/);
    expect((await ok.json()).user.id).toBe(user.id);

    const cookie = ok.headers.get('set-cookie').split(';')[0];
    const status = await cms.rest(new Request('http://localhost/api/users/mfa', { headers: { cookie } }));
    expect(await status.json()).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
  });

  test('code attempts share the login rate limit', async () => {
    await setup({ rateLimit: { login: { max: 2, window: 60 } } });
    const user = asUser(await seedUser(cms));
    await enrol(user);
    const post = (path, body) =>
      cms.rest(
        new Request(`http://localhost/api/users/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        { clientAddress: '10.0.0.10' }
      );
    const { mfaToken } = await (await post('login', { email: 'sara@example.com', password: PASSWORD })).json();
    expect((await post('mfa/verify', { token: mfaToken, code: '000000' })).status).toBe(401);
    expect((await post('mfa/verify', { token: mfaToken, code: '000000' })).status).toBe(429);
  });
});

// --- admin panel ---------------------------------------------------------------------------------

const ORIGIN = 'http://localhost:5173';

/** A stand-in for SvelteKit's RequestEvent, run through cms.handle (as in admin.test.js). */
async function event(path, o = {}) {
  const url = new URL(`${ORIGIN}/admin/${path}${o.search ?? ''}`);
  /** @type {Record<string, string>} */
  const headers = { ...(o.headers ?? {}) };
  if (o.cookie) headers.cookie = o.cookie;
  let body;
  if (o.form) {
    headers.origin = ORIGIN;
    body = new FormData();
    for (const [k, v] of Object.entries(o.form)) body.set(k, v);
  }
  const cookies = [];
  const e = {
    url,
    params: { path },
    request: new Request(url, { method: o.form ? 'POST' : 'GET', headers, body }),
    locals: /** @type {any} */ ({}),
    cookies: { set: (name, value, opts) => cookies.push({ name, value, opts }), get: () => undefined },
    getClientAddress: () => '10.0.0.7',
    setCookies: cookies
  };
  await cms.handle({ event: e, resolve: async () => new Response('ok') });
  return e;
}

async function run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isRedirect(err)) return { redirect: err.location, status: err.status };
    throw err;
  }
}

describe('MFA in the admin panel', () => {
  test('paths', () => {
    expect(parseAdminPath('login/verify')).toEqual({ view: 'mfa' });
    expect(parseAdminPath('account/two-factor')).toEqual({ view: 'mfaSetup' });
  });

  test('sign-in asks for the code; the pending sign-in lives in a strict, short-lived cookie', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await enrol(user);

    const e = await event('login', { form: { email: 'sara@example.com', password: PASSWORD, redirect: '/admin/collections/products' } });
    expect(await run(() => actions.login(e))).toEqual({
      redirect: `/admin/login/verify?redirect=${encodeURIComponent('/admin/collections/products')}`,
      status: 303
    });
    expect(e.setCookies).toHaveLength(1);
    const [mfaCookie] = e.setCookies;
    expect(mfaCookie).toMatchObject({ name: 'gluon_mfa', opts: { httpOnly: true, sameSite: 'strict', path: '/' } });
    expect(mfaCookie.opts.maxAge).toBeLessThanOrEqual(300);
    const cookie = `gluon_mfa=${mfaCookie.value}`;

    // The pending sign-in is not a session.
    expect((await run(async () => load(await event('', { cookie })))).redirect).toMatch(/^\/admin\/login/);
    expect((await load(await event('login/verify', { cookie }))).view).toBe('mfa');
    expect(await run(async () => load(await event('login/verify')))).toEqual({ redirect: '/admin/login', status: 303 });

    const bad = await actions.mfa(await event('login/verify', { cookie, form: { code: wrongCode(key) } }));
    expect(isActionFailure(bad) && bad.status).toBe(401);
    expect(bad.data).toMatchObject({ action: 'mfa' });
    expect(bad.data.expired).toBeUndefined();

    const ok = await event('login/verify', { cookie, form: { code: nextCode(key), redirect: '/admin/collections/products' } });
    expect(await run(() => actions.mfa(ok))).toEqual({ redirect: '/admin/collections/products', status: 303 });
    expect(ok.setCookies.map((c) => [c.name, Boolean(c.value)])).toEqual([
      ['gluon_mfa', false],
      ['gluon_session', true]
    ]);
    const session = `gluon_session=${ok.setCookies[1].value}`;
    expect((await load(await event('', { cookie: session }))).view).toBe('dashboard');

    // Used up: the same pending sign-in fails and tells the page to start again.
    const again = await actions.mfa(await event('login/verify', { cookie, form: { code: nextCode(key, 0) } }));
    expect(isActionFailure(again) && again.data.expired).toBe(true);
    const none = await actions.mfa(await event('login/verify', { form: { code: '123456' } }));
    expect(isActionFailure(none) && none.data.expired).toBe(true);
  });

  test('a password reset leads to the code step, not into the panel', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    await enrol(user);
    await actions.forgot(await event('forgot-password', { form: { email: 'sara@example.com' } }));
    await cms.settle();
    const token = /\/admin\/reset\/([\w-]+)/.exec(outbox[0].text)[1];
    const e = await event(`reset/${token}`, { form: { password: 'a long new passphrase', confirm: 'a long new passphrase' } });
    expect(await run(() => actions.reset(e))).toEqual({ redirect: '/admin/login/verify', status: 303 });
    expect(e.setCookies.map((c) => c.name)).toEqual(['gluon_mfa']);
  });

  test('when required, the user must set it up before using the panel', async () => {
    await setup({ auth: { mfa: { required: 'admins' } } });
    await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' });
    const { token } = await cms.login({ collection: 'users', email: 'ada@example.com', password: PASSWORD });
    const cookie = `gluon_session=${token}`;

    expect(await run(async () => load(await event('', { cookie })))).toEqual({ redirect: '/admin/account/two-factor', status: 303 });
    expect(await run(async () => load(await event('collections/products', { cookie })))).toEqual({
      redirect: '/admin/account/two-factor',
      status: 303
    });
    const page = await load(await event('account/two-factor', { cookie }));
    expect(page).toMatchObject({ view: 'mfaSetup', mfaSetupRequired: true, setup: null, mfa: { required: true, enabled: false } });

    const save = await actions.save(await event('collections/products/create', { cookie, form: { _data: '{"name":"x","slug":"x"}' } }));
    expect(isActionFailure(save) && save.status).toBe(403);
    expect(save.data.mfaSetupRequired).toBe(true);

    expect(await actions.mfaSetup(await event('account/two-factor', { cookie, form: {} }))).toEqual({ action: 'mfaSetup', started: true });
    const started = await load(await event('account/two-factor', { cookie }));
    expect(started.setup.uri).toMatch(/^otpauth:\/\/totp\//);
    const key = base32Decode(started.setup.secret);

    const wrong = await actions.mfaEnable(await event('account/two-factor', { cookie, form: { code: wrongCode(key) } }));
    expect(isActionFailure(wrong) && wrong.data.errors[0].path).toBe('code');
    const enabled = await actions.mfaEnable(await event('account/two-factor', { cookie, form: { code: totp(key) } }));
    expect(enabled.recoveryCodes).toHaveLength(10);
    // The session that enrolled stays signed in, and the panel opens.
    expect((await load(await event('', { cookie }))).view).toBe('dashboard');
  });

  test('account page: status, new recovery codes and turning it off', async () => {
    await setup();
    const doc = await seedUser(cms);
    const { token, sessionId } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const cookie = `gluon_session=${token}`;
    const info = await cms.beginMfaSetup({ user: asUser(doc) });
    const key = base32Decode(info.secret);
    await cms.enableMfa({ user: asUser(doc), code: totp(key), keepSessionId: sessionId });

    const account = await load(await event('account', { cookie }));
    expect(account.mfa).toMatchObject({ available: true, enabled: true, recoveryCodesLeft: 10 });
    expect(account.canManageMfa).toBe(true);

    const codes = await actions.mfaRecoveryCodes(await event('account', { cookie, form: { code: nextCode(key) } }));
    expect(codes.recoveryCodes).toHaveLength(10);
    const bad = await actions.mfaDisable(await event('account', { cookie, form: { password: PASSWORD, code: wrongCode(key) } }));
    expect(isActionFailure(bad) && bad.status).toBe(400);
    expect(await actions.mfaDisable(await event('account', { cookie, form: { password: PASSWORD, code: codes.recoveryCodes[0] } }))).toEqual({
      action: 'mfaDisable',
      disabled: true
    });
    expect((await load(await event('account', { cookie }))).mfa.enabled).toBe(false);
  });

  test('API keys cannot manage two-factor authentication', async () => {
    await setup();
    const user = asUser(await seedUser(cms));
    const { key } = await cms.createApiKey({ user, name: 'k' });
    const r = await actions.mfaSetup(await event('account', { headers: { authorization: `users API-Key ${key}` }, form: {} }));
    expect(isActionFailure(r) && r.status).toBe(403);
  });

  test('admins reset another user from the edit page', async () => {
    await setup();
    await seedUser(cms, { email: 'ada@example.com', roles: ['admin'], name: 'Ada' });
    const { token } = await cms.login({ collection: 'users', email: 'ada@example.com', password: PASSWORD });
    const cookie = `gluon_session=${token}`;
    const sara = asUser(await seedUser(cms));
    await enrol(sara);

    const edit = await load(await event(`collections/users/${sara.id}`, { cookie }));
    expect(edit.account.mfa).toEqual({ enabled: true, canReset: true });
    expect(await actions.mfaReset(await event(`collections/users/${sara.id}`, { cookie, form: {} }))).toEqual({ action: 'mfaReset', reset: true });
    expect((await load(await event(`collections/users/${sara.id}`, { cookie }))).account.mfa).toEqual({ enabled: false, canReset: false });

    // Sara cannot reset her own (or anyone's) from an edit page.
    const { token: saraToken } = await cms.login({ collection: 'users', email: 'sara@example.com', password: PASSWORD });
    const own = await load(await event(`collections/users/${sara.id}`, { cookie: `gluon_session=${saraToken}` }));
    expect(own.account.mfa.canReset).toBe(false);
    const r = await actions.mfaReset(await event(`collections/users/${sara.id}`, { cookie: `gluon_session=${saraToken}`, form: {} }));
    expect(isActionFailure(r) && r.status).toBe(403);
  });
});
