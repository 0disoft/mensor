import type { FormActionIdentity } from './action-identity.ts';
import { FormHttpError, type FormContext } from './boundary.ts';
import { executeIdempotentCore, type IdempotencyIdentity, type IdempotencyStore } from './idempotency-core.ts';
import type { IdempotencyJson } from './idempotency-codec.ts';

export interface ContractRouteRequestIdentityOptions<Input, Principal extends object> {
  /** Stable app, tenant and principal identity within the selected store. */
  readonly principalScope: (principal: Readonly<Principal>) => string;
  /** Defaults to the validated input. Include every input value that can change the effect. */
  readonly identifyInput?: (input: Input) => IdempotencyJson;
}

export interface ContractRouteIdempotencyOptions<Input, Principal extends object> extends ContractRouteRequestIdentityOptions<Input, Principal> {
  readonly store: IdempotencyStore;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
}

type MaybePromise<T> = T | Promise<T>;

type Digest = (input: unknown) => MaybePromise<string>;

// SQLite needs a synchronous identity before entering its transaction.
export function prepareContractActionIdentity<Input, Principal extends object>(
  action: FormActionIdentity, policy: ContractRouteRequestIdentityOptions<Input, Principal>, digest: (input: unknown) => string,
): (context: FormContext<Input, Principal>) => IdempotencyIdentity;
export function prepareContractActionIdentity<Input, Principal extends object>(
  action: FormActionIdentity, policy: ContractRouteRequestIdentityOptions<Input, Principal>, digest: Digest,
): (context: FormContext<Input, Principal>) => MaybePromise<IdempotencyIdentity>;
export function prepareContractActionIdentity<Input, Principal extends object>(
  action: FormActionIdentity, policy: ContractRouteRequestIdentityOptions<Input, Principal>, digest: Digest,
): (context: FormContext<Input, Principal>) => MaybePromise<IdempotencyIdentity> {
  const principalScope = policy.principalScope.bind(policy);
  const identifyInput = policy.identifyInput?.bind(policy);
  const { formId, actionId } = action;
  return context => {
    const key = context.requestKey;
    if (key === undefined) throw new FormHttpError(400, 'MISSING_REQUEST_KEY');
    const principal = principalScope(context.principal);
    if (typeof principal !== 'string' || principal.length === 0 || !principal.isWellFormed()) {
      throw new TypeError('invalid action idempotency principal scope');
    }
    const scope = JSON.stringify(['typehtml-contract-action/1', formId, actionId, principal]);
    const inputDigest = digest(identifyInput === undefined ? context.input : identifyInput(context.input));
    return typeof inputDigest === 'string' ? { scope, key, inputDigest }
      : inputDigest.then(hash => ({ scope, key, inputDigest: hash }));
  };
}

export function prepareContractActionExecution<Input, Principal extends object, Result>(
  action: FormActionIdentity, policy: ContractRouteIdempotencyOptions<Input, Principal>,
  execute: (context: FormContext<Input, Principal>) => MaybePromise<Result>,
  platform: Readonly<{ digest: Digest; newToken: () => string }>,
): (this: unknown, context: FormContext<Input, Principal>) => Promise<Result> {
  const { store, ttlMs, timeoutMs } = policy;
  const identify = prepareContractActionIdentity(action, policy, platform.digest);
  return async function (context) {
    const identity = identify(context);
    const { value } = await executeIdempotentCore<Result & IdempotencyJson>({
      ...('then' in identity ? await identity : identity), store, ttlMs, timeoutMs, signal: context.request.signal,
      // prepareBoundaryAction has already authorized this request, including a replay.
      authorize: () => true,
      // The router types require a JSON receipt, and executeIdempotent validates it before storing.
      execute: signal => execute.call(this, Object.freeze({ ...context, signal })) as MaybePromise<Result & IdempotencyJson>,
    }, platform.newToken);
    return value;
  };
}
