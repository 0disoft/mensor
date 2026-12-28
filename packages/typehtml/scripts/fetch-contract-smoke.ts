import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const archive = resolve(process.env.TYPEHTML_SMOKE_ARCHIVE ?? join(root, 'artifacts', `0disoft-typehtml-${version}.tgz`));
const node = process.env.TYPEHTML_SMOKE_NODE || Bun.which('node');
if (!node) throw new Error('Node.js is required for the Fetch contract probe');
const consumer = await mkdtemp(join(tmpdir(), 'typehtml-fetch-smoke-'));

function run(command: string[], timeout: number) {
  const result = Bun.spawnSync(command, { cwd: consumer, stdout: 'inherit', stderr: 'inherit', timeout });
  if (result.exitCode !== 0) throw new Error(`${basename(command[0]!)} failed (${result.exitCode ?? result.signalCode})`);
}

try {
  const packageFile = basename(archive);
  await copyFile(archive, join(consumer, packageFile));
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'typehtml-fetch-consumer', private: true, type: 'module' }));
  run([process.execPath, 'add', '--ignore-scripts', `./${packageFile}`, 'miniflare@5.20261127.1-beta', 'esbuild@0.28.1', 'typescript@7.0.2'], 300_000);
  const probes = join(root, 'scripts/probes');
  await Promise.all([
    ...['fetch-contract.mjs', 'fetch-contract-fixture.mjs', 'fetch-multipart.json', 'fetch-multipart-fixture.mjs']
      .map(file => copyFile(join(probes, file), join(consumer, file))),
    copyFile(join(probes, 'fetch-contract.json'), join(consumer, 'form.json')),
    copyFile(join(probes, 'fetch-contract-types.ts.fixture'), join(consumer, 'fetch-contract-types.ts')),
    writeFile(join(consumer, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', strict: true, noUncheckedIndexedAccess: true,
        allowImportingTsExtensions: true, noEmit: true, lib: ['ESNext', 'DOM'], types: [],
      },
      files: ['fetch-contract-types.ts'],
    })),
  ]);
  run([node, 'fetch-contract.mjs'], 120_000);
} finally { await rm(consumer, { recursive: true, force: true }); }
