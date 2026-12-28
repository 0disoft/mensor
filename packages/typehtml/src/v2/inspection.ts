import { hash, type Graph, defineForm } from './graph.ts';
import { createRouter } from './runtime.ts';
import { verifyIdempotencyStore } from '../testing/idempotency.ts';
import { createIdempotencyKey } from '../runtime/fetch-crypto.ts';
import type { IdempotencyStore } from '../form/idempotency-core.ts';

export interface ReceiptMetadata {
  formId: string;
  action: string;
  state: 'pending' | 'unknown' | 'complete';
  expiresAt: number;
  contract?: string;
  outputDigest?: string;
  conflict?: boolean;
}
export type ReceiptSource = Iterable<ReceiptMetadata> | AsyncIterable<ReceiptMetadata>;
/** Only metadata is read. Never invoke an application converter or reclaim a key. */
export async function inspectReceipts(
  graph: Graph,
  source: ReceiptSource,
  options: { now?: number; reuse?: readonly string[] } = {},
) {
  const now = options.now ?? Date.now();
  const counts = { reusable: 0, conversion: 0, unresolved: 0, conflict: 0, expired: 0 };
  const outputs = new Map<string, string>();
  for await (const row of source) {
    if (
      !row ||
      typeof row.formId !== 'string' ||
      typeof row.action !== 'string' ||
      !Number.isSafeInteger(row.expiresAt)
    )
      throw new TypeError('invalid receipt metadata');
    if (row.formId !== graph.definition.id) continue;
    const plan = graph.plans[row.action];
    if (!plan?.action.requestKey || row.conflict) {
      counts.conflict++;
      continue;
    }
    if (row.state !== 'complete' || !row.contract || !row.outputDigest) {
      counts.unresolved++;
      continue;
    }
    if (row.expiresAt <= now) {
      counts.expired++;
      continue;
    }
    const output = outputs.get(plan.id) ?? (await hash(plan.action.output));
    outputs.set(plan.id, output);
    if (row.contract === plan.digest && output !== row.outputDigest) counts.conflict++;
    else if (output === row.outputDigest && (row.contract === plan.digest || options.reuse?.includes(row.contract)))
      counts.reusable++;
    else counts.conversion++;
  }
  return { formId: graph.definition.id, counts, review: counts.conflict + counts.unresolved + counts.conversion };
}
/** Uses synthetic writes. Only pass a disposable instance. */
export async function verifyReceiptStore(store: IdempotencyStore) {
  const { checks } = await verifyIdempotencyStore(store);
  const origin = 'https://receipt.invalid';
  const graph = await defineForm({
    format: 'typehtml-form/3',
    id: 'probe',
    fields: { n: { type: 'integer' } },
    actions: { save: { path: '/save', output: 'opaque', requestKey: true } },
  });
  let writes = 0;
  const key = createIdempotencyKey();
  const handler = createRouter(graph, {
    allowedOrigins: [origin],
    authenticate: () => ({}),
    csrfToken: () => 'test',
    authorize: () => true,
    receipts: { store, principalScope: () => key },
    execute: () => ++writes,
    success: (result) => ({ location: '/done/' + result }),
  });
  for (const n of ['1', '1', '2']) {
    const response = await handler(
      new Request(origin + graph.plans.save!.url, {
        method: 'POST',
        headers: { origin },
        body: new URLSearchParams({ _bc_request: key, _bc_csrf: 'test', n }),
      }),
    );
    if (
      response.status !== (n === '1' ? 303 : 409) ||
      writes !== 1 ||
      (n === '1' && response.headers.get('location') !== '/done/1')
    )
      throw new Error('v2 receipt store check failed');
  }
  return { status: 'passed', checks: [...checks, 'v2 replay and conflicting input'] };
}
