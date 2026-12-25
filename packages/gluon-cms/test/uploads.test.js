import { describe, test, expect, afterEach, beforeEach } from 'vitest';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createCMS, localDiskStorage, ValidationError } from '../src/index.js';
import { testAdapter } from './fixtures.js';
import { sniff } from '../src/uploads/sniff.js';
import { safeStem } from '../src/uploads/files.js';

/** @type {any} */
let cms;
let dir;
const anyone = () => true;
const isEditor = ({ user }) => Boolean(user?.roles?.includes('editor'));

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gluon-uploads-'));
});
afterEach(async () => {
  await cms?.close();
  cms = null;
  await rm(dir, { recursive: true, force: true });
});

async function setup({ media = {}, mediaAccess = { read: anyone, create: anyone, update: anyone, delete: anyone }, extra = [] } = {}) {
  cms = await createCMS(
    {
      db: testAdapter(),
      upload: { storage: localDiskStorage({ dir }) },
      collections: [
        {
          slug: 'media',
          access: mediaAccess,
          upload: {
            imageSizes: [
              { name: 'thumbnail', width: 100, height: 100 },
              { name: 'small', width: 300 },
              { name: 'huge', width: 5000 }
            ],
            ...media
          },
          fields: [{ name: 'alt', type: 'text', required: true }]
        },
        {
          slug: 'posts',
          access: { read: anyone, create: anyone, update: anyone, delete: anyone },
          fields: [
            { name: 'title', type: 'text' },
            { name: 'image', type: 'upload', relationTo: 'media' }
          ]
        },
        ...extra
      ]
    },
    { env: {} }
  );
}

/** A real PNG with a coloured left half, so crops can be checked. */
async function png(width = 800, height = 400) {
  const left = await sharp({ create: { width: width / 2, height, channels: 3, background: '#ff0000' } }).png().toBuffer();
  return sharp({ create: { width, height, channels: 3, background: '#0000ff' } })
    .composite([{ input: left, left: 0, top: 0 }])
    .png()
    .toBuffer();
}

async function jpegWithGps() {
  return sharp({ create: { width: 64, height: 48, channels: 3, background: '#888' } })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExifMerge({ IFD0: { Make: 'TestCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
    .toBuffer();
}

const files = () => readdir(join(dir, 'media')).catch(() => []);

describe('file types', () => {
  test('identified from content, not the name', async () => {
    expect(sniff(await png(4, 4))?.mime).toBe('image/png');
    expect(sniff(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).webp().toBuffer())?.mime).toBe('image/webp');
    expect(sniff(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).avif().toBuffer())?.mime).toBe('image/avif');
    expect(sniff(await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).gif().toBuffer())?.mime).toBe('image/gif');
    expect(sniff(new TextEncoder().encode('%PDF-1.7\n'))?.mime).toBe('application/pdf');
    expect(sniff(new TextEncoder().encode('<?xml version="1.0"?>\n<!-- x -->\n<svg xmlns="http://www.w3.org/2000/svg"/>'))?.mime).toBe('image/svg+xml');
    expect(sniff(new TextEncoder().encode('<html><script>alert(1)</script>'))).toBeNull();
    expect(sniff(new TextEncoder().encode('MZ\x90\x00'))).toBeNull();
  });

  test('safe, readable file names', () => {
    expect(safeStem('Été 2026 (final).JPG')).toBe('ete-2026-final');
    expect(safeStem('../../etc/passwd')).toBe('passwd');
    expect(safeStem('C:\\Users\\me\\photo.png')).toBe('photo');
    expect(safeStem('صورة.png')).toBe('file');
    expect(safeStem('.htaccess')).toBe('file');
  });
});

describe('config', () => {
  test('upload options are checked', async () => {
    await expect(setup({ media: { mimeTypes: ['text/html'] } })).rejects.toThrow(/cannot recognise text\/html/);
    await expect(setup({ media: { imageSizes: [{ name: 'a' }] } })).rejects.toThrow(/needs a width, a height or both/);
    await expect(setup({ media: { format: 'bmp' } })).rejects.toThrow(/format must be one of/);
    await expect(
      setup({ extra: [{ slug: 'docs', upload: true, fields: [{ name: 'filename', type: 'text' }] }] })
    ).rejects.toThrow(/"filename" is reserved in upload collections/);
  });
});

