import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function imageDigest(response) {
  const images = response.images ?? [];
  const failures = response.failures ?? [];
  if (images.length === 1 && failures.length === 0) {
    const digest = images[0].imageId?.imageDigest;
    if (/^sha256:[a-f0-9]{64}$/.test(digest ?? '')) return digest;
  }
  if (images.length === 0 && failures.length === 1 && failures[0].failureCode === 'ImageNotFound') return '';
  throw new Error(`Unexpected ECR response: ${JSON.stringify(response)}`);
}

export function lookupImage(tag) {
  const response = execFileSync('aws', [
    'ecr', 'batch-get-image', '--repository-name', 'wiki-bot-playwright',
    '--image-ids', `imageTag=${tag}`, '--output', 'json', '--no-cli-pager',
    '--query', '{images:images[].{imageId:imageId},failures:failures}',
  ], { encoding: 'utf8' });
  return imageDigest(JSON.parse(response));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(lookupImage(process.argv[2]));
}
