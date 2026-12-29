import {
  createBoundaryRequestHandler,
  FormHttpError,
  type BoundaryGuards,
  type BoundaryCsrf,
} from '../form/boundary.ts';
import { assertFetchCsrfToken } from '../runtime/fetch-crypto.ts';
import { WireError } from '../runtime/wire.ts';
import { assertMultipartTransport } from '../form/multipart-limits.ts';
import { prepareTransport } from './transport.ts';
import type { TemporaryUploadStore } from '../form/upload-capability.ts';
import { validateOutputObject } from '../runtime/output.ts';
import { isValidRequestKey } from '../form/request-key.ts';
import { type StandardSchemaV1 } from '../form/standard-schema.ts';
import { type Issue } from './decode.ts';
import type { Graph, Plan } from './graph.ts';

import { compileRules, type Rule } from './rules.ts';
import { applyPatch, parsePatch, type Change, type Snapshot } from './patch.ts';
import { allowsStep } from './native.ts';
import { isV3, parseEnvelope } from '../v3/protocol.ts';
import { recorded, type AsyncReceipts, type Receipts } from './receipt.ts';

import { respond } from './response.ts';
import { validateRequest } from './validation.ts';
export interface Context<P> {
  readonly principal: Readonly<P>;
  readonly plan: Plan;
  readonly request: Request;
  readonly input: unknown;
  readonly revision: string;
  readonly changes?: readonly Change[];
  readonly requestKey?: string;
}
type Awaitable<T> = T | Promise<T>;
export interface Hooks<P extends object> extends BoundaryGuards<P>, BoundaryCsrf<P> {
  rules?: Readonly<Record<string, Rule>>;
  snapshot?(principal: Readonly<P>, plan: Plan, request: Request): Awaitable<Snapshot>;
  previous?(principal: Readonly<P>, request: Request): Awaitable<string | null>;
  receipts?: Receipts<P> | AsyncReceipts<P>;
  uploadStore?: TemporaryUploadStore;
  validators?: Readonly<Record<string, StandardSchemaV1>>;
  authorize(ctx: Context<P>): Awaitable<boolean>;
  /** Pass signal to downstream work to observe request cancellation and any receipt execution deadline. */
  execute(ctx: Context<P> & { readonly signal: AbortSignal }): Awaitable<unknown>;
  success(output: unknown, ctx: Context<P>): Awaitable<{ location: string; revision?: string }>;
  invalid?(issues: readonly Issue[], plan: Plan): string;
}
export function createRouter<P extends object>(graph: Graph, hooks: Hooks<P>) {
  return buildRouter(graph, hooks);
}

export interface IncomingPlan {
  plan: Plan;
  validate(entries: readonly import('../runtime/wire.ts').FormEntry[], request: Request): Promise<readonly Issue[]>;
  invalid?: (issues: readonly Issue[], plan: Plan) => string;
  checkSnapshot?(s: Snapshot): void;
}

