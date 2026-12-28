import { canonicalJson } from '../contract/canonical-json.ts';
import { entrySizeFailure } from '../runtime/wire.ts';
import { decode } from '../v2/decode.ts';
import { type Fields, type Node } from '../v2/graph.ts';
import type { Graph, Plan } from './graph.ts';
import { checkSnapshot, snapshot, type Snapshot } from './protocol.ts';

export type Draft = Readonly<{
  format: 'typehtml-draft/1';
  definitionDigest: string;
  snapshot: Snapshot;
}>;

export function validateDraftSnapshot(plan: Plan, data: Snapshot) {
  checkSnapshot(plan, data);
  if (plan.multipart || !plan.action.patch) throw new TypeError('text patch plan required');
  if (data.entries.length > plan.limits.maxEntries || data.revision.includes('\0') || !data.revision.isWellFormed())
    throw new TypeError('invalid draft bounds');
  const encoder = new TextEncoder();
  for (const { key, value } of data.entries) {
    if (
      typeof value !== 'string' ||
      value.includes('\0') ||
      !value.isWellFormed() ||
      entrySizeFailure(encoder.encode(key).length, encoder.encode(value).length, plan.limits)
    )
      throw new TypeError('invalid draft entry');
  }
  return decode(plan, data.entries).issues;
}

export function captureDraft(graph: Graph, data: Snapshot): Draft {
  const plan = graph.plans[data.actionId];
  if (!plan || validateDraftSnapshot(plan, data).length) throw new TypeError('invalid source draft');
  // Never carry a server validation stamp into another editing context.
  return Object.freeze({
    format: 'typehtml-draft/1',
    definitionDigest: graph.digest,
    snapshot: snapshot(plan, data.revision, data.entries),
  });
}

function codec(node: Node): string {
  if (node.type === 'array') return 'array:' + codec(node.items);
  if (node.type === 'boolean') return canonicalJson(['boolean', node.trueValue ?? 'on', node.falseValue ?? null]);
  return node.type;
}

export function describe(graph: Graph, plan: Plan) {
  const index = new Map<string, { owner: string; codec: string; key?: string }>();
  function visit(fields: Fields) {
    for (const [id, node] of Object.entries(fields)) {
      index.set(id, {
        owner: graph.owners[id]!,
        codec: codec(node),
        key: node.type === 'collection' ? node.key : undefined,
      });
      if (node.type === 'collection') visit(node.fields);
    }
  }
  visit(plan.fields);
  return index;
}
