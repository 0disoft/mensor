import { canonicalJson } from '../contract/canonical-json.ts';
import { FormHttpError } from '../form/boundary.ts';
import { freeze, hash } from '../v2/graph.ts';
import { fieldIndex } from '../v3/graph.ts';
import { source, token, copy, type Graph, type Plan } from './graph.ts';
import { applyPatch, checkPatch, checkSnapshot, type Snapshot, type Patch } from './edit.ts';
import { checkQueue, type QueueDraft, type QueuePolicy } from './queue.ts';
import { decide } from './reapply.ts';
import { current, documentKey, replace, type AtomicStore, type HistorySegment, type Receipt } from './store.ts';

export type EditBuild = Readonly<{ build: string; graph: Graph }>;
export type BatchLink = Readonly<{
  before: string;
  after: string;
  owner: string;
  baseCommit: number;
  fingerprint: string;
  operations: readonly string[];
}>;
export type Deployment = Readonly<{
  build: string;
  graph: string;
  side: 'before' | 'after';
  approval: string;
  links: readonly BatchLink[];
}>;
export type TransferResult =
  | { status: 'held'; reason: 'scope' | 'generation' | 'history' | 'expired' | 'conflict' | 'disabled' }
  | { status: 'confirmed'; commits: readonly number[] }
  | { status: 'ready'; commits: readonly number[]; draft: QueueDraft };

function behavior(plan: Plan) {
  const { path, label, ...action } = plan.action;
  return canonicalJson([
    plan.formId,
    plan.documentScope,
    plan.executionVersion,
    plan.validationDigest,
    action,
    plan.limits,
  ]);
}
export async function reviewEditTransition(before: EditBuild, after: EditBuild, action: string) {
  token(before.build);
  token(after.build);
  const left = fieldIndex(source(before.graph)),
    right = fieldIndex(source(after.graph));
  const a = before.graph.plans[action],
    b = after.graph.plans[action];
  if (before.build === after.build || !a?.documentScope || !b?.documentScope || behavior(a) !== behavior(b))
    throw new TypeError('expected distinct v4 builds with reversible edit semantics');
  const mapping = [];
  for (const [id, field] of left) {
    const next = right.get(id);
    if (!next || field.owner !== next.owner) throw new TypeError('field ownership changed');
    mapping.push({ id, owner: field.owner, from: field.name, to: next.name });
  }
  if (left.size !== right.size) throw new TypeError('incomplete field mapping');
  const data = {
    format: 'typehtml-edit-transition/1',
    action,
    before: { build: before.build, graph: before.graph.digest, contract: a.digest },
    after: { build: after.build, graph: after.graph.digest, contract: b.digest },
    mapping,
  } as const;
  return freeze({ ...data, digest: await hash(data) });
}
export type EditApproval = Awaited<ReturnType<typeof reviewEditTransition>>;
function conflict(): never {
  throw new FormHttpError(409, 'TRANSITION_CONFLICT');
}
function project(plan: Plan, patch: Patch) {
  const mapped = { ...patch, contractDigest: plan.digest };
  checkPatch(plan, mapped);
  return mapped;
}
function mapSegment(from: Plan, to: Plan, segment: HistorySegment) {
  const base = mapSnapshot(from, to, segment.base);
  const prefix = segment.prefix.map((r) => mapReceipt(from, to, r));
  return { base, prefix };
}
function mapSnapshot(from: Plan, to: Plan, s: Snapshot) {
  checkSnapshot(from, s);
  const mapped = { ...s, contractDigest: to.digest };
  checkSnapshot(to, mapped);
  return mapped;
}
function mapReceipt(from: Plan, to: Plan, r: Receipt) {
  checkPatch(from, r.patch);
  return { ...r, patch: project(to, r.patch) };
}
async function switchBuild(
  store: AtomicStore,
  from: Plan,
  to: Plan,
  id: string,
  version: string,
  approval: EditApproval,
  rollback: boolean,
) {
  const state = await current(store, from, id);
  const src = rollback ? approval.after : approval.before,
    dst = rollback ? approval.before : approval.after;
  if (
    state.version !== version ||
    state.writer !== 'v4' ||
    state.staged ||
    (!state.deployment && rollback) ||
    (state.deployment &&
      (state.deployment.build !== src.build ||
        state.deployment.graph !== src.graph ||
        state.deployment.approval !== approval.digest))
  )
    conflict();
  const deployment: Deployment = {
    build: dst.build,
    graph: dst.graph,
    side: rollback ? 'before' : 'after',
    approval: approval.digest,
    links: state.deployment?.links ?? [],
  };
  const segment = state.segment;
  const next = {
    ...state,
    deployment,
    snapshot: mapSnapshot(from, to, state.snapshot),
    history: state.history.map((h) => ({ ...h, receipt: mapReceipt(from, to, h.receipt) })),
    ...(segment && { segment: { ...segment, ...mapSegment(from, to, segment) } }),
  };
  if (segment?.previous) {
    const key = documentKey(from, id);
    const previous = await store.archive?.(key, segment.previous);
    if (!previous || !store.switchHistory) conflict();
    const value = freeze({
      ...next,
      version: crypto.randomUUID(),
      segment: { ...next.segment!, previous: version },
    });
    if (!(await store.switchHistory(key, version, value, freeze(mapSegment(from, to, previous))))) conflict();
    return value;
  }
  return replace(store, to, state, next);
}

