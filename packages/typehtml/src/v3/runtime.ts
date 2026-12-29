import { prepareReuse, type ValidationReuse } from './reuse.ts';
import * as engine from '../v2/runtime.ts';
import type { Graph, Plan, Definition, ActionInput } from './graph.ts';
import { checkSnapshot, isV3, type Snapshot } from './protocol.ts';
import { FormHttpError } from '../form/boundary.ts';
import type { Issue } from '../v2/decode.ts';

export type Context<P> = Omit<engine.Context<P>, 'plan'> & { readonly plan: Plan };
export interface Hooks<P extends object>
  extends Omit<engine.Hooks<P>, 'snapshot' | 'authorize' | 'execute' | 'success' | 'invalid'> {
  validationReuse?: ValidationReuse<P>;
  snapshot?(principal: Readonly<P>, plan: Plan, request: Request): Snapshot | Promise<Snapshot>;
  authorize(ctx: Context<P>): boolean | Promise<boolean>;
  /** Pass signal to downstream work to observe request cancellation and any receipt execution deadline. */
  execute(ctx: Context<P> & { readonly signal: AbortSignal }): unknown;
  success(result: unknown, ctx: Context<P>): ReturnType<engine.Hooks<P>['success']>;
  invalid?(issues: readonly Issue[], plan: Plan): string;
}
export function createRouter<P extends object>(graph: Graph, hooks: Hooks<P>) {
  return routerFor(graph, hooks);
}

export function routerFor<P extends object>(graph: Graph, hooks: Hooks<P>, incoming?: engine.IncomingPlan) {
  if (graph.format !== 'typehtml-compiled-form/2') throw new TypeError('expected v3 graph');
  function plan(p: engine.Context<P>['plan']) {
    if (!isV3(p) || graph.plans[p.id] !== p) throw new TypeError('unknown source plan');
    return p;
  }
  const context = (ctx: engine.Context<P>) => Object.freeze({ ...ctx, plan: plan(ctx.plan) });
  const { snapshot, invalid, validationReuse, ...common } = hooks;
  const dispatch = incoming ? undefined : validationReuse && prepareReuse(graph, validationReuse);
  return engine.buildRouter<P>(
    graph.wire,
    {
      ...common,
      snapshot:
        snapshot &&
        (async (principal, p, request) => {
          const source = plan(p);
          const s = await snapshot(principal, source, request);
          try {
            checkSnapshot(source, s);
          } catch {
            throw new FormHttpError(409, 'REVISION_CONFLICT');
          }
          return {
            revision: s.revision,
            entries: s.entries,
            validatedDigest: s.validatedVersion === source.validationDigest ? source.digest : undefined,
          };
        }),
      invalid: invalid && ((issues, p) => invalid(issues, plan(p))),
      authorize: (ctx) => hooks.authorize(context(ctx)),
      execute: (ctx) => hooks.execute(Object.freeze({ ...ctx, plan: plan(ctx.plan) })),
      success: (out, ctx) => hooks.success(out, context(ctx)),
    },
    dispatch && ((ctx, value) => dispatch(context(ctx), value)),
    incoming,
  );
}
export function actionInput<D extends Definition, K extends keyof D['actions'] & string>(
  graph: Graph<D>,
  id: K,
  ctx: Context<unknown>,
) {
  if (graph.plans[id] !== ctx.plan) throw new TypeError('unexpected action');
  return ctx.input as ActionInput<D, K>;
}
