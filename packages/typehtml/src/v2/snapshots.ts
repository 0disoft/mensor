import { isV3, patchEnvelope } from '../v3/protocol.ts';
import { decision, mergeOrder } from './merge.ts';
import { applyPatch, parsePatch, type Change, type Snapshot } from './patch.ts';
import { isValidRequestKey } from '../form/request-key.ts';
import { decode, resolveField } from './decode.ts';
import { encodeRowKey, decodeRowKey } from '../form/row-address.ts';
import type { Fields, Plan } from './graph.ts';
import { WireError, entrySizeFailure, type FormEntry } from '../runtime/wire.ts';

class Group {
  values = new Map<string, string[]>();
  rows = new Map<string, Map<string, Group>>();
}
class Analysis {
  private readonly fields = new Map<string, NonNullable<ReturnType<typeof resolveField>>>();
  private readonly tokens = new Map<string, string>();
  constructor(readonly plan: Plan) {}
  prefix(name: string, id: string) {
    let token = this.tokens.get(id);
    if (!token) {
      token = encodeRowKey(id);
      this.tokens.set(id, token);
    }
    return name + '{' + token + '}.';
  }
  tree(snapshot: Snapshot) {
    const root = new Group();
    for (const { key, value } of snapshot.entries) {
      const field = this.fields.get(key) ?? resolveField(this.plan.fields, key);
      if (!field || typeof value !== 'string') throw new TypeError('unknown field');
      this.fields.set(key, field);
      let group = root,
        name = '';
      for (const part of field.address) {
        if ('field' in part) name = part.field;
        else {
          if (!group.rows.has(name)) group.rows.set(name, new Map());
          const rows = group.rows.get(name)!;
          if (!rows.has(part.row)) rows.set(part.row, new Group());
          group = rows.get(part.row)!;
        }
      }
      if (!group.values.has(name)) group.values.set(name, []);
      group.values.get(name)!.push(value);
    }
    return root;
  }
}
function flatten(analysis: Analysis, fields: Fields, group: Group, prefix = '', entries: FormEntry[] = []) {
  for (const [name, node] of Object.entries(fields)) {
    if (node.type === 'collection') {
      for (const [id, row] of group.rows.get(name) ?? []) {
        const identity = row.values.get(node.key);
        if (identity?.length !== 1 || identity[0] !== id) throw new TypeError('invalid identity');
        flatten(analysis, node.fields, row, analysis.prefix(prefix + name, id), entries);
      }
    } else for (const value of group.values.get(name) ?? []) entries.push({ key: prefix + name, value });
  }
  return entries;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Retain a longest ordered subsequence so a rotation costs one move.
function stableRows(left: Map<string, Group>, right: Map<string, Group>) {
  const rank = new Map([...left.keys()].map((id, i) => [id, i]));
  const tails: string[] = [],
    prev = new Map<string, string | undefined>();
  for (const id of right.keys()) {
    const n = rank.get(id);
    if (n === undefined) continue;
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rank.get(tails[mid]!)! < n) lo = mid + 1;
      else hi = mid;
    }
    prev.set(id, tails[lo - 1]);
    tails[lo] = id;
  }
  const stable = new Set<string>();
  for (let id = tails.at(-1); id !== undefined; id = prev.get(id)) stable.add(id);
  return stable;
}
/** Compare field values, repeated value order and collection order, ignoring unrelated HTML control order. */
export function diffSnapshots(plan: Plan, base: Snapshot, edited: Snapshot) {
  return analyze(plan, base, edited, {}, {});
}
export interface PatchTokens {
  csrfToken?: string;
  requestKey?: string;
}
interface Diagnostic {
  reason?: string;
  actual?: number;
  limit?: number;
  field?: string;
  bytes?: number;
  exact?: boolean;
}
export function inspectPatch(plan: Plan, base: Snapshot, edited: Snapshot, tokens: PatchTokens = {}) {
  const report: Diagnostic = {};
  return diagnosed(analyze(plan, base, edited, tokens, report), report);
}
function diagnosed(result: ReturnType<typeof analyze>, report: Diagnostic) {
  if (result.kind === 'patch' || result.kind === 'unchanged') return { ...report, ...result, ok: true } as const;
  return {
    ...report,
    ...result,
    ok: false,
    reason: report.reason ?? result.kind.toUpperCase().replaceAll('-', '_'),
  } as const;
}
function analyze(
  plan: Plan,
  base: Snapshot,
  edited: Snapshot,
  tokens: PatchTokens,
  report: Diagnostic,
  analysis = new Analysis(plan),
  trees?: [Group, Group],
) {
  function fail(reason: string, actual?: number, limit?: number, field?: string) {
    Object.assign(report, { reason, actual, limit, field });
    return { kind: 'invalid' } as const;
  }
  if (!plan.action.patch || plan.multipart) return { kind: 'unsupported' } as const;
  if (!base.revision || base.revision !== edited.revision) return { kind: 'stale' } as const;
  const changes: Change[] = [];
  const shrinking = new Set<Change>();
  let size = base.entries.length;
  let overflow = false;
  function append(change: Change, delta: number) {
    changes.push(change);
    if (delta < 0) shrinking.add(change);
    size += delta;
    if (size > plan.limits.maxEntries) overflow = true;
  }
  function visit(fields: Fields, a: Group, b: Group, path: string) {
    for (const [key, node] of Object.entries(fields)) {
      const name = path + key;
      if (node.type !== 'collection') {
        const values = b.values.get(key);
        const previous = a.values.get(key);
        if (!same(previous, values))
          append(
            values ? { op: 'set', name, values } : { op: 'unset', name },
            (values?.length ?? 0) - (previous?.length ?? 0),
          );
        continue;
      }
      const left = a.rows.get(key) ?? new Map<string, Group>(),
        right = b.rows.get(key) ?? new Map<string, Group>();
      for (const [row, item] of left)
        if (!right.has(row)) append({ op: 'remove', name, row }, -flatten(analysis, node.fields, item).length);
      const stable = stableRows(left, right);
      let before: string | undefined;
      for (const row of [...right.keys()].reverse()) {
        if (!left.has(row)) {
          const values = Object.fromEntries([...right.get(row)!.values].filter(([k]) => k !== node.key));
          const added = 1 + Object.values(values).reduce((count, list) => count + list.length, 0);
          append({ op: 'insert', name, row, values, ...(before !== undefined && { before }) }, added);
        } else if (!stable.has(row)) changes.push({ op: 'move', name, row, ...(before !== undefined && { before }) });
        before = row;
      }
      for (const [id, item] of right) {
        const prior = left.get(id) ?? new Group();
        if (!left.has(id)) prior.values = item.values;
        visit(node.fields, prior, item, analysis.prefix(name, id));
      }
    }
  }
  try {
    const [a, b] = trees ?? [analysis.tree(base), analysis.tree(edited)];
    flatten(analysis, plan.fields, a);
    const target = flatten(analysis, plan.fields, b);
    visit(plan.fields, a, b, '');
    if (changes.length > 256) {
      Object.assign(report, { actual: changes.length, limit: 256 });
      return { kind: 'too-many-changes', count: changes.length } as const;
    }
    if (!changes.length) return { kind: 'unchanged' } as const;
    // applyPatch enforces the limit after each operation. Keep insert anchors in their original order.
    if (size > plan.limits.maxEntries) return fail('TOO_MANY_ENTRIES', size, plan.limits.maxEntries);
    if (overflow) changes.sort((a, b) => Number(shrinking.has(b)) - Number(shrinking.has(a)));
    const patch = JSON.stringify(changes);
    const entries = applyPatch(plan, base, base.revision, parsePatch(patch));
    // Structural failures throw. Field issues remain submittable for normal 422 feedback.
    decode(plan, entries);
    if (!same(flatten(analysis, plan.fields, analysis.tree({ entries, revision: base.revision })), target))
      return { kind: 'unsupported' } as const;
    if (base.revision.includes('\0') || !base.revision.isWellFormed()) return fail('INVALID_REVISION');
    const csrf = tokens.csrfToken ?? 'x';
    if (!csrf || csrf.includes('\0') || !csrf.isWellFormed()) return fail('INVALID_CSRF');
    const payload = isV3(plan) ? JSON.stringify(patchEnvelope(plan, base.revision, changes)) : patch;
    const body = new URLSearchParams({ _bc_csrf: csrf, _bc_revision: base.revision, _bc_patch: payload });
    if (plan.action.requestKey) {
      const key = tokens.requestKey ?? 'x'.repeat(16);
      if (!isValidRequestKey(key)) return fail('INVALID_REQUEST_KEY');
      body.append('_bc_request', key);
    }
    report.exact = tokens.csrfToken !== undefined && (!plan.action.requestKey || tokens.requestKey !== undefined);
    report.bytes = body.toString().length;
    const limits = plan.limits;
    if (body.size > limits.maxEntries) return fail('TOO_MANY_ENTRIES', body.size, limits.maxEntries);
    const encoder = new TextEncoder();
    for (const [key, value] of body) {
      const k = encoder.encode(key).length,
        n = encoder.encode(value).length;
      const reason = entrySizeFailure(k, n, limits);
      if (reason)
        return reason === 'KEY_TOO_LARGE'
          ? fail(reason, k, limits.maxKeyBytes, key)
          : fail(reason, n, limits.maxValueBytes, key);
    }
    if (report.bytes > limits.maxBytes) return fail('BODY_TOO_LARGE', report.bytes, limits.maxBytes);
    return { kind: 'patch', revision: base.revision, changes } as const;
  } catch (error) {
    return fail(error instanceof WireError ? error.code : 'INVALID_PATCH');
  }
}