export async function createEditTransition(before: EditBuild, after: EditBuild, approval: EditApproval) {
  before = Object.freeze({ ...before });
  after = Object.freeze({ ...after });
  const verified = await reviewEditTransition(before, after, approval.action);
  if (canonicalJson(verified) !== canonicalJson(approval)) throw new TypeError('unapproved edit transition');
  const a = before.graph.plans[verified.action]!,
    b = after.graph.plans[verified.action]!;
  return {
    activate: (store: AtomicStore, id: string, version: string) =>
      switchBuild(store, a, b, id, version, verified, false),
    rollback: (store: AtomicStore, id: string, version: string) =>
      switchBuild(store, b, a, id, version, verified, true),
    async transfer(
      store: AtomicStore,
      sourceBuild: string,
      input: QueueDraft,
      policy: QueuePolicy,
      allow: (ctx: {
        documentId: string;
        epoch: string;
        scope: string;
        build: string;
      }) => boolean | Promise<boolean>,
    ): Promise<TransferResult> {
      const draft = copy(input);
      const from =
        sourceBuild === verified.before.build ? a : sourceBuild === verified.after.build ? b : undefined;
      if (!from) return { status: 'held', reason: 'disabled' };
      const q = draft.extensions.queue;
      if (q.scope !== policy.scope) return { status: 'held', reason: 'scope' };
      checkQueue(from, draft, policy);
      const { documentId, epoch } = draft.base;
      const state = await store.load(documentKey(from, documentId));
      const deployment = state?.deployment;
      if (!state || !deployment || deployment.approval !== verified.digest || state.writer !== 'v4')
        return { status: 'held', reason: 'disabled' };
      const forward = deployment.build === verified.after.build;
      const to = forward ? b : a;
      if (
        deployment.build !== (forward ? verified.after.build : verified.before.build) ||
        deployment.side !== (forward ? 'after' : 'before') ||
        deployment.graph !== (forward ? verified.after.graph : verified.before.graph)
      )
        conflict();
      if ((await allow({ documentId, epoch, scope: q.scope, build: deployment.build })) !== true)
        return { status: 'held', reason: 'scope' };
      const head = state.snapshot;
      checkSnapshot(to, head);
      if (head.epoch !== epoch || head.documentId !== documentId) return { status: 'held', reason: 'generation' };
      if (
        q.lastCommit > head.commit ||
        !Number.isSafeInteger(state.floor) ||
        state.floor < 0 ||
        state.history.length !== head.commit - state.floor ||
        state.history.some(
          (h, i) =>
            h.receipt.commit !== state.floor + i + 1 ||
            h.receipt.patch.baseCommit !== state.floor + i ||
            h.receipt.patch.epoch !== epoch ||
            h.receipt.patch.documentId !== documentId ||
            h.receipt.patch.contractDigest !== to.digest,
        )
      )
        return { status: 'held', reason: 'history' };
      const links = [...deployment.links];
      const commits: number[] = [],
        pending: Patch[] = [];
      for (const [index, p] of [draft.patch, ...q.following].entries()) {
        const attempt = index === 0 ? q.attempt : undefined;
        const op = project(to, p);
        const fingerprint = await hash(op.changes);
        let link = links.find((l) => l.before === p.batchId || l.after === p.batchId);
        if (!link && links.some((l) => op.changes.some((c) => l.operations.includes(c.opId))))
          return { status: 'held', reason: 'conflict' };
        if (
          link &&
          (link[sourceBuild === verified.before.build ? 'before' : 'after'] !== op.batchId ||
            link.owner !== q.scope ||
            link.fingerprint !== fingerprint ||
            link.baseCommit !== p.baseCommit)
        )
          return { status: 'held', reason: 'conflict' };
        const ids = [p.batchId, link?.before, link?.after, attempt?.batchId].filter((id): id is string => !!id);
        const prior = state.history.find(
          (h) => ids.includes(h.receipt.patch.batchId) || (h.original && ids.includes(h.original.batchId)),
        );
        if (prior) {
          const saved = prior.receipt.patch;
          if (prior.owner !== q.scope) return { status: 'held', reason: 'scope' };
          if (
            pending.length ||
            prior.receipt.commit <= (commits.at(-1) ?? q.lastCommit) ||
            canonicalJson(saved.changes) !== canonicalJson(op.changes) ||
            !(
              saved.baseCommit === p.baseCommit ||
              prior.original?.baseCommit === p.baseCommit ||
              (attempt?.batchId === saved.batchId && attempt.baseCommit === saved.baseCommit)
            )
          )
            return { status: 'held', reason: 'conflict' };
          commits.push(prior.receipt.commit);
          continue;
        }
        if (p.baseCommit < state.floor || ids.some((id) => state.expired.includes(id)))
          return { status: 'held', reason: 'expired' };
        if (attempt && (attempt.baseCommit > head.commit || sourceBuild === deployment.build))
          return { status: 'held', reason: 'conflict' };
        if (p.baseCommit > head.commit || op.changes.some((c) => state.used.includes(c.opId)))
          return { status: 'held', reason: 'conflict' };
        if (p.baseCommit < head.commit && decide(to, state, op) !== 'independent')
          return { status: 'held', reason: 'conflict' };
        try {
          const result = applyPatch(to, head, { ...op, baseCommit: head.commit });
          checkSnapshot(to, result);
          checkSnapshot(from, { ...result, contractDigest: from.digest });
        } catch {
          return { status: 'held', reason: 'conflict' };
        }
        if (!link && sourceBuild !== deployment.build) {
          const fresh = crypto.randomUUID();
          link = {
            before: forward ? p.batchId : fresh,
            after: forward ? fresh : p.batchId,
            owner: q.scope,
            baseCommit: p.baseCommit,
            fingerprint,
            operations: op.changes.map((c) => c.opId),
          };
          links.push(link);
        }
        pending.push({ ...op, batchId: link ? (forward ? link.after : link.before) : p.batchId });
      }
      if (!pending.length) return { status: 'confirmed', commits };
      const converted: QueueDraft = copy({
        format: draft.format,
        base: mapSnapshot(from, to, draft.base),
        patch: pending[0]!,
        extensions: {
          queue: {
            format: q.format,
            scope: q.scope,
            baseCommit: q.baseCommit,
            confirmed: q.confirmed + commits.length,
            lastCommit: commits.at(-1) ?? q.lastCommit,
            following: pending.slice(1),
          },
        },
      });
      checkQueue(to, converted, policy);
      if (links.length !== deployment.links.length)
        await replace(store, to, state, { ...state, deployment: { ...deployment, links } });
      return { status: 'ready', draft: converted, commits };
    },
  };
}
