# @gluon-cms/storage-s3

Keeps the uploaded files of [Gluon CMS](https://www.npmjs.com/package/gluon-cms) in Amazon S3,
Cloudflare R2, MinIO or another service with the same API. No dependencies; no database change.

```js
import { defineConfig } from 'gluon-cms';
import { s3Storage } from '@gluon-cms/storage-s3';

export default defineConfig(({ env }) => ({
  // …database, secret, collections
  upload: {
    storage: s3Storage({
      bucket: env.S3_BUCKET,
      region: 'eu-central-1',
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
    })
  }
}));
```

For another provider, add `endpoint`. Then run `pnpm exec gluon uploads:check`.

The bucket can stay private: Gluon serves the files and applies read access. With `publicURL` files
are linked straight to the bucket or a CDN, without access checks.

Documentation:

- [Options, providers, permissions](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/media.md#s3-compatible-storage)
- [Backups, restoring, and moving a site from disk to a bucket](https://github.com/jaytiks/Gluon-CMS/blob/main/docs/deployment.md#backups)

## Tests

```bash
pnpm exec vitest run packages/storage-s3
```

The tests run against a fake S3 server (`test/fake-s3.js`). With `GLUON_TEST_S3_ENDPOINT`,
`GLUON_TEST_S3_BUCKET`, `GLUON_TEST_S3_ACCESS_KEY_ID`, `GLUON_TEST_S3_SECRET_ACCESS_KEY` and
`GLUON_TEST_S3_REGION` the same suite also runs against a real service. Use a test bucket.

## Licence

[MIT](https://github.com/jaytiks/Gluon-CMS/blob/main/LICENSE)
