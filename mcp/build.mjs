import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';

const { outputFiles } = await build({
  entryPoints: ['mcp/index.mjs'],
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  external: ['@aws-sdk/client-ssm'],
  write: false,
});
const template = await readFile('mcp/template.yaml', 'utf8');
const code = outputFiles[0].text.trimEnd().split('\n').map((line) => '          ' + line).join('\n');
const rendered = template.replace('ZipFile: __MCP_BUNDLE__', () => 'ZipFile: |\n' + code);
if (Buffer.byteLength(rendered) > 51_200) throw new Error('Inline CloudFormation template exceeds 51,200 bytes');
await writeFile(process.argv[2] ?? '/tmp/wiki-bot-mcp.yaml', rendered);
