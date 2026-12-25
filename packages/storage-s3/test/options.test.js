import { describe, test, expect, vi, afterEach } from 'vitest';
import { s3Storage } from '../src/index.js';

const credentials = { accessKeyId: 'AKID', secretAccessKey: 'SECRET' };
const make = (extra = {}) => s3Storage({ bucket: 'site', credentials, ...extra });
afterEach(() => vi.unstubAllGlobals());

describe('options', () => {
  test('wrong types and unknown names throw at once, naming the option', () => {
    const cases = [
      [{ buket: 'x' }, /unknown option `buket`/],
      [{ bucket: 5 }, /`bucket` must be a string/],
      [{ bucket: 'a/b' }, /`bucket` must be the name/],
      [{ region: 'eu west' }, /`region`/],
      [{ endpoint: 'minio:9000/x' }, /`endpoint`/],
      [{ endpoint: 'https://host/path' }, /`endpoint` must be an origin/],
      [{ endpoint: 'https://user:hunter2@host' }, /`endpoint` must not have credentials/],
      [{ endpoint: 'https://host?x=1' }, /`endpoint`/],
      [{ endpoint: 'http://minio.internal:9000' }, /allowInsecureHTTP/],
      [{ credentials: 'AKID' }, /`credentials` must be an object/],
      [{ credentials: { ...credentials, secretKey: 'x' } }, /unknown option `credentials.secretKey`/],
      [{ credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET\n' } }, /`credentials.secretAccessKey` has spaces/],
      [{ forcePathStyle: 'yes' }, /`forcePathStyle` must be a boolean/],
      [{ forcePathStyle: false, endpoint: 'http://127.0.0.1:9000' }, /host name/],
      [{ conditionalWrites: 0 }, /`conditionalWrites`/],
      [{ timeout: '30' }, /`timeout` must be a number/],
      [{ timeout: 0 }, /`timeout`/],
      [{ prefix: 'a/../b' }, /`prefix`/],
      [{ publicURL: 'cdn.example.com' }, /`publicURL`/],
      [{ publicURLIncludesPrefix: 'no' }, /`publicURLIncludesPrefix`/]
    ];
    for (const [extra, message] of cases) expect(() => make(extra), JSON.stringify(extra)).toThrow(message);
  });

  test('messages do not quote secrets', () => {
    for (const extra of [{ endpoint: 'https://user:hunter2@host' }, { credentials: { accessKeyId: 'hunter2 ' } }]) {
      expect(() => make(extra)).toThrow(expect.objectContaining({ message: expect.not.stringContaining('hunter2') }));
    }
  });

  test('a missing bucket or credentials waits for prepare() or the first request', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const storage = s3Storage({ bucket: '', credentials: { accessKeyId: undefined, secretAccessKey: 'SECRET' } });
    const message = 'Gluon S3 storage: missing bucket, credentials.accessKeyId.';
    expect(() => storage.prepare()).toThrow(message);
    await expect(storage.has('media/a.png')).rejects.toThrow(message);
    await expect(storage.get('media/a.png')).rejects.toThrow(message);
    await expect(storage.delete('media/a.png')).rejects.toThrow(message);
    await expect(storage.put({ key: 'media/a.png', body: new Uint8Array(), contentType: 'image/png' })).rejects.toThrow(message);
    await expect(storage.list({ prefix: '' }).next()).rejects.toThrow(message);
    expect(() => s3Storage().prepare()).toThrow(/missing bucket, credentials.accessKeyId, credentials.secretAccessKey\./);
    expect(fetch).not.toHaveBeenCalled();
    // A function is only asked when a request needs it.
    const source = vi.fn();
    s3Storage({ bucket: 'site', credentials: source }).prepare();
    expect(source).not.toHaveBeenCalled();
  });

  test('keys are checked before anything is sent', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const key of ['../x', 'media/../x', 'media/.hidden', 'Media/a', 'media/a/b', 'media/', 'media/a..b', 5]) {
      for (const call of ['get', 'has', 'stat', 'delete']) {
        await expect(make()[call](key)).rejects.toThrow('Gluon S3 storage: invalid storage key.');
      }
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  test('where requests go', async () => {
    /** @type {string[]} */
    const urls = [];
    vi.stubGlobal('fetch', async (url) => {
      urls.push(String(url));
      return new Response(null, { status: 404 });
    });
    await make().has('media/a.png');
    await make({ region: 'eu-west-1', prefix: '/site a/' }).has('media/a.png');
    await make({ endpoint: 'https://account.r2.cloudflarestorage.com', region: 'auto' }).has('media/a.png');
    await make({ endpoint: 'https://objects.example.com:8443', forcePathStyle: false }).has('media/a.png');
    await make({ bucket: 'www.example.com' }).has('media/a.png');
    await make({ endpoint: 'http://minio:9000', allowInsecureHTTP: true }).has('media/a.png');
    expect(urls).toEqual([
      'https://site.s3.us-east-1.amazonaws.com/media/a.png',
      'https://site.s3.eu-west-1.amazonaws.com/site%20a/media/a.png',
      'https://account.r2.cloudflarestorage.com/site/media/a.png',
      'https://site.objects.example.com:8443/media/a.png',
      'https://s3.us-east-1.amazonaws.com/www.example.com/media/a.png',
      'http://minio:9000/site/media/a.png'
    ]);
  });

  test('name, location and publicURL', () => {
    const plain = make({ region: 'eu-west-1', prefix: 'site-a' });
    expect(plain.name).toBe('s3');
    expect(plain.location).toBe('s3:https://s3.eu-west-1.amazonaws.com/site/site-a');
    expect(plain).not.toHaveProperty('publicURL');
    expect(make({ endpoint: 'http://127.0.0.1:9000' }).location).toBe('s3:http://127.0.0.1:9000/site');
    expect(make({ publicURL: '' })).not.toHaveProperty('publicURL');

    const linked = /** @type {any} */ (make({ prefix: 'site a', publicURL: 'https://cdn.example.com/files/' }));
    expect(linked.publicURL('media/a.png')).toBe('https://cdn.example.com/files/site%20a/media/a.png');
    const rooted = /** @type {any} */ (make({ prefix: 'site-a', publicURL: 'https://cdn.example.com', publicURLIncludesPrefix: false }));
    expect(rooted.publicURL('media/a.png')).toBe('https://cdn.example.com/media/a.png');
  });
});
