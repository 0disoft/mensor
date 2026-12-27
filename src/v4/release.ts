import { assessRecovery, type RecoveryCheck } from './recovery.ts';
import { checkQueue } from './queue.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { v4Protocol } from '../form/action-protocol.ts';
import { inspectHtml } from '../v2/doctor.ts';
import { freeze, hash, keys } from '../v2/graph.ts';
import { source, token, type Graph } from './graph.ts';
import { checkDraft, applyPatch, checkPatch, checkSnapshot, type Snapshot, type Draft } from './edit.ts';
import type { Receipt } from './store.ts';
import { features, extensions, type Extensions } from './extensions.ts';
export type { Extensions } from './extensions.ts';
export function buildManifest(graph: Graph, build: string) {
  source(graph);
  token(build);
  return freeze({
    format: 'typehtml-manifest/3',
    build,
    formId: graph.definition.id,
    contract: graph.digest,
    protocol: v4Protocol.transport,
    features,
    extensions: {},
    actions: Object.values(graph.plans).map((p) => ({
      id: p.id,
      url: p.url,
      digest: p.digest,
      executionVersion: p.executionVersion,
      validationDigest: p.validationDigest,
      ...(p.documentScope && { documentScope: p.documentScope, storage: 'typehtml-atomic/1' }),
    })),
  } as const);
}
export async function doctor(graph: Graph, html: string) {
  const report = await inspectHtml({ ...source(graph).wire, plans: graph.plans, digest: graph.digest }, html);
  return { ...report, format: 'typehtml-html-check/5' } as const;
}
export function preflightDraft(graph: Graph, draft: Draft) {
  checkDraft(draft);
  const plan = graph.plans[draft.base.actionId];
  if (!plan?.documentScope) throw new TypeError('unknown draft action');
  if (Object.hasOwn(draft.extensions, 'queue')) checkQueue(plan, draft);
  else applyPatch(plan, draft.base, draft.patch);
  return { action: plan.id, baseCommit: draft.base.commit, changes: draft.patch.changes.length };
}

export type Evidence = Readonly<
  {
    format: 'typehtml-evidence/3';
    environment: string;
    build: string;
    contract: string;
    action: string;
    actionDigest: string;
    extensions: Extensions;
  } & (
    | { kind: 'commit'; receipt: Receipt; floor: number; base: Snapshot; saved: Snapshot }
    | { kind: 'template'; html: string }
  )
>;
export type Verification = Readonly<{
  format: 'typehtml-verify/8';
  environment: string;
  build: string;
  extensions: Extensions;
  evidence: readonly Evidence[];
  drafts: readonly Draft[];
  recovery?: RecoveryCheck;
}>;
export type Checkpoint = Readonly<{
  format: 'typehtml-verify-checkpoint/4';
  environment: string;
  fingerprint: string;
  extensions: Extensions;
}>;

