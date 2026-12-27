import { createBoundaryRequestHandler, FormHttpError } from '../form/boundary.ts';
import { bindActionHandlers, type ActionHandler } from '../form/action-handlers.ts';
import { assertFetchCsrfToken } from '../runtime/fetch-crypto.ts';
import { readUrlEncodedEntries, WireError } from '../runtime/wire.ts';
import { explicitMediaQuality, htmlQuality } from '../runtime/negotiation.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { v4Protocol } from '../form/action-protocol.ts';
import { buildRouter, type Hooks as Core, type Context as CoreContext } from '../v2/runtime.ts';
import { compileRules } from '../v2/rules.ts';
import { allowsStep } from '../v2/native.ts';
import { respond } from '../v2/response.ts';
import { validateRequest } from '../v2/validation.ts';
import { freeze, hash } from '../v2/graph.ts';
import { type Plan, type Graph, type Definition, type ActionInput, source } from './graph.ts';
import { applyChanges, applyPatch, checkPatch, checkSnapshot, type Patch, type Snapshot } from './edit.ts';
import { captureInverses, compensation, type UndoReference } from './undo.ts';
import { validationProof, type ValidationReuse } from './reuse.ts';
import { boundary, checkPolicy, publishHistory, type HistoryPolicy } from './compaction.ts';
import { decide } from './reapply.ts';
import { assertStore, current, retained, type AtomicStore, type Receipt } from './store.ts';

type Async<T> = T | Promise<T>;
export type Context<P> = Omit<CoreContext<P>, 'plan'> & { readonly plan: Plan };
type Shared<P extends object> = Omit<Core<P>, 'snapshot' | 'authorize' | 'execute' | 'success' | 'invalid'> & {
  invalid?(issues: readonly import('../v2/address.ts').Issue[], plan: Plan): string;
};
export type EditAccess<P> = Readonly<{
  principal: Readonly<P>;
  request: Request;
  plan: Plan;
  documentId: string;
  epoch: string;
  mode: 'lookup' | 'commit';
}>;
export type EditHooks<P extends object> = Shared<P> & {
  store: AtomicStore;
  retention?: number;
  build?: string;
  compaction?: HistoryPolicy;
  validationReuse?: ValidationReuse<P>;
  reapply?: 'observe' | 'auto';
  undo?: {
    fields: readonly string[];
    allow(ctx: EditAccess<P> & { receipt: Receipt; opId: string }): Async<boolean>;
  };
  principalScope(principal: Readonly<P>): string;
  canReadCurrent?(ctx: EditAccess<P>): Async<boolean>;
  access(ctx: EditAccess<P>): Async<boolean>;
  authorize(
    ctx: EditAccess<P> & {
      input: unknown;
      patch: Patch;
      base: Snapshot;
      next: Snapshot;
      compensates?: UndoReference;
    },
  ): Async<boolean>;
  location(ctx: EditAccess<P>, receipt: Receipt): string;
};
export type Hooks<P extends object> = Shared<P> & {
  authorize(ctx: Context<P>): Async<boolean>;
  execute(ctx: Context<P> & { signal: AbortSignal }): unknown;
  success(output: unknown, ctx: Context<P>): Async<{ location: string; revision?: string }>;
};
function denied(): never {
  throw new FormHttpError(404, 'NOT_FOUND');
}
function invalid(): never {
  throw new WireError(400, 'INVALID_PATCH');
}

