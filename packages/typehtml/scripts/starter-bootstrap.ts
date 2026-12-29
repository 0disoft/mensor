import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initProject, type PackageManager } from '../src/init.ts';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length === 0) {
  console.log('node create-typehtml.mjs <directory> [--package-manager bun|npm] [--runtime node|bun] [--profile plain|rich] [--with-verify]');
} else {
  try {
    const directory = args.shift()!;
    let packageManager: PackageManager = 'npm';
    let runtime: 'node' | 'bun' = 'node';
    let profile: 'plain' | 'rich' | undefined;
    let withVerify = false;
    const seen = new Set<string>();
    for (let index = 0; index < args.length; index++) {
      const flag = args[index]!;
      if (seen.has(flag)) throw new TypeError(`duplicate option: ${flag}`);
      seen.add(flag);
      if (flag === '--with-verify') { withVerify = true; continue; }
      const value = args[++index];
      if (flag === '--package-manager' && (value === 'bun' || value === 'npm')) packageManager = value;
      else if (flag === '--runtime' && (value === 'bun' || value === 'node')) runtime = value;
      else if (flag === '--profile' && (value === 'plain' || value === 'rich')) profile = value;
      else throw new TypeError('expected --package-manager bun|npm, --runtime node|bun, --profile plain|rich, or --with-verify');
    }
    if (directory.startsWith('-')) throw new TypeError('expected a target directory');
    const packageSource = resolve(dirname(fileURLToPath(import.meta.url)), 'typehtml.tgz');
    console.log(JSON.stringify(await initProject({ directory, packageManager, packageSource, runtime, profile, withVerify }), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
