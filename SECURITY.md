# Security policy

## Supported versions

Gluon CMS is before 1.0. Security fixes go into the latest release only; there are no backports to
older 0.x versions, so stay on the latest one.

| Version | Supported |
|---|---|
| latest 0.x release, and `main` | yes |
| older 0.x releases | no: upgrade |

This covers the packages in this repository: `gluon-cms`, `create-gluon-cms`, `@gluon-cms/drizzle`,
`@gluon-cms/db-sqlite`, `@gluon-cms/db-postgres`, `@gluon-cms/storage-s3` and `@gluon-cms/payments`. `apps/` holds examples, not supported
software, but reports about them are welcome too.

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a vulnerability.**

Report it privately through GitHub: on the repository's **Security** tab choose **Report a
vulnerability** (GitHub's private vulnerability reporting, which opens a draft security advisory
only the maintainers can see). Include:

- the affected package and version, or commit;
- what an attacker can do, and what they need first (an account, a role, a particular config);
- steps or a proof of concept, ideally against `apps/example` or a minimal `cms.config.js`;
- any fix or mitigation you have in mind.

## What happens next

| | Target |
|---|---|
| Acknowledgement of your report | within 3 business days |
| First assessment (confirmed or not, severity) | within 7 days |
| Fix released, critical or high severity | within 14 days of confirmation |
| Fix released, moderate or low severity | within 90 days, usually the next release |

We keep you informed in the advisory, agree a disclosure date with you, and publish a GitHub
Security Advisory (with a CVE where it applies) once a fix is out. Reporters are credited unless
they would rather not be. If a target slips, we say so in the advisory and explain why.

Vulnerabilities in a dependency should go to that project first; tell us too if Gluon is affected
in a way that needs a change here. How dependency advisories are handled is described in
[docs/dependencies.md](docs/dependencies.md).

## Scope notes

Gluon runs inside your SvelteKit app, so some things are up to the deployment: HTTPS, the reverse
proxy's client address headers, the secrets you set, and who can reach `/admin` before the first
administrator exists. [docs/deployment.md](docs/deployment.md) describes the secure setup; a report
that Gluon makes that setup hard or its defaults unsafe is in scope.
