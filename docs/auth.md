# Authentication

Any collection with `auth` is an **auth collection**: its documents are accounts that can sign
in with an email and a password. Most sites have one, `users`.

```js
{
  slug: 'users',
  auth: true,                     // or an options object, below
  admin: { useAsTitle: 'name' },
  access: {
    read: ({ user }) => Boolean(user),
    create: isAdmin,
    // admins edit anyone; everyone else only themselves
    update: ({ user }) => (isAdmin({ user }) ? true : { id: { equals: user?.id } }),
    delete: isAdmin
  },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'], access: { update: isAdmin } }
  ]
}
```

Gluon adds a required, unique `email` field if you do not define one, and handles `password`
itself: it is write-only, stored hashed, never returned and never queryable. Roles are an ordinary
field; access functions read them from `user.roles`.

`admin.user` (top level) names the collection that may sign in to the admin panel. It defaults to
the first auth collection.

## Options

```js
auth: {
  tokenExpiration: 604800,   // seconds a session stays valid without use (7 days)
  maxAge: 2592000,           // seconds a session can last at most, however active (30 days)
  maxLoginAttempts: 5,       // failed logins before the account is locked; 0 = never lock
  lockTime: 600,             // seconds the lock lasts (10 minutes)
  password: {
    minLength: 12,           // at least 8
    maxLength: 256,
    hashCost: 131072         // scrypt N; lower it only for tests or very small servers (min 16384)
  },
  apiKeys: true,             // let users create API keys
  forgotPassword: {
    expiration: 3600,        // seconds a reset link works
    generateEmail: ({ url, token, user, locale }) => ({ subject, text, html })   // optional
  },
  mfa: {                     // two-factor authentication (below); false turns it off
    required: false,         // 'admins', 'all' or false (users may still turn it on themselves)
    isAdmin: ({ user }) => user.roles?.includes('admin'),   // who counts as an admin (default shown)
    issuer: 'Example Co.',   // name shown in authenticator apps; default: serverURL's host, else "Gluon CMS"
    challengeExpiration: 300 // seconds between the password and the code step (60–3600)
  }
}
```

## Passwords

Passwords are hashed with scrypt from Node's built-in `crypto` (N=2¹⁷, r=8, p=1, a random salt per
password), the parameters OWASP recommends. Each hash takes about 150–200 ms and 128 MiB of memory,
so at most four run at once. If you raise `hashCost` later, existing passwords still work and are
upgraded the next time each user signs in.

There are no composition rules (digits, symbols…): length is what matters (NIST 800-63B).

Setting a password:

```js
await cms.create({ collection: 'users', data: { name, email, password }, user: admin });
await cms.update({ collection: 'users', id, data: { password: 'a new long passphrase' }, user });
```

**Changing your own** password or email address also needs your current password, so that a borrowed
computer or a stolen session is not enough to take over the account:

```js
await cms.update({ collection: 'users', id: user.id, data: { password }, currentPassword, user });
```

