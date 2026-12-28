import { deepStrictEqual, ok } from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TemporaryUploadStore } from '../src/form/upload-storage.ts';

async function loadRuntime(directory: string) {
  const location = (file: string) => pathToFileURL(resolve(directory, file + '.js')).href;
  const [form, wire, replay] = await Promise.all([
    import(location('form/schema-form')) as Promise<typeof import('../src/form/schema-form.ts')>,
    import(location('form/wire-manifest')) as Promise<typeof import('../src/form/wire-manifest.ts')>,
    import(location('contract/form-diff-replay')) as Promise<typeof import('../src/contract/form-diff-replay.ts')>,
  ]);
  return { ...form, ...wire, ...replay };
}

type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
type Work = () => Promise<unknown>;
const origin = 'https://benchmark.invalid';
const path = '/orders';
const boundary = 'typehtml-benchmark';
const contentType = 'multipart/form-data; boundary=' + boundary;
const identity = { '~standard': { version: 1 as const, vendor: 'benchmark', validate: (value: unknown) => ({ value }) } };
const rowFields = {
  key: { type: 'string', required: true, minLength: 1, maxLength: 32 },
  quantity: { type: 'integer', required: true },
  tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
} as const;
const uploadStore: TemporaryUploadStore = {
  async open(metadata) {
    let size = 0;
    return {
      async write(bytes) { size += bytes.byteLength; },
      async finish() { return { ...metadata, size, kind: 'typehtml-upload/1', stream: () => new ReadableStream({ start(controller) { controller.close(); } }) }; },
      async dispose() {},
    };
  },
};

function requestCase(runtime: Runtime, rows: number, multipart: boolean): Work {
  const entries: [string, string][] = [['_bc_csrf', 'benchmark-csrf'], ['reference', 'R1']];
  for (let index = rows - 1; index >= 0; index--) {
    entries.push([`items[${index}].quantity`, '2'], [`items[${index}].tags`, 'second'],
      [`items[${index}].key`, 'row-' + index], [`items[${index}].tags`, 'first']);
  }
  const body = multipart
    ? entries.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join('')
      + `--${boundary}\r\nContent-Disposition: form-data; name="receipt"; filename="fixture.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${boundary}--\r\n`
    : new URLSearchParams(entries).toString();
  const form = runtime.defineSchemaForm({
    id: 'orders.save', path, input: identity, output: identity,
    fields: { reference: { type: 'string', required: true } }, limits: { maxEntries: 512, maxBytes: 65_536 },
    collections: { items: { rowKey: 'key', maxItems: 100, fields: rowFields } },
    ...(multipart ? { multipart: { maxParts: 512 }, uploads: { receipt: { required: true } } } : {}),
  });
  const handler = runtime.createSchemaFormHandler(form, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => 'benchmark-csrf', authorize: () => true,
    execute: ({ input }) => {
      const value = input as { items: { tags: string[] }[]; receipt?: { size: number } };
      return `${value.items.length}-${value.items[0]?.tags.join('.')}-${value.receipt?.size ?? 0}`;
    },
    project: (result) => result, success: (result) => ({ location: '/ok/' + result }),
    ...(multipart ? { uploadStore } : {}),
  });
  return async () => {
    const response = await handler(new Request(origin + path, {
      method: 'POST', headers: { origin, 'content-type': multipart ? contentType : 'application/x-www-form-urlencoded' }, body,
    }));
    const location = '/ok/' + rows + '-second.first-' + (multipart ? '5' : '0');
    if (response.status !== 303 || response.headers.get('location') !== location) {
      throw new Error(`Unexpected result ${response.status} ${await response.text()}`);
    }
    return location;
  };
}

function compareCase(runtime: Runtime, kind: 'small' | 'url' | 'multipart'): Work {
  const count = kind === 'small' ? 4 : 220;
  const multipart = kind === 'multipart';
  const form = {
    id: 'orders.save', path,
    fields: Object.fromEntries(Array.from({ length: count }, (_, index) => ['field' + index, { type: 'string' as const, const: 'x ?/%~' }])),
    limits: { maxEntries: 256, maxBytes: 65_536 },
    ...(multipart ? { multipart: { maxParts: 256 } } : {}),
  };
  const threshold = kind === 'small' ? 3 : 200;
  const before = runtime.defineWireForm(form);
  const after = runtime.defineWireForm(multipart
    ? { ...form, multipart: { maxParts: threshold } } : { ...form, limits: { ...form.limits, maxEntries: threshold } });
  return async () => {
    const result = await runtime.createTransportReplay(before, after, true)({
      kind: 'limit', path: multipart ? '/multipart/maxParts' : '/limits/maxEntries', threshold,
    });
    ok(result.status === 'witness');
    return result;
  };
}

