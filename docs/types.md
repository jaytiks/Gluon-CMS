# Types for your content

`gluon generate:types` writes a type for every collection, global and block in `cms.config.js`.
You get completion and checking in plain JavaScript (through JSDoc) and in TypeScript.

```bash
npx gluon generate:types
```

Run it after changing the config, and commit the file. It reads only the config, not the database,
and leaves the file alone when nothing changed.

## What you get

```js
// With src/lib/cms-types.d.ts in the project, the Local API knows your content:
const { docs } = await cms.find({ collection: 'products' });
docs[0].minerals.calcium;          // number | null
cms.find({ collection: 'product' }); // error: no such collection
```

Name a type in your own code:

```js
/** @type {{ product: import('#lib/cms-types').Product }} */
let { product } = $props();
```

- Names come from the English singular label: `labels: { singular: 'Product' }` → `Product`;
  blocks get `Block` at the end (`HeroBlock`).
- Fields that may be empty are `| null`. Required fields are not; a **draft** can still lack them,
  so check when you read drafts.
- A field with its own `access.read` is optional, because it can be left out.
- Relationships and uploads are `string | Product`: an id, or the entry when `depth` loaded it.
  Check with `typeof value === 'object'`.

## `locals`

Tell SvelteKit what `cms.handle` puts on `locals`:

```ts
// src/app.d.ts
import type { GluonLocals } from 'gluon-cms/types';

declare global {
  namespace App {
    interface Locals extends GluonLocals {}
  }
}
```

## Options

```js
typescript: { outputFile: 'src/lib/cms-types.d.ts', format: 'dts' } // the defaults
```

`format: 'jsdoc'` writes `@typedef`s to a `.js` file (default `src/lib/cms-types.js`) instead. They
can be imported by name, but they cannot type the Local API: only a `.d.ts` file can.
The command line can override both: `--format jsdoc --out src/types.js`.
