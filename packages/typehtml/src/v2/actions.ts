import { createRouter, type Context, type Hooks } from './runtime.ts';
import type { ActionInput, Definition, Graph } from './graph.ts';
import { bindActionHandlers, type ActionHandler } from '../form/action-handlers.ts';
import type { StandardSchemaV1, InferStandardOutput } from '../form/standard-schema.ts';

type Validators = Readonly<Record<string, StandardSchemaV1>>;
type Bound<D extends Definition, K extends keyof D['actions'], V extends Validators, P> = Omit<Context<P>, 'input'> & {
  readonly input: D['actions'][K] extends { binding: infer B extends keyof V }
    ? InferStandardOutput<V[B]>
    : ActionInput<D, K>;
};
export type ActionHandlers<D extends Definition, P, V extends Validators> = {
  readonly [K in keyof D['actions']]: ActionHandler<Bound<D, K, V, P>, D['actions'][K]>;
};

export function defineActions<const D extends Definition, P extends object, const V extends Validators = {}>(
  graph: Graph<D>,
  common: Omit<Hooks<P>, 'authorize' | 'execute' | 'success' | 'validators'> & { validators?: V },
  handlers: ActionHandlers<D, P, V>,
) {
  const bound = bindActionHandlers<Context<P>>(graph.plans, handlers);
  return createRouter<P>(graph, { ...common, ...bound });
}
