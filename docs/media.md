# Media: upload collections

An **upload collection** stores one file per document, with the document's own fields beside
it (alt text, credit…). Images get resized versions for responsive `srcset`s and a focal point
that decides how they are cropped. Upload fields and rich text point at these documents.

```js
{
  slug: 'media',
  access: { read: () => true, create: isEditor, update: isEditor, delete: isEditor },
  upload: {
    mimeTypes: ['image/*', 'application/pdf'],   // default: JPEG, PNG, GIF, WebP, AVIF
    maxFileSize: 20 * 1024 * 1024,               // bytes (default: the site-wide value, 20 MB)
    imageSizes: [
      { name: 'thumbnail', width: 400, height: 300 },  // cropped to exactly 400 × 300
      { name: 'medium', width: 960 },                  // 960 wide, height follows
      { name: 'large', width: 1920 }
    ],
    format: 'webp',        // resized versions: 'webp' (default), 'avif', 'jpeg', 'png' or 'original'
    focalPoint: true,      // default true
    folders: true,         // sort the files into folders (default false; needs a migration)
    placeholder: true      // a tiny blurred preview as a data URL (default true)
  },
  fields: [{ name: 'alt', type: 'text', required: true, localized: true }]
}
```

`upload: true` uses every default.

## What a document holds

Gluon adds these fields; they are set from the file and cannot be written directly:

| Field | |
|---|---|
| `filename` | `bottle-shot.png`: a safe version of the uploaded name, made unique (`bottle-shot-1.png`). Unique. |
| `mimeType`, `filesize` | From the file's content (not its name or what the browser claimed). |
| `width`, `height` | Images only, upright (after EXIF rotation). |
| `sizes` | `{ thumbnail: { filename, width, height, mimeType, filesize, url }, … }` |
| `placeholder` | A 16-pixel WebP data URL, for a blurred preview while the image loads. |
| `focalX`, `focalY` | 0–100, percent from the left and top (default 50). These *can* be written. |
| `url` | Added when reading: where the file is served (not stored). |

`useAsTitle` defaults to `filename`. Searching, filtering and sorting work on these fields like
any other.

## Uploading

**Admin panel:** the collection's edit page has a file chooser (and drop zone), a preview, and
the focal point: click the image, or use the two sliders (arrow keys; Home and End for the
edges). Choosing a new file replaces the old one when you save; the old files are deleted.
The list view shows a grid of thumbnails, or a table.

**Local API:** pass `file` with `create` (required) or `update` (replaces the file):

```js
import { readFile } from 'node:fs/promises';

await cms.create({
  collection: 'media',
  data: { alt: 'A bottle on a table' },
  file: { data: await readFile('bottle.jpg'), name: 'bottle.jpg' }  // or a File / Blob
});
```

**REST API:** `POST /api/media` (or `PATCH /api/media/:id`) as `multipart/form-data`, with the
file in a `file` part and the other fields as JSON in a `_payload` part:

```bash
curl -X POST https://example.com/api/media \
  -H "Authorization: users API-Key $KEY" \
  -F "file=@bottle.jpg" -F '_payload={"alt":"A bottle on a table"}'
```

Moving the focal point (`data: { focalX: 30 }`) re-crops only the sizes with both a width and a
height. Their file names change (they contain a hash of the content), so cached copies never go
stale.

## What happens to a file

1. **Checks.** The type is read from the file's first bytes; a file whose content is not one of
   the collection's `mimeTypes` is refused, whatever its name. Then the size, and for images the
   pixel count (`maxPixels`, default 100 million, which stops "decompression bombs").
2. **Cleaning (images, with sharp).** The image is turned upright and re-encoded, which removes
   metadata such as GPS location and camera details. GIFs are kept as uploaded (they carry no
   such metadata, and re-encoding would lose quality).
3. **Resizing.** Each size in `imageSizes` with a width and height is cropped around the focal
   point; a size with only a width or height keeps the proportions. Images are never enlarged:
   a size larger than the original is skipped.
