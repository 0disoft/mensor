import { expect, test } from 'bun:test';
import { mkdtemp, writeFile, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineForm, releaseMatrix, reviewForward, type EvidenceRecord } from '../../src/v3/index.ts';
import { inspectFleet } from '../../src/v3/fleet.ts';
import { qualify } from '../../src/v3/routes.ts';
import { VERSION } from '../../src/version.ts';

async function fixture() {
  const build = (path: string) => defineForm({
    format: 'typehtml-form/4', id: 'order', retired: [],
    fields: { q: { name: 'qty', type: 'integer', required: true } },
    actions: { save: { path, output: 'opaque', executionVersion: '1', patch: true } },
  });
  const a = await build('/old'), b = await build('/new');
  const routes = [a.plans.save!.url, b.plans.save!.url];
  const ab = await reviewForward(a, b, 'save'), ba = await reviewForward(b, a, 'save');
  const fleet = {
    environment: 'test', complete: true,
    builds: [{ build: 'A', graph: a, routes }, { build: 'B', graph: b, routes }, { build: 'C', graph: b, routes }],
    clients: ['B', 'A'], servers: ['B'], rollback: ['A'],
    scenarios: { save: ['ok', 'native', 'invalid', 'conflict'] },
    forwards: [{ serverBuild: 'A', approval: ba }, { serverBuild: 'B', approval: ab }, { serverBuild: 'C', approval: ab }],
  };
  const policy = { fixtureDigest: 'e'.repeat(64), ttlMs: 600000 };
  const at = Date.now();
  const records: EvidenceRecord[] = [];
  for (const client of fleet.builds.slice(0, 2)) for (const server of fleet.builds.slice(0, 2)) {
    const route = fleet.forwards.find(f => f.serverBuild === server.build && f.approval.source === client.graph.digest);
    for (const [i, scenario] of fleet.scenarios.save.entries()) records.push({
      format: 'typehtml-evidence/2', version: VERSION, fixtureDigest: policy.fixtureDigest,
      clientBuild: client.build, serverBuild: server.build, client: client.graph.digest, server: server.graph.digest,
      digest: client.graph.plans.save!.digest, action: 'save', environment: fleet.environment, scenario,
      status: 'pass', at, expires: at + policy.ttlMs, httpStatus: [200, 303, 422, 409][i],
      ...(i === 2 && { fieldError: true }), ...(route && { forwardDigest: route.approval.digest }),
    });
  }
  return { fleet, records, policy };
}

