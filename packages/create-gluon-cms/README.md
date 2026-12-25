# create-gluon-cms

Create a SvelteKit site with [Gluon CMS](https://www.npmjs.com/package/gluon-cms): public pages, an
admin panel and a REST API in one app.

```bash
npm create gluon-cms
# or
pnpm create gluon-cms
```

It asks for the folder, the site's name, its languages and the database:

```
Which database should it use?
  1) SQLite    one file, nothing to install; for a site on one server
  2) Postgres  needs a Postgres server; for serverless hosts or several servers
Choose 1-2 (1):
```

Then it writes the site, with a development `.env`, and prints the commands to run next. It installs
nothing by itself. Gluon does not copy content between databases, so choose before you add content.

The first content is in the default language only. Pages in the other languages, such as `/ar`, show
"not found" until you translate and publish them in the admin panel.

## Options

It asks only for what you leave out. With npm, put `--` before the options:
`npm create gluon-cms acme -- --db postgres`.

| Option              | Default              | Description                                             |
| ------------------- | -------------------- | ------------------------------------------------------- |
| `[folder]`          | asked                | Where the site goes. Its name becomes the package name. |
| `--name <name>`     | from the folder      | The site's name, as visitors see it.                    |
| `--locales <codes>` | `en`                 | Language codes, the default first, such as `en,ar`.     |
| `--db <database>`   | `sqlite`             | `sqlite` or `postgres`.                                 |
| `--email <email>`   | `admin@example.test` | The first administrator. The password is in `.env`.     |
| `-y`, `--yes`       |                      | Ask nothing: use the defaults for what you leave out.   |

Without a terminal, for example in CI, it asks nothing either.

Documentation: [getting started](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/getting-started.md),
[Postgres](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/postgres.md).

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
