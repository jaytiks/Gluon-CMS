/**
 * An S3 server in memory, for tests. It checks every signature with its own reading of AWS
 * Signature Version 4, written apart from the adapter's, and can be told to fail.
 *
 * Run it on its own: `PORT=9000 S3_BUCKET=b S3_ACCESS_KEY_ID=k S3_SECRET_ACCESS_KEY=s node fake-s3.js`
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const MAX_SKEW_MS = 15 * 60_000;

/**
 * @typedef {Object} StoredObject
 * @property {Buffer} body
 * @property {Record<string, string>} headers  content type, cache and `x-amz-meta-*` headers
 * @property {string} etag
 * @property {Date} modified
 */

/**
 * @typedef {Object} Failure
 * @property {'unavailable' | 'drop' | 'drop-after-store' | 'conflict' | 'not-implemented' | 'slow'
 *   | 'slow-body' | 'forbidden' | 'no-such-bucket' | 'redirect' | 'error'} type
 * @property {string} [method]  only requests with this method
 * @property {number} [times]  default 1
 * @property {number} [ms]  for 'slow' and 'slow-body', default 200
 * @property {number} [status]  for 'error'
 * @property {string} [code]  for 'error'
 */

const sha = (data) => createHash('sha256').update(data).digest('hex');
const mac = (key, data) => createHmac('sha256', key).update(data, 'utf8').digest();

/** RFC 3986 encoding, byte by byte. */
function escapeBytes(text) {
  let out = '';
  for (const byte of Buffer.from(text, 'utf8')) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~]/.test(char) ? char : '%' + byte.toString(16).padStart(2, '0').toUpperCase();
  }
  return out;
}

const escapeXML = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

