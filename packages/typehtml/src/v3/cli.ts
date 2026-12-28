import { readFile, writeFile } from 'node:fs/promises';
import { load, graphAt } from '../v2/cli.ts';
import { defineForm, compareForms, type Definition } from './graph.ts';
import { migrateV2 } from './migration.ts';
import { buildManifest, compareManifest } from './release.ts';
import { previewRename, applyRename, type FieldRename, type RenameHistory } from './rename.ts';
import { explainHtml } from './doctor.ts';
import { inspectHtml } from '../v2/doctor.ts';
export async function run(args: string[]) {
  const flags: Record<string, string[]> = {
    migrate: ['from', 'execution-version', 'validation-version', 'to'],
    impact: ['from', 'to'],
    rename: ['contract', 'changes', 'apply', 'reverse', 'to'],
    doctor: ['contract', 'html', 'explain'],
    release: ['fleet', 'evidence'],
    verify: ['config', 'environment', 'jobs', 'previous', 'checkpoint'],
    manifest: ['contract', 'build', 'to', 'inventory', 'enforce'],
  };
  const allowed = flags[args[0]!];
  if (!allowed || args[1] !== 'v3') throw new TypeError('expected a v3 command');
  const seen = new Set<string>();
  for (let i = 2; i < args.length; i++) {
    const flag = args[i]!;
    if (!flag.startsWith('--') || !allowed.includes(flag.slice(2))) throw new TypeError('unexpected option: ' + flag);
    if (seen.has(flag)) throw new TypeError('duplicate option: ' + flag);
    seen.add(flag);
    if (flag !== '--enforce' && flag !== '--explain') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new TypeError('expected a value for ' + flag);
    }
  }
  if (seen.has('--enforce') && !seen.has('--inventory'))
    throw new TypeError('--enforce requires --inventory <observed.json>');
  if (seen.has('--to') && seen.has('--inventory')) throw new TypeError('choose --to or --inventory, not both');
  function option(name: string) {
    const index = args.indexOf('--' + name);
    const value = args[index + 1];
    if (index < 0 || !value || value.startsWith('--')) throw new TypeError('expected --' + name);
    return value;
  }
  if (args[0] === 'release') {
    const { inspectFleet } = await import('./fleet.ts');
    const report = await inspectFleet(option('fleet'), option('evidence'));
    if (report.decision !== 'READY') process.exitCode = 2;
    return report;
  }
  if (args[0] === 'verify') {
    const { inspectWorkspace } = await import('./workspace.ts');
    const environment = option('environment');
    if (!environment.trim()) throw new TypeError('expected a nonempty --environment');
    const jobs = seen.has('--jobs') ? option('jobs') : '1';
    if (!/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(jobs)) throw new TypeError('expected --jobs 1..32');
    const report = await inspectWorkspace(
      await load(option('config')),
      [process.version, process.versions.bun ?? 'node', process.platform, process.arch, environment].join('/'),
      seen.has('--previous') ? await load(option('previous')) : {},
      Number(jobs),
    );
    if (seen.has('--checkpoint'))
      await writeFile(option('checkpoint'), JSON.stringify(report.checkpoints) + '\n', { flag: 'wx' });
    if (!report.passed) process.exitCode = 2;
    return report;
  }
  const graph = async (path: string) => defineForm((await load(path)) as unknown as Definition);
  if (args[0] === 'migrate') {
    const old = await graphAt(option('from'));
    const result = await migrateV2(old, option('execution-version'), option('validation-version'));
    if (args.includes('--to'))
      await writeFile(option('to'), JSON.stringify(result.definition, null, 2) + '\n', { flag: 'wx' });
    return result;
  }
  if (args[0] === 'impact') {
    const before = await graph(option('from'));
    const after = await defineForm((await load(option('to'))) as unknown as Definition, before);
    return compareForms(before, after);
  }
  const current = await graph(option('contract'));
  if (args[0] === 'rename') {
    const modes = args.filter((a) => ['--changes', '--apply', '--reverse'].includes(a));
    if (modes.length !== 1) throw new TypeError('choose exactly one rename mode');
    const save = async (value: unknown) =>
      writeFile(option('to'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    if (args.includes('--changes')) {
      const preview = await previewRename(current, (await load(option('changes'))) as unknown as FieldRename[]);
      if (args.includes('--to')) await save(preview.history);
      return preview;
    }
    const reverse = args.includes('--reverse');
    const history = (await load(option(reverse ? 'reverse' : 'apply'))) as unknown as RenameHistory;
    const next = await applyRename(current, history, reverse);
    await save(next.definition);
    return { formId: next.definition.id, before: current.digest, after: next.digest };
  }
  if (args[0] === 'doctor') {
    const html = await readFile(option('html'), 'utf8');
    const report = seen.has('--explain') ? await explainHtml(current, html) : await inspectHtml(current.wire, html);
    if (report.problems.length) process.exitCode = 2;
    return { ...report, format: 'typehtml-html-check/4' };
  }
  const manifest = buildManifest(current, option('build'));
  if (args.includes('--inventory')) {
    const report = compareManifest(manifest, await load(option('inventory')));
    if (!report.matches && args.includes('--enforce')) process.exitCode = 2;
    return report;
  }
  if (args.includes('--to')) await writeFile(option('to'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}
