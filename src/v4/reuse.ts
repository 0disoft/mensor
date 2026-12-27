import { affected } from '../v2/dependencies.ts';
import type { Rule, RuleDispatch } from '../v2/rules.ts';
import { rowSpec } from '../v3/reuse.ts';
import { decodeRowKey } from '../form/row-address.ts';
import { checkPatch, type Patch } from './edit.ts';
import type { Plan } from './graph.ts';
import type { EditAccess } from './runtime.ts';
import type { AtomicStore, RecordState } from './store.ts';

export { rowRule, type RowCheck } from '../v3/reuse.ts';
export type ValidationReuse<P> = {
  cache: RuleCache;
  deterministic: Readonly<Record<string, Readonly<{ version: string; mode?: 'shadow' | 'reuse' }>>>;
  scope(ctx: EditAccess<P>): string | null;
};
type Stamp = { commit: number; verified: boolean; document: string };
class Ledger {
  readonly stamps = new Map<string, Stamp>();
  readonly ids = new WeakMap<object, number>();
  private nextId = 0;
  hits = 0;
  comparisons = 0;
  disabled = false;
  epoch = 0;
  constructor(readonly limit: number) {}
  id(item: object) {
    const prior = this.ids.get(item);
    if (prior !== undefined) return prior;
    this.ids.set(item, ++this.nextId);
    return this.nextId;
  }
  clear() {
    this.epoch++;
    this.stamps.clear();
  }
  publish(key: string, stamp: Stamp) {
    if ((this.stamps.get(key)?.commit ?? -1) >= stamp.commit) return;
    this.stamps.delete(key);
    this.stamps.set(key, stamp);
    if (this.stamps.size > this.limit) this.stamps.delete(this.stamps.keys().next().value!);
  }
}
export type RuleCache = Readonly<{
  stats(): { size: number; hits: number; comparisons: number; disabled: boolean };
  clear(): void;
}>;
const ledgers = new WeakMap<RuleCache, Ledger>();
export function createRuleCache(limit = 4096): RuleCache {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('invalid rule cache capacity');
  const ledger = new Ledger(limit);
  const handle = Object.freeze({
    stats: () => ({
      size: ledger.stamps.size,
      hits: ledger.hits,
      comparisons: ledger.comparisons,
      disabled: ledger.disabled,
    }),
    clear: () => ledger.clear(),
  });
  ledgers.set(handle, ledger);
  return handle;
}

function documentScope(ledger: Ledger, store: AtomicStore, s: RecordState['snapshot']) {
  return JSON.stringify([ledger.id(store), s.contractDigest, s.documentScope, s.documentId, s.epoch]);
}
export function validationFloor(cache: RuleCache, store: AtomicStore, snapshot: RecordState['snapshot']) {
  const ledger = ledgers.get(cache);
  if (!ledger) throw new TypeError('expected a v4 server rule cache');
  const document = documentScope(ledger, store, snapshot);
  let floor = snapshot.commit;
  for (const stamp of ledger.stamps.values())
    if (stamp.document === document) floor = Math.min(floor, stamp.commit);
  return floor;
}

// A watermark is advanced only after a successful store CAS. Intervening commits can
// belong to another principal, a different rule version or a router without reuse.
function since(plan: Plan, state: RecordState, commit: number, pending: Patch) {
  const { history, floor, snapshot } = state;
  if (
    !Number.isSafeInteger(floor) ||
    floor < 0 ||
    commit < floor ||
    commit > snapshot.commit ||
    history.length !== snapshot.commit - floor
  )
    return;
  const changes = [];
  for (let i = commit - floor; i < history.length; i++) {
    const receipt = history[i]?.receipt;
    if (!receipt || receipt.format !== 'typehtml-receipt/4' || receipt.commit !== floor + i + 1) return;
    const patch = receipt.patch;
    try {
      checkPatch(plan, patch);
    } catch {
      return;
    }
    if (
      patch.baseCommit !== floor + i ||
      patch.documentId !== snapshot.documentId ||
      patch.epoch !== snapshot.epoch
    )
      return;
    changes.push(...patch.changes);
  }
  changes.push(...pending.changes);
  return changes;
}

