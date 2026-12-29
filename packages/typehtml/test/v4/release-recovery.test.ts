import { test, expect } from 'bun:test';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/v4/cli.ts';
import * as sdk from '../../src/public.ts';

const action = {
  path: '/old',
  patch: true,
  documentScope: 'items',
  requestKey: true,
  executionVersion: '1',
  output: 'opaque',
} as const;
const definition = {
  format: 'typehtml-form/5',
  id: 'supply',
  retired: [],
  fields: {
    rows: {
      name: 'lines',
      type: 'collection',
      key: 'id',
      maxItems: 4,
      fields: {
        id: { type: 'string', name: 'id', required: true },
        q: { type: 'integer', name: 'qty', required: true },
      },
    },
  },
  actions: { save: action },
} as const;
const before = { build: 'a', graph: await sdk.defineForm(definition) };
const graph = await sdk.defineForm({ ...definition, actions: { save: { ...action, path: '/next' } } });
const approval = await sdk.reviewEditTransition(before, { build: 'b', graph }, 'save');
const old = before.graph.plans.save!,
  next = graph.plans.save!;
const path = sdk.rowAddress('rows', 'paper');
const base = sdk.snapshot(old, { documentId: 'doc', epoch: 'epoch' }, [
  { key: path + '.id', value: 'paper' },
  { key: path + '.q', value: '1' },
]);
const patch = sdk.patchEnvelope(old, base, 'batch', [
  { opId: 'update', reads: [path + '.q'], dependsOn: [], change: { op: 'set', name: path + '.q', values: ['2'] } },
]);
const reinsert = sdk.patchEnvelope(old, base, 'swap', [
  { opId: 'delete', reads: [], dependsOn: [], change: { op: 'remove', name: 'rows', row: 'paper' } },
  {
    opId: 'insert',
    reads: [],
    dependsOn: ['delete'],
    change: { op: 'insert', name: 'rows', row: 'paper', values: { q: ['1'] } },
  },
]);
const inputs: sdk.RecoveryInputs = {
  environment: 'ci',
  build: 'b',
  policy: {
    baseline: { build: 'a', definition },
    retention: 2,
    compaction: { every: 2, undo: 1, reconnect: 2 },
    undoFields: [path + '.q'],
    reapply: 'auto',
    fixtures: [{ base, patch, reinsert, approval }],
  },
};
const policy = inputs.policy;
const activeBase = { ...base, contractDigest: next.digest },
  activePatch = { ...patch, contractDigest: next.digest };
const config: sdk.Verification = {
  format: 'typehtml-verify/8',
  environment: 'ci',
  build: 'b',
  extensions: {},
  drafts: [],
  evidence: [
    {
      format: 'typehtml-evidence/3',
      environment: 'ci',
      build: 'b',
      contract: graph.digest,
      action: 'save',
      actionDigest: next.digest,
      extensions: {},
      kind: 'commit',
      receipt: { format: 'typehtml-receipt/4', commit: 1, patch: activePatch },
      floor: 0,
      base: activeBase,
      saved: { ...sdk.applyPatch(next, activeBase, activePatch), commit: 1 },
    },
  ],
};
const evidence = await sdk.collectRecoveryEvidence(graph, inputs);
const required = { ...config, recovery: { mode: 'required' as const, policy, evidence } };