const workloads = {
  'request-small-url': (runtime: Runtime) => requestCase(runtime, 1, false),
  'request-small-multipart': (runtime: Runtime) => requestCase(runtime, 1, true),
  'request-large-url': (runtime: Runtime) => requestCase(runtime, 96, false),
  'request-large-multipart': (runtime: Runtime) => requestCase(runtime, 96, true),
  'compare-small': (runtime: Runtime) => compareCase(runtime, 'small'),
  'compare-large-url': (runtime: Runtime) => compareCase(runtime, 'url'),
  'compare-large-multipart': (runtime: Runtime) => compareCase(runtime, 'multipart'),
} as const;
type Workload = keyof typeof workloads;

function p95(samples: number[]) {
  return samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;
}

async function measure(cases: readonly [Work, Work], batchSize: number) {
  async function batch(index: 0 | 1) {
    const start = performance.now();
    for (let run = 0; run < batchSize; run++) await cases[index]();
    return (performance.now() - start) / batchSize;
  }
  const samples: [number[], number[]] = [[], []];
  for (let warm = 0; warm < 30; warm++) { await batch(0); await batch(1); }
  for (let sample = 0; sample < 80; sample++) {
    const first = sample % 2 === 0 ? 0 : 1;
    const second = first === 0 ? 1 : 0;
    samples[first].push(await batch(first));
    samples[second].push(await batch(second));
  }
  const oldP95Ms = p95(samples[0]);
  const newP95Ms = p95(samples[1]);
  return { oldP95Ms, newP95Ms, improvementPercent: 100 * (1 - newP95Ms / oldP95Ms) };
}

const [first, second, ...selected] = process.argv.slice(2);
if (first === '--allocation') {
  const [name, count] = selected;
  const gc = globalThis.gc;
  if (second === undefined || name === undefined || !Object.hasOwn(workloads, name) || gc === undefined ||
      count === undefined || !Number.isSafeInteger(Number(count)) || Number(count) < 1) {
    throw new Error('Usage with Node --expose-gc: <script> --allocation <dist> <workload> <iterations>');
  }
  const work = workloads[name as Workload](await loadRuntime(second));
  for (let warm = 0; warm < 60; warm++) await work();
  const { GCProfiler } = await import('node:v8');
  const profile = new GCProfiler();
  profile.start();
  gc();
  for (let run = 0; run < Number(count); run++) await work();
  gc();
  const { statistics } = profile.stop();
  if (statistics.length < 2) throw new Error('Could not record heap usage between garbage collections');
  const heapGrowthBytes = statistics.slice(1).reduce((total, entry, index) => total +
    entry.beforeGC.heapStatistics.usedHeapSize - statistics[index]!.afterGC.heapStatistics.usedHeapSize, 0);
  console.log(JSON.stringify({ name, iterations: Number(count), heapGrowthBytesPerRun: Math.round(heapGrowthBytes / Number(count)) }));
} else {
  if (first === undefined || second === undefined || selected.some((name) => !Object.hasOwn(workloads, name))) {
    throw new Error('Usage: bun scripts/form-transport-benchmark.ts <previous dist> <current dist> [workload ...]');
  }
  const [oldRuntime, newRuntime] = await Promise.all([loadRuntime(first), loadRuntime(second)]);
  const names = (selected.length === 0 ? Object.keys(workloads) : selected) as Workload[];
  const results = [];
  for (const name of names) {
    const cases = [workloads[name](oldRuntime), workloads[name](newRuntime)] as const;
    deepStrictEqual(await cases[0](), await cases[1]());
    results.push({ name, ...await measure(cases, name.includes('small') ? 16 : 5) });
  }
  console.log(JSON.stringify({ runtime: process.versions.bun ?? process.version, results }, null, 2));
}
