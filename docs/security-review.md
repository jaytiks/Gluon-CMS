# Gluon CMS — Security Review

Two reviews so far: [23 December 2026](#review-of-23-december-2026), after edit conflicts, trash, scheduled
publishing, S3 storage and search were added, and [21 December 2026](#review-of-21-december-2026).

## Review of 23 December 2026

**Scope:** every package, the five new features and `apps/example`.
**Method:** code review; attacks through the real REST handler on SQLite, PGlite and Postgres
(`packages/gluon-cms/test/security-attacks.test.js`, which stays as a regression test); and raw HTTP requests against
a local production build of the example site. `pnpm audit` reports no known vulnerabilities.

**Everything found is fixed.** Severity is our own estimate.

| Severity | Found | Now |
|---|---|---|
| High | A filter across a relationship (`where[page.title][like]=…`) looked at the latest drafts of the target, so visitors could find out what an unpublished page says, a guess at a time. | It sees what the user may read: published content, in that language, unless drafts are asked for and allowed. |
| High | Failed sign-ins were counted by reading and then writing, so guesses sent at the same moment counted as one and slipped past the lockout. Two-factor codes, too. | Counted in one database statement, and the lock is checked again after the password. |
| Medium | On Postgres, simultaneous "first user" requests could each create an administrator (with open or token registration, on an empty site). | One at a time, with a database lock. |
| Medium | A very long email address kept the server busy for seconds, without signing in. | The length is checked before the pattern. |
| Medium | Request bodies without a `Content-Length` were read whole before the 1 MB limit; uploads were read before checking whether the visitor may upload. | Reading stops at the limit, and refused uploads are not read. |
| Medium | Password checks waited in a queue without end. | More than 100 waiting get `429`. |
| Medium | A leaked API key could change the password or email address of its own user, and so become the whole account. | Refused with `403`. |
| Low | The in-memory rate limiter became slower with every hit on one key. | Constant cost. |
| Low | A password reset link used twice at the same moment worked twice. | It works once. |
| Low | Links such as `/\evil.example` passed as paths on this site; browsers read them as another site. | Refused. |
| Low | Forgot-password wrote to the database before answering, only for accounts that exist. | Written in the background. |
| Low | Huge filters, page numbers, deeply nested JSON and NUL characters gave a `500`. | `400`, with [limits](rest-api.md#limits-of-a-request). |
| Low | Every made-up API key added a row to the audit log. | At most 10 a minute per address. |
| Low | Admin pages could be kept by the browser after signing out, and the example site's sign-in pages could be framed by other sites. | `no-store`, and stricter headers on both. |

**Added after the review:** changing your own password or email address needs the current password, so a
stolen session is not enough to take over the account.

**Held up:** path traversal, request smuggling, spoofed `X-Forwarded-For` and `Host`, cross-site writes, forged payment
webhooks, SQL injection, reading hidden fields by filter or sort, reading drafts, versions, trash and other people's
data, open redirects, backup archives with hostile file names, and oversized images.

**Known limits**

- API keys keep working after a password change. After a break-in, revoke them as well.
- Not tested: a real S3 bucket, a real payment gateway, or a proxy in front of the site.

## Review of 21 December 2026

**Date:** 2026-12-21
**Scope:** `packages/gluon-cms`, `packages/drizzle`, `packages/db-sqlite`, `packages/db-postgres`, and the `apps/example` configuration.
**Method:** full static review of the auth, HTTP, query, access-control, upload and rich-text code paths, plus a live attack-simulation suite (`packages/gluon-cms/test/security-sim.test.js`) that fires attacker-shaped HTTP requests through the real `cms.rest()` handler on both SQLite and Postgres (pglite).

## Verdict

**No high or critical vulnerabilities found.** The framework is secure-by-default and defends in depth. All 22 simulated attacks were blocked on both database engines. The only issues are one dev-only dependency advisory and a few low/informational hardening notes.

---

## Attack simulation — results (22/22 blocked, SQLite + Postgres)

| # | Attack | Payload / vector | Result |
|---|--------|------------------|--------|
| 1 | Privilege escalation | editor self-updates own user with `roles:['admin']` | **Blocked** — `roles` field `access.update:isAdmin`; denied field keeps original value |
| 2 | Privilege escalation | editor creates an admin user | **Blocked** — collection `create:isAdmin` (403) |
| 3 | First-user takeover | `POST /users/first-register` after a user exists | **Blocked** — refused (403), guarded inside a transaction |
| 4 | Mass assignment | set `id`/`createdAt` via create | **Blocked** — input filtered to configured, non-system fields |
| 5 | IDOR | anonymous reads a draft product | **Blocked** — access constraint AND-ed into the `where`; reported as 404 |
| 6 | Field read leak | non-admin reads `salary` (`access.read:isAdmin`) | **Blocked** — field omitted from the response |
| 7 | Field read leak | `where[salary][…]` as non-admin | **Blocked** — QueryError, cannot query a field you can't read |
| 8 | SQL injection | `id`, `where`, `sort` with `' OR 1=1 --`, `DROP TABLE` | **Blocked** — values bound as parameters; unknown sort rejected; DB intact |
| 9 | Prototype pollution | `where[__proto__][…]`, JSON body `__proto__` | **Blocked** — forbidden keys rejected; `Object.prototype` untouched |
| 10 | CSRF | cross-origin cookie write (`Origin: evil`, `Sec-Fetch-Site: cross-site`) | **Blocked** — 403 |
| 11 | Auth bypass | unauthenticated write to logged-in-only op | **Blocked** — 401/403 |
| 12 | Auth bypass | forged/garbage session cookie | **Blocked** — treated as anonymous |
| 13 | Auth bypass | tampered `Authorization: … API-Key gk_fake` | **Blocked** — 401 |
| 14 | Path traversal | `..%2f..%2fetc%2fpasswd`, null byte, backslash on `/file/` | **Blocked** — never serves a file (404) |
| 15 | Malicious upload | SVG with `<script>` | **Blocked** — SVG excluded from default mime allowlist |
| 16 | Polyglot upload | HTML bytes with `Content-Type: image/png` | **Blocked** — content sniffed by magic bytes, rejected |
| 17 | Stored XSS | `<script>`, `<img onerror>`, `javascript:` link in rich text | **Blocked** — text escaped, only allow-listed tags emitted, unsafe hrefs dropped |
| 18 | Resource exhaustion | JSON body > 1 MB | **Blocked** — 413 |
| 19 | Brute force | repeated logins from one IP | **Blocked** — 429 rate limit (plus per-account lockout) |
| 20 | User enumeration | unknown vs known email login | **Blocked** — identical message and timing (dummy verify) |
| 21 | Reset abuse | short/invalid reset token; forgot-password probing | **Blocked** — token validated; identical response regardless of account |
| 22 | API-key scope | manage API keys using an API key | **Blocked** — key management is cookie-session only (401) |

---

## Why the defenses hold (highlights)

- **Passwords:** scrypt at OWASP parameters, constant-time comparison, re-hash on login, `dummyVerify` to equalize timing for unknown accounts. Session tokens and API keys stored as HMAC-SHA256 (keyed with `config.secret`), so a DB copy alone can't be used to guess them.
- **Secure defaults:** every collection/global access op defaults to **logged-in-only** (never public); `secret` is **required ≥32 chars in production**; CORS defaults to `[]` (exact origins only, never `*`, and cookies are never shared cross-origin).
- **SQL:** the normalized `where`/`sort` tree compiles through Drizzle's `sql` template — all values are bound parameters, column/table identifiers come from the trusted model, sort direction is normalized to `asc`/`desc`, and user-influenced JSON-path segments are field-name-constrained and passed as bound params in both dialects. Raw `sql.raw`/`ident`/`literal` are used only for internal DDL/codegen with config-derived identifiers.
- **Access control:** collection access constraints are AND-ed into every read/update/delete `where`, so IDOR is structurally prevented; field-level `access` governs both reads (omitted) and writes (reverted), closing mass-assignment and the self-escalation footgun.
- **Uploads:** filename regex + `..` check + storage-key regex + `resolve().startsWith(root+sep)` (triple path-traversal defense); type decided by magic-byte sniffing, not the client; `limitInputPixels` guards decompression bombs; EXIF/GPS stripped; SVGs (if ever enabled) served with `sandbox` CSP + `nosniff`.
- **Rich text:** hand-written renderer with a fixed tag allowlist, every text node HTML-escaped, link hrefs vetted by `isSafeHref` (scheme allowlist, control-char + protocol-relative rejection), and `cleanRichText` strips unknown nodes/attrs on write. No `{@html}` of raw user content anywhere.
- **Cookies/headers:** session cookie is `HttpOnly; SameSite=Lax; Secure` with the `__Host-` prefix on HTTPS; admin responses carry `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'`; REST responses are `nosniff`, `private, no-store` when user-specific, and never credentialed cross-origin.

---

## Findings

### MODERATE — 1 (dependency, dev-only)

- **esbuild ≤ 0.24.2 dev-server SSRF (GHSA-67mh-4wv8-2f99)**, reached transitively via `db-postgres → drizzle-kit → @esbuild-kit/esm-loader → … → esbuild`. `drizzle-kit` is a dev/CLI tool (migration generation); the vulnerable esbuild dev server is not part of the shipped runtime. **Fix:** bump `drizzle-kit`, or add a pnpm override pinning `esbuild >= 0.25.0`. **Status: resolved.** drizzle-kit 0.31.11 is the latest stable release and still depends on `@esbuild-kit/*`, so `pnpm-workspace.yaml` overrides only `@esbuild-kit/core-utils>esbuild` to 0.25.12 (the version drizzle-kit itself uses); `pnpm audit` reports no known vulnerabilities. Projects installing the adapters from npm get drizzle-kit's own dependency tree until upstream drops `@esbuild-kit` (see [dependencies.md](dependencies.md)).

### LOW / INFORMATIONAL

- **ReDoS surface in SVG detection** (`uploads/sniff.js` `looksLikeSvg`): the nested-quantifier comment-stripping regexes run on crafted input, but only on the first 4096 bytes and only on the authenticated upload path. Consider simplifying to a non-backtracking scan. *(Low.)*
- ~~**Rate limiting degrades open when the client IP is unknown** (`auth/rate-limit.js`: `!clientAddress → {ok:true}`), and the default store is in-memory with LRU eviction (per-process; an attacker spraying many IPs can evict counters). Behind a proxy, ensure the adapter derives a trustworthy client IP (don't trust raw `X-Forwarded-For`), and use a shared `rateLimit.store` for multi-instance deployments. Per-account lockout still applies.~~ **Resolved.** Requests without a usable address are now counted in a shared bucket (`rateLimit.unknownAddress: 'shared'`, or `'block'`) with a one-time warning. `trustedProxies` (addresses, CIDR ranges or a hop count; `http/client-address.js`) derives the client IP by walking `X-Forwarded-For` from the socket address through trusted hops only. `rateLimit.store: 'database'` shares atomic fixed-window counters across servers via `_gluon_rate_limits`, and Gluon warns in production on Postgres while the per-process memory store is used. Each attempt is also counted per /24 or /64 network and per (hashed) account, and the memory store evicts expired and single-hit keys before hot ones, so address spraying neither resets nor evicts the limit. Covered by `test/rate-limit.test.js`.
- **Defense-in-depth:** in `richtext/render.js` `defaultUpload`, the `<img width/height>` values are interpolated without `escapeHTML`. They are server-set integers from the media document (not user-writable), so not currently exploitable, but escaping them would make the invariant explicit. *(Informational.)*

---

## Recommendation

Ship as-is from a security standpoint. Address the esbuild advisory as routine hygiene. The deployment guidance (trustworthy client IP, shared rate-limit store) is now in the deployment docs and backed by `trustedProxies` and `rateLimit.store: 'database'`. The attack-simulation suite is worth keeping as a regression guard.