test('failed checkpoint creation preserves existing files and permits retry with the same outputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-recovery-'));
  try {
    const contract = join(dir, 'contract.json');
    const probe = join(dir, 'probe.json');
    const recorded = join(dir, 'recorded.json');
    const checkpoint = join(dir, 'checkpoint.json');
    await writeFile(contract, JSON.stringify(graph.definition));
    await writeFile(probe, JSON.stringify(required));
    await writeFile(checkpoint, 'existing');
    const verify = () => run([
      'verify', 'v4', '--contract', contract, '--config', probe,
      '--collect-recovery', recorded, '--checkpoint', checkpoint,
    ]);
    await expect(verify()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(checkpoint, 'utf8')).toBe('existing');
    await expect(readFile(recorded)).rejects.toMatchObject({ code: 'ENOENT' });
    await unlink(checkpoint);
    await verify();
    expect(JSON.parse(await readFile(recorded, 'utf8')).recovery.evidence).toEqual(evidence);
    expect(JSON.parse(await readFile(checkpoint, 'utf8')).format).toBe('typehtml-verify-checkpoint/4');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('structural evidence must agree within a document epoch, regardless of input order', async () => {
  const initial = config.evidence[0]!;
  if (initial.kind !== 'commit') throw Error('expected commit fixture');
  const record = (base: sdk.Snapshot, opId: string) => {
    const patch = sdk.patchEnvelope(next, base, 'second', [
      { opId, reads: [], dependsOn: [], change: { op: 'set', name: path + '.q', values: ['3'] } },
    ]);
    const commit = base.commit + 1;
    return {
      ...initial,
      kind: 'commit' as const,
      base,
      receipt: { format: 'typehtml-receipt/4' as const, patch, commit },
      saved: { ...sdk.applyPatch(next, base, patch), commit },
    };
  };
  const check = (item: sdk.Evidence) => sdk.verify(graph, { ...config, evidence: [item, initial] });
  await expect(check(record(activeBase, 'second'))).rejects.toThrow('conflicting commit');
  await expect(check(record(initial.saved, 'update'))).rejects.toThrow('duplicate operation');
  await expect(check(record({ ...activeBase, commit: 1 }, 'second'))).rejects.toThrow('disconnected');
  const last = record({ ...activeBase, commit: Number.MAX_SAFE_INTEGER - 1 }, 'last');
  expect((await check(last)).actions).toBe(1);
  const overflow = record({ ...activeBase, commit: Number.MAX_SAFE_INTEGER }, 'overflow');
  await expect(check(overflow)).rejects.toThrow('invalid commit evidence');
  const valid = await check(record(initial.saved, 'second'));
  expect(valid.actions).toBe(1);
  await expect(
    sdk.verify(graph, config, { ...valid.checkpoint, extensions: { required: ['future'] } }),
  ).rejects.toThrow('unsupported required feature');
});

test('invalid recovery feature settings cannot be certified', async () => {
  for (const invalid of [
    JSON.parse('{"undoFields":"qty"}'),
    JSON.parse('{"deterministic":{"check":{"mode":"typo","version":"1"}}}'),
  ]) {
    const result = await sdk.verify(graph, {
      ...config,
      recovery: { mode: 'required', policy: { ...policy, ...invalid }, evidence },
    });
    expect(result.recovery.gate).toBe('hold');
    expect(result.recovery.findings[0]?.reason).toContain('invalid or incomplete');
  }
});

test('isolated recovery exercises all four routes across five failures', async () => {
  expect(evidence).toHaveLength(20);
  for (const direction of ['baseline', 'forward', 'rollback', 'candidate']) {
    const group = evidence.filter((r) => r.direction === direction);
    expect(group.map((r) => [r.scenario, r.reason, r.originalCommits, r.commits])).toEqual([
      ['disconnect', 'confirmed', 1, 1],
      ['reinsert', 'conflict', 0, 1],
      ['delayed', 'confirmed', 1, 1],
      ['compaction', 'expired', 1, 4],
      ['permission', 'denied', 1, 1],
    ]);
  }
  const report = await sdk.verify(graph, required);
  expect(report.recovery).toEqual({
    mode: 'required',
    status: 'verified',
    gate: 'pass',
    checked: 20,
    findings: [],
  });
  expect((await sdk.verify(graph, required, report.checkpoint)).unchanged).toBe(true);
});
test('off, missing, partial and duplicate observations cannot certify recovery', async () => {
  expect((await sdk.verify(graph, config)).recovery).toMatchObject({ status: 'unverified', gate: 'off' });
  const off = await sdk.verify(graph, { ...config, recovery: { mode: 'off' } });
  expect(off.recovery.status).toBe('unverified');
  for (const records of [[], JSON.parse('[null,{}]'), evidence.slice(1), [...evidence, evidence[0]!]]) {
    const report = await sdk.verify(graph, {
      ...config,
      recovery: { mode: 'required', policy, evidence: records },
    });
    expect(report.recovery).toMatchObject({ status: 'unverified', gate: 'hold' });
  }
  const missing = await sdk.verify(graph, { ...config, recovery: { mode: 'observe', policy } });
  expect(missing.recovery).toMatchObject({ status: 'unverified', gate: 'observe' });
});
test('duplicate publication, wrong generation, changed operation or refusal fail the gate even with missing cases', async () => {
  for (const fault of [
    { commits: 2 },
    { originalCommits: 2 },
    { finalState: 'wrong-row' },
    { operations: ['other'] },
    { reason: 'confirmed' },
    { batchId: 'foreign' },
    { floor: 9 },
    { checkpoint: 9 },
  ]) {
    const item = { ...evidence[1]!, ...fault };
    const observed = await sdk.verify(graph, {
      ...config,
      recovery: { mode: 'observe', policy, evidence: [item] },
    });
    expect(observed.recovery).toMatchObject({ status: 'blocked', gate: 'observe' });
    const result = await sdk.verify(graph, {
      ...config,
      recovery: { mode: 'required', policy, evidence: [item] },
    });
    expect(result.recovery).toMatchObject({ status: 'blocked', gate: 'block' });
  }
});
test('a change of scope, policy, build or approval invalidates prior evidence and checkpoint', async () => {
  const { checkpoint } = await sdk.verify(graph, required);
  for (const change of [
    { retention: 3 },
    { compaction: { ...policy.compaction!, every: 1 } },
    { reapply: 'observe' as const },
    { undoFields: [] },
    { deterministic: { size: { version: '2' } } },
    { baseline: { build: 'other', definition } },
    { fixtures: [{ base, patch, reinsert, approval: { ...approval, digest: 'wrong' } }] },
  ]) {
    const result = await sdk.verify(
      graph,
      { ...config, recovery: { mode: 'required', policy: { ...policy, ...change }, evidence } },
      checkpoint,
    );
    expect(result.unchanged).toBe(false);
    expect(result.recovery).toMatchObject({ status: 'unverified', gate: 'hold' });
  }
  const foreign = await sdk.verify(graph, {
    ...required,
    environment: 'prod',
    evidence: config.evidence.map((e) => ({ ...e, environment: 'prod' })),
  });
  expect(foreign.recovery.status).toBe('unverified');
});
test('invalid replacement fixture and missing edit action are not observations', async () => {
  const bad = { ...policy, fixtures: [{ base, patch, reinsert: patch, approval }] };
  await expect(sdk.collectRecoveryEvidence(graph, { ...inputs, policy: bad })).rejects.toThrow('replacement');
  const result = await sdk.verify(graph, {
    ...config,
    recovery: { mode: 'required', policy: { ...policy, fixtures: [] }, evidence },
  });
  expect(result.recovery.gate).toBe('hold');
});
