import { canonicalJson } from '../contract/canonical-json.ts';
import { freeze, keys } from '../v2/graph.ts';
import type { Plan } from './graph.ts';
import {
  applyPatch,
  checkDraft,
  checkSnapshot,
  patchEnvelope,
  rowAddress,
  rowPaths,
  type Draft,
  type Snapshot,
  type Intent,
  type Patch,
} from './edit.ts';

export type RowConflict = Readonly<{
  opId: string;
  path: string;
  role: 'target' | 'parent' | 'anchor' | 'read';
  kind: 'replaced' | 'deleted' | 'moved' | 'occupied';
}>;

export type EditReview =
  | { readonly status: 'manual'; readonly reason: 'missing-generations' | 'different-epoch' }
  | { readonly status: 'review'; readonly conflicts: readonly RowConflict[] };

// Only a reversal between surviving siblings establishes a relative move.
// Insertion, deletion and replacement alone must not count as moves.
function movedRows(base: Snapshot, current: Snapshot) {
  const ranks = new Map(Array.from(rowPaths(base.entries), (path, i) => [path, i] as const));
  const siblings = new Map<string, string[]>();
  for (const path of rowPaths(current.entries)) {
    if (base.rows[path] !== current.rows[path]) continue;
    const group = path.slice(0, path.lastIndexOf('{'));
    const paths = siblings.get(group) ?? [];
    paths.push(path);
    siblings.set(group, paths);
  }
  const moved = new Set<string>();
  for (const paths of siblings.values()) {
    let max = -1,
      min = Infinity;
    for (const path of paths) {
      const rank = ranks.get(path)!;
      if (rank < max) moved.add(path);
      max = Math.max(max, rank);
    }
    for (const path of paths.reverse()) {
      const rank = ranks.get(path)!;
      if (rank > min) moved.add(path);
      min = Math.min(min, rank);
    }
  }
  return moved;
}

export function inspectEditConflicts(plan: Plan, draft: unknown, current: Snapshot): EditReview {
  checkSnapshot(plan, current);
  if (!draft || typeof draft !== 'object' || !('format' in draft) || draft.format !== 'typehtml-draft/2')
    return { status: 'manual', reason: 'missing-generations' };
  const input = draft as Draft;
  checkDraft(input);
  const { base, patch } = input;
  applyPatch(plan, base, patch);
  if (base.documentId !== current.documentId) throw new TypeError('different edit document');
  if (base.epoch !== current.epoch) return { status: 'manual', reason: 'different-epoch' };
  if (
    current.commit < base.commit ||
    (current.commit === base.commit && canonicalJson(base) !== canonicalJson(current))
  )
    throw new TypeError('inconsistent current snapshot');
  const moved = movedRows(base, current);
  const conflicts: RowConflict[] = [];
  for (const { opId, change, rows, reads } of patch.changes) {
    const target =
      'row' in change
        ? rowAddress(change.name, change.row)
        : change.name.slice(0, change.name.lastIndexOf('}') + 1);
    const anchor =
      'before' in change && change.before !== undefined ? rowAddress(change.name, change.before) : undefined;
    const paths = Object.keys(rows);
    const parents = paths.filter((path) => target.startsWith(path + '.'));
    const readTargets = Object.keys(reads).map((name) => name.slice(0, name.lastIndexOf('}') + 1));
    const failedParents: string[] = [];
    for (const path of paths.sort((a, b) => a.length - b.length)) {
      // A generation inserted earlier in this local batch has no server counterpart.
      if (rows[path] !== base.rows[path] || failedParents.some((parent) => path.startsWith(parent + '.')))
        continue;
      const role =
        path === target
          ? 'target'
          : path === anchor
            ? 'anchor'
            : parents.includes(path) || readTargets.some((name) => name.startsWith(path + '.'))
              ? 'parent'
              : 'read';
      const kind = !current.rows[path]
        ? 'deleted'
        : current.rows[path] !== rows[path]
          ? 'replaced'
          : moved.has(path)
            ? 'moved'
            : undefined;
      if (!kind) continue;
      conflicts.push({ opId, path, role, kind });
      if (kind !== 'moved') failedParents.push(path);
    }
    if (
      change.op === 'insert' &&
      current.rows[target] &&
      base.rows[target] !== current.rows[target] &&
      parents.every((parent) => rows[parent] === current.rows[parent])
    ) {
      conflicts.push({ opId, path: target, role: 'target', kind: 'occupied' });
    }
  }
  return freeze({ status: 'review', conflicts } as const);
}

export type EditChoice = Readonly<Pick<Intent, 'change' | 'reads'> & { originalOpId: string }>;

/** Explicit full-batch decisions in original order. Never send or infer a replacement target. */
export function rewriteEdit(plan: Plan, draft: Draft, current: Snapshot, choices: readonly EditChoice[]): Patch {
  if (inspectEditConflicts(plan, draft, current).status !== 'review')
    throw new TypeError('manual comparison required');
  const originals = draft.patch.changes;
  if (!Array.isArray(choices) || choices.length !== originals.length)
    throw new TypeError('review every operation');
  const ids = new Map(originals.map((op) => [op.opId, crypto.randomUUID()]));
  const intents = originals.map(({ opId, dependsOn }, i) => {
    const choice = choices[i];
    keys(choice, ['originalOpId', 'change', 'reads']);
    if (!choice || choice.originalOpId !== opId || !Array.isArray(choice.reads))
      throw new TypeError('expected explicit choice in patch order');
    return {
      opId: ids.get(opId)!,
      change: choice.change,
      reads: choice.reads,
      dependsOn: dependsOn.map((id) => ids.get(id)!),
    };
  });
  return patchEnvelope(plan, current, crypto.randomUUID(), intents);
}
