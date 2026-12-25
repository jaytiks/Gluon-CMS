# Postgres

Gluon runs the same on SQLite and Postgres: the config, the Local API, the REST API and the admin
panel do not change. The unit test suite runs on both.

```bash
npm install @gluon-cms/db-postgres
```

```js
// cms.config.js
import { postgresAdapter } from '@gluon-cms/db-postgres';

export default defineConfig(({ env }) => ({
  db: postgresAdapter({ url: env.DATABASE_URL, push: env.NODE_ENV !== 'production' }),
  // …
}));
```

## Options

Give exactly one of `url`, `pool` and `pglite`.

| Option | Default | Description |
|---|---|---|
| `url` | — | `postgres://user:password@host:5432/database`. Contains a password: read it from an env variable without the `PUBLIC_` prefix. |
| `pool` | — | A `pg` Pool you made yourself, for example with special TLS settings. |
| `pglite` | — | Run [PGlite](#without-a-server-pglite) instead of a server. |
| `schema` | the connection's, normally `public` | A Postgres schema to keep Gluon's tables in. Made if it does not exist. Lower-case letters, digits and `_`. |
| `max` | `10` | Most connections in the pool. Count them per app server against the server's limit. |
| `push` | off | Development only: follow the config without migrations. |
| `migrationDir` | `./migrations` | Where migrations are. |
| `migrate` | — | `'onStartup'` applies pending migrations when the app starts. |

If the database also holds tables of your own, give Gluon its own `schema`. Push refuses a schema
with tables it did not create, and **`migrate:fresh` deletes every table in the schema**, yours too.

## Without a server: PGlite

[PGlite](https://pglite.dev) is Postgres compiled to WebAssembly, running inside your app. It is
handy for developing against Postgres without installing it:

```bash
npm install --save-dev @electric-sql/pglite
```

```js
db: postgresAdapter({ pglite: './.data/pg', push: true })   // a folder, or `true` for in memory
```

It has one connection and one process, so use a real server in production.

## How content is stored

As on SQLite (see [architecture.md](architecture.md#4-database-schema-generation-and-migrations)),
with Postgres types: `jsonb` for arrays, blocks and rich text, `boolean`, `double precision` for
numbers, and `timestamp(3) with time zone` for dates. The API always gives dates as ISO strings.

**Long names.** Postgres cuts names after 63 bytes. Gluon refuses a config whose table or column
names would be longer, and says which; index names are shortened safely.

## Migrations

The commands are the same. `migrate:create` writes SQL for the database your config is using, so
SQLite migrations do not run on Postgres: see [deployment.md](deployment.md#migrations).

Changing a field's type (say, text to number) converts the stored values
(`ALTER COLUMN … USING …`). If one cannot be converted, the migration fails and changes nothing.