export function buildRouter<P extends object>(
  graph: Graph,
  hooks: Hooks<P>,
  dispatch?: (ctx: Context<P>, value: Record<string, unknown>) => import('./rules.ts').RuleDispatch | undefined,
  incoming?: IncomingPlan,
) {
  const routes = new Map<string, (request: Request) => Promise<Response>>();
  for (const plan of Object.values(graph.plans)) {
    if (incoming && incoming.plan.id !== plan.id) continue;
    const source = incoming?.plan ?? plan;
    const { limits, url, multipart } = source;
    const { action } = plan;
    if (action.requestKey && (!hooks.receipts || (multipart && !hooks.receipts.identify)))
      throw new TypeError('request key requires receipts and explicit file identity for multipart');
    if (action.patch && !hooks.snapshot) throw new TypeError('patch requires snapshot');
    if (action.from && !hooks.previous) throw new TypeError('step requires previous');
    const store = hooks.uploadStore;
    if (multipart && !store) throw new TypeError('uploadStore required');
    const validator = action.binding ? hooks.validators?.[action.binding] : undefined;
    if (action.binding && !validator) throw new TypeError('missing runtime binding');
    const evaluate = compileRules(plan, hooks.rules);
    const { read, policy } = prepareTransport(source, store);
    routes.set(
      url,
      createBoundaryRequestHandler<P>(
        {
          limits,
          hasPath: (path) => path === url,
          assertTransport: multipart ? (request) => assertMultipartTransport(request, multipart) : undefined,
        },
        hooks,
        async ({ request, principal, registerCleanup, reportError, url: target }) => {
          const { body, entries } = await read(request, reportError, registerCleanup);
          const token = (key: string) => entries.find((e) => e.key === key)?.value;
          const csrf = token('_bc_csrf') ?? '';
          const expected = await hooks.csrfToken({ request, principal });
          if (!csrf || !expected) throw new FormHttpError(403, 'CSRF');
          if (hooks.verifyCsrf) {
            if ((await hooks.verifyCsrf({ request, principal, token: csrf })) !== true)
              throw new FormHttpError(403, 'CSRF');
          } else await assertFetchCsrfToken(csrf, expected);
          const requestKey = token('_bc_request');
          if (action.requestKey && !isValidRequestKey(requestKey ?? ''))
            throw new WireError(400, 'INVALID_REQUEST_KEY');
          if (action.from && !allowsStep(plan, await hooks.previous!(principal, request)))
            throw new FormHttpError(409, 'STEP_CONFLICT');
          const revision = token('_bc_revision') ?? '';
          let validated = false;
          let business = entries.filter((e) => !policy.names.includes(e.key));
          const changes = action.patch
            ? isV3(source)
              ? parseEnvelope(source, revision, token('_bc_patch') ?? '')
              : parsePatch(token('_bc_patch') ?? '')
            : undefined;
          if (action.patch) {
            if (business.length || !Array.isArray(changes)) throw new WireError(400, 'INVALID_PATCH');
            const snapshot = await hooks.snapshot!(principal, plan, request);
            incoming?.checkSnapshot?.(snapshot);
            validated = !incoming && snapshot.validatedDigest === plan.digest;
            try {
              business = applyPatch(source, snapshot, revision, changes);
            } catch (error) {
              if (error instanceof FormHttpError || error instanceof WireError) throw error;
              throw new WireError(400, 'INVALID_PATCH');
            }
          }
          const reply = respond(graph, source, request, revision, target);
          const render = incoming ? incoming.invalid : hooks.invalid;
          if (incoming) {
            const original = await incoming.validate(business, request);
            if (original.length) return reply.invalid(original, render);
            request.signal.throwIfAborted();
          }
          const { input, issues, wireValue } = await validateRequest(
            plan,
            business,
            body?.files,
            request,
            validator,
            evaluate,
            validated ? changes : undefined,
            dispatch &&
              ((input, value) => dispatch({ request, principal, input, requestKey, plan, revision, changes }, value)),
          );
          if (issues.length) return reply.invalid(issues, render);
          const ctx = Object.freeze({ request, principal, input, requestKey, plan, revision, changes });
          if ((await hooks.authorize(ctx)) !== true) throw new FormHttpError(404, 'NOT_FOUND');
          request.signal.throwIfAborted();
          const run = async (signal: AbortSignal) => {
            const result = await hooks.execute(Object.freeze({ ...ctx, signal }));
            return action.output === 'opaque' ? result : validateOutputObject(action.output, result);
          };
          const output =
            action.requestKey && hooks.receipts
              ? await recorded(graph.definition.id, ctx, hooks.receipts, run, multipart ? business : wireValue)
              : await run(request.signal);
          const success = await hooks.success(output, ctx);
          return reply.success(success);
        },
      ),
    );
  }
  return async (request: Request) =>
    routes.get(new URL(request.url).pathname)?.(request) ?? new Response(null, { status: 404 });
}
/** Narrow inside a router callback only after checking the exact compiled plan. */
export function actionInput<D extends import('./graph.ts').Definition, K extends Extract<keyof D['actions'], string>>(
  graph: Graph<D>,
  action: K,
  ctx: Context<unknown>,
): import('./graph.ts').ActionInput<D, K> {
  if (ctx.plan !== graph.plans[action]) throw new TypeError('unexpected action');
  return ctx.input as import('./graph.ts').ActionInput<D, K>;
}
