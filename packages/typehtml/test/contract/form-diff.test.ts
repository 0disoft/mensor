import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFormFiles } from '../../src/contract/form-diff.ts';

const field = { type: 'string', required: true };
const base = { format: 'typehtml-wire-form/1', id: 'profile.save', path: '/profile', fields: { name: field } };

test('identical bytes preserve every comparison profile after declaration validation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-compare-identical-'));
  try {
    const before = join(directory, 'before.json');
    const after = join(directory, 'after.json');
    await writeFile(before, JSON.stringify(base));
    const profiles = ['v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7'] as const;
    for (const profile of profiles) {
      await writeFile(after, JSON.stringify(base, null, 2));
      const differentBytes = await compareFormFiles(before, after, profile);
      expect(differentBytes).toMatchObject({ format: `typehtml-form-diff/${profile.slice(1)}`, status: 'compatible', changes: [] });
      await writeFile(after, JSON.stringify(base));
      expect(await compareFormFiles(before, after, profile)).toEqual(differentBytes);
    }
    const invalid = JSON.stringify({ ...base, fields: {} });
    await Promise.all([writeFile(before, invalid), writeFile(after, invalid)]);
    await expect(compareFormFiles(before, after, 'v5')).rejects.toThrow('invalid field count');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('compares declared changes and keeps CLI enforcement opt-in', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-compare-test-'));
  try {
    const before = join(directory, 'before.json');
    const after = join(directory, 'after.json');
    await writeFile(before, JSON.stringify(base));
    await writeFile(after, JSON.stringify({ ...base, path: '/new-profile', limits: { maxEntries: 1 }, fields: {
      name: { ...field, minLength: 4 }, another: { type: 'string' },
    } }));
    const report = await compareFormFiles(before, after);
    expect(report.status).toBe('breaking');
    expect(report.applicationBehavior).toBe('not-evaluated');
    expect(report.changes.map(({ path, effect }) => [path, effect])).toEqual([
      ['/path', 'breaking'], ['/limits/maxEntries', 'breaking'], ['/fields/another', 'compatible'], ['/fields/name', 'unknown'],
    ]);
    const command = [process.execPath, join(import.meta.dir, '../../src/cli.ts'), 'compare', '--before', before, '--after', after];
    const defaultReport = Bun.spawnSync(command);
    expect(defaultReport.exitCode).toBe(0);
    expect(JSON.parse(defaultReport.stdout.toString())).toEqual(report);
    expect(Bun.spawnSync([...command, '--fail-on', 'breaking']).exitCode).toBe(1);
    expect(Bun.spawnSync([...command, '--fail-on', 'bad']).exitCode).toBe(2);
    await writeFile(after, JSON.stringify({ ...base, fields: { name: { ...field, maxLength: 7 } } }));
    expect((await compareFormFiles(before, after)).status).toBe('unknown');
    expect(Bun.spawnSync([...command, '--fail-on', 'any-risk']).exitCode).toBe(1);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);

test('v2 distinguishes wire compatibility and implicit decoded values without changing v1 gates', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'typehtml-compare-v2-'));
  try {
    const before = join(directory, 'before.json');
    const after = join(directory, 'after.json');
    const fields = { name: { ...field, minLength: 2, maxLength: 12 },
      count: { type: 'integer', minimum: 1, maximum: 10 },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 3 } };
    await writeFile(before, JSON.stringify({ ...base, fields }));
    const updated = { ...fields, name: { ...fields.name, minLength: 1 }, count: { ...fields.count, maximum: 12 },
      tags: { ...fields.tags, maxItems: 4 }, enabled: { type: 'boolean' }, notes: { type: 'array', items: { type: 'string' } } };
    await writeFile(after, JSON.stringify({ ...base, fields: updated }));
    const report = await compareFormFiles(before, after, 'v2');
    expect(report.status).toBe('compatible');
    expect(report.decodedShape).toBe('changed');
    expect(report.changes.map(({ path, wireEffect, decodedShape }) => [path, wireEffect, decodedShape])).toEqual([
      ['/fields/count', 'compatible', 'unchanged'], ['/fields/enabled', 'compatible', 'changed'],
      ['/fields/name', 'compatible', 'unchanged'], ['/fields/notes', 'compatible', 'changed'], ['/fields/tags', 'compatible', 'unchanged'],
    ]);
    const command = [process.execPath, join(import.meta.dir, '../../src/cli.ts'), 'compare', '--before', before, '--after', after];
    expect(Bun.spawnSync([...command, '--format', 'v2', '--fail-on', 'breaking']).exitCode).toBe(0);
    expect(Bun.spawnSync([...command, '--format', 'v2', '--fail-on', 'any-risk']).exitCode).toBe(1);
    await writeFile(after, JSON.stringify({ ...base, fields: { ...fields, name: { ...fields.name, minLength: 4 } } }));
    expect((await compareFormFiles(before, after, 'v2')).status).toBe('breaking');
    expect(Bun.spawnSync([...command, '--format', 'v2', '--fail-on', 'breaking']).exitCode).toBe(1);
    expect(Bun.spawnSync([...command, '--fail-on', 'breaking']).exitCode).toBe(0);
    await writeFile(after, JSON.stringify({ ...base, fields: { ...fields, name: { ...fields.name, pattern: '.*' } } }));
    expect((await compareFormFiles(before, after, 'v2')).decodedShape).toBe('unknown');
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
