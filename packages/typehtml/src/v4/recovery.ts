import { canonicalJson } from '../contract/canonical-json.ts';
import { hash, keys } from '../v2/graph.ts';
import { defineForm, token, type Definition, type Graph } from './graph.ts';
import { applyPatch, checkSnapshot, rowAddress, type Patch, type Snapshot } from './edit.ts';
import { createEditTransition, type EditApproval } from './transition.ts';
import type { EditHooks } from './runtime.ts';

export type RecoveryFixture = Readonly<{ approval: EditApproval; base: Snapshot; patch: Patch; reinsert?: Patch }>;
export type RecoveryPolicy = Readonly<{
  baseline: { build: string; definition: Definition };
  retention: number;
  compaction?: { every: number; reconnect: number; undo: number };
  reapply?: 'observe' | 'auto';
  undoFields?: readonly string[];
  deterministic?: NonNullable<EditHooks<object>['validationReuse']>['deterministic'];
  fixtures: readonly RecoveryFixture[];
}>;
export type RecoveryInputs = Readonly<{ build: string; environment: string; policy: RecoveryPolicy }>;
const directions = ['baseline', 'forward', 'rollback', 'candidate'] as const;
const scenarios = ['disconnect', 'reinsert', 'delayed', 'compaction', 'permission'] as const;
export type RecoveryCase = Readonly<{
  action: string;
  direction: (typeof directions)[number];
  scenario: (typeof scenarios)[number];
}>;
export type RecoveryObservation = RecoveryCase &
  Readonly<{
    fingerprint: string;
    batchId: string;
    operations: readonly string[];
    commits: number;
    originalCommits: number;
    finalState: string;
    reason: string;
    floor: number;
    checkpoint: number;
  }>;
export type RecoveryCheck =
  | { mode: 'off' }
  | { mode: 'observe' | 'required'; policy: RecoveryPolicy; evidence?: readonly RecoveryObservation[] };

export async function recoveryMatrix(graph: Graph, inputs: RecoveryInputs) {
  const { policy, build, environment } = inputs;
  token(build);
  token(environment);
  keys(policy, ['baseline', 'retention', 'compaction', 'reapply', 'undoFields', 'deterministic', 'fixtures']);
  const { compaction, retention } = policy;
  if (
    !Number.isSafeInteger(retention) ||
    retention < 1 ||
    !Array.isArray(policy.fixtures) ||
    (policy.reapply !== undefined && !['observe', 'auto'].includes(policy.reapply))
  )
    throw new TypeError('invalid recovery policy');
  if (
    policy.undoFields !== undefined &&
    (!Array.isArray(policy.undoFields) ||
      policy.undoFields.some((field) => typeof field !== 'string' || !field.trim()))
  )
    throw new TypeError('expected an array of undo field addresses');
  if (policy.deterministic !== undefined) {
    keys(policy.deterministic);
    for (const rule of Object.values(policy.deterministic)) {
      keys(rule, ['version', 'mode']);
      if (
        typeof rule.version !== 'string' ||
        !rule.version.trim() ||
        (rule.mode !== undefined && rule.mode !== 'shadow' && rule.mode !== 'reuse')
      )
        throw new TypeError('expected a deterministic rule version and optional shadow or reuse mode');
    }
  }
  if (compaction !== undefined) {
    keys(compaction, ['every', 'reconnect', 'undo']);
    if (
      ![compaction.every, compaction.reconnect, compaction.undo].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      !compaction.every
    )
      throw new TypeError('invalid recovery windows');
  }
  const window = Math.max(retention, compaction?.reconnect ?? 0, compaction?.undo ?? 0);
  const rotation = compaction?.every ?? 1;
  if (!Number.isSafeInteger(window + rotation)) throw new TypeError('invalid recovery horizon');
  const before = { build: policy.baseline.build, graph: await defineForm(policy.baseline.definition) };
  const after = { build, graph };
  const fingerprint = await hash(['typehtml-recovery/2', environment, build, graph.digest, policy]);
  const rows = [];
  const actions = Object.values(graph.plans).filter((p) => p.documentScope);
  if (!actions.length || policy.fixtures.length !== actions.length)
    throw new TypeError('one fixture per edit action required');
  for (const target of actions) {
    const fixture: RecoveryFixture | undefined = policy.fixtures.find((f) => f.approval.action === target.id);
    if (!fixture) throw new TypeError('missing recovery fixture');
    const transition = await createEditTransition(before, after, fixture.approval);
    const plan = before.graph.plans[target.id]!;
    const { base, reinsert } = fixture;
    const patch: Patch = fixture.patch;
    const change: Patch['changes'][number]['change'] | undefined = patch.changes[0]?.change;
    if (base.commit !== 0 || patch.changes.length !== 1 || change?.op !== 'set')
      throw new TypeError('expected one initial text edit');
    const saved = applyPatch(plan, base, patch);
    checkSnapshot(plan, saved);
    const targets = base.entries.filter((e) => e.key === change.name);
    if (targets.length !== 1 || change.values.length !== 1 || targets[0]!.value === change.values[0])
      throw new TypeError('expected a changed existing scalar');
    const expectedEntries = base.entries.map((e) =>
      e.key === change.name ? { key: e.key, value: change.values[0] } : e,
    );
    if (
      canonicalJson(saved.entries) !== canonicalJson(expectedEntries) ||
      canonicalJson(base.rows) !== canonicalJson(saved.rows)
    )
      throw new TypeError('unexpected edit target');
    const collection = Object.values(plan.fields).some((f) => f.type === 'collection');
    let replaced: Snapshot | undefined;
    if (collection) {
      if (!reinsert) throw new TypeError('row replacement fixture required');
      replaced = applyPatch(plan, base, reinsert);
      checkSnapshot(plan, replaced);
      const row = change.name.slice(0, change.name.lastIndexOf('}') + 1);
      const insertion = reinsert.changes.find(
        (c) => 'row' in c.change && c.change.op === 'insert' && rowAddress(c.change.name, c.change.row) === row,
      );
      if (
        !insertion ||
        replaced.rows[row] !== 'i:' + insertion.opId ||
        !row ||
        !base.rows[row] ||
        !replaced.rows[row] ||
        base.rows[row] === replaced.rows[row] ||
        canonicalJson(replaced.entries) !== canonicalJson(base.entries) ||
        reinsert.batchId === patch.batchId ||
        reinsert.changes.some((op) => op.opId === patch.changes[0]!.opId)
      )
        throw new TypeError('expected same-value row replacement');
    }
    for (const direction of directions)
      for (const scenario of scenarios) {
        if (scenario === 'reinsert' && !collection) continue;
        const source = direction === 'candidate' || direction === 'rollback' ? after : before;
        const active = direction === 'candidate' || direction === 'forward' ? after : before;
        const action = target.id;
        const test = { direction, scenario, action };
        const commits = scenario === 'compaction' ? window + rotation : 1;
        const expected: RecoveryObservation = {
          ...test,
          fingerprint: await hash([fingerprint, test]),
          batchId: patch.batchId,
          operations: patch.changes.map((op) => op.opId),
          commits,
          originalCommits: scenario === 'reinsert' ? 0 : 1,
          finalState: await hash({
            ...(scenario === 'reinsert' ? replaced : saved),
            contractDigest: active.graph.plans[action]!.digest,
            commit: commits,
          }),
          reason:
            scenario === 'permission'
              ? 'denied'
              : scenario === 'compaction'
                ? 'expired'
                : scenario === 'reinsert'
                  ? 'conflict'
                  : 'confirmed',
          floor: scenario === 'compaction' ? rotation : 0,
          checkpoint: scenario === 'compaction' && compaction ? rotation : 0,
        };
        rows.push({ test, expected, fixture, transition, source, active, before, after });
      }
  }
  return rows;
}

