/** AWS's published examples: "Signature Calculations for the Authorization Header". */
import { describe, test, expect } from 'vitest';
import { encodePath, encodeQuery, sha256, sign } from '../src/sigv4.js';

const credentials = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' };
const date = new Date('2013-05-24T00:00:00Z');
const host = 'https://examplebucket.s3.amazonaws.com';
const signed = (method, path, headers = {}, body = '') =>
  sign({ method, url: new URL(host + path), headers, payloadHash: sha256(body), credentials, region: 'us-east-1', date });
const authorization = (names, signature) =>
  'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
  `SignedHeaders=${names}, Signature=${signature}`;

describe('AWS examples', () => {
  test('GET object with a range', () => {
    expect(signed('GET', '/test.txt', { range: 'bytes=0-9' }).authorization).toBe(
      authorization('host;range;x-amz-content-sha256;x-amz-date', 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
    );
  });

  test('PUT object', () => {
    const headers = { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' };
    expect(signed('PUT', `/${encodePath('test$file.text')}`, headers, 'Welcome to Amazon S3.').authorization).toBe(
      authorization(
        'date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class',
        '98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd'
      )
    );
  });

  test('GET bucket lifecycle', () => {
    expect(signed('GET', '/?lifecycle').authorization).toBe(
      authorization('host;x-amz-content-sha256;x-amz-date', 'fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543')
    );
  });

  test('list objects', () => {
    expect(signed('GET', `/?${encodeQuery({ prefix: 'J', 'max-keys': '2' })}`).authorization).toBe(
      authorization('host;x-amz-content-sha256;x-amz-date', '34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
    );
  });
});

describe('encoding', () => {
  test('paths are encoded once, queries sorted by encoded name', () => {
    expect(encodePath("a b/c+d/é!*'()~.txt")).toBe('a%20b/c%2Bd/%C3%A9%21%2A%27%28%29~.txt');
    expect(encodeQuery({ prefix: 'a/b', 'list-type': '2', 'continuation-token': '=+' })).toBe(
      'continuation-token=%3D%2B&list-type=2&prefix=a%2Fb'
    );
  });

  test('a port that is not the default one is part of the signed host', () => {
    const one = sign({ method: 'GET', url: new URL('http://localhost:9000/b'), payloadHash: sha256(''), credentials, region: 'auto', date });
    const two = sign({ method: 'GET', url: new URL('http://localhost:9001/b'), payloadHash: sha256(''), credentials, region: 'auto', date });
    expect(one.authorization).not.toBe(two.authorization);
    expect(one).not.toHaveProperty('host');
  });

  test('a session token is sent and signed', () => {
    const headers = sign({
      method: 'GET',
      url: new URL(`${host}/a`),
      payloadHash: sha256(''),
      credentials: { ...credentials, sessionToken: 'token/+=' },
      region: 'us-east-1',
      date
    });
    expect(headers['x-amz-security-token']).toBe('token/+=');
    expect(headers.authorization).toContain('x-amz-security-token');
  });
});
