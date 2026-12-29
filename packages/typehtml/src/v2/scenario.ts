import { createRouter, type Hooks } from './runtime.ts';
import { hash, type Graph } from './graph.ts';
import { MEDIA, readResult, browserTarget } from './browser.ts';
import type { Change, Snapshot } from './patch.ts';
import type { Issue } from './decode.ts';
import type { FormEntry } from '../runtime/wire.ts';
import { InMemoryIdempotencyStore } from '../form/idempotency-memory.ts';
export interface Scenario {
  action: string;
  entries?: readonly FormEntry[];
  files?: readonly { field: string; name: string; text: string; type?: string }[];
  snapshot?: Snapshot;
  changes?: readonly Change[];
  revision?: string;
  previous?: string | null;
  output?: unknown;
  html?: boolean;
  expect: {
    status: number;
    issues?: readonly Issue[];
    executions?: number;
    cleanup?: boolean;
    kind?: 'html' | 'json' | 'redirect' | 'error';
  };
}
export type FixtureBindings = Pick<Hooks<{ id: string }>, 'rules' | 'validators'>;
export type Verdict = 'passed' | 'failed' | 'incomplete' | 'unsupported' | 'error';
export function missingBindings(graph: Graph, bindings: FixtureBindings = {}, action?: string) {
  const missing = new Set<string>();
  for (const plan of Object.values(graph.plans)) {
    if (action !== undefined && plan.id !== action) continue;
    const key = plan.action.binding;
    if (key && !bindings.validators?.[key]?.['~standard']?.validate) missing.add('validator:' + key);
    for (const name of Object.keys(plan.action.rules ?? {}))
      if (!Object.hasOwn(bindings.rules ?? {}, name) || typeof bindings.rules?.[name] !== 'function')
        missing.add('rule:' + name);
  }
  return [...missing];
}
export async function runScenario(
  graph: Graph,
  s: Scenario,
  bindings: FixtureBindings = {},
): Promise<{ status: Verdict; actual?: Scenario['expect']; reason?: string }> {
  const plan = graph.plans[s.action];
  if (!plan || !s.expect || !Number.isInteger(s.expect.status))
    return { status: 'incomplete', reason: 'missing plan or expected status' };
  if (s.files?.length && !plan.multipart) return { status: 'unsupported', reason: 'not a multipart action' };
  if (plan.action.patch && !s.snapshot) return { status: 'incomplete', reason: 'missing snapshot' };
  if (missingBindings(graph, bindings, s.action).length)
    return { status: 'incomplete', reason: 'missing runtime bindings' };
  let opened = 0,
    disposed = 0,
    executions = 0,
    errored = false;
  const origin = 'https://fixture.invalid';
  try {
    const handler = createRouter(
      { ...graph, plans: { [plan.id]: plan } },
      {
        allowedOrigins: [origin],
        csrfToken: () => 'fixture',
        authenticate: () => ({ id: 'fixture' }),
        authorize: () => true,
        previous: () => s.previous ?? null,
        snapshot: () => s.snapshot!,
        rules: bindings.rules,
        validators: bindings.validators,
        receipts: {
          store: new InMemoryIdempotencyStore(),
          principalScope: () => 'fixture',
          identify: () => s.entries ?? [],
        },
        uploadStore: {
          async open(meta) {
            opened++;
            const chunks: Uint8Array<ArrayBuffer>[] = [];
            return {
              async write(bytes) {
                chunks.push(bytes.slice());
              },
              async finish() {
                const blob = new Blob(chunks);
                return { ...meta, kind: 'typehtml-upload/1' as const, size: blob.size, stream: () => blob.stream() };
              },
              async dispose() {
                chunks.length = 0;
                disposed++;
              },
            };
          },
        },
        execute: () => {
          executions++;
          return s.output === undefined ? {} : s.output;
        },
        success: () => ({ location: '/success' }),
        onError: () => {
          errored = true;
        },
      },
    );
    const body = plan.multipart ? new FormData() : new URLSearchParams();
    body.append('_bc_csrf', 'fixture');
    if (plan.action.requestKey) body.append('_bc_request', 'fixture-request-key');
    if (s.revision !== undefined) body.append('_bc_revision', s.revision);
    if (s.changes) body.append('_bc_patch', JSON.stringify(s.changes));
    for (const e of s.entries ?? []) body.append(e.key, e.value);
    if (body instanceof FormData)
      for (const file of s.files ?? []) body.append(file.field, new File([file.text], file.name, { type: file.type }));
    const response = await handler(
      new Request(origin + plan.url, {
        method: 'POST',
        body,
        headers: { origin, accept: s.html ? 'text/html' : MEDIA },
      }),
    );
    const json = response.headers.get('content-type')?.startsWith(MEDIA);
    const result = json ? await readResult(response, browserTarget(graph, s.action), origin) : undefined;
    const actual: Scenario['expect'] = {
      status: response.status,
      kind: json
        ? 'json'
        : response.status === 303
          ? 'redirect'
          : response.headers.get('content-type')?.startsWith('text/html')
            ? 'html'
            : 'error',
      issues: result?.status === 'invalid' ? result.issues : [],
      executions,
      cleanup: opened === disposed,
    };
    if (errored) return { status: 'error', actual, reason: 'router reported error' };
    if (s.html && s.expect.issues) return { status: 'unsupported', actual, reason: 'HTML has no structured issues' };
    for (const key of Object.keys(s.expect) as (keyof Scenario['expect'])[])
      if (!Object.hasOwn(actual, key) || (await hash(actual[key])) !== (await hash(s.expect[key])))
        return { status: 'failed', actual, reason: key };
    return { status: 'passed', actual };
  } catch (error) {
    return { status: 'error', reason: error instanceof Error ? error.name : 'fixture error' };
  }
}