4. **Storing.** The original and its sizes are written to storage before the database write. If
   saving the document fails (validation, a hook, the database), the files are deleted again.
   When a document is deleted permanently, or its file replaced, the old files are deleted after
   the change is committed. With [`trash`](config.md#trash), deleting keeps the files (they are no
   longer served) until the document is deleted permanently.

### Accepted types

Only types Gluon can recognise from their content: JPEG, PNG, GIF, WebP, AVIF, SVG and PDF.
`'image/*'` means the bitmap types (not SVG). **SVG** must be listed explicitly
(`'image/svg+xml'`) because SVG files can contain scripts; Gluon serves them with a
`Content-Security-Policy` that blocks scripts, and does not resize them.

### sharp

Resizing and cleaning use [sharp](https://sharp.pixelplumbing.com), an optional dependency:
install it in your site (`npm install sharp`). Without it, files are checked and stored as
uploaded (with metadata), no sizes are made, and Gluon logs a warning once. sharp works on Node
and on Bun.

## Serving files

Files are served from `GET /api/<collection>/file/<filename>` (resized versions too), through the
REST API you mounted:

- Only to people who may **read** the document; others get `404`, so file names are not
  confirmed. For public images, give the collection `read: () => true`.
- With `ETag`, `Last-Modified` and `Range` support (video and PDF viewers ask for ranges).
- Resized versions are cached for a year (`immutable`), originals for an hour; files that are not
  public are never stored by shared caches.
- Images are shown inline; other files are downloaded (`Content-Disposition: attachment`).
  Every response has `X-Content-Type-Options: nosniff`.

## Trash

With [`trash: true`](config.md#trash) on an upload collection, a deleted file can be restored. While
it is in the trash its document and files are kept, `/api/<collection>/file/<filename>` answers
`404`, its file name stays reserved, and pages that link to it behave as if the reader may not see
it. A storage adapter with [`publicURL`](#private-or-public) links files straight to storage: Gluon
cannot stop those addresses from working until the document is deleted permanently.

## Folders

With `upload: { folders: true }`, editors sort a collection's files into folders, and folders into
folders. A folder is a record in the database, not a place in storage: moving a file never changes its
address.

**Turning it on** adds a table for the folders and a column for the file's folder, so create a
migration: `gluon migrate:create media_folders`, then `gluon migrate`. The files you have start at the
top level. The collection must not have a field of its own called `folder`, and no other collection may
be called `<slug>-folders`.

What editors see is described in [admin.md](admin.md#media-folders).

### Rules

- Two folders in the same place cannot have the same name; capitals do not count as a difference.
- A folder cannot be moved into itself or into a folder inside it.
- Folders go at most 10 levels deep. A name has at most 100 characters.

### Deleting a folder deletes its files

Deleting a folder also deletes the folders in it, at every level, and **all their files**. The panel
always asks first and says how many. Either everything is deleted or nothing: if the user may not delete
one of the files, or a hook refuses, nothing is.

| The collection has | The files |
|---|---|
| [`trash`](config.md#trash) | go to the trash and can be restored |
| no `trash` | are deleted permanently, and links to them are cleared |

Folders themselves do not go to the trash. A file restored after its folder was deleted comes back at
the **top level**. A file that was in the trash already stays there.

### Who may do what

| Action | Needs, on the upload collection |
|---|---|
| See the folders | `read`, and also use of the admin panel or `update` |
| Create, rename or move a folder | `update` (see below) |
| Move files | `update` on each file |
| Delete a folder | `update`, and `delete` on each file in it |

- **A rule for some files only.** When `update` returns a condition, such as "your own files", people who
  use the admin panel may work with folders, and the condition applies to each file. Other accounts, such as
  customers, may not see or change folders: for them `update` must return `true`.
- **Folder names are not public.** Visitors and customers cannot list folders, even when anyone may read
  the files. A file's `folder` is always only an id, whatever the `depth`.
- **Folders do not control access.** Putting a file in a folder does not hide it from anyone who may read
  the collection.

### From code

The folders of `media` are the collection `media-folders`, with the fields `name` and `parent` (empty at
the top level). A file has a field `folder`.

```js
const folder = await cms.create({ collection: 'media-folders', data: { name: '2026', parent: campaigns.id }, user });
await cms.update({ collection: 'media', id, data: { folder: folder.id }, user });
await cms.find({ collection: 'media', where: { folder: { equals: folder.id } }, user });   // directly in it
await cms.find({ collection: 'media', where: { folder: { exists: false } }, user });       // at the top level

// Not empty: say how much you expect to delete, at every level.
await cms.delete({ collection: 'media-folders', id: folder.id, contents: { folders: 2, files: 34 }, user });
```

If `contents` is missing or no longer right, nothing is deleted: the call throws `FolderNotEmpty` (status
409), whose `contents` has the current totals. This also holds with `overrideAccess`. In the REST API the
totals go in the address:

```
DELETE /api/media-folders/:id?folders=2&files=34
```

A refusal is a `409` with `code: "folder_not_empty"` and `contents: { folders, files }` in the error. Hooks
and the audit log see each file and each folder as a delete of its own.

## Showing images on the site

```svelte
<script>
  import { Image } from 'gluon-cms/components';
  let { data } = $props();
</script>

<Image media={data.page.hero} sizes="(min-width: 60rem) 50vw, 100vw" class="hero" />
```

`Image` writes `src`, a `srcset` of the resized versions that have the original's shape (cropped
sizes are left out of it), `width` and `height` (no layout shift), the document's `alt` (or the
`alt` you pass, e.g. `alt=""` for decorative images), `loading="lazy"` and the focal point as
`object-position`, so CSS crops (`object-fit: cover`) keep the important part in view. `size="thumbnail"`
uses one named size instead. The populated document needs `depth: 1` or more in your `load`.

Outside Svelte, `srcset(media)` from `gluon-cms/client` gives the same `srcset`.

## Site-wide options

```js
upload: {
  storage: localDiskStorage({ dir: 'uploads' }),  // default
  maxFileSize: 20 * 1024 * 1024,
  maxPixels: 100_000_000
}
```

`storage` is where the files go. A collection can name its own in its `upload` options.

## Choosing a storage

| | `localDiskStorage` (default) | `s3Storage` |
|---|---|---|
| Files are | in a folder on the server | in a bucket |
| Fits | one server with a disk that survives deploys | several servers, or hosts whose disk is emptied |
| Package | `gluon-cms` | `@gluon-cms/storage-s3` |

Changing the storage does not move the files that are already there: see
[Moving from disk to a bucket](deployment.md#moving-an-existing-site-from-disk-to-a-bucket).

`localDiskStorage({ dir })` keeps files in a folder, one sub-folder per collection
(`uploads/media/…`). It never overwrites a file.

## S3-compatible storage

`@gluon-cms/storage-s3` keeps files in Amazon S3, or in a service with the same API, such as
Cloudflare R2 or MinIO. It has no dependencies and needs no migration. Objects are named
`<prefix>/<collection>/<filename>`.

```js
import { s3Storage } from '@gluon-cms/storage-s3';

export default defineConfig(({ env }) => ({
  // …
  upload: {
    storage: s3Storage({
      bucket: env.S3_BUCKET,
      region: 'eu-central-1',
      credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
    })
  }
}));
```

Then check that the bucket and the key work, before anyone uploads:

```bash
pnpm exec gluon uploads:check
```

| Option | Default | |
|---|---|---|
| `bucket` | required | The bucket's name. It must exist. |
| `region` | `'us-east-1'` | The bucket's region. `'auto'` for Cloudflare R2. |
| `endpoint` | `https://s3.<region>.amazonaws.com` | The origin of another provider: scheme, host and port only, without path, query or credentials. |
| `credentials` | required | `{ accessKeyId, secretAccessKey, sessionToken? }`, or an async function that returns the same, plus an optional `expiration` (a `Date` or an ISO string). The result of the function is kept until 5 minutes before its `expiration`, or without one until the service rejects it. |
| `prefix` | `''` | A folder in the bucket, such as `'site-a'`. |
| `forcePathStyle` | `true` with `endpoint` or a bucket name with dots, else `false` | `true`: the bucket is in the path (`https://host/bucket/key`). `false`: it is in the host name. |
| `publicURL` | none | Base address of a public bucket or CDN. Files are linked there, [without access checks](#private-or-public). |
| `publicURLIncludesPrefix` | `true` | Whether the address appended to `publicURL` includes `prefix`. Set `false` when the CDN already points into that folder. |
| `conditionalWrites` | `true` | Writes carry `If-None-Match: *`, so the service refuses to overwrite a file. `false` for a service that does not support it: Gluon then checks first and writes afterwards, so two writes of one name at the same moment could overwrite each other. |
| `timeout` | `30000` | Milliseconds to wait for an answer, per attempt. |
| `allowInsecureHTTP` | `false` | An `http:` endpoint is refused unless it is on the same machine (`localhost`, `127.0.0.1`), or this is `true`. |

A wrong type or an unknown option is an error at once. A **missing** `bucket` or credential is not,
so that a site can be built without secrets; it is reported when the CMS opens the database, and
by the first request.

Requests that fail for a passing reason (network errors, timeouts, 429, 500, 502, 503, 504, a
conflicting write) are made up to three times. Error messages never contain keys, tokens or signed
headers.

### Amazon S3

No `endpoint`. Keep **Block Public Access** on unless you use `publicURL`.

```js
s3Storage({
  bucket: 'example-site-uploads',
  region: 'eu-central-1',
  credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY }
})
```

With temporary credentials (a role), pass a function, so that they are renewed:

```js
credentials: async () => {
  const { accessKeyId, secretAccessKey, sessionToken, expiration } = await yourCredentialSource();
  return { accessKeyId, secretAccessKey, sessionToken, expiration };
}
```

Gluon does not read AWS's configuration files or ask an instance for its role by itself.

### Cloudflare R2

```js
s3Storage({
  bucket: 'example-site-uploads',
  region: 'auto',
  endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY }
})
```

The key is an R2 API token that may read and write objects in the bucket. Run `gluon uploads:check`:
if it reports that conditional writes are not supported, set `conditionalWrites: false`.

### MinIO

```js
s3Storage({
  bucket: 'example-site-uploads',
  endpoint: 'https://minio.example.com',   // http://127.0.0.1:9000 on your own machine
  credentials: { accessKeyId: env.MINIO_ACCESS_KEY, secretAccessKey: env.MINIO_SECRET_KEY }
})
```

Support for conditional writes depends on the MinIO release, so run `gluon uploads:check`, also
after an upgrade or a downgrade. For any other S3-compatible service do the same: the check tells
you what works.

### What the key needs

| Permission | On | Used for |
|---|---|---|
| `s3:GetObject` | the files (`bucket/prefix/*`) | serving and backing up files |
| `s3:PutObject` | the files | uploads, `restore`, `uploads:import` |
| `s3:DeleteObject` | the files | permanent deletion and replaced files |
| `s3:ListBucket` | the bucket | backups, and telling a missing file from a forbidden one |

`s3:ListBucket` is needed: without it Amazon S3 answers `403` instead of `404` for a file that does
not exist, which Gluon reports as an error, and backups cannot list the files. An IAM policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::example-site-uploads" },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::example-site-uploads/*"
    }
  ]
}
```

With a `prefix`, the second resource can be `arn:aws:s3:::example-site-uploads/site-a/*`.
`ListBucket` as written shows the names of everything in the bucket, so give the site a bucket of
its own if that matters.

### Private or public

**Private** is the default. The bucket needs no public access, and files are [served by
Gluon](#serving-files) as from disk: read access applies, others get `404`, files in the trash are
not served, and SVGs are sandboxed. Every download passes through your server.

**With `publicURL`** pages link straight to a public bucket or a CDN in front of it, and the files
do not pass through the app:

```js
publicURL: 'https://files.example.com'
```

There are then **no access checks**. Anyone who has the address can open the file: whatever the
collection's `read` access says, and also while the document is in the trash, until it is deleted
permanently (a CDN may keep a copy for longer). Use it only for files that are public anyway.

- Gluon does not make the bucket public. Set that up at your provider.
- Gluon's response headers do not apply. With `publicURL`, each object is stored with a content
  type, `Cache-Control` (a year for resized versions, an hour for originals) and
  `Content-Disposition: attachment` for anything but images, and for SVG.
- Files stored before you set `publicURL` have no `Cache-Control`. Files copied into the bucket with
  another tool may also lack `Content-Disposition`; an SVG without it opens as a page on the
  storage's address, with any script in it. `gluon uploads:import` sets it.
- With a Content Security Policy, [allow the address in `img-src`](deployment.md#content-security-policy-with-publicurl).

## Writing a storage adapter

A storage adapter is an object. Keys are always `<collection>/<filename>`.

| Member | Needed | |
|---|---|---|
| `name` | yes | A short name, such as `'s3'`. |
| `put({ key, body, contentType, cacheControl?, contentDisposition?, overwrite? })` | yes | Store a file (`body` is bytes). If the key is taken, throw an error with `code: 'EEXIST'`, unless `overwrite` is `true` (only `gluon restore --force` sets it). `cacheControl` and `contentDisposition` matter only to storage that serves files itself. |
| `get(key, range?)` | yes | `range` is `{ start, end }`, both inclusive. Returns `null` for a missing file, else `{ body, size, totalSize, etag, lastModified }`: `body` is a web `ReadableStream`, `size` its length (that of the range), `totalSize` that of the whole file; `etag` and `lastModified` (a `Date`) may be `null`. |
| `has(key)` | yes | Whether the file exists. |
| `delete(key)` | yes | No error if the file is not there. |
| `publicURL(key)` | no | An address that serves the file without the app, or `null`. Files are then linked there. |
| `stat(key)` | no | `{ totalSize, etag, lastModified }` or `null`, without the body. Saves reads when serving. |
| `list({ prefix })` | no | An async iterable of `{ key, size }` for every key that starts with `prefix`. Without it, `gluon backup` leaves this storage's files out and says so. A storage with `list` must also support `overwrite` in `put`, for `gluon restore --force`. |
| `location` | no | A string that names the place without any secret, such as `'s3:https://host/bucket/prefix'`. |
| `prepare()` | no | Throw an `Error` when settings are missing. No network. Called when the running site opens the database (not while building), and by `uploads:check` and `uploads:import`. |

Collections whose storages have the same `location` are treated as one storage by backups and
`uploads:check`. Do not name your adapter `local-disk`.

`gluon uploads:check` tries `put`, reading, the refusal of a second write, `list` and `delete`
against the configured storage.

## Deploying

- **Back up the files with the database**: one without the other loses files or leaves orphans.
  `gluon backup` does both, for a bucket too (see [Backups](deployment.md#backups)).
- **Request size.** With `adapter-node`, SvelteKit refuses request bodies over 512 KB unless you
  set `BODY_SIZE_LIMIT` (e.g. `BODY_SIZE_LIMIT=25M`). Uploads from the admin panel go through
  SvelteKit, so set it a little above your largest `maxFileSize`. A reverse proxy in front
  (nginx's `client_max_body_size`) needs the same. This holds for a bucket too: files are uploaded
  to the app, which puts them in the bucket.
- **Serverless hosts** have no lasting disk: use [`s3Storage`](#s3-compatible-storage) there.
