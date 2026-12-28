import type { lookupEdit, submitEdit, reapplyEdit, Outcome } from './browser.ts';
import { checkDraft, applyPatch, type Draft, type Patch } from './edit.ts';
import { copy, type Plan } from './graph.ts';
import { checkQueue, type QueueDraft, type QueuePolicy } from './queue.ts';

type Transport = { lookupEdit: typeof lookupEdit; submitEdit: typeof submitEdit; reapplyEdit: typeof reapplyEdit };
type Options = NonNullable<Parameters<typeof lookupEdit>[3]>;
type Persist = (draft: QueueDraft | null) => void | Promise<void>;
type Proposal =
  | { status: 'empty' | 'unsubmitted' }
  | { status: 'review'; batchId: string; reason: Outcome['status'] }
  | { status: 'ready' | 'reapply'; batchId: string };

export function queueClient(client: Transport) {
  return function openEditQueue(plan: Plan, source: Draft, policy: QueuePolicy, persist: Persist) {
    const input = copy(source);
    checkDraft(input);
    const legacy = !Object.hasOwn(input.extensions, 'queue');
    const rules = copy({ scope: policy.scope, fields: policy.fields });
    let draft: QueueDraft | null = null;
    if (legacy) applyPatch(plan, input.base, input.patch);
    else {
      checkQueue(plan, input, rules);
      draft = input;
    }
    const stop = new AbortController();
    let busy = false;
    let writes = Promise.resolve();
    // Serialize checkpoints, but allow new edits to be appended while a request is in flight.
    function update(change: (d: QueueDraft) => QueueDraft | null) {
      const task = writes.then(async () => {
        if (!draft) throw new Error('no active queue');
        const next = copy(change(draft));
        if (next) checkQueue(plan, next, rules);
        await persist(next);
        draft = next;
      });
      writes = task.catch(() => {});
      return task;
    }
    async function run<T>(options: Options, fn: (opts: Options) => Promise<T>) {
      stop.signal.throwIfAborted();
      if (busy) throw new Error('queue request already active');
      busy = true;
      try {
        const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
        await writes;
        signal.throwIfAborted();
        return await fn({ origin: options.origin, send: options.send, signal });
      } finally {
        busy = false;
      }
    }
    function acknowledge(commit: number) {
      return update((d) => {
        const q = d.extensions.queue;
        if (commit <= q.lastCommit) throw new Error('queue confirmation out of order');
        const [patch, ...following] = q.following;
        if (!patch) return null;
        return {
          ...d,
          patch,
          extensions: {
            queue: {
              format: q.format,
              scope: q.scope,
              baseCommit: q.baseCommit,
              confirmed: q.confirmed + 1,
              lastCommit: commit,
              following,
            },
          },
        };
      });
    }
    async function inspect(csrf: string, opts: Options): Promise<Proposal> {
      if (legacy) return { status: 'unsubmitted' };
      while (draft) {
        const {
          patch,
          extensions: { queue },
        } = draft;
        const { batchId } = patch;
        let proposal: string | null = null;
        const outcome = await client.lookupEdit(plan, queue.attempt ?? patch, csrf, {
          ...opts,
          send: async (req) => {
            req.headers.set('TypeHTML-Queue', 'inspect');
            const response = await (opts.send ?? fetch)(req);
            proposal = response.headers.get('TypeHTML-Queue');
            return response;
          },
        });
        opts.signal?.throwIfAborted();
        if (outcome.status === 'confirmed') {
          await acknowledge(outcome.receipt.commit);
          continue;
        }
        if (!queue.attempt && outcome.status === 'unknown' && (proposal === 'ready' || proposal === 'reapply'))
          return { status: proposal, batchId };
        return { status: 'review', batchId, reason: outcome.status };
      }
      return { status: 'empty' };
    }
    return {
      get draft() {
        return draft;
      },
      get unsubmitted() {
        return legacy ? input : undefined;
      },
      stop() {
        stop.abort();
      },
      append(patch: Patch) {
        stop.signal.throwIfAborted();
        const pending = copy(patch);
        return update((d) => {
          const q = d.extensions.queue;
          return { ...d, extensions: { queue: { ...q, following: [...q.following, pending] } } };
        });
      },
      resume(csrf: string, options: Options = {}) {
        return run(options, (opts) => inspect(csrf, opts));
      },
      sendNext(batchId: string, csrf: string, options: Options = {}) {
        return run(options, async (opts) => {
          const proposal = await inspect(csrf, opts);
          if (
            !draft ||
            (proposal.status !== 'ready' && proposal.status !== 'reapply') ||
            proposal.batchId !== batchId
          )
            throw new Error('no matching queue proposal');
          const patch = draft.patch;
          const prepare = (attempt: Patch) =>
            update((d) => ({ ...d, extensions: { queue: { ...d.extensions.queue, attempt } } }));
          let outcome: Outcome;
          if (proposal.status === 'ready') {
            await prepare(patch);
            outcome = await client.submitEdit(plan, patch, csrf, 'commit', opts);
          } else {
            const result = await client.reapplyEdit(plan, patch, csrf, {
              ...opts,
              mode: 'auto',
              onPrepared: prepare,
            });
            outcome = result.outcome;
          }
          if (outcome.status === 'confirmed') await acknowledge(outcome.receipt.commit);
          return outcome;
        });
      },
    };
  };
}