export interface ConflictDetail {
  key: string;
  kind: 'row-order' | 'value' | 'delete-edit' | 'concurrent-insert';
  address: import('./decode.ts').Address;
  choices: readonly ['local', 'remote'];
}
export function reconcileSnapshots(...args: Parameters<typeof reconcileDetailed>) {
  const result = reconcileDetailed(...args);
  if (result.kind !== 'conflict') return result;
  const { details, ...legacy } = result;
  return legacy;
}
// A surviving row also carries ordering intent if it crossed another original row.
function reordered(base: Map<string, Group>, edited: Map<string, Group>) {
  const ranks = new Map([...base.keys()].map((id, i) => [id, i]));
  const ids = [...edited.keys()].filter(id => ranks.has(id));
  const changed = new Set<string>();
  let high = -1, low = base.size;
  for (const id of ids) {
    const rank = ranks.get(id)!;
    if (rank < high) changed.add(id);
    high = Math.max(high, rank);
  }
  for (const id of ids.reverse()) {
    const rank = ranks.get(id)!;
    if (rank > low) changed.add(id);
    low = Math.min(low, rank);
  }
  return changed;
}

export function reconcileDetailed(
  plan: Plan,
  base: Snapshot,
  local: Snapshot,
  remote: Snapshot,
  choices: Readonly<Record<string, 'local' | 'remote'>> = {},
  options?: { combineDisjointMoves?: boolean },
) {
  return reconcile({}, plan, base, local, remote, choices, options);
}

