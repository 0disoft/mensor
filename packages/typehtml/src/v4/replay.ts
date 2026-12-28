import { hash } from '../v2/graph.ts';
import { createEditRouter, type EditHooks } from './runtime.ts';
import { memoryStore, current, initialize, type AtomicStore, type RecordState } from './store.ts';
import { patchEnvelope, type Patch } from './edit.ts';
import { captureEditQueue } from './queue.ts';
import { editBody, submitEdit, lookupEdit, MEDIA } from './browser.ts';
import { createRuleCache } from './reuse.ts';
import { recoveryMatrix, type RecoveryInputs, type RecoveryObservation } from './recovery.ts';
import type { Graph } from './graph.ts';
import type { EditBuild } from './transition.ts';

type Bindings = Pick<EditHooks<{ id: string }>, 'rules' | 'validators' | 'previous'>;
type Case = Awaited<ReturnType<typeof recoveryMatrix>>[number];
const origin = 'https://recovery.invalid';

// Each scenario owns its store and identities. Never dispatch ordinary business actions.
async function replay(row: Case, inputs: RecoveryInputs, bindings: (build: EditBuild) => Bindings) {
  const { test, fixture, source, active, transition, expected } = row;
  const { action, scenario, direction } = test;
  const from = source.graph.plans[action]!,
    to = active.graph.plans[action]!;
  const base = { ...fixture.base, contractDigest: from.digest };
  const patch = { ...fixture.patch, contractDigest: from.digest };
  const memory = memoryStore();
  const publications: Patch[] = [];
  let position = 0;
  function record(state: RecordState, ok: boolean) {
    if (ok && state.snapshot.commit > position) {
      const patch = state.history.at(-1)?.receipt.patch;
      if (!patch) throw new Error('missing published receipt');
      publications.push(patch);
      position = state.snapshot.commit;
    }
    return ok;
  }
  const store: AtomicStore = {
    ...memory,
    compareExchange: async (key, version, state) =>
      record(state, await memory.compareExchange(key, version, state)),
    switchHistory: async (key, version, state, backup) =>
      record(state, await memory.switchHistory!(key, version, state, backup)),
  };
  const { documentId } = base;
  const policy = inputs.policy;
  const owner = 'recovery-probe';
  let allowed = true;
  const queuePolicy = {
    scope: owner,
    fields: [
      ...base.entries.map((e) => e.key),
      ...patch.changes.flatMap((op) => [op.change.name, ...Object.keys(op.reads)]),
    ],
  };
  const draft = captureEditQueue(from, base, [patch], queuePolicy);
  function router(build: EditBuild) {
    const { rules, validators, previous } = bindings(build);
    const route = createEditRouter(build.graph, {
      store,
      build: build.build,
      rules,
      validators,
      previous,
      allowedOrigins: [origin],
      csrfToken: () => 'probe',
      authenticate: () => ({ id: owner }),
      principalScope: (p) => p.id,
      access: () => allowed,
      authorize: () => allowed,
      location: () => '/saved',
      retention: policy.retention,
      reapply: policy.reapply,
      ...(policy.compaction && {
        compaction: { ...policy.compaction, protect: () => ({ pending: [], migrating: false }) },
      }),
      ...(policy.undoFields && { undo: { fields: policy.undoFields, allow: () => allowed } }),
      ...(policy.deterministic && {
        validationReuse: { cache: createRuleCache(), scope: () => owner, deterministic: policy.deterministic },
      }),
    });
    return {
      origin,
      send(req: Request) {
        const headers = new Headers(req.headers);
        headers.set('origin', origin);
        return route(new Request(req, { headers }));
      },
    };
  }
  async function switchBuild() {
    const state = await current(store, from, documentId);
    if (direction === 'forward') await transition.activate(store, documentId, state.version);
    if (direction === 'rollback') await transition.rollback(store, documentId, state.version);
  }
  if (direction === 'rollback') {
    const plan = row.before.graph.plans[action]!;
    await initialize(store, plan, fixture.base);
    await transition.activate(store, documentId, (await current(store, plan, documentId)).version);
  } else await initialize(store, from, base);
  const target = router(active);
  let dispatched = patch;
  const head = () => current(store, to, documentId);
  const mapped = { ...patch, contractDigest: to.digest };
  let reason: string;
  const cross = source !== active;
  const transfer = () => transition.transfer(store, source.build, draft, queuePolicy, () => allowed);
  if (scenario === 'disconnect') {
    const sourceRouter = router(source);
    const lost = new Error('intentional acknowledgement loss');
    try {
      await submitEdit(from, patch, 'probe', 'commit', {
        origin,
        send: async (req) => {
          const response = await sourceRouter.send(req);
          if (response.status !== 200) throw new Error('probe edit rejected: ' + response.status);
          await response.body?.cancel();
          throw lost;
        },
      });
    } catch (error) {
      if (error !== lost) throw error;
    }
    await switchBuild();
    const recoveredHead = await lookupEdit(to, mapped, 'probe', target);
    reason = recoveredHead.current?.commit === 1 ? recoveredHead.status : 'missing-head';
    if (cross) {
      const recovered = await transfer();
      if (recovered.status !== 'confirmed' || recovered.commits[0] !== 1) reason = 'unresolved';
    }
  } else {
    await switchBuild();
    let submitted: Patch = mapped;
    if (scenario === 'reinsert') {
      const swap = { ...fixture.reinsert!, contractDigest: to.digest };
      const changed = await submitEdit(to, swap, 'probe', 'commit', target);
      if (changed.status !== 'confirmed') throw new Error('row replacement rejected');
      // Keep the old row guards but remove the stale commit as an alternative cause of rejection.
      const guarded = { ...mapped, baseCommit: changed.receipt.commit };
      reason = (await submitEdit(to, guarded, 'probe', 'commit', target)).status;
      if (cross) {
        const held = await transfer();
        if (held.status !== 'held' || held.reason !== 'conflict') reason = 'unsafe-transfer';
      }
    } else {
      if (cross && scenario === 'delayed') {
        const result = await transfer();
        if (result.status !== 'ready') throw new Error('probe transfer was not prepared');
        submitted = result.draft.patch;
        dispatched = submitted;
      }
      const first = await submitEdit(to, submitted, 'probe', 'commit', target);
      if (first.status !== 'confirmed') throw new Error('probe edit rejected: ' + first.status);
      if (scenario === 'permission') {
        allowed = false;
        const denied = await target.send(
          new Request(origin + to.url, {
            method: 'POST',
            headers: { accept: MEDIA },
            body: editBody(to, mapped, 'probe', 'lookup'),
          }),
        );
        reason = denied.status === 404 && !(await denied.text()).includes('receipt') ? 'denied' : 'not-denied';
      } else if (scenario === 'compaction') {
        for (let n = 1; n < expected.commits; n++) {
          const next = patchEnvelope(to, (await head()).snapshot, crypto.randomUUID(), [
            {
              opId: crypto.randomUUID(),
              reads: [],
              dependsOn: [],
              change: mapped.changes[0]!.change,
            },
          ]);
          const result = await submitEdit(to, next, 'probe', 'commit', target);
          if (result.status !== 'confirmed') throw new Error('retention probe rejected');
        }
        reason = (await submitEdit(to, mapped, 'probe', 'commit', target)).status;
      } else {
        reason = (await submitEdit(to, submitted, 'probe', 'commit', target)).status;
        if (cross) {
          const delayed = await router(source).send(
            new Request(origin + from.url, {
              method: 'POST',
              headers: { accept: MEDIA },
              body: editBody(from, patch, 'probe', 'commit'),
            }),
          );
          if (delayed.status !== 409) reason = 'inactive-build-accepted';
          await delayed.body?.cancel();
          const repeated = await transfer();
          if (repeated.status !== 'confirmed' || repeated.commits[0] !== 1) reason = 'unresolved';
        }
      }
    }
  }
  const state = await head();
  const original = publications.filter(
    (p) => p.batchId === dispatched.batchId || p.changes.some((c) => c.opId === patch.changes[0]!.opId),
  );
  const observed = original[0] ?? dispatched;
  const link = state.deployment?.links.find((l) => l.before === observed.batchId || l.after === observed.batchId);
  const batchId = link ? (source === row.before ? link.before : link.after) : observed.batchId;
  return {
    ...test,
    fingerprint: expected.fingerprint,
    batchId,
    operations: observed.changes.map((c) => c.opId),
    commits: publications.length,
    originalCommits: original.length,
    finalState: await hash(state.snapshot),
    reason,
    floor: state.floor,
    checkpoint: state.segment?.base.commit ?? 0,
  };
}

export async function collectRecoveryEvidence(
  graph: Graph,
  inputs: RecoveryInputs,
  bindings: (build: EditBuild) => Bindings = () => ({}),
): Promise<RecoveryObservation[]> {
  const result: RecoveryObservation[] = [];
  for (const row of await recoveryMatrix(graph, inputs)) result.push(await replay(row, inputs, bindings));
  return result;
}