// Offline structural preflight only. It cannot authenticate a host-supplied observation.
export async function verify(graph: Graph, config: Verification, previous?: Checkpoint) {
  keys(config, ['format', 'environment', 'build', 'extensions', 'evidence', 'drafts', 'recovery']);
  if (config.format !== 'typehtml-verify/8' || !Array.isArray(config.evidence) || !Array.isArray(config.drafts))
    throw new TypeError('expected typehtml-verify/8');
  token(config.environment);
  extensions(config.extensions);
  const manifest = buildManifest(graph, config.build);
  const covered = new Set<string>();
  const batches = new Set<string>();
  const commits = new Map<string, { base: Snapshot; saved: Snapshot }>();
  const operations = new Set<string>();
  for (const e of config.evidence) {
    if (
      e.format !== 'typehtml-evidence/3' ||
      e.build !== config.build ||
      e.environment !== config.environment ||
      e.contract !== graph.digest ||
      typeof e.action !== 'string'
    )
      throw new TypeError('foreign evidence');
    extensions(e.extensions);
    const plan = graph.plans[e.action];
    if (!plan || plan.digest !== e.actionDigest) throw new TypeError('unknown action evidence');
    const common = ['format', 'build', 'environment', 'contract', 'action', 'actionDigest', 'kind', 'extensions'];
    if (e.kind === 'commit') {
      keys(e, [...common, 'receipt', 'floor', 'base', 'saved']);
      const receipt: Receipt = e.receipt;
      keys(receipt, ['format', 'commit', 'patch']);
      checkPatch(plan, receipt.patch);
      if (
        receipt.format !== 'typehtml-receipt/4' ||
        !Number.isSafeInteger(receipt.commit) ||
        receipt.commit !== receipt.patch.baseCommit + 1 ||
        !Number.isSafeInteger(e.floor) ||
        e.floor < 0 ||
        e.floor >= receipt.commit
      )
        throw new TypeError('invalid commit evidence');
      checkSnapshot(plan, e.saved);
      const replay = { ...applyPatch(plan, e.base, receipt.patch), commit: receipt.commit };
      if (canonicalJson(replay) !== canonicalJson(e.saved)) throw new TypeError('commit evidence state mismatch');
      const key = canonicalJson([plan.id, receipt.patch.documentId, receipt.patch.epoch, receipt.patch.batchId]);
      if (batches.has(key)) throw new TypeError('duplicate commit evidence');
      batches.add(key);
      const position = (commit: number) =>
        canonicalJson([plan.id, receipt.patch.documentId, receipt.patch.epoch, commit]);
      if (commits.has(position(receipt.commit))) throw new TypeError('conflicting commit evidence');
      const previousState = commits.get(position(receipt.commit - 1))?.saved;
      const nextBase =
        receipt.commit < Number.MAX_SAFE_INTEGER ? commits.get(position(receipt.commit + 1))?.base : undefined;
      if (
        (previousState && canonicalJson(previousState) !== canonicalJson(e.base)) ||
        (nextBase && canonicalJson(nextBase) !== canonicalJson(e.saved))
      )
        throw new TypeError('disconnected commit evidence');
      commits.set(position(receipt.commit), { base: e.base, saved: e.saved });
      for (const { opId } of receipt.patch.changes) {
        const operation = canonicalJson([plan.id, receipt.patch.documentId, receipt.patch.epoch, opId]);
        if (operations.has(operation)) throw new TypeError('duplicate operation evidence');
        operations.add(operation);
      }
    } else if (e.kind === 'template' && !plan.documentScope && typeof e.html === 'string') {
      keys(e, [...common, 'html']);
      const report = await doctor(graph, e.html);
      if (report.problems.length || !report.actions.includes(plan.digest))
        throw new TypeError('invalid template evidence');
    } else throw new TypeError('expected commit evidence for edit action or template for normal POST');
    covered.add(plan.id);
  }
  for (const action of manifest.actions)
    if (!covered.has(action.id)) throw new TypeError('missing evidence: ' + action.id);
  const drafts = config.drafts.map((d) => preflightDraft(graph, d));
  const recovery = await assessRecovery(graph, config.environment, config.build, config.recovery);
  const checkpoint: Checkpoint = {
    format: 'typehtml-verify-checkpoint/4',
    environment: config.environment,
    fingerprint: await hash([manifest, config]),
    extensions: {},
  };
  if (previous !== undefined) {
    keys(previous, ['format', 'environment', 'fingerprint', 'extensions']);
    extensions(previous.extensions);
    if (
      previous.format !== checkpoint.format ||
      previous.environment !== checkpoint.environment ||
      typeof previous.fingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/.test(previous.fingerprint)
    )
      throw new TypeError('incompatible checkpoint');
    extensions(previous.extensions);
  }
  return {
    scope: 'structural-preflight',
    actions: covered.size,
    recovery,
    drafts,
    checkpoint,
    unchanged: previous !== undefined && canonicalJson(previous) === canonicalJson(checkpoint),
  };
}
