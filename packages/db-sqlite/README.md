# @gluon-cms/db-sqlite

The SQLite database adapter for [Gluon CMS](https://www.npmjs.com/package/gluon-cms), using libSQL.

```bash
npm install gluon-cms @gluon-cms/db-sqlite
```

```js
// cms.config.js
import { defineConfig } from 'gluon-cms';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';

export default defineConfig(({ env }) => ({
  // …secret, collections
  db: sqliteAdapter({
    url: env.DATABASE_URL ?? 'file:./data/cms.db',
    push: env.NODE_ENV !== 'production'
  })
}));
```

## Options

| Option         | Default        | Description                                                         |
| -------------- | -------------- | ------------------------------------------------------------------- |
| `url`          | required       | `file:./data/cms.db`, or `:memory:` for tests.                      |
| `authToken`    | —              | For a remote libSQL or Turso database.                              |
| `push`         | off            | Development only: follow the config without migrations.             |
| `migrationDir` | `./migrations` | Where migrations are.                                               |
| `migrate`      | —              | `'onStartup'` applies pending migrations when the app starts.       |
| `busyTimeout`  | `5000`         | Milliseconds a write waits for another transaction before it fails. |

In production, leave `push` off and run `npx gluon migrate`.

Documentation: [getting started](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/getting-started.md),
[deployment](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/deployment.md).

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
