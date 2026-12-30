import { S3, HeadObjectCommandOutput } from '@aws-sdk/client-s3'; // eslint-disable-line import/no-extraneous-dependencies
import fs from 'fs/promises';
import crypto from 'crypto';

export const getEtagOfFile = (file: Buffer) => crypto.createHash('md5').update(file).digest('hex');

type S3Reader = Pick<S3, 'headObject'>;

async function headObject(s3: S3Reader, bucket: string, key: string): Promise<Partial<HeadObjectCommandOutput>> {
  try {
    return await s3.headObject({ Bucket: bucket, Key: key });
  } catch (e: any) {
    if (e.name !== 'NotFound') throw e;
    return {};
  }
}

export async function findZipVersion(s3: S3Reader, bucket: string, fingerprint: string) {
  const object = await headObject(s3, bucket, 'dist.zip');
  return object.Metadata?.['build-fingerprint'] === fingerprint ? object.VersionId : undefined;
}

export async function upload(
  s3: Pick<S3, 'headObject' | 'putObject'>,
  bucket: string,
  key: string,
  filePath: string,
  fingerprint?: string,
): Promise<string> {
  const s3Object = await headObject(s3, bucket, key);
  const file = await fs.readFile(filePath);
  console.log(file.length, s3Object.ContentLength);
  const etag = getEtagOfFile(file);
  console.log(etag, JSON.parse(s3Object.ETag || '""'));
  if (s3Object.VersionId && s3Object.ETag && etag === JSON.parse(s3Object.ETag)) {
    console.log(`${key} already up to date`);
    return s3Object.VersionId;
  }

  const res = await s3.putObject({
    Bucket: bucket,
    Key: key,
    Body: file,
    Metadata: fingerprint ? { 'build-fingerprint': fingerprint } : undefined,
  });
  console.log({ res });
  console.log(`${key} updated`);
  if (!res.VersionId) throw new Error(`No version ID returned for ${key}`);
  return res.VersionId;
}

export default async function updateS3(
  bucketCodeName: string,
  region: string,
  fingerprint?: string,
) {
  if (!bucketCodeName) {
    throw new Error('Bucket code variable is empty!');
  }

  const s3 = new S3({ region });
  const distVersion = await upload(s3, bucketCodeName, 'dist.zip', './dist.zip', fingerprint);
  return { distVersion };
}
