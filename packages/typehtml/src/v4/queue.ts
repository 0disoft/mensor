import { canonicalJson } from '../contract/canonical-json.ts';
import { keys } from '../v2/graph.ts';
import { applyPatch, checkDraft, checkSnapshot, rowPaths, type Draft, type Patch, type Snapshot } from './edit.ts';
import { copy, token, type Plan } from './graph.ts';

export type QueuePolicy = Readonly<{ scope: string; fields: readonly string[] }>;
type Cursor = Readonly<{
  format: 'typehtml-queue/1';
  scope: string;
  baseCommit: number;
  confirmed: number;
  lastCommit: number;
  following: readonly Patch[];
  attempt?: Patch;
}>;
export type QueueDraft = Draft & { readonly extensions: { readonly queue: Cursor } };

export function checkQueue(plan: Plan, draft: Draft, policy?: QueuePolicy): asserts draft is QueueDraft {
  checkDraft(draft);
  keys(draft.extensions, ['queue']);
  const q = draft.extensions.queue as Cursor;
  keys(q, ['format', 'scope', 'baseCommit', 'confirmed', 'lastCommit', 'following', 'attempt']);
  token(q.scope);
  if (
    q.format !== 'typehtml-queue/1' ||
    q.baseCommit !== draft.base.commit ||
    !Number.isSafeInteger(q.confirmed) ||
    q.confirmed < 0 ||
    !Number.isSafeInteger(q.lastCommit) ||
    q.lastCommit < q.baseCommit + q.confirmed ||
    (!q.confirmed && q.lastCommit !== q.baseCommit) ||
    !Array.isArray(q.following) ||
    q.following.length >= 256
  )
    throw new TypeError('invalid queue cursor');
  const fields = policy && new Set(policy.fields);
  if (policy && (policy.scope !== q.scope || draft.base.entries.some((e) => !fields?.has(e.key))))
    throw new TypeError('queue scope or field policy changed');
  const ids = new Set<string>(),
    batches = new Set<string>();
  for (const patch of [draft.patch, ...q.following]) {
    applyPatch(plan, draft.base, patch);
    if (batches.has(patch.batchId)) throw new TypeError('duplicate queued batch');
    batches.add(patch.batchId);
    for (const op of patch.changes) {
      if (ids.has(op.opId)) throw new TypeError('duplicate queued operation');
      ids.add(op.opId);
      if (
        (op.change.op !== 'set' && op.change.op !== 'unset') ||
        (fields && [op.change.name, ...Object.keys(op.reads)].some((name) => !fields.has(name)))
      )
        throw new TypeError('queue requires allowed text edits and reads');
    }
  }
  if (q.attempt !== undefined) {
    const { batchId, baseCommit } = q.attempt;
    token(batchId);
    if (
      !Number.isSafeInteger(baseCommit) ||
      baseCommit < q.lastCommit ||
      (baseCommit === q.baseCommit ? batchId !== draft.patch.batchId : batches.has(batchId)) ||
      canonicalJson(q.attempt) !== canonicalJson({ ...draft.patch, batchId, baseCommit })
    )
      throw new TypeError('queue attempt mismatch');
  }
}

export function captureEditQueue(
  plan: Plan,
  base: Snapshot,
  patches: readonly Patch[],
  policy: QueuePolicy,
): QueueDraft {
  checkSnapshot(plan, base);
  const [patch, ...following] = patches;
  if (!patch) throw new TypeError('empty edit queue');
  const allowed = new Set(policy.fields);
  const entries = base.entries.filter((e) => allowed.has(e.key));
  const rows = Object.fromEntries(Array.from(rowPaths(entries), (path) => [path, base.rows[path]!]));
  const safe = { ...base, entries, rows };
  try {
    checkSnapshot(plan, safe);
  } catch {
    throw new TypeError('allowed fields must form a valid text snapshot including row keys');
  }
  const draft: QueueDraft = copy({
    format: 'typehtml-draft/2',
    base: safe,
    patch,
    extensions: {
      queue: {
        format: 'typehtml-queue/1',
        scope: policy.scope,
        baseCommit: base.commit,
        confirmed: 0,
        lastCommit: base.commit,
        following,
      },
    },
  });
  checkQueue(plan, draft, policy);
  return draft;
}
