# @gluon-cms/db-postgres

The Postgres database adapter for [Gluon CMS](https://www.npmjs.com/package/gluon-cms), using
node-postgres.

```bash
npm install gluon-cms @gluon-cms/db-postgres
```

```js
// cms.config.js
import { defineConfig } from 'gluon-cms';
import { postgresAdapter } from '@gluon-cms/db-postgres';

export default defineConfig(({ env }) => ({
  // …secret, collections
  db: postgresAdapter({ url: env.DATABASE_URL, push: env.NODE_ENV !== 'production' })
}));
```

## Options

Give exactly one of `url`, `pool` and `pglite`.

| Option         | Default           | Description                                                                                                                                          |
| -------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`          | —                 | `postgres://user:password@host:5432/database`. Read it from a private env variable.                                                                  |
| `pool`         | —                 | A `pg` Pool you made yourself.                                                                                                                       |
| `pglite`       | —                 | Run [PGlite](https://pglite.dev) instead of a server: a folder, or `true` for in memory. Development only; install `@electric-sql/pglite` to use it. |
| `schema`       | normally `public` | The Postgres schema for Gluon's tables. Made if it does not exist.                                                                                   |
| `max`          | `10`              | Most connections in the pool.                                                                                                                        |
| `push`         | off               | Development only: follow the config without migrations.                                                                                              |
| `migrationDir` | `./migrations`    | Where migrations are.                                                                                                                                |
| `migrate`      | —                 | `'onStartup'` applies pending migrations when the app starts.                                                                                        |

If the database also holds tables of your own, give Gluon its own `schema`: `gluon migrate:fresh`
deletes every table in the schema, yours too.

Documentation: [Postgres](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/postgres.md),
[deployment](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/deployment.md).

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