// The v3 envelope needs the size and limits computed while merging the existing trees.
export function reconcileInspected(...args: Parameters<typeof reconcileDetailed>) {
  const report: Diagnostic = {};
  const result = reconcile(report, ...args);
  return result.kind === 'resolved' ? { ...result, patch: diagnosed(result.patch, report) } : result;
}

function reconcile(report: Diagnostic, ...args: Parameters<typeof reconcileDetailed>) {
  const [plan, base, local, remote, choices = {}, options] = args;
  if (base.revision !== local.revision) return { kind: 'stale' } as const;
  const conflicts: string[] = [];
  const analysis = new Analysis(plan);
  const details: ConflictDetail[] = [];
  function resolve(key: string, kind: ConflictDetail['kind']) {
    if (Object.hasOwn(choices, key) && (choices[key] === 'local' || choices[key] === 'remote')) return choices[key];
    conflicts.push(key);
    const address: Array<ConflictDetail['address'][number]> = [];
    for (const part of key.replace(/#order$/, '').split('.')) {
      const [field, token] = part.split('{');
      address.push({ field: field! });
      if (token) address.push({ row: decodeRowKey(token.slice(0, -1))! });
    }
    details.push({ key, kind, address, choices: ['local', 'remote'] });
    return 'remote' as const;
  }
  function choose<T>(key: string, a: T, b: T, c: T, kind: ConflictDetail['kind'] = 'value') {
    const d = decision(a, b, c);
    return (d === 'conflict' ? resolve(key, kind) : d) === 'local' ? b : c;
  }
  function merge(fields: Fields, a: Group, b: Group, c: Group, path: string) {
    const out = new Group();
    for (const [k, node] of Object.entries(fields)) {
      const key = path + k;
      if (node.type !== 'collection') {
        const value = choose(key, a.values.get(k), b.values.get(k), c.values.get(k));
        if (value) out.values.set(k, value);
        continue;
      }
      const rows = new Map<string, Group>();
      out.rows.set(k, rows);
      const x = a.rows.get(k) ?? new Map<string, Group>(),
        y = b.rows.get(k) ?? new Map<string, Group>(),
        z = c.rows.get(k) ?? new Map<string, Group>();
      const order = mergeOrder(
        [...x.keys()], [...y.keys()], [...z.keys()],
        () => resolve(key + '#order', 'row-order'), false, options?.combineDisjointMoves,
      );
      const trackMoves = isV3(plan) || options?.combineDisjointMoves;
      const movedLeft = trackMoves && reordered(x, y);
      const movedRight = trackMoves && reordered(x, z);
      for (const id of order) {
        const p = analysis.prefix(key, id);
        const prior = x.get(id),
          l = y.get(id),
          r = z.get(id);
        if (prior && l && r) rows.set(id, merge(node.fields, prior, l, r, p));
        else if (prior && ((!r && movedLeft && movedLeft.has(id)) || (!l && movedRight && movedRight.has(id)))) {
          const selected = resolve(p.slice(0, -1), 'delete-edit') === 'local' ? l : r;
          if (selected) rows.set(id, selected);
        } else {
          const data = (g?: Group) => g && flatten(analysis, node.fields, g);
          const selected = choose(
            p.slice(0, -1),
            data(prior),
            data(l),
            data(r),
            prior ? 'delete-edit' : 'concurrent-insert',
          );
          if (selected) rows.set(id, same(selected, data(l)) ? l! : r!);
        }
      }
    }
    return out;
  }
  try {
    const server = analysis.tree(remote);
    const result = merge(plan.fields, analysis.tree(base), analysis.tree(local), server, '');
    const preview = { revision: remote.revision, entries: flatten(analysis, plan.fields, result) };
    return conflicts.length
      ? ({ kind: 'conflict', conflicts, preview, details } as const)
      : ({
          kind: 'resolved',
          preview,
          patch: analyze(plan, remote, preview, {}, report, analysis, [server, result]),
        } as const);
  } catch {
    return { kind: 'invalid' } as const;
  }
}