const id = (test: RecoveryCase) =>
  [test?.action, test?.direction, test?.scenario].every((v) => typeof v === 'string')
    ? canonicalJson([test.action, test.direction, test.scenario])
    : '';
export async function assessRecovery(graph: Graph, environment: string, build: string, check?: RecoveryCheck) {
  if (check === undefined || check.mode === 'off')
    return { mode: 'off', status: 'unverified', gate: 'off', checked: 0, findings: [] } as const;
  keys(check, ['mode', 'policy', 'evidence']);
  if (check.mode !== 'required' && check.mode !== 'observe') throw new TypeError('invalid recovery mode');
  const findings: Array<Partial<RecoveryCase> & { reason: string }> = [];
  let checked = 0,
    blocked = false;
  let matrix: Awaited<ReturnType<typeof recoveryMatrix>>;
  try {
    matrix = await recoveryMatrix(graph, { environment, build, policy: check.policy });
  } catch (error) {
    findings.push({ reason: 'invalid or incomplete recovery inputs: ' + String(error) });
    matrix = [];
  }
  const evidence = check.evidence ?? [];
  if (!Array.isArray(evidence)) throw new TypeError('invalid recovery evidence');
  const known = new Set(matrix.map((row) => id(row.test)));
  for (const item of evidence) if (!known.has(id(item))) findings.push({ reason: 'unexpected recovery case' });
  for (const { test, expected } of matrix) {
    const observations = evidence.filter((item) => id(item) === id(test));
    if (observations.length !== 1)
      findings.push({ ...test, reason: observations.length ? 'duplicate' : 'missing' });
    for (const item of observations) {
      if (item.fingerprint !== expected.fingerprint) {
        findings.push({ ...test, reason: 'stale' });
        continue;
      }
      const fields = [
        'batchId',
        'operations',
        'commits',
        'originalCommits',
        'finalState',
        'reason',
        'floor',
        'checkpoint',
      ] as const;
      if (fields.some((key) => item[key] === undefined)) findings.push({ ...test, reason: 'incomplete' });
      else checked++;
      for (const key of fields) {
        if (item[key] !== undefined && canonicalJson(item[key]) !== canonicalJson(expected[key])) {
          blocked = true;
          findings.push({ ...test, reason: key + ' mismatch' });
        }
      }
    }
  }
  const status = blocked ? 'blocked' : findings.length ? 'unverified' : 'verified';
  const gate = check.mode === 'observe' ? 'observe' : blocked ? 'block' : findings.length ? 'hold' : 'pass';
  return { mode: check.mode, status, gate, checked, findings } as const;
}
