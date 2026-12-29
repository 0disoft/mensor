import type { InferSchema } from './definition.ts';
import type { ObjectSchema } from '../contract/types.ts';

type Awaitable<T> = T | Promise<T>;
type Result<A extends { output: unknown }> = A['output'] extends ObjectSchema ? InferSchema<A['output']> : unknown;

export interface ActionHandler<C, A extends { output: unknown }> {
  authorize(ctx: C): Awaitable<boolean>;
  execute(ctx: C & { readonly signal: AbortSignal }): Awaitable<Result<A>>;
  success(output: Result<A>, ctx: C): Awaitable<{ location: string; revision?: string }>;
}

type RouterHandler<C> = ActionHandler<C, { output: unknown }>;

export function bindActionHandlers<C extends { plan: { id: string } }>(
  plans: Readonly<Record<string, C['plan']>>,
  handlers: Readonly<Record<string, RouterHandler<C>>>,
): RouterHandler<C> {
  const routes = new Map<string, RouterHandler<C>>();
  for (const id of Object.keys(plans)) {
    if (!Object.hasOwn(handlers, id)) throw new TypeError('missing handler ' + id);
    routes.set(id, handlers[id]!);
  }
  function select(ctx: C) {
    if (plans[ctx.plan.id] !== ctx.plan) throw new TypeError('unexpected plan');
    return routes.get(ctx.plan.id)!;
  }
  return {
    authorize: ctx => select(ctx).authorize(ctx),
    execute: ctx => select(ctx).execute(ctx),
    success: (out, ctx) => select(ctx).success(out, ctx),
  };
}
