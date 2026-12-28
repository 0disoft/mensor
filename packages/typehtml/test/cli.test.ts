import { describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { VERSION } from '../src/version.ts';

const CLI = resolve(import.meta.dir, '../src/cli.ts');
function cli(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, CLI, ...args]);
  return { exitCode: result.exitCode, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}

describe('TypeHTML CLI', () => {
  it('provides a version and discoverable noninteractive commands', () => {
    const version = cli('--version');
    expect(version.exitCode).toBe(0);
    expect(version.stdout.trim()).toBe(VERSION);
    const help = cli('--help');
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain('typehtml init <directory>');
    expect(help.stdout).toContain('--profile plain|rich|contract|v2|v3');
    expect(help.stdout).toContain('--form <file>');
    expect(help.stdout).toContain('--package-source <local.tgz>');
    expect(help.stdout).toContain('--runtime bun|node');
    expect(help.stdout).toContain('--with-verify');
    expect(help.stdout).toContain('rich, contract, v2, v3 starters');
    expect(cli('init', 'example', '--profile', 'unknown').stdout).toContain('--profile plain|rich|contract|v2|v3');
    expect(help.stdout).toContain('typehtml verify --workspace <file> [--format json|text]');
    expect(help.stdout).toContain('--format v1|v2|v3|v4|v5|v6|v7');
    expect(help.stdout).toContain('does not install dependencies');
  });

  it('uses the selected verify report for usage errors', () => {
    const legacy = cli('verify', '--config');
    expect(legacy.exitCode).toBe(2);
    expect(JSON.parse(legacy.stdout)).toEqual({ format: 'typehtml-verify-report/1', status: 'error', exitCode: 2,
      config: { path: '<cli>' }, steps: [], error: 'usage: typehtml verify --config <file>' });
    const workspace = cli('verify', '--workspace');
    expect(workspace.exitCode).toBe(2);
    expect(JSON.parse(workspace.stdout)).toEqual({ format: 'typehtml-verify-workspace-report/1', status: 'error', exitCode: 2,
      config: { path: '<cli>' }, projects: [], error: 'usage: typehtml verify --workspace <file>' });
    expect(cli('verify', '--workspace', '--format', 'text')).toMatchObject({ exitCode: 2,
      stdout: 'Verify workspace — error (exit 2)\nconfig "<cli>" — "usage: typehtml verify --workspace <file>"\n', stderr: '' });
    expect(cli('verify', '--config', '--format', 'json')).toEqual(legacy);
  });

  it('adds a verification command and baselines to an opted-in rich starter', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'typehtml-cli-verify-'));
    try {
      const directory = join(parent, 'with verify');
      const result = cli('init', directory, '--with-verify', '--profile', 'rich', '--runtime', 'node', '--package-manager', 'npm');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).nextCommands).toContainEqual(['npm', 'run', 'verify']);
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      expect(manifest.scripts.verify).toBe('tsc && node build/verify.js');
      expect(manifest.scripts.check).toBe('npm run generate:check && npm run typecheck && npm run doctor');
      for (const form of ['form.json', 'preview.form.json']) {
        expect(await readFile(join(directory, 'baselines', form), 'utf8')).toBe(await readFile(join(directory, form), 'utf8'));
      }
      const standard = join(parent, 'standard rich');
      const regular = cli('init', standard, '--profile', 'rich');
      expect(JSON.parse(regular.stdout).files).not.toContain('verify.ts');
      const v3 = cli('init', join(parent, 'purchase'), '--profile', 'v3', '--with-verify');
      expect(v3.exitCode).toBe(0);
      expect(JSON.parse(v3.stdout).nextCommands).toContainEqual(['bun', 'run', 'verify']);
      const v2 = cli('init', join(parent, 'legacy'), '--profile', 'v2', '--with-verify');
      expect(v2.exitCode).toBe(0);
      expect(JSON.parse(v2.stdout).nextCommands).toContainEqual(['bun', 'run', 'verify']);
      const invalid = join(parent, 'plain');
      const rejected = cli('init', invalid, '--with-verify');
      expect(rejected.exitCode).toBe(2);
      expect(JSON.parse(rejected.stdout).message).toBe('--with-verify requires --profile rich or contract or v2 or v3');
      expect(cli('init', invalid, '--profile', 'rich', '--with-verify', '--with-verify').exitCode).toBe(2);
      await expect(readFile(join(invalid, 'package.json'))).rejects.toThrow();
    } finally { await rm(parent, { recursive: true, force: true }); }
  });

  it('adds independent in-process and browser checks to the canonical starter', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'typehtml-cli-contract-'));
    try {
      const scaffold = async (name: string, ...flags: string[]) => {
        const directory = join(parent, name);
        const result = cli('init', directory, '--profile', 'contract', '--runtime', 'node', '--package-manager', 'npm', ...flags);
        expect(result.exitCode).toBe(0);
        return { directory, report: JSON.parse(result.stdout), manifest: JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) };
      };
      const fast = await scaffold('fast only', '--with-verify');
      expect(fast.report.files).toContain('verify-fast.ts');
      expect(fast.report.files).not.toContain('verify.ts');
      expect(fast.report.files).not.toContain('client.ts');
      expect(fast.report.nextCommands).toContainEqual(['npm', 'run', 'verify:fast']);
      expect(fast.manifest.scripts['verify:fast']).toBe('npm run generate:check && tsc && node build/verify-fast.js');
      expect(fast.manifest.scripts['verify:browser']).toBeUndefined();
      expect(fast.manifest.devDependencies.playwright).toBeUndefined();

      const browser = await scaffold('browser only', '--with-browser');
      const both = await scaffold('both', '--with-verify', '--with-browser');
      expect(browser.report.files).not.toContain('verify-fast.ts');
      expect(both.report.files).toContain('verify-fast.ts');
      expect(both.report.nextCommands).toContainEqual(['npm', 'run', 'verify:browser']);
      expect(both.manifest.scripts['install:browser']).toBe('playwright install chromium firefox webkit');
      expect(both.manifest.scripts['verify:browser']).toBe(browser.manifest.scripts['verify:browser']);
      for (const file of ['verify-browser.ts', 'baselines/form.json']) {
        expect(await readFile(join(both.directory, file), 'utf8')).toBe(await readFile(join(browser.directory, file), 'utf8'));
      }
      const invalid = cli('init', join(parent, 'invalid'), '--profile', 'contract', '--with-scenarios');
      expect(invalid.exitCode).toBe(2);
      expect(JSON.parse(invalid.stdout).message).toBe('--with-scenarios requires --profile rich');
    } finally { await rm(parent, { recursive: true, force: true }); }
  });

  it.each([
    [],
    ['init'],
    ['init', 'app', '--package-manager', 'yarn'],
    ['init', 'a', 'b'],
    ['init', 'app', '--runtime'],
    ['init', 'app', '--runtime', 'deno'],
    ['init', 'app', '--runtime', 'node', '--runtime', 'bun'],
    ['init', 'app', '--package-source'],
    ['init', 'app', '--package-source', '--package-manager', 'npm'],
    ['init', 'app', '--package-source', 'a.tgz', '--package-source', 'b.tgz'],
    ['generate', '--form', 'a', '--contract', 'b', '--out-dir', 'out'],
  ].map((args) => [args.join(' ') || '(no arguments)', args] as const))('rejects %s with one JSON error report', (_label, args) => {
    const result = cli(...args);
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).status).toBe('configuration-error');
    expect(result.stderr).toBe('');
  });

  it('creates a Node starter with Bun as the independently selected package manager', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'typehtml-cli-node-'));
    try {
      const directory = join(parent, 'node app');
      const result = cli('init', directory, '--runtime', 'node', '--package-manager', 'bun');
      expect(result.exitCode).toBe(0);
      const report = JSON.parse(result.stdout);
      expect(report.runtime).toBe('Node.js >=22.0.0');
      expect(report.packageManager).toBe('bun');
      const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      expect(manifest.scripts.build).toBe('bun run generate && tsc');
      expect(manifest.scripts.dev).toBe('bun run build && node build/server.js');
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('resolves a relative local package path and copies it into a starter containing spaces', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'typehtml-cli-package-'));
    try {
      const archive = gzipSync('archive fixture');
      await writeFile(join(parent, 'local package.tgz'), archive);
      const result = Bun.spawnSync([process.execPath, CLI, 'init', 'app with spaces', '--package-source', 'local package.tgz', '--package-manager', 'npm'], { cwd: parent });
      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toBe('');
      const report = JSON.parse(result.stdout.toString());
      expect(report.files).toContain('vendor/typehtml.tgz');
      const target = join(parent, 'app with spaces');
      const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
      expect(manifest.dependencies['@0disoft/typehtml']).toBe('file:./vendor/typehtml.tgz');
      expect((await readFile(join(target, 'vendor/typehtml.tgz'))).equals(archive)).toBe(true);
      const invalid = cli('init', join(parent, 'invalid app'), '--package-source', join(parent, 'missing.tgz'));
      expect(invalid.exitCode).toBe(2);
      expect(JSON.parse(invalid.stdout).status).toBe('error');
      expect(invalid.stderr).toBe('');
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('creates a standalone starter using paths containing spaces', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'typehtml-cli-init-'));
    try {
      const target = join(parent, 'app with spaces');
      const result = cli('init', target, '--package-manager', 'npm');
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).packageManager).toBe('npm');
      expect(JSON.parse(await readFile(join(target, 'form.json'), 'utf8')).id).toBe('greeting.create');
      const retry = cli('init', target);
      expect(retry.exitCode).toBe(2);
      expect(JSON.parse(retry.stdout).status).toBe('error');
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it('emits requested text and SARIF formats while retaining execution failure status', () => {
    const text = cli('doctor', '--config', 'missing-doctor-file.json', '--format', 'text');
    expect(text.exitCode).toBe(2);
    expect(text.stdout).toContain('TypeHTML Doctor: configuration-error; exit 2');
    const sarif = cli('doctor', '--config', 'missing-doctor-file.json', '--format', 'sarif');
    expect(sarif.exitCode).toBe(2);
    expect(JSON.parse(sarif.stdout).version).toBe('2.1.0');
    expect(JSON.parse(sarif.stdout).runs[0].invocations[0].executionSuccessful).toBe(false);
    for (const flags of [['--format', 'xml'], ['--format', 'text', '--format', 'json'], ['--watch', '--watch']]) {
      expect(cli('doctor', '--config', 'missing.json', ...flags).exitCode).toBe(2);
    }
  });
});