class Refused extends Error {
  constructor(status, code, headers = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/** @param {string} url @returns {{ rawPath: string, pairs: [string, string][] }} */
function splitURL(url) {
  const at = url.indexOf('?');
  const rawPath = at < 0 ? url : url.slice(0, at);
  const pairs = (at < 0 ? '' : url.slice(at + 1))
    .split('&')
    .filter((part) => part !== '')
    .map((part) => {
      const eq = part.indexOf('=');
      const name = eq < 0 ? part : part.slice(0, eq);
      const value = eq < 0 ? '' : part.slice(eq + 1);
      return /** @type {[string, string]} */ ([decodeURIComponent(name), decodeURIComponent(value)]);
    });
  return { rawPath, pairs };
}

/** Throws unless the request is signed as S3 would accept it. */
function verify(req, body, options) {
  const auth = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=([0-9a-f]{64})$/.exec(
    req.headers.authorization ?? ''
  );
  if (!auth) throw new Refused(403, 'AccessDenied');
  const [, accessKeyId, day, region, signedList, signature] = auth;
  const known = options.keys.find((k) => k.accessKeyId === accessKeyId);
  if (!known) throw new Refused(403, 'InvalidAccessKeyId');
  if (options.region && region !== options.region) throw new Refused(400, 'AuthorizationHeaderMalformed');

  const stamp = String(req.headers['x-amz-date'] ?? '');
  const t = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(stamp);
  if (!t || stamp.slice(0, 8) !== day) throw new Refused(403, 'AccessDenied');
  const sent = Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +t[6]);
  if (Math.abs(Date.now() - sent) > MAX_SKEW_MS) throw new Refused(403, 'RequestTimeTooSkewed');

  const signed = signedList.split(';');
  if ([...signed].sort().join(';') !== signedList || !signed.includes('host')) throw new Refused(403, 'AccessDenied');
  for (const name of Object.keys(req.headers)) {
    const required = name.startsWith('x-amz-') || ['content-type', 'if-none-match', 'range', 'content-disposition'].includes(name);
    if (required && !signed.includes(name)) throw new Refused(403, 'AccessDenied');
  }

  const payload = String(req.headers['x-amz-content-sha256'] ?? '');
  if (payload !== sha(body)) throw new Refused(400, 'XAmzContentSHA256Mismatch');

  if (known.sessionToken && req.headers['x-amz-security-token'] !== known.sessionToken) {
    throw new Refused(403, 'InvalidToken');
  }

  const { rawPath, pairs } = splitURL(req.url ?? '/');
  const path = rawPath.split('/').map((segment) => escapeBytes(decodeURIComponent(segment))).join('/');
  const query = pairs
    .map(([name, value]) => [escapeBytes(name), escapeBytes(value)])
    .sort(([a, x], [b, y]) => Buffer.compare(Buffer.from(a), Buffer.from(b)) || Buffer.compare(Buffer.from(x), Buffer.from(y)))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  let headerBlock = '';
  for (const name of signed) {
    const value = req.headers[name];
    if (value === undefined) throw new Refused(403, 'AccessDenied');
    headerBlock += `${name}:${String(value).replace(/\s+/g, ' ').trim()}\n`;
  }
  const canonical = `${req.method}\n${path}\n${query}\n${headerBlock}\n${signedList}\n${payload}`;
  let key = mac(`AWS4${known.secretAccessKey}`, day);
  for (const part of [region, 's3', 'aws4_request']) key = mac(key, part);
  const expected = mac(key, `AWS4-HMAC-SHA256\n${stamp}\n${day}/${region}/s3/aws4_request\n${sha(canonical)}`);
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw new Refused(403, 'SignatureDoesNotMatch');
}

/**
 * @param {Object} [options]
 * @param {string} [options.bucket]
 * @param {string} [options.accessKeyId]
 * @param {string} [options.secretAccessKey]
 * @param {string} [options.sessionToken]
 * @param {string} [options.region]  refuse signatures for another region
 * @param {number} [options.port]  default: any free one
 * @param {number} [options.pageSize]  keys per list page
 * @param {boolean} [options.conditionalWrites]  false: answer 501 to `If-None-Match`
 */
export async function startFakeS3({
  bucket = 'gluon',
  accessKeyId = 'fake-access-key',
  secretAccessKey = 'fake-secret-key',
  sessionToken,
  region,
  port = 0,
  pageSize = 3,
  conditionalWrites = true
} = {}) {
  /** @type {Map<string, StoredObject>} */
  const objects = new Map();
  /** @type {Array<{ method: string, key: string, query: Record<string, string>, headers: import('node:http').IncomingHttpHeaders, status: number }>} */
  const requests = [];
  /** @type {Failure[]} */
  let failures = [];
  const timers = new Set();
  const pause = (ms) =>
    new Promise((done) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        done(undefined);
      }, ms);
      timers.add(timer);
    });
  const keys = [{ accessKeyId, secretAccessKey, sessionToken }];

  const save = (key, body, headers = {}) => {
    objects.set(key, {
      body: Buffer.from(body),
      headers,
      etag: `"${createHash('md5').update(body).digest('hex')}"`,
      modified: new Date()
    });
  };

  function takeFailure(method) {
    const found = failures.find((f) => !f.method || f.method === method);
    if (!found) return null;
    found.times = (found.times ?? 1) - 1;
    if (found.times <= 0) failures = failures.filter((f) => f !== found);
    return found;
  }

  /** Which bucket and key a request is about, in virtual-host or path style. */
  function address(req) {
    const host = String(req.headers.host ?? '');
    const { rawPath, pairs } = splitURL(req.url ?? '/');
    const path = decodeURIComponent(rawPath).slice(1);
    const query = Object.fromEntries(pairs);
    if (host.startsWith(`${bucket}.`)) return { name: bucket, key: path, query };
    const slash = path.indexOf('/');
    return slash < 0 ? { name: path, key: '', query } : { name: path.slice(0, slash), key: path.slice(slash + 1), query };
  }

  function list(res, query) {
    const prefix = query.prefix ?? '';
    const after = query['continuation-token'] ? Buffer.from(query['continuation-token'], 'base64').toString() : null;
    const size = Math.min(pageSize, Number(query['max-keys'] ?? 1000));
    const bytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
    const matching = [...objects.keys()].filter((k) => k.startsWith(prefix) && (after === null || bytes(k, after) > 0)).sort(bytes);
    const page = matching.slice(0, size);
    const truncated = matching.length > page.length;
    const items = page
      .map((key) => {
        const o = /** @type {StoredObject} */ (objects.get(key));
        return `<Contents><Key>${escapeXML(key)}</Key><LastModified>${o.modified.toISOString()}</LastModified><ETag>${escapeXML(o.etag)}</ETag><Size>${o.body.length}</Size></Contents>`;
      })
      .join('');
    const next = truncated ? `<NextContinuationToken>${Buffer.from(page[page.length - 1]).toString('base64')}</NextContinuationToken>` : '';
    res.writeHead(200, { 'content-type': 'application/xml' });
    res.end(
      `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">` +
        `<Name>${escapeXML(bucket)}</Name><Prefix>${escapeXML(prefix)}</Prefix><KeyCount>${page.length}</KeyCount>` +
        `<IsTruncated>${truncated}</IsTruncated>${next}${items}</ListBucketResult>`
    );
  }

  function objectHeaders(object) {
    return { ...object.headers, etag: object.etag, 'last-modified': object.modified.toUTCString(), 'accept-ranges': 'bytes' };
  }

  async function read(req, res, key, failure) {
    const object = objects.get(key);
    if (!object) throw new Refused(404, 'NoSuchKey');
    const total = object.body.length;
    let status = 200;
    let body = object.body;
    const headers = objectHeaders(object);
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
      if (total === 0 || start >= total) throw new Refused(416, 'InvalidRange', { 'content-range': `bytes */${total}` });
      if (start <= end) {
        status = 206;
        body = object.body.subarray(start, end + 1);
        headers['content-range'] = `bytes ${start}-${end}/${total}`;
      }
    }
    res.writeHead(status, { ...headers, 'content-length': String(body.length) });
    if (req.method === 'HEAD') return res.end();
    if (failure?.type === 'slow-body') {
      res.flushHeaders();
      await pause(failure.ms ?? 200);
    }
    res.end(body);
  }

  async function handle(req, res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }

    const { name, key, query } = address(req);
    const entry = { method: String(req.method), key, query, headers: req.headers, status: 0 };
    requests.push(entry);
    res.on('finish', () => (entry.status = res.statusCode));
    verify(req, body, { keys, region });
    if (name !== bucket) throw new Refused(404, 'NoSuchBucket');

    const failure = takeFailure(req.method);
    switch (failure?.type) {
      case 'unavailable':
        throw new Refused(503, 'SlowDown');
      case 'drop':
        return req.socket.destroy();
      case 'conflict':
        throw new Refused(409, 'ConditionalRequestConflict');
      case 'not-implemented':
        throw new Refused(501, 'NotImplemented');
      case 'forbidden':
        throw new Refused(403, 'AccessDenied');
      case 'no-such-bucket':
        throw new Refused(404, 'NoSuchBucket');
      case 'redirect':
        throw new Refused(301, 'PermanentRedirect', { 'x-amz-bucket-region': 'eu-west-1', location: 'http://elsewhere.invalid/' });
      case 'error':
        throw new Refused(failure.status ?? 500, failure.code ?? 'InternalError');
      case 'slow':
        await pause(failure.ms ?? 200);
        if (res.destroyed) return;
    }

    if (!key) {
      if (req.method === 'GET' && query['list-type'] === '2') return list(res, query);
      throw new Refused(501, 'NotImplemented');
    }
    if (req.method === 'PUT') {
      if (req.headers['if-none-match'] !== undefined) {
        if (!conditionalWrites) throw new Refused(501, 'NotImplemented');
        if (req.headers['if-none-match'] === '*' && objects.has(key)) throw new Refused(412, 'PreconditionFailed');
      }
      const kept = Object.entries(req.headers).filter(
        ([h]) => h === 'content-type' || h === 'cache-control' || h === 'content-disposition' || h.startsWith('x-amz-meta-')
      );
      save(key, body, /** @type {Record<string, string>} */ (Object.fromEntries(kept)));
      if (failure?.type === 'drop-after-store') return req.socket.destroy();
      res.writeHead(200, { etag: objects.get(key)?.etag, 'content-length': '0' });
      return res.end();
    }
    if (req.method === 'GET' || req.method === 'HEAD') return read(req, res, key, failure);
    if (req.method === 'DELETE') {
      objects.delete(key);
      if (failure?.type === 'drop-after-store') return req.socket.destroy();
      res.writeHead(204);
      return res.end();
    }
    throw new Refused(501, 'NotImplemented');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      const refused = err instanceof Refused ? err : new Refused(500, 'InternalError');
      if (!(err instanceof Refused)) console.error(err);
      if (res.headersSent) return res.destroy();
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${refused.code}</Code><Message>Refused by the fake S3.</Message></Error>`;
      res.writeHead(refused.status, { 'content-type': 'application/xml', ...refused.headers });
      // A HEAD answer has no body, as with S3.
      res.end(req.method === 'HEAD' ? undefined : xml);
    });
  });
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => done(undefined));
  });
  const actual = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

  return {
    url: `http://127.0.0.1:${actual}`,
    port: actual,
    bucket,
    accessKeyId,
    secretAccessKey,
    objects,
    requests,
    /** Store an object without a request, such as a file of someone else. */
    seed: save,
    /** Accept these credentials too. */
    allow: (credentials) => keys.push(credentials),
    /** @param {Failure} failure */
    fail: (failure) => failures.push({ ...failure }),
    reset() {
      failures = [];
      objects.clear();
      requests.length = 0;
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise((done) => server.close(() => done(undefined)));
    }
  };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { PORT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  const fake = await startFakeS3({
    port: Number(PORT ?? 9000),
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY
  });
  console.log(`Fake S3 on ${fake.url}, bucket "${fake.bucket}".`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => fake.close().then(() => process.exit(0)));
}
