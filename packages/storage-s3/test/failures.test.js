/** Retries, lost answers, time limits, credentials and error messages, against the fake server. */
import { request as httpRequest } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { s3Storage } from '../src/index.js';
import { startFakeS3 } from './fake-s3.js';
import { bytes, listed, textOf } from './suite.js';

/** @type {Awaited<ReturnType<typeof startFakeS3>>} */
let s3;
beforeEach(async () => {
  s3 = await startFakeS3();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await s3.close();
});

const keys = () => ({ accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey });
const make = (extra = {}) => s3Storage({ bucket: s3.bucket, endpoint: s3.url, credentials: keys(), ...extra });
const file = (key = 'media/a.txt', text = 'hello') => ({ key, body: bytes(text), contentType: 'text/plain' });
const count = (method) => s3.requests.filter((r) => r.method === method).length;
const errorOf = (promise) => promise.then(() => expect.unreachable(), (err) => err);

describe('retries', () => {
  test('an error that may pass is tried again', async () => {
    const storage = make();
    s3.fail({ type: 'unavailable', method: 'PUT' });
    await storage.put(file());
    expect(count('PUT')).toBe(2);
    for (const failure of [
      { type: 'error', status: 500 },
      { type: 'error', status: 429 },
      { type: 'error', status: 400, code: 'RequestTimeout' },
      { type: 'drop' }
    ]) {
      s3.requests.length = 0;
      s3.fail(/** @type {any} */ ({ ...failure, method: 'GET' }));
      expect(await textOf(await storage.get('media/a.txt'))).toBe('hello');
      expect(count('GET')).toBe(2);
    }
    s3.fail({ type: 'unavailable', method: 'HEAD', times: 2 });
    expect(await storage.has('media/a.txt')).toBe(true);
  });

  test('three attempts, then an error', async () => {
    const storage = make();
    s3.fail({ type: 'unavailable', times: 3 });
    await expect(storage.get('media/a.txt')).rejects.toMatchObject({ status: 503, s3Code: 'SlowDown' });
    expect(count('GET')).toBe(3);
    await expect(make({ endpoint: 'http://127.0.0.1:1' }).has('media/a.txt')).rejects.toThrow(/could not be reached/);
  });

  test('errors that will not pass are not tried again', async () => {
    const storage = make();
    for (const type of ['forbidden', 'no-such-bucket', 'redirect']) {
      s3.requests.length = 0;
      s3.fail(/** @type {any} */ ({ type }));
      await errorOf(storage.get('media/a.txt'));
      expect(count('GET'), type).toBe(1);
    }
  });

  test('a put whose answer was lost is a success', async () => {
    const storage = make();
    s3.fail({ type: 'drop-after-store', method: 'PUT' });
    await storage.put(file());
    expect(count('PUT')).toBe(2);
    expect(count('HEAD')).toBe(1);
    expect(await textOf(await storage.get('media/a.txt'))).toBe('hello');
  });

  test('a name taken by another put stays taken after a retry', async () => {
    const storage = make();
    await storage.put(file());
    s3.fail({ type: 'unavailable', method: 'PUT' });
    await expect(storage.put(file('media/a.txt', 'other'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await textOf(await storage.get('media/a.txt'))).toBe('hello');
  });

  test('a conflicting conditional write is tried again', async () => {
    const storage = make();
    s3.fail({ type: 'conflict', method: 'PUT' });
    await storage.put(file());
    expect(count('PUT')).toBe(2);
    s3.fail({ type: 'conflict', method: 'PUT', times: 3 });
    const err = await errorOf(storage.put(file('media/b.txt')));
    expect(err.s3Code).toBe('ConditionalRequestConflict');
    expect(err.code).toBeUndefined();
  });

  test('a delete whose answer was lost', async () => {
    const storage = make();
    await storage.put(file());
    s3.fail({ type: 'drop-after-store', method: 'DELETE' });
    await storage.delete('media/a.txt');
    expect(await storage.has('media/a.txt')).toBe(false);
  });
});

describe('time limit', () => {
  test('a slow answer is given up and tried again', async () => {
    const storage = make({ timeout: 250 });
    s3.fail({ type: 'slow', ms: 1000, method: 'HEAD' });
    expect(await storage.has('media/a.txt')).toBe(false);
    expect(count('HEAD')).toBe(2);
    s3.fail({ type: 'slow', ms: 1000, times: 3 });
    await expect(storage.has('media/a.txt')).rejects.toThrow('did not answer within 250 ms');
  });

  test('a slow download is not cut off', async () => {
    const storage = make({ timeout: 300 });
    await storage.put(file());
    s3.fail({ type: 'slow-body', ms: 600, method: 'GET' });
    expect(await textOf(await storage.get('media/a.txt'))).toBe('hello');
  });
});

describe('errors', () => {
  test('are clear and hold no secrets', async () => {
    const secret = 'very-secret-value';
    const token = 'very-secret-token';
    const wrong = make({ credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: secret, sessionToken: token } });
    const cases = [
      [() => wrong.get('media/a.txt'), /check `credentials\.secretAccessKey`/],
      [() => wrong.has('media/a.txt'), /access denied while looking up a file \(403\).*right to list/],
      [() => wrong.put(file()), /SignatureDoesNotMatch/],
      [() => wrong.delete('media/a.txt'), /SignatureDoesNotMatch/],
      [() => listed(wrong, 'media/'), /SignatureDoesNotMatch/],
      [() => make({ credentials: { accessKeyId: 'nobody', secretAccessKey: secret } }).get('media/a.txt'), /InvalidAccessKeyId/],
      [() => make({ bucket: 'elsewhere' }).get('media/a.txt'), /the bucket "elsewhere" does not exist/],
      [() => make({ bucket: 'elsewhere' }).put(file()), /does not exist/],
      [() => make({ bucket: 'elsewhere' }).delete('media/a.txt'), /does not exist/],
      [() => listed(make({ bucket: 'elsewhere' }), ''), /does not exist/],
    ];
    for (const [call, message] of cases) {
      const err = await errorOf(/** @type {() => Promise<any>} */ (call)());
      expect(err.message).toMatch(message);
      expect(err.message).toMatch(/^Gluon S3 storage: /);
      const all = `${err.message}${err.stack}${JSON.stringify(err)}`;
      for (const hidden of [secret, token, 'AWS4-HMAC', 'media/a.txt']) expect(all).not.toContain(hidden);
      expect(err.cause).toBeUndefined();
    }
  });

  test('a redirect names the region and is not followed', async () => {
    s3.fail({ type: 'redirect' });
    await expect(make().get('media/a.txt')).rejects.toThrow('Set `region` to "eu-west-1"');
    s3.fail({ type: 'redirect', method: 'HEAD' });
    await expect(make().has('media/a.txt')).rejects.toThrow('Set `region` to "eu-west-1"');
  });

  test('a provider without conditional writes', async () => {
    s3.fail({ type: 'not-implemented', method: 'PUT' });
    await expect(make().put(file())).rejects.toThrow('`conditionalWrites: false`');
    await s3.close();
    s3 = await startFakeS3({ conditionalWrites: false });
    await expect(make().put(file())).rejects.toThrow('`conditionalWrites: false`');
    const storage = make({ conditionalWrites: false });
    await storage.put(file());
    await expect(storage.put(file())).rejects.toMatchObject({ code: 'EEXIST' });
    await storage.put({ ...file('media/a.txt', 'new'), overwrite: true });
    expect(await textOf(await storage.get('media/a.txt'))).toBe('new');
  });

  test('without conditional writes, one process does not write a name twice at once', async () => {
    const storage = make({ conditionalWrites: false });
    const results = await Promise.allSettled([storage.put(file()), storage.put(file('media/a.txt', 'other'))]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(count('PUT')).toBe(1);
  });

  test('a range ignored by the provider is not passed on as the range', async () => {
    vi.stubGlobal('fetch', async () => new Response('hello', { status: 200, headers: { 'content-length': '5' } }));
    await expect(make().get('media/a.txt', { start: 1, end: 2 })).rejects.toThrow('ignored the range');
    const whole = await make().get('media/a.txt', { start: 0, end: 9 });
    expect(whole).toMatchObject({ size: 5, totalSize: 5, etag: null, lastModified: null });
  });

  test('answers that are not from S3', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>hello</html>', { status: 200 }));
    await expect(listed(make(), '')).rejects.toThrow('did not answer with a list of files');
    vi.stubGlobal('fetch', async () => new Response('<html>no</html>', { status: 404 }));
    await expect(make().get('media/a.txt')).rejects.toThrow('answered 404');
    await expect(listed(make(), '')).rejects.toThrow('answered 404');
  });
});

describe('what is stored', () => {
  test('content type and disposition; with publicURL the cache header too', async () => {
    const extra = { cacheControl: 'public, max-age=3600', contentDisposition: 'attachment' };
    await make({ prefix: 'site-a' }).put({ ...file(), ...extra });
    const plain = s3.objects.get('site-a/media/a.txt')?.headers;
    expect(plain?.['content-type']).toBe('text/plain');
    expect(plain).not.toHaveProperty('cache-control');
    expect(plain?.['content-disposition']).toBe('attachment');

    const storage = make({ publicURL: 'https://cdn.example.com' });
    await storage.put({ ...file('media/b.txt'), ...extra });
    expect(s3.objects.get('media/b.txt')?.headers).toMatchObject({
      'cache-control': 'public, max-age=3600',
      'content-disposition': 'attachment'
    });
    await storage.put(file('media/c.txt'));
    expect(s3.objects.get('media/c.txt')?.headers).not.toHaveProperty('cache-control');
  });

  test('list leaves out folder markers and files of others', async () => {
    for (const key of ['site/', 'site/media/', 'site/media/a & <b>.txt', 'site/media/deep/x.txt', 'site/media/é.txt', 'site/readme.txt']) {
      s3.seed(key, 'x');
    }
    s3.seed('site-old/media/old.txt', 'x');
    s3.seed('site/media/ok.txt', 'xy');
    s3.seed('site/media/zz.txt', 'xyz');
    expect(await listed(make({ prefix: 'site' }), 'media/')).toEqual([
      { key: 'media/ok.txt', size: 2 },
      { key: 'media/zz.txt', size: 3 }
    ]);
    expect((await listed(make({ prefix: 'site' }), '')).map((o) => o.key)).toEqual(['media/ok.txt', 'media/zz.txt']);
  });

  test('virtual-host style puts the bucket in the host name', async () => {
    // fetch cannot be told a host name that does not resolve, so send the request by node:http.
    vi.stubGlobal('fetch', (url, init) => {
      const target = new URL(url);
      return new Promise((done, reject) => {
        const headers = { ...init.headers, host: target.host, ...(init.body ? { 'content-length': String(init.body.length) } : {}) };
        const req = httpRequest({ host: '127.0.0.1', port: s3.port, path: target.pathname + target.search, method: init.method, headers }, (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const empty = init.method === 'HEAD' || res.statusCode === 204;
            done(new Response(empty ? null : Buffer.concat(chunks), { status: res.statusCode, headers: /** @type {any} */ (res.headers) }));
          });
        });
        req.on('error', reject);
        req.end(init.body);
      });
    });
    const storage = make({ endpoint: `http://s3.localhost:${s3.port}`, forcePathStyle: false });
    await storage.put(file());
    expect(s3.requests[0].headers.host).toBe(`${s3.bucket}.s3.localhost:${s3.port}`);
    expect([...s3.objects.keys()]).toEqual(['media/a.txt']);
    expect(await listed(storage, 'media/')).toEqual([{ key: 'media/a.txt', size: 5 }]);
    expect(await textOf(await storage.get('media/a.txt'))).toBe('hello');
    await storage.delete('media/a.txt');
    expect(s3.objects.size).toBe(0);
  });
});

