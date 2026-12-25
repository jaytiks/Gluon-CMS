/** Uploads of a CMS in a bucket (the fake server). */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { createCMS } from 'gluon-cms';
import { sqliteAdapter } from '@gluon-cms/db-sqlite';
import { s3Storage } from '../src/index.js';
import { startFakeS3 } from './fake-s3.js';
import { png } from './png.js';

/** @type {Awaited<ReturnType<typeof startFakeS3>>} */
let s3;
/** @type {any} */
let cms;
let dir;
const anyone = () => true;

beforeAll(async () => {
  s3 = await startFakeS3();
  dir = await mkdtemp(join(tmpdir(), 'gluon-s3-'));
  cms = await createCMS(
    {
      db: sqliteAdapter({ url: `file:${join(dir, 'cms.db')}`, push: true }),
      upload: {
        storage: s3Storage({
          bucket: s3.bucket,
          endpoint: s3.url,
          prefix: 'site-a',
          credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey }
        })
      },
      collections: [
        {
          slug: 'media',
          access: {
            read: ({ user }) => (user ? true : { alt: { equals: 'public' } }),
            create: anyone,
            update: anyone,
            delete: anyone
          },
          upload: { imageSizes: [{ name: 'thumbnail', width: 20, height: 20 }] },
          fields: [{ name: 'alt', type: 'text' }]
        }
      ]
    },
    { env: {} }
  );
}, 20_000);
afterAll(async () => {
  await cms?.close();
  await s3?.close();
  await rm(dir, { recursive: true, force: true });
});

const get = (url, headers = {}) => cms.rest(new Request(`http://localhost${url}`, { headers }));
const stored = () => [...s3.objects.keys()].sort();
const keysOf = (doc) => [doc.filename, doc.sizes.thumbnail.filename].map((name) => `site-a/media/${name}`).sort();

describe('uploads in a bucket', { timeout: 20_000 }, () => {
  test('upload, serve with ranges and access rules, replace, delete', async () => {
    const doc = await cms.create({ collection: 'media', data: { alt: 'public' }, file: { data: png(64, 32), name: 'Red.png' } });
    expect(doc).toMatchObject({ filename: 'red.png', width: 64, height: 32, url: '/api/media/file/red.png' });
    expect(stored()).toEqual(keysOf(doc));

    const whole = await get(doc.url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('content-type')).toBe('image/png');
    const body = new Uint8Array(await whole.arrayBuffer());
    expect(body.length).toBe(doc.filesize);
    const part = await get(doc.url, { range: 'bytes=1-3' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 1-3/${doc.filesize}`);
    expect(await part.text()).toBe('PNG');
    expect((await get(doc.url, { 'if-none-match': whole.headers.get('etag') })).status).toBe(304);
    expect((await get(doc.sizes.thumbnail.url)).headers.get('content-type')).toBe('image/webp');

    // The same name again gets another one, and only a signed-in user may read it.
    const hidden = await cms.create({ collection: 'media', data: { alt: 'secret' }, file: { data: png(64, 32), name: 'red.png' } });
    expect(hidden.filename).toBe('red-1.png');
    expect((await get(hidden.url)).status).toBe(404);
    await cms.delete({ collection: 'media', id: hidden.id });

    const before = keysOf(doc);
    const replaced = await cms.update({ collection: 'media', id: doc.id, data: {}, file: { data: png(32, 32, [0, 0, 255]), name: 'blue.png' } });
    expect(replaced.filename).toBe('blue.png');
    expect(stored()).toEqual(expect.arrayContaining(keysOf(replaced)));
    for (const key of before) expect(stored()).not.toContain(key);
    expect((await get(doc.url)).status).toBe(404);
    expect((await get(replaced.url)).status).toBe(200);

    await cms.delete({ collection: 'media', id: replaced.id });
    expect(stored()).toEqual([]);
    expect((await get(replaced.url)).status).toBe(404);
  });
});
