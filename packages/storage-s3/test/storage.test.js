import { describe } from 'vitest';
import { startFakeS3 } from './fake-s3.js';
import { describeStorage } from './suite.js';

/** @type {Array<Awaited<ReturnType<typeof startFakeS3>>>} */
const servers = [];
const fake = (extra = {}) => async () => {
  const s3 = await startFakeS3();
  servers.push(s3);
  return {
    bucket: s3.bucket,
    endpoint: s3.url,
    credentials: { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey },
    ...extra
  };
};
const close = async () => {
  for (const s3 of servers.splice(0)) await s3.close();
};

describeStorage('fake S3', fake(), { after: close });
describeStorage('fake S3 with a prefix of odd characters', fake({ prefix: "sites/a b (1) + é!'*=&%#?" }), { after: close });

const env = process.env;
const real = env.GLUON_TEST_S3_ENDPOINT && env.GLUON_TEST_S3_BUCKET;
describe.skipIf(!real)('real provider', () => {
  describeStorage(
    'the GLUON_TEST_S3_* bucket',
    async () => ({
      endpoint: env.GLUON_TEST_S3_ENDPOINT,
      bucket: env.GLUON_TEST_S3_BUCKET,
      region: env.GLUON_TEST_S3_REGION,
      credentials: {
        accessKeyId: env.GLUON_TEST_S3_ACCESS_KEY_ID,
        secretAccessKey: env.GLUON_TEST_S3_SECRET_ACCESS_KEY
      },
      // A MinIO of CI is reached over http by its service name.
      allowInsecureHTTP: true
    }),
    { timeout: 60_000 }
  );
});
