import { WireError } from '../runtime/wire.ts';
import { ACTION_FIELD, selectFormAction } from './action-selector.ts';
import { createBoundaryRequestHandler, prepareBoundaryAction, type AssertCsrf, type BoundaryCsrf, type BoundaryGuards, type FormContext } from './boundary.ts';
import { contractAction, type DefinedFormContract, type FormContractDefinition } from './contract-definition.ts';
import type { ContractRouteIdempotencyOptions } from './contract-idempotency.ts';
import type { IdempotencyJson } from './idempotency-codec.ts';
import type { FormActionIdentity } from './action-identity.ts';
import { prepareSchemaResponse, type DefinedSchemaForm, type SchemaFormHandlerOptions } from './schema-definition.ts';
import { parseSchemaRequest, type SchemaWireRequest } from './schema-request-core.ts';
import type { AnyStandardSchema, InferStandardInput, InferStandardOutput } from './standard-schema.ts';

type RouteIdempotency<Input, Principal extends object, Result> =
  [NoInfer<Result>] extends [IdempotencyJson] ? ContractRouteIdempotencyOptions<Input, Principal> : never;

export type ContractRouteActionOptions<Input, Output, Principal extends object, Result, Projected = Output, WithIdempotency extends boolean = true> = Omit<
  SchemaFormHandlerOptions<Input, Output, Principal, Result, Projected>, keyof BoundaryGuards<Principal> | keyof BoundaryCsrf<Principal> | 'acceptRequestKey' | 'uploadStore'
> & {
  readonly idempotency?: WithIdempotency extends true ? RouteIdempotency<Input, Principal, Result> : never;
};

export type ContractRouterGuards<Principal extends object> = BoundaryGuards<Principal> & BoundaryCsrf<Principal>;

interface RouteTransport {
  readonly assertTransport?: (request: Request) => void;
  readonly read: (request: Request, reportError: (error: unknown) => void) => Promise<SchemaWireRequest>;
}

interface RouterRuntime {
  readonly assertCsrf: AssertCsrf;
  readonly transport: (form: DefinedSchemaForm) => RouteTransport;
  readonly wrapExecute: <Input, Principal extends object, Result>(
    action: FormActionIdentity, policy: ContractRouteIdempotencyOptions<Input, Principal>,
    execute: (context: FormContext<Input, Principal>) => Result | Promise<Result>, hasUploads: boolean,
  ) => (context: FormContext<Input, Principal>) => Result | Promise<Result>;
}

export type RouteAction = { readonly id: string };
interface RegisteredAction<Principal extends object> {
  readonly form: DefinedSchemaForm;
  readonly contractSha256: string;
  readonly transport: RouteTransport;
  readonly run: (request: Request, url: URL, principal: Readonly<Principal>, wire: SchemaWireRequest) => Promise<Response>;
}
export type PrepareRouteAction<Principal extends object, WithIdempotency extends boolean = true> = <Input extends AnyStandardSchema, Output extends AnyStandardSchema, Result>(
  form: DefinedSchemaForm<DefinedSchemaForm['fields'], Input, Output>,
  options: ContractRouteActionOptions<InferStandardOutput<Input>, InferStandardOutput<Output>, Principal, Result, InferStandardInput<Output>, WithIdempotency>,
) => RouteAction;

/** Mount every action of one canonical form behind a guarded, single-read request handler. */
export function createContractRouter<const D extends FormContractDefinition, Principal extends object, WithIdempotency extends boolean>(
  contract: DefinedFormContract<D>, common: ContractRouterGuards<Principal>,
  configure: (action: PrepareRouteAction<Principal, WithIdempotency>) => Readonly<Record<Extract<keyof D['actions'], string>, RouteAction>>,
  platform: RouterRuntime,
): (request: Request) => Promise<Response> {
  const runtime = new Map<RouteAction, RegisteredAction<Principal>>();
  const csrfToken = common.csrfToken.bind(common);
  const verifyCsrf = common.verifyCsrf?.bind(common);
  const prepare: PrepareRouteAction<Principal, WithIdempotency> = (form, options) => {
    const boundary = prepareSchemaResponse(form, { errors: options.errors, invalid: options.invalid });
    if (boundary.action === undefined) throw new TypeError('the router requires bound contract actions');
    const hooks = { ...options, csrfToken, verifyCsrf };
    if (options.idempotency !== undefined) {
      if (!boundary.acceptRequestKey) throw new TypeError('idempotent actions require a declared request key');
      hooks.execute = platform.wrapExecute(boundary.action, options.idempotency, hooks.execute, Object.keys(form.uploads).length > 0);
    }
    const action = prepareBoundaryAction(boundary, hooks, platform.assertCsrf);
    const token = Object.freeze({ id: form.id });
    runtime.set(token, { form, contractSha256: boundary.action.contractSha256, transport: platform.transport(form),
      run: (request, url, principal, wire) => action.respond(request, url, principal, () => parseSchemaRequest(form, request, boundary.acceptRequestKey, wire)),
    });
    return token;
  };
  const configured = configure(prepare);
  const primaryId = contract.definition.primaryActionId;
  const ids = Object.keys(contract.actions) as Extract<keyof D['actions'], string>[];
  if (Object.keys(configured).length !== ids.length) throw new TypeError('configure every declared action exactly once');
  const actions = new Map<string, RegisteredAction<Principal>>(ids.map(actionId => {
    const registration = runtime.get(configured[actionId]!);
    if (registration === undefined || registration.form.id !== actionId ||
        registration.contractSha256 !== contractAction(contract, actionId).contractSha256) throw new TypeError(`invalid router binding for ${actionId}`);
    return [actionId, registration] as const;
  }));
  runtime.clear();
  const { form, transport } = actions.get(primaryId)!;
  const paths = new Set(Array.from(actions.values(), action => action.form.path));
  const handler = createBoundaryRequestHandler<Principal>({ limits: form.limits, assertTransport: transport.assertTransport, hasPath: path => paths.has(path) }, common,
    async ({ request, url, principal, registerCleanup, reportError }) => {
      const wire = await transport.read(request, reportError);
      registerCleanup(wire.multipart?.dispose);
      const token = wire.entries.find(entry => entry.key === ACTION_FIELD)?.value ?? null;
      const selected = selectFormAction(actions, primaryId, token, url.pathname, action => action.form.path);
      if (selected === undefined) throw new WireError(400, 'ACTION_MISMATCH');
      return selected.run(request, url, principal, wire);
    });
  return async request => {
    const response = await handler(request);
    response.headers.append('Vary', 'Accept');
    return response;
  };
}