test('fleet CLI matches API ordering and gates rollback, expired records and blocked routes', async () => {
  const { fleet, records, policy } = await fixture();
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-fleet-'));
  try {
    const file = join(dir, 'fleet.json'), evidence = join(dir, 'evidence.json');
    const builds = fleet.builds.map(b => ({ ...b, graph: b.build + '.v3.json' }));
    for (const b of fleet.builds) await writeFile(join(dir, b.build + '.v3.json'), JSON.stringify(b.graph.definition));
    const config = { ...fleet, builds, policy };
    const cli = async (data: unknown, exit: number, input: unknown = config) => {
      await writeFile(file, JSON.stringify(input));
      await writeFile(evidence, JSON.stringify(data));
      const result = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../../src/cli.ts'),
        'release', 'v3', '--fleet', file, '--evidence', evidence]);
      expect(result.exitCode).toBe(exit);
      return result.stdout.length ? JSON.parse(result.stdout.toString()) : result.stderr.toString();
    };
    const ready = await cli(records, 0);
    expect(ready).toEqual(JSON.parse(JSON.stringify(await releaseMatrix(fleet, records, policy))));
    expect(ready.decision).toBe('READY');
    expect(ready.paths.map((p: {clientBuild: string; serverBuild: string}) => p.clientBuild + p.serverBuild))
      .toEqual(['AA', 'AB', 'BA', 'BB']);
    const expired = records.map(r => r.serverBuild === 'A' && r.clientBuild === 'B' && r.httpStatus === 409
      ? { ...r, at: 1, expires: 2 } : r);
    const partial = await cli(expired, 2);
    expect(partial.rollout.decision).toBe('READY');
    expect(partial.rollback.decision).toBe('INCOMPLETE');
    expect(partial.paths[2].missing).toEqual([409]);
    expect((await cli(records.filter(r => r.serverBuild !== 'A'), 2)).rollback.decision).toBe('INCOMPLETE');
    expect((await cli(records, 2, { ...config, builds: builds.map(b => ({ ...b, routes: [] })) })).decision).toBe('BLOCKED');
    expect(await cli([{ format: 'typehtml-evidence/1' }], 2)).toContain('typehtml-evidence/2');
    expect(await cli(records, 2, { ...config, policy: { ...policy, now: 0 } })).toContain('invalid contract member');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('same digest builds keep separate observations and all approvals are reviewed', async () => {
  const { fleet, records, policy } = await fixture();
  const report = await releaseMatrix({ ...fleet, servers: ['B', 'C'] }, records, policy);
  expect(report.rollout.rows.map(r => r.status)).toEqual(['pass', 'unknown', 'pass', 'unknown']);
  expect(report.paths.find(p => p.clientBuild === 'A' && p.serverBuild === 'C')?.missing).toEqual([200, 303, 422, 409]);
  const unused = fleet.forwards[2]!;
  for (const forwards of [
    [...fleet.forwards, unused],
    [...fleet.forwards.slice(0, 2), { ...unused, approval: { ...unused.approval, digest: 'invalid' } }],
  ]) await expect(releaseMatrix({ ...fleet, forwards }, records, policy)).rejects.toThrow('ambiguous or unapproved');
  for (const code of [200, 303, 422, 409]) {
    const changed = records.map(r => r.forwardDigest && r.httpStatus === code
      ? code === 422 ? { ...r, fieldError: false } : { ...r, httpStatus: 204 } : r);
    expect((await releaseMatrix(fleet, changed, policy)).decision).toBe('INCOMPLETE');
  }
});

test('filtering displayed paths keeps incomplete and failed evidence outside the selection', async () => {
  const { fleet, records, policy } = await fixture();
  const partial = records.filter(r => r.clientBuild !== 'A' || r.serverBuild !== 'B' || r.httpStatus !== 409);
  const hidden = partial.find(r => r.clientBuild === 'A' && r.serverBuild === 'B')!;
  const selection = { clients: new Set(['B']), servers: new Set(['A']) };
  const data: EvidenceRecord[] = [...partial, { ...hidden, status: 'fail' }, { ...hidden, receipts: 'conflict' }];
  const all = qualify(fleet.builds, fleet, data, policy, fleet.environment, fleet.scenarios);
  const subset = qualify(fleet.builds, fleet, data, policy, fleet.environment, fleet.scenarios, selection);
  expect(subset.paths).toEqual(all.paths.filter(p => p.clientBuild === 'B' && p.serverBuild === 'A'));
  expect(subset.records).toEqual(all.records);
  expect(subset.records.filter(r => r.clientBuild === 'A' && r.serverBuild === 'B').map(r => r.status))
    .toEqual(['incomplete', 'incomplete', 'incomplete', 'fail', 'pass']);
});

test('fleet validates target lists and reads large evidence within a dedicated byte limit', async () => {
  const { fleet, records, policy } = await fixture();
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-inventory-'));
  try {
    const file = join(dir, 'fleet.json'), evidence = join(dir, 'evidence.json');
    const builds = fleet.builds.map(b => ({ ...b, graph: b.graph.definition }));
    const config = { ...fleet, builds, policy };
    await writeFile(file, JSON.stringify({ ...config, rollback: undefined }));
    await expect(inspectFleet(file, evidence)).rejects.toThrow('fleet.rollback');
    await writeFile(file, JSON.stringify(config));
    const large = Array.from({ length: 320 }, () => records).flat();
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(2 * 1024 * 1024);
    await writeFile(evidence, JSON.stringify(large));
    expect(await inspectFleet(file, evidence)).toEqual(await releaseMatrix(fleet, records, policy));
    await truncate(evidence, 64 * 1024 * 1024 + 1);
    await expect(inspectFleet(file, evidence)).rejects.toThrow('--evidence exceeds the 64 MiB limit');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