function rejectsProtocol(request: Request) {
  const accept = request.headers.get('accept');
  return (
    !!accept &&
    /application\/vnd\.typehtml\.submission-/i.test(accept) &&
    explicitMediaQuality(accept, v4Protocol.media) <= 0 &&
    !/text\/html/i.test(accept)
  );
}
export function createEditRouter<P extends object>(graph: Graph, hooks: EditHooks<P>) {
  const wire = source(graph).wire;
  const store = hooks.store;
  assertStore(store);
  const limit = hooks.retention ?? 256;
  const policy = hooks.compaction;
  if (policy) checkPolicy(store, policy);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('expected positive receipt retention');
  const routes = new Map<string, (request: Request) => Promise<Response>>();
  for (const plan of Object.values(graph.plans)) {
    if (!plan.documentScope) continue;
    const validator = plan.action.binding ? hooks.validators?.[plan.action.binding] : undefined;
    if (plan.action.binding && !validator) throw new TypeError('missing runtime binding');
    if (plan.action.from && !hooks.previous) throw new TypeError('step requires previous');
    const evaluate = compileRules(plan, hooks.rules);
    const published = new WeakSet<Snapshot>();
    routes.set(
      plan.url,
      createBoundaryRequestHandler<P>(
        { limits: plan.limits, hasPath: (path) => path === plan.url },
        hooks,
        async ({ request, principal, url }) => {
          if (rejectsProtocol(request)) return new Response(null, { status: 406 });
          const names = [
            '_bc_csrf',
            '_bc_patch',
            '_bc_request',
            '_bc_lookup',
            '_bc_undo',
            ...(hooks.reapply ? ['_bc_reapply'] : []),
          ];
          const fields = await readUrlEncodedEntries(
            request,
            plan.limits,
            {},
            {
              names,
            },
          );
          if (fields.some((f) => !names.includes(f.key))) invalid();
          const value = (name: string) => fields.find((f) => f.key === name)?.value;
          const token = value('_bc_csrf');
          const expected = await hooks.csrfToken({ request, principal });
          if (!expected || !token) throw new FormHttpError(403, 'CSRF');
          if (hooks.verifyCsrf) {
            if ((await hooks.verifyCsrf({ request, principal, token })) !== true)
              throw new FormHttpError(403, 'CSRF');
          } else await assertFetchCsrfToken(token, expected);
          const lookup = value('_bc_lookup');
          if (lookup !== undefined && lookup !== '1') invalid();
          const reference = value('_bc_reapply');
          const undo = value('_bc_undo');
          let ref: UndoReference | undefined;
          if (undo !== undefined) {
            const match = /^([1-9][0-9]*):([A-Za-z0-9_][A-Za-z0-9_.:-]{0,119})$/.exec(undo);
            if (reference !== undefined || !match || !Number.isSafeInteger(Number(match[1]))) return invalid();
            ref = freeze({ commit: Number(match[1]), opId: match[2]! });
          }
          let original: { batchId: string; baseCommit: number } | undefined;
          let patch: Patch;
          try {
            patch = freeze(decodeStrictJson(value('_bc_patch') ?? '', { integerOnly: true }) as unknown as Patch);
            checkPatch(plan, patch);
            if (patch.batchId !== value('_bc_request')) invalid();
            if (reference !== undefined) {
              const match = /^(0|[1-9][0-9]*):([A-Za-z0-9_][A-Za-z0-9_.:-]{0,127})$/.exec(reference);
              if (lookup || !match || match[2] === patch.batchId) return invalid();
              original = { batchId: match[2]!, baseCommit: Number(match[1]) };
              checkPatch(plan, { ...patch, ...original });
            }
          } catch {
            return invalid();
          }
          const incoming = patch;
          const preview = !!(ref && lookup);
          const { documentId, epoch } = patch;
          const ctx: EditAccess<P> = Object.freeze({
            request,
            principal,
            plan,
            documentId,
            epoch,
            mode: lookup ? 'lookup' : 'commit',
          });
          if ((await hooks.access(ctx)) !== true) denied();
          const owner = hooks.principalScope(principal);
          if (typeof owner !== 'string' || !owner.trim()) denied();
          const state = await current(store, plan, documentId);
          const base = state.snapshot;
          const reply = respond(wire, plan, request, String(base.commit), url);
          const accept = request.headers.get('accept');
          const quality = explicitMediaQuality(accept, v4Protocol.media);
          const structured = quality > 0 && quality >= htmlQuality(accept);
          function result(
            status: 'confirmed' | 'unknown' | 'expired' | 'conflict',
            receipt?: Receipt,
            floor = state.floor,
            head?: { commit: number; snapshot?: Snapshot },
            proposal?: Patch,
          ) {
            if (!structured) {
              if (receipt) return reply.success({ location: hooks.location(ctx, receipt) });
              throw new FormHttpError(
                status === 'expired' ? 410 : 409,
                status === 'expired' ? 'RESYNC_REQUIRED' : status.toUpperCase(),
              );
            }
            return Response.json(
              {
                format: v4Protocol.result,
                formId: plan.formId,
                actionId: plan.id,
                contractDigest: plan.digest,
                documentId,
                epoch,
                batchId: incoming.batchId,
                proposal,
                status,
                floor,
                resync: status === 'expired',
                receipt,
                current: head,
              },
              {
                status: status === 'expired' ? 410 : status === 'conflict' ? 409 : 200,
                headers: {
                  'Content-Type': v4Protocol.media,
                  'Cache-Control': 'no-store',
                  Vary: 'Accept, TypeHTML-Recovery',
                },
              },
            );
          }
          if (base.epoch !== epoch) return result('conflict');
          const deployment = state.deployment;
          if (deployment && (deployment.build !== hooks.build || deployment.graph !== graph.digest))
            return result('conflict');
          async function confirmed(receipt: Receipt) {
            if (
              lookup &&
              structured &&
              request.headers.get('TypeHTML-Recovery') === 'current' &&
              state.writer !== 'v3'
            ) {
              const readable = (await hooks.canReadCurrent?.(ctx)) === true;
              return result('confirmed', receipt, state.floor, {
                commit: base.commit,
                ...(readable && { snapshot: base }),
              });
            }
            return result('confirmed', receipt);
          }
          const requested = original ?? patch;
          const link = deployment?.links.find(
            (l) => l.before === requested.batchId || l.after === requested.batchId,
          );
          if (original && deployment?.links.some((l) => l.before === patch.batchId || l.after === patch.batchId))
            return result('conflict');
          let mappedPreview: (typeof state.history)[number] | undefined;
          if (link && deployment) {
            if (link.owner !== owner) denied();
            if (
              link[deployment.side] !== requested.batchId ||
              link.baseCommit !== requested.baseCommit ||
              (await hash(patch.changes)) !== link.fingerprint
            )
              return result('conflict');
            const other = link[deployment.side === 'before' ? 'after' : 'before'];
            const mapped = state.history.find((h) => h.receipt.patch.batchId === other);
            if (mapped) {
              if (mapped.owner !== owner) denied();
              if (
                original ||
                (ref && !preview) ||
                mapped.receipt.patch.baseCommit !== patch.baseCommit ||
                canonicalJson(mapped.receipt.patch.changes) !== canonicalJson(patch.changes)
              )
                return result('conflict');
              if (!preview) return confirmed({ ...mapped.receipt, patch });
              mappedPreview = mapped;
            }
          }
          const prior = mappedPreview ?? state.history.find((h) => h.receipt.patch.batchId === patch.batchId);
          if (prior && prior.owner !== owner) denied();
          const priorReceipt = mappedPreview
            ? { ...mappedPreview.receipt, patch: { ...mappedPreview.receipt.patch, batchId: patch.batchId } }
            : prior?.receipt;
          if (priorReceipt && canonicalJson(priorReceipt.patch) !== canonicalJson(patch)) return result('conflict');
          if (prior && !preview) {
            if (ref && (prior.compensates?.commit !== ref.commit || prior.compensates.opId !== ref.opId))
              return result('conflict');
            return confirmed(prior.receipt);
          }
          if (!link && deployment?.links.some((l) => patch.changes.some((op) => l.operations.includes(op.opId))))
            return result('conflict');
          if (patch.baseCommit < state.floor || state.expired.includes(patch.batchId)) return result('expired');
          const reapplied = state.history.find((entry) => entry.original?.batchId === patch.batchId);
          if (reapplied) {
            if (reapplied.owner !== owner) denied();
            if (
              !lookup ||
              reapplied.original?.baseCommit !== patch.baseCommit ||
              canonicalJson(reapplied.receipt.patch.changes) !== canonicalJson(patch.changes)
            )
              return result('conflict');
          }
          if (ref) {
            if (ref.commit <= state.floor) return result('expired');
            const source = state.history.find((h) => h.receipt.commit === ref.commit);
            if (!structured || !hooks.undo || !source || source.owner !== owner) denied();
            if (preview && prior !== source) return result('conflict');
            if ((await hooks.undo.allow({ ...ctx, receipt: source.receipt, opId: ref.opId })) !== true) denied();
            let candidate: Patch | undefined;
            try {
              candidate = compensation(plan, state, ref, hooks.undo.fields, preview ? undefined : patch);
            } catch {
              return result('conflict');
            }
            if (!candidate || (!preview && canonicalJson(candidate) !== canonicalJson(patch)))
              return result('conflict');
            if (preview) {
              const encoded = canonicalJson(candidate);
              const body = new URLSearchParams({
                _bc_patch: encoded,
                _bc_csrf: token,
                _bc_request: candidate.batchId,
                _bc_undo: ref.commit + ':' + ref.opId,
              });
              if (
                new TextEncoder().encode(encoded).length > plan.limits.maxValueBytes ||
                body.toString().length > plan.limits.maxBytes
              )
                return result('conflict');
            }
            patch = candidate;
          }
          if (lookup && !preview) {
            const response = result('unknown');
            if (structured && request.headers.get('TypeHTML-Queue') === 'inspect') {
              response.headers.append('Vary', 'TypeHTML-Queue');
              if (
                state.writer === 'v4' &&
                patch.baseCommit === base.commit &&
                base.commit < Number.MAX_SAFE_INTEGER &&
                !patch.changes.some((op) => state.used.includes(op.opId))
              ) {
                try {
                  applyPatch(plan, base, patch);
                } catch {
                  return response;
                }
                response.headers.set('TypeHTML-Queue', 'ready');
              } else if (hooks.reapply === 'auto' && decide(plan, state, patch) === 'independent') {
                response.headers.set('TypeHTML-Queue', 'reapply');
              }
            }
            if (hooks.reapply && structured && request.headers.get('TypeHTML-Reapply') === 'inspect') {
              response.headers.append('Vary', 'TypeHTML-Reapply');
              const decision = decide(plan, state, patch);
              response.headers.set(
                'TypeHTML-Reapply',
                decision === 'independent' ? hooks.reapply + ':' + base.commit : decision,
              );
            }
            return response;
          }
          if (
            original &&
            (hooks.reapply !== 'auto' ||
              patch.baseCommit !== base.commit ||
              decide(plan, state, { ...patch, ...original }) !== 'independent')
          )
            return result('conflict');
          if (
            state.writer !== 'v4' ||
            patch.baseCommit !== base.commit ||
            base.commit >= Number.MAX_SAFE_INTEGER ||
            patch.changes.some((op) => state.used.includes(op.opId))
          )
            return result('conflict');
          if (plan.action.from && !allowsStep(plan, await hooks.previous!(principal, request)))
            throw new FormHttpError(409, 'STEP_CONFLICT');
          let next: Snapshot;
          try {
            next = freeze({ ...applyChanges(plan, base, patch, published.has(base)), commit: base.commit + 1 });
          } catch (error) {
            if (error instanceof FormHttpError && error.status === 409) return result('conflict');
            return invalid();
          }
          const proof =
            hooks.validationReuse && !ref
              ? validationProof(hooks.validationReuse, store, ctx, owner, state, patch)
              : undefined;
          const { input, issues } = await validateRequest(
            plan,
            next.entries,
            undefined,
            request,
            validator,
            evaluate,
            undefined,
            proof?.dispatch,
          );
          if (proof?.invalidated()) return result('conflict');
          if (preview && issues.length) return result('conflict');
          if (issues.length)
            return reply.invalid(issues, hooks.invalid && ((items) => hooks.invalid!(items, plan)));
          // validateRequest already decoded these values. Only structural changes
          // or a fresh store load need the snapshot and generation checks again.
          if (next.rows !== base.rows) checkSnapshot(plan, next);
          if (
            (await hooks.authorize({ ...ctx, input, patch, base, next, ...(ref && { compensates: ref }) })) !==
            true
          )
            denied();
          request.signal.throwIfAborted();
          if (proof?.invalidated()) return result('conflict');
          if (preview && priorReceipt) return result('confirmed', priorReceipt, state.floor, undefined, patch);
          const inverses = hooks.undo && !ref ? captureInverses(plan, base, patch, hooks.undo.fields) : [];
          const receipt: Receipt = freeze({ format: 'typehtml-receipt/4', commit: next.commit, patch });
          const protection = policy && boundary(store, state, limit, policy, hooks.validationReuse?.cache);
          const floor = protection?.floor ?? Math.max(state.floor, next.commit - limit);
          const response = result('confirmed', receipt, floor);
          try {
            const { segment, ...rest } = state;
            const updated = retained(
              {
                ...rest,
                ...(protection && {
                  segment: { ...(segment ?? { base, prefix: [] }), migrating: protection.migrating },
                }),
                snapshot: next,
                history: [
                  ...state.history,
                  {
                    owner,
                    receipt,
                    ...(original && { original }),
                    ...(ref && { compensates: ref }),
                    ...(inverses.length && { inverses }),
                  },
                ],
                used: [...state.used, ...patch.changes.map((op) => op.opId)],
              },
              floor,
            );
            await publishHistory(store, plan, state, updated, policy?.every);
          } catch (error) {
            if (error instanceof FormHttpError && error.code === 'EDIT_CONFLICT') return result('conflict');
            throw error;
          }
          published.add(next);
          proof?.publish();
          return response;
        },
      ),
    );
  }
  if (!routes.size) throw new TypeError('expected an edit action');
  return (request: Request) =>
    routes.get(new URL(request.url).pathname)?.(request) ?? Promise.resolve(new Response(null, { status: 404 }));
}