describe('credentials from a function', () => {
  const inMinutes = (n) => new Date(Date.now() + n * 60_000);

  test('are shared, kept, and asked for again 5 minutes before they expire', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let calls = 0;
    const source = async () => ({ ...keys(), expiration: inMinutes(60).toISOString(), accountId: `${++calls}` });
    const storage = make({ credentials: source });
    await Promise.all([storage.has('media/a.txt'), storage.has('media/b.txt'), storage.has('media/c.txt')]);
    expect(calls).toBe(1);
    vi.setSystemTime(Date.now() + 54 * 60_000);
    // The fake server has the same (faked) clock.
    await storage.has('media/a.txt');
    expect(calls).toBe(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await storage.has('media/a.txt');
    expect(calls).toBe(2);
  });

  test('without expiration they are kept, until the provider refuses them', async () => {
    let calls = 0;
    const source = vi.fn(async () => (++calls === 1 ? { ...keys(), accessKeyId: 'retired' } : keys()));
    const storage = make({ credentials: source });
    await expect(storage.get('media/a.txt')).rejects.toThrow('InvalidAccessKeyId');
    expect(await storage.get('media/a.txt')).toBeNull();
    expect(await storage.get('media/a.txt')).toBeNull();
    expect(source).toHaveBeenCalledTimes(2);
  });

  test('a session token', async () => {
    const temporary = { accessKeyId: 'temp', secretAccessKey: 'temp-secret', sessionToken: 'abc/+=' };
    s3.allow(temporary);
    const storage = make({ credentials: async () => temporary });
    await storage.put(file());
    expect(s3.requests[0].headers['x-amz-security-token']).toBe('abc/+=');
  });

  test('a function that fails, answers nothing or hangs', async () => {
    let calls = 0;
    const source = async () => {
      if (++calls === 1) throw new Error('token abc123 refused');
      return keys();
    };
    const storage = make({ credentials: source });
    const err = await errorOf(storage.has('media/a.txt'));
    expect(err.message).toBe('Gluon S3 storage: the credentials function failed (Error).');
    // A failure is not kept.
    expect(await storage.has('media/a.txt')).toBe(false);
    await expect(make({ credentials: async () => ({}) }).has('media/a.txt')).rejects.toThrow('returned no accessKeyId');
    await expect(make({ credentials: () => new Promise(() => {}), timeout: 50 }).has('media/a.txt')).rejects.toThrow('TimeoutError');
    expect(s3.requests).toHaveLength(1);
  });
});

describe('fake-s3.js on its own', () => {
  test('listens on PORT with the given bucket and keys', { timeout: 10_000 }, async () => {
    const free = await startFakeS3();
    const { port } = free;
    await free.close();
    const child = spawn(process.execPath, [fileURLToPath(new URL('./fake-s3.js', import.meta.url))], {
      env: { ...process.env, PORT: String(port), S3_BUCKET: 'b', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    try {
      await new Promise((done, reject) => {
        child.stdout.once('data', done);
        child.once('exit', (code) => reject(new Error(`exited with ${code}`)));
      });
      expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
      const storage = s3Storage({ bucket: 'b', endpoint: `http://localhost:${port}`, credentials: { accessKeyId: 'k', secretAccessKey: 's' } });
      await storage.put(file());
      expect(await storage.has('media/a.txt')).toBe(true);
    } finally {
      child.kill();
    }
  });
});
