# Dependencies and security updates

How this repository keeps its dependencies current. Reporting a vulnerability in Gluon itself is
covered by [SECURITY.md](../SECURITY.md).

## Tools

Nothing runs by itself: the repository has no CI workflow and no Dependabot configuration.

- **`pnpm outdated -r`** lists newer versions.
- **`pnpm audit`** checks the lockfile against the npm advisory database. Treat a **high or critical**
  advisory as a failure, in production dependencies (`pnpm audit --prod`) or in any other.

The repository settings should have **Dependabot alerts**, **Dependabot security updates** and
**Private vulnerability reporting** turned on (Settings → Code security). They need no file in the
repository, and tell you about advisories between checks.

## Cadence

| What | When | How |
|---|---|---|
| Security fixes | as soon as an advisory is published | one change per advisory |
| Minor and patch updates | weekly | one change for all of them |
| Major updates | weekly | one change each; read the changelog |

Let a new version wait a few days first (3, or 7 for a major), so a compromised release is usually
unpublished before it reaches us. Security updates skip the wait.

## Review

A maintainer reviews every update. `pnpm test`, `pnpm typecheck` and `pnpm test:e2e` must pass, and the
unit tests on Postgres too (see the [README](../README.md#development)). For each update:

- read the release notes, especially for anything that touches auth, sessions, uploads (`sharp`),
  rich text (`@tiptap/*`), SQL (`drizzle-orm`, `drizzle-kit`, `pg`, `@libsql/client`) or the build;
- check the lockfile diff for packages that were not expected to change, new install scripts, or a
  package that changed owner;
- for `drizzle-kit` and `drizzle-orm`, also run `gluon migrate:create` on a project for both SQLite
  and Postgres, since migration SQL comes from drizzle-kit.

## Handling an advisory

1. **Triage within 3 business days**: is the vulnerable code reachable from Gluon's runtime, its CLI,
   or only from development tools? Note the answer in the PR or issue.
2. **Fix** by upgrading the direct dependency that pulls the package in. If no fixed version of it
   exists yet, add a pnpm override under `overrides:` in `pnpm-workspace.yaml`, scoped to that one
   path (`parent>package`), with a comment naming the advisory. Remove the override once upstream
   ships a fix.
3. **Targets**: critical and high within 14 days, moderate within 90 days or the next release,
   low at the next routine update.
4. **Cannot fix yet?** If the advisory does not apply (for example a development server Gluon never
   starts), record why in the issue and keep tracking it. `pnpm audit` has no ignore list here on
   purpose: a high advisory that truly does not apply goes into pnpm's `auditConfig.ignoreGhsas`
   setting, with the reason and a review date in the PR that adds it.
5. If a released Gluon version is affected, publish a GitHub Security Advisory (see SECURITY.md).

Overrides apply inside this repository only. Projects that install Gluon's packages from npm
resolve dependencies themselves, so a fix that matters to them has to come from a dependency
upgrade in a Gluon release. New sites are an exception: `create-gluon-cms` writes the esbuild override
below into them, so change it in `packages/create-gluon-cms/src/create.js` too. The versions a new site
starts with are that package's `devDependencies`.

## Lockfile rules

- `pnpm-lock.yaml` is committed. `pnpm install --frozen-lockfile` fails when it does not match the
  `package.json` files.
- Use the pnpm version in the root `package.json` (`packageManager`); a different major rewrites the
  whole lockfile.
- Change the lockfile only through pnpm (`pnpm install`, `pnpm update`, `pnpm add`), never by hand,
  and commit it together with the `package.json` change that caused it.
- Runtime dependencies of the published packages are pinned to exact versions; development tools
  may use ranges. The lockfile pins everything either way.
- Packages may run install scripts only if listed in `onlyBuiltDependencies` in
  `pnpm-workspace.yaml`. Adding one needs a reason in the PR.

## Current overrides

| Override | Why | Remove when |
|---|---|---|
| `@esbuild-kit/core-utils>esbuild: 0.25.12` | [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99): drizzle-kit 0.31 pulls esbuild 0.18 through `@esbuild-kit/*`. Gluon never starts esbuild's development server; this keeps `pnpm audit` clean. | a stable drizzle-kit drops `@esbuild-kit` (1.0 is in release candidates) |