function normal(graph: Graph) {
  source(graph);
  return Object.fromEntries(Object.entries(graph.plans).filter(([, p]) => !p.documentScope));
}
export function createRouter<P extends object>(graph: Graph, hooks: Hooks<P>, edit?: EditHooks<P>) {
  const plans = normal(graph);
  const edits = Object.values(graph.plans).some((p) => p.documentScope);
  if (edits && !edit) throw new TypeError('explicit atomic edit hooks required');
  const stateful = edits && edit ? createEditRouter(graph, edit) : undefined;
  const context = (ctx: CoreContext<P>) => Object.freeze({ ...ctx, plan: plans[ctx.plan.id]! });
  const ordinary = buildRouter<P>(
    { ...source(graph).wire, plans },
    {
      ...hooks,
      authorize: (ctx) => hooks.authorize(context(ctx)),
      execute: (ctx) => hooks.execute(Object.freeze({ ...context(ctx), signal: ctx.signal })),
      success: (value, ctx) => hooks.success(value, context(ctx)),
      invalid: hooks.invalid && ((issues, p) => hooks.invalid!(issues, plans[p.id]!)),
    },
  );
  const paths = new Set(Object.values(plans).map((p) => p.url));
  return (request: Request) => {
    if (stateful && !paths.has(new URL(request.url).pathname)) return stateful(request);
    if (rejectsProtocol(request)) return Promise.resolve(new Response(null, { status: 406 }));
    return ordinary(request);
  };
}
export type ActionHandlers<D extends Definition, P> = {
  [K in keyof D['actions'] as D['actions'][K] extends { patch: true } ? never : K]: ActionHandler<
    Omit<Context<P>, 'input'> & { input: ActionInput<D, K> },
    D['actions'][K]
  >;
};
export function defineActions<const D extends Definition, P extends object>(
  graph: Graph<D>,
  hooks: Shared<P>,
  handlers: ActionHandlers<D, P>,
  edit?: EditHooks<P>,
) {
  const actions = bindActionHandlers<Context<P>>(normal(graph), handlers);
  return createRouter(graph, { ...hooks, ...actions }, edit);
}
