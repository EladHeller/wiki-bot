/* eslint-disable import/no-extraneous-dependencies */
import {
  CloudFormation, Parameter, Capability,
  waitUntilStackUpdateComplete, waitUntilStackCreateComplete,
} from '@aws-sdk/client-cloudformation';
import fs from 'fs/promises';
import { $ } from 'zx';
import { S3 } from '@aws-sdk/client-s3';
import updateS3, { findZipVersion } from './update-s3';

const region = process.env.REGION;
const regionIl = 'il-central-1';
const bucketCodeName = process.env.CODE_BUCKET;
const bucketCodeNameIl = `${bucketCodeName}-il`;

const cf = new CloudFormation({ region });
const cfIl = new CloudFormation({ region: regionIl });

async function stackExists(client: CloudFormation, name: string) {
  try {
    await client.describeStacks({ StackName: name });
    return true;
  } catch (e: any) {
    if (e.name === 'ValidationError' && e.message.includes('does not exist')) return false;
    throw e;
  }
}

async function runTemplate(
  client: CloudFormation,
  templatePath: string,
  name: string,
  parameters?: Parameter[],
  capabilities?: Capability[],
): Promise<void> {
  const newStack = !(await stackExists(client, name));

  const template = await fs.readFile(templatePath, 'utf-8');
  if (newStack) {
    await client.createStack({
      StackName: name,
      TemplateBody: template,
      Capabilities: capabilities,
      Parameters: parameters,
    });
  } else {
    try {
      await client.updateStack({
        StackName: name,
        TemplateBody: template,
        Capabilities: capabilities,
        Parameters: parameters,
      });
    } catch (e: any) {
      if (e.message === 'No updates are to be performed.') {
        console.log(`template ${name} No updates are to be performed.`);
        return;
      }
      throw e;
    }
  }

  console.log(`Waiting for ${newStack ? 'creation' : 'update'} of ${name}...`);
  const waiter = newStack ? waitUntilStackCreateComplete : waitUntilStackUpdateComplete;
  const { state, reason } = await waiter(
    { client, maxWaitTime: 60 * 30 },
    { StackName: name },
  );

  if (state !== 'SUCCESS') {
    console.log(state, reason);
    throw new Error(`${newStack ? 'Creation' : 'Update'} failed`);
  }
  console.log(`template ${name} ${newStack ? 'created' : 'updated'}.`);
}

async function bootstrap() {
  await Promise.all([
    runTemplate(cf, './build/t00.cf.yaml', 'Market-value-code-bucket', [{
      ParameterKey: 'BucketCodeName',
      ParameterValue: bucketCodeName,
    }]),
    runTemplate(cfIl, './build/t00-il.cf.yaml', 'Market-value-code-bucket-il', [{
      ParameterKey: 'BucketCodeName',
      ParameterValue: bucketCodeNameIl,
    }]),
  ]);
}