Without it, or with a wrong one, the update fails with a validation error on `currentPassword`, and wrong
ones count toward the [lockout](#signing-in). It is not asked for when someone else with access changes
the account, or with `overrideAccess: true`.

Changing a password ends every other session of that user and cancels any pending reset link.
The session that made the change stays signed in.

## Signing in

The REST API and the admin panel use these; you can also call them yourself.

```js
const { user, token, expiresAt } = await cms.login({ collection: 'users', email, password });
const session = await cms.verifySession(token);   // { user, session, refreshed } or null
await cms.logout({ token });
```

- A failed login always gets the same message, whether the email is unknown, the password is
  wrong or the account is locked, and takes about the same time. This stops people from finding
  out which emails have accounts.
- After `maxLoginAttempts` failures in a row the account is locked for `lockTime`, even for the
  right password. A successful login or a password reset clears the count (with two-factor
  authentication on, only a correct code does; see below).
- Password checks take much memory, so only a few run at once. When more than 100 are waiting,
  sign-in answers `429`.
- Login, forgot-password and reset-password are also rate-limited **per IP address** (below).

## Two-factor authentication

Users can add a second factor: a time-based code (TOTP, RFC 6238: SHA-1, 6 digits, 30 seconds)
from an authenticator app such as Google Authenticator, Microsoft Authenticator, 1Password or
Bitwarden, plus ten single-use **recovery codes** for when the phone is lost. It is available in
every auth collection unless `auth.mfa` is `false`, and built on `node:crypto` only.

### Requiring it

```js
auth: { mfa: { required: 'admins' } }    // or 'all'
```

With `'admins'`, the policy covers users for whom `mfa.isAdmin({ user })` is true (by default,
`roles` includes `'admin'`; it may be async). A covered user who has not set it up can still sign
in with their password, but until they set it up:

- every admin page sends them to **Account → Set up two-factor authentication**, and every other
  admin action is refused;
- the REST API refuses their browser session (403) except the auth routes (`/me`, `/logout`,
  `/mfa/...`), so it cannot be used to get around the panel.

API keys are not affected (programs cannot type codes): existing keys keep working when two-factor
authentication is turned on, and keys are still created and revoked only from a browser session,
which with two-factor authentication on has passed the second factor. Revoke keys you no longer
trust.

### Signing in

With two-factor authentication on, a correct password no longer starts a session:

```js
const first = await cms.login({ collection: 'users', email, password });
if (first.mfaRequired) {
  // first = { user: null, mfaRequired: true, mfaToken, expiresAt }
  const { user, token, expiresAt } = await cms.verifyMfaLogin({ collection: 'users', token: first.mfaToken, code });
}
```

- `mfaToken` is a **pending sign-in**, not a session: random, stored only as an HMAC, valid for
  `challengeExpiration` seconds, and exchanged for a session **once**. A new password sign-in
  replaces it.
- `code` is the 6-digit code from the app or a recovery code (`k7mqp-2xw9d`; case, spaces and the
  dash do not matter).
- One step of clock drift is allowed either way. Each code works **once**: the last time step
  used is stored, and codes from it or earlier steps are refused. Two requests with the same code
  at the same moment cannot both succeed (the check and the update are one compare-and-set
  `UPDATE`). Each recovery code also works once.
- A wrong code counts toward `maxLoginAttempts` like a wrong password, and the count is only
  cleared by a correct code (not by the correct password), so codes cannot be guessed by signing
  in again and again. When the account locks, the pending sign-in ends. Code attempts also share
  the per-IP `login` rate limit.

**Password reset does not bypass it.** `resetPassword` sets the new password, uses up the link and
ends every session as usual, but for an account with two-factor authentication it returns a pending
sign-in (`mfaRequired`) instead of a session, and leaves the lockout state as it is.

### Setting it up, turning it off

```js
const { secret, uri } = await cms.beginMfaSetup({ user });         // base32 secret + otpauth:// URI
await cms.getMfaSetup({ user });                                   // the same again (after a reload), or null
const { recoveryCodes } = await cms.enableMfa({ user, code, keepSessionId });   // shown once
await cms.mfaStatus({ user });   // { available, enabled, enabledAt, required, pending, recoveryCodesLeft }
await cms.regenerateRecoveryCodes({ user, code });                 // needs an app code; old codes stop working
await cms.disableMfa({ user, password, code });                    // code may be a recovery code
await cms.resetMfa({ collection: 'users', id, user: admin });      // an admin, for someone else
```

- Enrolment only takes effect once a valid code confirms it. Turning it on ends the user's other
  sessions (`keepSessionId` keeps the current one).
- Turning it off needs the password **and** a current code (or a recovery code); failures count
  toward the lockout, so a stolen session cannot be used to guess them.
- `resetMfa` is for a lost phone without recovery codes. It needs update access to that user, the
  caller must pass `mfa.isAdmin`, and it is refused for your own account. It also ends that user's
  sessions.
- If `auth.mfa` is later set to `false`, enrolled users sign in with their password alone.

### How it is stored

Seven credential columns on the collection's table, never document fields (documents can
neither read nor write them): `mfa_secret` and `mfa_pending_secret` (the TOTP secret, AES-256-GCM
encrypted with a key derived from `secret` by HKDF-SHA-256, with the collection and user id as
additional authenticated data so a ciphertext cannot be moved to another account),
`mfa_enabled_at`, `mfa_last_step`, `mfa_recovery_codes` (JSON array of HMACs of the unused codes),
`mfa_challenge_hash` and `mfa_challenge_expires_at`.