export function validationProof<P extends object>(
  policy: ValidationReuse<P>,
  store: AtomicStore,
  ctx: EditAccess<P>,
  owner: string,
  state: RecordState,
  patch: Patch,
) {
  const found = ledgers.get(policy.cache);
  if (!found) throw new TypeError('expected a v4 server rule cache');
  const ledger = found;
  const { plan, request, documentId, epoch } = ctx;
  if (ledger.disabled || plan.action.binding || plan.multipart || !plan.action.rules) return;
  const scope = policy.scope(ctx);
  if (typeof scope !== 'string' || !scope.trim()) return;
  const document = documentScope(ledger, store, state.snapshot);
  const generation = ledger.epoch;
  const { signal } = request;
  const staged = new Map<string, Stamp>();
  const ranges = new Map<number, ReturnType<typeof since>>();
  let skipped = false;
  const active = () => ledger.epoch === generation && !ledger.disabled;
  const disable = () => {
    ledger.disabled = true;
    ledger.clear();
  };
  const dispatch = (input: unknown): RuleDispatch => {
    return async (name, rule) => {
      const deps = plan.action.rules?.[name];
      const spec = Object.hasOwn(policy.deterministic, name) ? policy.deterministic[name] : undefined;
      if (!active() || !deps?.length || typeof spec?.version !== 'string' || !spec.version.trim())
        return rule(input, signal);
      const row = rowSpec(rule);
      if (row && (row.plan !== plan || deps.length !== 1 || deps[0] !== row.field)) return rule(input, signal);
      const key = JSON.stringify([
        ledger.id(store),
        ledger.id(rule),
        plan.digest,
        plan.documentScope,
        documentId,
        epoch,
        owner,
        scope,
        plan.validationVersion,
        name,
        spec.version,
      ]);
      const prior = ledger.stamps.get(key);
      const full = () => {
        staged.set(key, { document, commit: state.snapshot.commit + 1, verified: false });
        return rule(input, signal);
      };
      if (!prior) return full();
      if (!ranges.has(prior.commit)) ranges.set(prior.commit, since(plan, state, prior.commit, patch));
      const changes = ranges.get(prior.commit);
      if (!changes) return full();
      const dirty = new Set<string>();
      for (const { change } of changes) {
        if (!deps.some((dep) => affected(dep, change, plan.fields))) continue;
        if (!row || affected(row.field + '#order', change, plan.fields)) return full();
        const end = change.name.indexOf('}');
        if (end < 0) return full();
        const id = decodeRowKey(change.name.slice(row.field.length + 1, end));
        if (!id) return full();
        dirty.add(id);
      }
      let verified = prior.verified;
      const skip = () => {
        if (!prior.verified || spec.mode !== 'reuse' || !active()) return false;
        ledger.hits++;
        skipped = true;
        return true;
      };
      async function unchanged(run: () => ReturnType<Rule>) {
        signal.throwIfAborted();
        if (!active()) return run();
        try {
          const issues = await run();
          signal.throwIfAborted();
          if (active()) {
            ledger.comparisons++;
            if (issues.length) disable();
            else verified = true;
          }
          return issues;
        } catch (error) {
          if (!signal.aborted && active()) disable();
          throw error;
        }
      }
      const issues = row
        ? await row.evaluate(input, signal, (_index, run, id) =>
            dirty.has(id) ? Promise.resolve(run()) : skip() ? undefined : unchanged(run),
          )
        : skip()
          ? []
          : await unchanged(() => rule(input, signal));
      staged.set(key, { document, commit: state.snapshot.commit + 1, verified });
      return issues;
    };
  };
  return {
    dispatch,
    invalidated: () => skipped && !active(),
    publish() {
      if (active()) for (const [key, stamp] of staged) ledger.publish(key, stamp);
    },
  };
}