async function deploy(imageDigest: string) {
  if (!/^sha256:[a-f0-9]{64}$/.test(imageDigest)) throw new Error('Invalid Docker image digest');
  const fingerprint = (await $`node build/prepare-zip.mjs`).stdout.trim();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Invalid ZIP build fingerprint');
  const [existingVersion, existingVersionIl] = await Promise.all([
    findZipVersion(new S3({ region }), bucketCodeName as string, fingerprint),
    findZipVersion(new S3({ region: regionIl }), bucketCodeNameIl, fingerprint),
  ]);
  if (!existingVersion || !existingVersionIl) await $`sh ./build/build.sh --compiled`;
  else console.log('ZIP build skipped: both regions have the current build fingerprint');
  const [distVersion, distVersionIl] = await Promise.all([
    existingVersion ?? updateS3(bucketCodeName as string, region as string, fingerprint).then((r) => r.distVersion),
    existingVersionIl ?? updateS3(bucketCodeNameIl, regionIl, fingerprint).then((r) => r.distVersion),
  ]);

  const deployPrimary = () => runTemplate(
    cf,
    './build/t01.cf.yaml',
    'wiki-bot',
    [{
      ParameterKey: 'BucketCodeName',
      ParameterValue: bucketCodeName,
    }, {
      ParameterKey: 'WikiUserName',
      ParameterValue: process.env.USER_NAME,
    }, {
      ParameterKey: 'WikiPassword',
      ParameterValue: process.env.PASSWORD,
    }, {
      ParameterKey: 'WikiBaseUrl',
      ParameterValue: process.env.BASE_URL,
    }, {
      ParameterKey: 'WikiBotName',
      ParameterValue: process.env.BOT_NAME,
    }, {
      ParameterKey: 'WikiRunToolName',
      ParameterValue: process.env.WIKI_RUN_HISTORY_TOOL_NAME ?? '',
    }, {
      ParameterKey: 'WikiSiteHostedZoneId',
      ParameterValue: process.env.WIKI_SITE_HOSTED_ZONE_ID ?? '',
    }, {
      ParameterKey: 'WikiProtectUserName',
      ParameterValue: process.env.PROTECT_USER_NAME,
    }, {
      ParameterKey: 'WikiProtectPassword',
      ParameterValue: process.env.PROTECT_PASSWORD,
    },
    {
      ParameterKey: 'WikiDeleteUserName',
      ParameterValue: process.env.DELETE_USER_NAME,
    }, {
      ParameterKey: 'WikiDeletePassword',
      ParameterValue: process.env.DELETE_PASSWORD,
    }, {
      ParameterKey: 'OpenAPIKey',
      ParameterValue: process.env.OPENAI_API_KEY,
    }, {
      ParameterKey: 'VectorStoreID',
      ParameterValue: process.env.VECTOR_STORE_ID,
    }, {
      ParameterKey: 'ImageVersion',
      ParameterValue: imageDigest,
    }, {
      ParameterKey: 'DistCodeVersionId',
      ParameterValue: distVersion,
    }],
    ['CAPABILITY_NAMED_IAM', 'CAPABILITY_AUTO_EXPAND'],
  );

  const deployIsrael = () => runTemplate(
    cfIl,
    './build/t02.cf.yaml',
    'wiki-bot-il',
    [{
      ParameterKey: 'BucketCodeName',
      ParameterValue: bucketCodeNameIl,
    }, {
      ParameterKey: 'DistCodeVersionId',
      ParameterValue: distVersionIl,
    }, {
      ParameterKey: 'WikiUserName',
      ParameterValue: process.env.USER_NAME,
    }, {
      ParameterKey: 'WikiPassword',
      ParameterValue: process.env.PASSWORD,
    }, {
      ParameterKey: 'WikiBaseUrl',
      ParameterValue: process.env.BASE_URL,
    }, {
      ParameterKey: 'WikiBotName',
      ParameterValue: process.env.BOT_NAME,
    }, {
      ParameterKey: 'WikiRunToolName',
      ParameterValue: process.env.WIKI_RUN_HISTORY_TOOL_NAME ?? '',
    }, {
      ParameterKey: 'WikiRunHistoryRegion',
      ParameterValue: region,
    }],
    ['CAPABILITY_NAMED_IAM', 'CAPABILITY_AUTO_EXPAND'],
  );

  if (await stackExists(cf, 'wiki-bot')) {
    const results = await Promise.allSettled([deployPrimary(), deployIsrael()]);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  } else {
    await deployPrimary();
    await deployIsrael();
  }
}

async function main() {
  if (process.argv.includes('--bootstrap')) {
    await bootstrap();
  } else if (process.argv.includes('--deploy')) {
    await deploy(process.env.IMAGE_DIGEST ?? '');
  } else {
    await bootstrap();
    await $`npm run build`;
    const tag = (await $`node build/prepare-docker.mjs`).stdout.trim();
    const digest = (await $`sh build/docker-build.sh ${tag}`).stdout.trim();
    await deploy(digest);
  }
}

main().then(() => {
  process.exit(0);
}).catch((e) => {
  console.error(e);
  process.exit(1);
});