describe('uploading', () => {
  test('stores the original and resized versions, and serves them', async () => {
    await setup();
    const doc = await cms.create({ collection: 'media', data: { alt: 'Bottle' }, file: { data: await png(), name: 'My Bottle.PNG' } });
    expect(doc).toMatchObject({ filename: 'my-bottle.png', mimeType: 'image/png', width: 800, height: 400, focalX: 50, focalY: 50 });
    expect(doc.url).toBe('/api/media/file/my-bottle.png');
    expect(doc.placeholder).toMatch(/^data:image\/webp;base64,/);
    expect(Object.keys(doc.sizes).sort()).toEqual(['small', 'thumbnail']); // never enlarged
    expect(doc.sizes.thumbnail).toMatchObject({ width: 100, height: 100, mimeType: 'image/webp' });
    expect(doc.sizes.thumbnail.filename).toMatch(/^my-bottle-thumbnail-[0-9a-f]{8}\.webp$/);
    expect(doc.sizes.small).toMatchObject({ width: 300, height: 150 });
    expect((await files()).sort()).toEqual([doc.filename, doc.sizes.small.filename, doc.sizes.thumbnail.filename].sort());

    // Same name again: a new unique name.
    const again = await cms.create({ collection: 'media', data: { alt: 'Again' }, file: { data: await png(), name: 'my-bottle.png' } });
    expect(again.filename).toBe('my-bottle-1.png');

    // Served through the REST API.
    const res = await cms.rest(new Request(`http://localhost${doc.url}`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await res.arrayBuffer()).byteLength).toBe(doc.filesize);
    const size = await cms.rest(new Request(`http://localhost${doc.sizes.thumbnail.url}`));
    expect(size.headers.get('cache-control')).toContain('immutable');
    expect(size.headers.get('content-type')).toBe('image/webp');

    // Ranges and conditional requests.
    const part = await cms.rest(new Request(`http://localhost${doc.url}`, { headers: { range: 'bytes=0-9' } }));
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-9/${doc.filesize}`);
    expect((await part.arrayBuffer()).byteLength).toBe(10);
    const etag = res.headers.get('etag');
    const cached = await cms.rest(new Request(`http://localhost${doc.url}`, { headers: { 'if-none-match': etag } }));
    expect(cached.status).toBe(304);
    expect((await cms.rest(new Request(`http://localhost/api/media/file/nope.png`))).status).toBe(404);
    expect((await cms.rest(new Request(`http://localhost/api/media/file/..%2F..%2Fsecret`))).status).toBe(404);
  });

  test('metadata such as GPS is removed and the image is turned upright', async () => {
    await setup();
    const doc = await cms.create({ collection: 'media', data: { alt: 'Photo' }, file: { data: await jpegWithGps(), name: 'IMG_0001.jpg' } });
    expect(doc).toMatchObject({ filename: 'img-0001.jpg', width: 48, height: 64 });
    const res = await cms.rest(new Request(`http://localhost${doc.url}`));
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation ?? 1).toBe(1);
    expect([meta.width, meta.height]).toEqual([48, 64]);
  });

  test('refuses files by content, size and pixel count', async () => {
    await setup({ media: { maxFileSize: 5000 } });
    const html = { data: new TextEncoder().encode('<html><body>hi</body></html>'), name: 'photo.png' };
    const err = await cms.create({ collection: 'media', data: { alt: 'x' }, file: html }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.errors[0]).toMatchObject({ path: 'file', message: expect.stringMatching(/not allowed\. Allowed: JPEG, PNG, GIF, WebP, AVIF/) });

    const big = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: await png(2000, 2000), name: 'a.png' } }).catch((e) => e);
    expect(big.errors[0].message).toMatch(/too large/);

    const missing = await cms.create({ collection: 'media', data: { alt: 'x' } }).catch((e) => e);
    expect(missing.errors[0]).toEqual({ path: 'file', message: 'Choose a file to upload.' });
    expect(await files()).toEqual([]);
  });

  test('too many pixels (decompression bombs) are refused', async () => {
    await setup({ media: { maxPixels: 1000 } });
    const err = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: await png(100, 100), name: 'a.png' } }).catch((e) => e);
    expect(err.errors[0].message).toBe('The image has too many pixels.');
  });

  test('files are removed when the database write fails', async () => {
    await setup();
    const err = await cms.create({ collection: 'media', data: {}, file: { data: await png(), name: 'a.png' } }).catch((e) => e);
    expect(err.errors.map((e) => e.path)).toEqual(['alt']);
    expect(await files()).toEqual([]);
  });

  test('upload fields cannot be written directly', async () => {
    await setup();
    const doc = await cms.create({
      collection: 'media',
      data: { alt: 'x', filename: '../../evil.sh', mimeType: 'text/html', width: 1 },
      file: { data: await png(), name: 'a.png' }
    });
    expect(doc).toMatchObject({ filename: 'a.png', mimeType: 'image/png', width: 800 });
  });

  test('moving the focal point re-crops cropped sizes only; replacing the file removes the old ones', async () => {
    await setup();
    const doc = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: await png(), name: 'a.png' } });
    const before = await files();
    const thumb = async (d) => {
      const res = await cms.rest(new Request(`http://localhost${d.sizes.thumbnail.url}`));
      const { data } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
      return data[0] > data[2] ? 'red' : 'blue';
    };
    expect(await thumb(doc)).toBe('red'); // centre of an 800×400 image, scaled to 200×100, cropped to 100: the middle — left of centre is red
    const left = await cms.update({ collection: 'media', id: doc.id, data: { focalX: 100 } });
    expect(left.sizes.small.filename).toBe(doc.sizes.small.filename);
    expect(left.sizes.thumbnail.filename).not.toBe(doc.sizes.thumbnail.filename);
    expect(await thumb(left)).toBe('blue');
    const after = await files();
    expect(after).not.toContain(doc.sizes.thumbnail.filename);
    expect(after).toHaveLength(before.length);

    const replaced = await cms.update({ collection: 'media', id: doc.id, data: {}, file: { data: await png(400, 400), name: 'b.png' } });
    expect(replaced).toMatchObject({ filename: 'b.png', width: 400, height: 400 });
    expect((await files()).sort()).toEqual([replaced.filename, replaced.sizes.small.filename, replaced.sizes.thumbnail.filename].sort());
  });

  test('deleting removes the files and clears references', async () => {
    await setup();
    const doc = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: await png(), name: 'a.png' } });
    const post = await cms.create({ collection: 'posts', data: { title: 'P', image: doc.id } });
    expect((await cms.findByID({ collection: 'posts', id: post.id, depth: 1 })).image.url).toBe(doc.url);
    await cms.delete({ collection: 'media', id: doc.id });
    expect(await files()).toEqual([]);
    expect((await cms.findByID({ collection: 'posts', id: post.id })).image).toBeNull();
  });

  test('files follow read access', async () => {
    await setup({ mediaAccess: { read: isEditor, create: anyone, update: anyone, delete: anyone } });
    const doc = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: await png(), name: 'secret.png' }, overrideAccess: true });
    expect((await cms.rest(new Request('http://localhost/api/media/file/secret.png'))).status).toBe(404);
    expect((await cms.rest(new Request(`http://localhost/api/media/file/${doc.sizes.small.filename}`))).status).toBe(404);
  });

  test('without a file type allowlist entry, SVG is refused; when allowed it is sandboxed', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    await setup();
    expect((await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: svg, name: 'a.svg' } }).catch((e) => e)).errors[0].path).toBe('file');
    await cms.close();
    await setup({ media: { mimeTypes: ['image/*', 'image/svg+xml', 'application/pdf'] } });
    const doc = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: svg, name: 'a.svg' } });
    expect(doc).toMatchObject({ mimeType: 'image/svg+xml', width: null, sizes: {} });
    const res = await cms.rest(new Request(`http://localhost${doc.url}`));
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    const pdf = await cms.create({ collection: 'media', data: { alt: 'x' }, file: { data: new TextEncoder().encode('%PDF-1.4\n%%EOF'), name: 'Report.pdf' } });
    const pres = await cms.rest(new Request(`http://localhost${pdf.url}`));
    expect(pres.headers.get('content-disposition')).toBe('attachment; filename="report.pdf"');
  });

  test('REST: multipart create and update', async () => {
    await setup();
    const form = new FormData();
    form.set('file', new Blob([await png()], { type: 'image/png' }), 'From REST.png');
    form.set('_payload', JSON.stringify({ alt: 'Via REST' }));
    const res = await cms.rest(new Request('http://localhost/api/media', { method: 'POST', body: form }));
    expect(res.status).toBe(201);
    const { doc } = await res.json();
    expect(doc).toMatchObject({ filename: 'from-rest.png', alt: 'Via REST' });

    const patch = new FormData();
    patch.set('_payload', JSON.stringify({ alt: 'Changed', focalX: 10 }));
    const res2 = await cms.rest(new Request(`http://localhost/api/media/${doc.id}`, { method: 'PATCH', body: patch }));
    expect((await res2.json()).doc).toMatchObject({ alt: 'Changed', focalX: 10, filename: 'from-rest.png' });

    const big = new FormData();
    big.set('file', new Blob([new Uint8Array(21 * 1024 * 1024)]), 'big.png');
    // The same bytes from a plain stream: the fetch in Node 24 goes on writing a FormData body after
    // its reader cancels it, and throws where nothing can catch it.
    const encoded = new Response(big);
    const res3 = await cms.rest(
      new Request('http://localhost/api/media', {
        method: 'POST',
        body: new Blob([await encoded.arrayBuffer()]).stream(),
        headers: { 'content-type': /** @type {string} */ (encoded.headers.get('content-type')) },
        ...{ duplex: 'half' }
      })
    );
    expect(res3.status).toBe(413);
    await writeFile(join(dir, 'unused'), '');
  });
});
