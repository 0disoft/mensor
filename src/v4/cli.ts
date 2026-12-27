import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { load } from '../v2/cli.ts';
import * as v3 from '../v3/graph.ts';
import { defineForm, type Definition } from './graph.ts';
import { migrateV3 } from './migration.ts';
import { buildManifest, doctor, verify, preflightDraft, type Verification, type Checkpoint } from './release.ts';
import { collectRecoveryEvidence } from './replay.ts';
import type { Draft } from './edit.ts';

export async function run(args: string[]) {
  const command = args[0]!;
  const options = new Map<string, string>();
  const flags: Record<string, string[]> = {
    migrate: ['from', 'scopes', 'to'],
    manifest: ['contract', 'build', 'to'],
    doctor: ['contract', 'html'],
    verify: ['contract', 'config', 'previous', 'checkpoint', 'collect-recovery'],
    draft: ['contract', 'from'],
  };
  if (!Object.hasOwn(flags, command)) throw new TypeError('unknown v4 command');
  for (let i = 2; i < args.length; i += 2) {
    const flag = args[i]!,
      value = args[i + 1];
    if (
      !flag.startsWith('--') ||
      !flags[command]!.includes(flag.slice(2)) ||
      options.has(flag.slice(2)) ||
      !value ||
      value.startsWith('--')
    )
      throw new TypeError('invalid or duplicate option: ' + flag);
    options.set(flag.slice(2), value);
  }
  function option(k: string) {
    const value = options.get(k);
    if (!value) throw new TypeError('missing --' + k);
    return value;
  }
  async function save(outputs: Record<string, unknown>) {
    const created = [];
    try {
      for (const [name, data] of Object.entries(outputs)) {
        if (!options.has(name)) continue;
        const path = option(name);
        const body = JSON.stringify(data, null, 2) + '\n';
        const file = await open(path, 'wx');
        try {
          const { dev, ino } = await file.stat({ bigint: true });
          created.push({ path, dev, ino });
          await file.writeFile(body);
        } finally {
          await file.close();
        }
      }
    } catch (cause) {
      const failures = [];
      for (const { path, dev, ino } of created.reverse()) {
        try {
          const current = await lstat(path, { bigint: true });
          if (current.dev === dev && current.ino === ino) await unlink(path);
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError([cause, ...failures], `Failed to clean up v4 outputs after ${String(cause)}`);
      throw cause;
    }
  }
  if (command === 'migrate') {
    const old = await v3.defineForm((await load(option('from'))) as unknown as v3.Definition);
    const result = await migrateV3(old, (await load(option('scopes'))) as Record<string, string>);
    await save({ to: result.definition });
    return result.definition;
  }
  const graph = await defineForm((await load(option('contract'))) as unknown as Definition);
  if (command === 'manifest') {
    const result = buildManifest(graph, option('build'));
    await save({ to: result });
    return result;
  }
  if (command === 'doctor') {
    const result = await doctor(graph, await readFile(option('html'), 'utf8'));
    if (result.problems.length) process.exitCode = 2;
    return result;
  }
  if (command === 'draft') return preflightDraft(graph, (await load(option('from'))) as unknown as Draft);
  let config = (await load(option('config'))) as unknown as Verification;
  if (options.has('collect-recovery')) {
    const { build, environment, recovery } = config;
    if (!recovery || recovery.mode === 'off')
      throw new TypeError('configure recovery observation or required mode before collection');
    const evidence = await collectRecoveryEvidence(graph, { build, environment, policy: recovery.policy });
    config = { ...config, recovery: { ...recovery, evidence } };
  }
  const result = await verify(
    graph,
    config,
    options.has('previous') ? ((await load(option('previous'))) as unknown as Checkpoint) : undefined,
  );
  if (result.recovery.gate === 'hold' || result.recovery.gate === 'block') process.exitCode = 2;
  await save({ 'collect-recovery': config, checkpoint: result.checkpoint });
  return result;
}