> **Changing `secret`** makes the stored TOTP secrets and recovery codes unreadable: users with
> two-factor authentication can no longer finish signing in until an admin resets it for them
> (`resetMfa`) and they set it up again. Without a `secret` (development only) a fixed
> development key is used.

### REST

| Route | |
|---|---|
| `POST /api/users/login` | With two-factor on: `200 { user: null, mfaRequired: true, mfaToken, expiresAt }` and no cookie |
| `POST /api/users/mfa/verify` | `{ token, code }` → signs in (sets the cookie). Expired or used tokens fail with `code: 'mfa_expired'` |
| `GET /api/users/mfa` | Status of the signed-in user |
| `POST /api/users/mfa/setup` | Start enrolment → `{ secret, uri }` |
| `POST /api/users/mfa/enable` | `{ code }` → `{ recoveryCodes }` |
| `POST /api/users/mfa/disable` | `{ password, code }` |
| `POST /api/users/mfa/recovery-codes` | `{ code }` → `{ recoveryCodes }` |

Like API keys, everything except `verify` needs a browser session (cookie), never an API key.

## Sessions and the cookie

A session is a random 256-bit token. The browser keeps it in a cookie; the database keeps only an
HMAC of it, keyed with your `secret`, so a copy of the database cannot be used to sign in.
Changing `secret` signs everyone out.

| | |
|---|---|
| Name | `__Host-gluon_session` over HTTPS; `gluon_session` over plain HTTP (local development) |
| Flags | `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` over HTTPS |
| Lifetime | `tokenExpiration` since last use, extended automatically while in use, never beyond `maxAge` |

The token is never put in a response body or URL, so JavaScript in the page cannot read it.

**All auth collections share this cookie**, so a browser has one signed-in account at a time. On a site
with staff (`users`) and visitors (`customers`), signing in as a customer ends the staff session in
that browser, and the other way round. Use a second browser or a private window to have both.

## Password reset

```js
await cms.forgotPassword({ collection: 'users', email, origin: 'https://example.com' });
const { user, token } = await cms.resetPassword({ collection: 'users', token: tokenFromLink, password });
```

