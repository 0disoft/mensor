import { executeIdempotentCore, type IdempotencyStore } from '../form/idempotency-core.ts';
import { digestIdempotencyValue, type IdempotencyJson } from '../form/idempotency-codec.ts';
import { sha256Utf8, createIdempotencyKey } from '../runtime/fetch-crypto.ts';
import { FormHttpError } from '../form/boundary.ts';
import { validateOutputObject } from '../runtime/output.ts';
import { hasNamedFields } from '../v4/named.ts';
import { hash } from './graph.ts';
import type { Context } from './runtime.ts';

type Receipt = {
  format: 'typehtml-receipt/2' | 'typehtml-receipt/3';
  executionVersion?: string;
  contract: string;
  outputDigest: string;
  inputDigest: string;
  result: IdempotencyJson;
};
export interface Receipts<P> {
  store: IdempotencyStore;
  atomic?(
    ctx: Context<P>,
    identity: import('../form/idempotency-core.ts').IdempotencyIdentity,
    wrap: (result: IdempotencyJson) => Receipt,
  ): Receipt;
  /** Map reviewed prior contract digests to an explicit replay or result migration. */
  compatibility?: Readonly<Record<string, 'reuse' | ((value: IdempotencyJson) => IdempotencyJson)>>;
  principalScope(principal: Readonly<P>): string;
  identify?(ctx: Context<P>): unknown;
  /** Use the existing atomic namespace on cutover. Never reclaim a v1 key. */
  legacyNamespace?: boolean;
}
export type AsyncReceipts<P> = Omit<Receipts<P>, 'store' | 'atomic'> & {
  atomicAsync(...args: Parameters<NonNullable<Receipts<P>['atomic']>>): Promise<Receipt>;
};
export async function recorded<P>(
  formId: string,
  ctx: Context<P>,
  policy: Receipts<P> | AsyncReceipts<P>,
  run: (signal: AbortSignal) => Promise<unknown>,
  wireValue: unknown,
) {
  const { plan, requestKey, request } = ctx;
  const owner = policy.principalScope(ctx.principal);
  if (!requestKey || typeof owner !== 'string' || !owner) throw new TypeError('missing operation identity');
  const scope = JSON.stringify([
    policy.legacyNamespace ? 'typehtml-contract-action/1' : 'typehtml-contract-action/2',
    formId,
    plan.id,
    owner,
  ]);
  const format = hasNamedFields(plan) ? 'typehtml-receipt/3' : 'typehtml-receipt/2';
  const execution = hasNamedFields(plan) ? { executionVersion: plan.executionVersion } : {};
  const identity = hasNamedFields(plan)
    ? [format, plan.executionVersion, wireValue, policy.identify ? policy.identify(ctx) : null]
    : policy.identify ? policy.identify(ctx) : ctx.input;
  const inputDigest = await digestIdempotencyValue(
    [ctx.revision, ctx.changes ?? null, identity],
    sha256Utf8,
  );
  const outputDigest = await hash(plan.action.output);
  const wrap = (result: IdempotencyJson): Receipt => ({
    format,
    ...execution,
    contract: plan.digest,
    outputDigest,
    inputDigest,
    result:
      plan.action.output === 'opaque' ? result : (validateOutputObject(plan.action.output, result) as IdempotencyJson),
  });
  request.signal.throwIfAborted();
  const { value } =
    'atomicAsync' in policy
      ? { value: await policy.atomicAsync(ctx, { scope, key: requestKey, inputDigest }, wrap) }
      : policy.atomic
        ? { value: policy.atomic(ctx, { scope, key: requestKey, inputDigest }, wrap) }
        : await executeIdempotentCore(
            {
              scope,
              key: requestKey,
              inputDigest,
              store: policy.store,
              signal: request.signal,
              authorize: () => true, // router already authorized this attempt, including replays
              execute: async (signal = request.signal) => wrap((await run(signal)) as IdempotencyJson),
            },
            createIdempotencyKey,
          );
  if (
    value?.format !== format ||
    (hasNamedFields(plan) && value.executionVersion !== plan.executionVersion) ||
    value.inputDigest !== inputDigest ||
    !Object.hasOwn(value, 'result') ||
    typeof value.contract !== 'string' ||
    !/^[a-f0-9]{64}$/.test(value.contract)
  )
    throw new FormHttpError(409, 'RECEIPT_REVIEW_REQUIRED');
  const policyForSource = value.contract === plan.digest ? 'reuse' : policy.compatibility?.[value.contract];
  if (!policyForSource) throw new FormHttpError(409, 'RECEIPT_REVIEW_REQUIRED');
  if (policyForSource === 'reuse' && value.outputDigest !== outputDigest)
    throw new FormHttpError(409, 'RECEIPT_MIGRATION_REQUIRED');
  const result = policyForSource === 'reuse' ? value.result : policyForSource(value.result);
  return plan.action.output === 'opaque' ? result : validateOutputObject(plan.action.output, result);
}