`forgotPassword` returns the same way whether or not the account exists, and sends the email in
the background so its timing reveals nothing. The link is
`<serverURL or origin><routes.admin>/reset/<token>`; it works once, for
`forgotPassword.expiration` seconds. Resetting sets the new password, unlocks the account, ends
every session and signs the user in. With two-factor authentication on, it returns a pending
sign-in instead, and signing in still needs a code (see
[Two-factor authentication](#two-factor-authentication)).

### Sending email

Gluon only needs a function. Use whichever provider you like:

```js
// cms.config.js
email: {
  from: 'Example Co. <no-reply@example.com>',
  send: async ({ to, from, subject, text, html }) => {
    await fetch('https://api.your-provider.example/send', { method: 'POST', headers: { … }, body: JSON.stringify({ … }) });
  }
}
```

Without `email`:

- **in development** (`NODE_ENV` is not `production`) the reset link is printed to the server
  console, so you can test resets without a provider. This is the only place Gluon ever prints a
  secret, and it never happens in production;
- **in production** nothing is sent. Gluon warns loudly at startup when there is an auth
  collection but no `email`, and logs an error (without the link) each time a reset is requested.

Check the configuration before you rely on it. This sends one message through `config.email.send`
and says plainly whether the provider accepted it (exit code 0) or why it failed (exit code 1):

```bash
npx gluon email:test --to you@example.com
npx gluon email:test --to you@example.com --subject "Staging check"
```

It reads `cms.config.js` and the environment the same way the server does (with `--env-file`), and
does not open the database. Errors from the provider are shown with secrets removed.

If sending fails when a real reset is requested, the error is written to the server log, redacted:
a provider error that echoes the message body shows `/reset/[REDACTED]`, never the token.

## Logs and redaction

Everything Gluon writes to the server log (errors from the REST API, failed email, cleanup
problems, warnings) goes through one redaction function first, and so does every
[audit event](audit-log.md). It replaces with `[REDACTED]`:

- values under keys such as `password`, `token`, `secret`, `apiKey`, `authorization`, `cookie`,
  `session`, `totp`/`otp`/`mfa`, `*Hash`, `signature`, at any depth;
- in text: password reset links (`…/reset/<token>`), `?token=`, `?code=` and similar query
  parameters, `Bearer …` and `… API-Key …` values, Gluon API keys (`gk_…`), session cookies, JWTs,
  `password=…`-style pairs, password hashes, and long random-looking strings (tokens, HMACs);
- in `Error`s: the message, stack and `cause`; `Headers` and `Request` objects lose `Authorization`
  and `Cookie`.

It errs on the side of removing too much. Use it for your own logs too:

```js
import { redact } from 'gluon-cms';

// src/hooks.server.js: SvelteKit logs unexpected errors itself; redact them as well.
export function handleError({ error }) {
  console.error(redact(error));
}
```

`setLogOutput({ info, warn, error })` sends Gluon's (already redacted) log somewhere other than
`console`.

## The first user

On an empty database, the first account of the admin user collection can be created without
signing in. It gets every option of its `roles` field. Once any account exists this is refused.

Who may do it over the web (the admin's "create the first account" screen and
`POST /api/<users>/first-register`) depends on the environment:

| Mode | When | Who |
|---|---|---|
| `open` | development (no `NODE_ENV=production`), or `GLUON_ALLOW_OPEN_FIRST_USER=true` | whoever comes first |
| `token` | `GLUON_SETUP_TOKEN` is set | whoever supplies that token (compared in constant time) |
| `locked` | production, by default | nobody: use `gluon create-admin` on the server |

When it is locked, the admin panel explains how to create the account instead of showing the form.

```bash
npx gluon create-admin --email you@example.com --name "Your Name"   # asks for the password
printf '%s' "$ADMIN_PASSWORD" | npx gluon create-admin --email you@example.com
```

The password is read without echo from the terminal, or from stdin when piped; `--password` is
refused, because arguments end up in shell history and the process list. See
[deployment.md](deployment.md#the-first-administrator).

From the Local API:

```js
if (await cms.needsFirstUser()) await cms.registerFirstUser({ data: { name, email, password }, setupToken });
// Trusted server code (a seed script) may skip the mode check:
await cms.registerFirstUser({ data: { name, email, password }, overrideAccess: true });
```

## API keys

For programs outside the site (a build server, a mobile app, an import script). A key acts as
the user who created it, with that user's access.

```js
const { key } = await cms.createApiKey({ user, name: 'Build server' });   // shown once
await cms.listApiKeys({ user });          // names, prefixes and last use, never the keys
await cms.revokeApiKey({ user, id });
```

Send it as `Authorization: users API-Key gk_…`, where `users` is the auth collection's slug.
Keys are stored as HMACs, like sessions. A key cannot be used to create or revoke keys, or (over the
REST API) to change the password or email address of its own user. Changing a password does not end
keys: after a break-in, revoke them too. Turn keys
off for a collection with `auth: { apiKeys: false }`.

## Rate limits

```js
// cms.config.js (defaults shown)
rateLimit: {
  login: { max: 10, window: 60 },           // per IP address, window in seconds
  forgotPassword: { max: 5, window: 900 },
  resetPassword: { max: 10, window: 900 },
  store: 'memory',                          // or 'database', or your own store (below)
  perNetwork: 5,                            // a /24 or /64 network may make max × 5 attempts
  perAccount: true,                         // an email address may be tried max times, from anywhere
  unknownAddress: 'shared'                  // or 'block'
}
```

Set an action to `false` to turn its limit off. Each attempt is counted in up to three buckets,
and refused with 429 when any of them is over its limit:

| Bucket | Limit | Stops |
|---|---|---|
| the client's IP address | `max` | one address hammering the login |
| its network: the /24 for IPv4, the /64 for IPv6 | `max × perNetwork` | rotating through many addresses in one network (one person usually holds a whole IPv6 /64) |
| the email address being tried (login and forgot password) | `max` | spreading attempts on one account over many addresses |

Turn the network bucket off with `perNetwork: false`, the account bucket with `perAccount: false`.
Email addresses are hashed (with the secret) before they become keys, so stores never hold them.
The per-account [lockout](#signing-in) (`maxLoginAttempts`) still applies on top.

**When the client's address is unknown** (the adapter gave none, or the proxy chain is garbled),
Gluon does not let the request through unlimited. With `unknownAddress: 'shared'` all such
requests share one bucket per action (so one misbehaving client can slow down the others, which
tells you to fix the setup); with `'block'` they are refused. Either way Gluon logs a warning once.
See [Behind a reverse proxy](deployment.md#behind-a-reverse-proxy) to get the address right.

### Stores

- `'memory'` (default): counts in the server process, with a sliding window. Fine in development
  and with one server. When it is full (10 000 keys) it drops expired keys first, then keys with
  a single hit, oldest first, so spraying made-up addresses cannot flush the counter of an
  address being limited. In production on Postgres Gluon warns that the counts are per process;
  set `store: 'memory'` explicitly to silence it.
- `'database'`: counts in a `_gluon_rate_limits` table in Gluon's database, so every server that
  uses the database shares them (Postgres with several servers; also works on SQLite). Each key
  is a fixed window updated with one atomic `INSERT … ON CONFLICT DO UPDATE` statement; expired
  rows are deleted about once a minute. The table is part of the schema only with this setting:
  after turning it on, run `gluon migrate:create` and `gluon migrate` (push creates it in
  development).
- Your own store: any object with

  ```ts
  hit(key: string, windowSeconds: number): Promise<number>  // hits in the window, this one included
  cleanup?(): Promise<void>                                 // optional: drop expired keys
  ```

  `hit` must count atomically: two servers hitting the same key at once must both be counted.
  Keys look like `login:ip:198.51.100.4`, `login:net:198.51.100.0/24` or `login:account:<hash>`.
  With Redis 7+ (node-redis v4), a fixed window:

  ```js
  rateLimit: {
    store: {
      async hit(key, windowSeconds) {
        const k = `gluon:rl:${key}`;
        const [count] = await redis.multi().incr(k).expire(k, windowSeconds, 'NX').exec();
        return Number(count);
      }
    }
  }
  ```

**Behind a proxy or load balancer,** the client's address must come from the proxy, and only from
the proxy. Set [`trustedProxies`](deployment.md#behind-a-reverse-proxy), or adapter-node's
`ADDRESS_HEADER` and `XFF_DEPTH`, or every visitor will look like the proxy and share one limit.

## Using the signed-in user in your pages

With `cms.handle` in `src/hooks.server.js` (see [getting-started.md](getting-started.md)), every
request has:

- `event.locals.user`: the signed-in user (with `collection`), or `null`;
- `event.locals.cms`: the Local API acting as that user.

```js
// src/routes/account/+page.server.js
import { redirect } from '@sveltejs/kit';

export async function load({ locals }) {
  if (!locals.user) redirect(303, '/admin/login');
  const { docs } = await locals.cms.find({ collection: 'insights', where: { author: { equals: locals.user.id } } });
  return { insights: docs };
}
```
