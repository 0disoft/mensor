import { deepStrictEqual, strictEqual } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FormEntry } from '../src/runtime/wire.ts';

async function loadRuntime(directory: string) {
  const location = (file: string) => pathToFileURL(resolve(directory, 'form', `${file}.js`)).href;
  const [form, transport, render, state] = await Promise.all([
    import(location('schema-form')) as Promise<typeof import('../src/form/schema-form.ts')>,
    import(location('transport')) as Promise<typeof import('../src/form/transport.ts')>,
    import(location('native-render')) as Promise<typeof import('../src/form/native-render.ts')>,
    import(location('state')) as Promise<typeof import('../src/form/state.ts')>,
  ]);
  return { ...form, ...transport, ...render, ...state };
}

type Runtime = Awaited<ReturnType<typeof loadRuntime>>;
const identity = { '~standard': { version: 1 as const, vendor: 'benchmark', validate: (value: unknown) => ({ value }) } };
const row = {
  fields: {
    key: { type: 'string', required: true, minLength: 1, maxLength: 32 },
    label: { type: 'string' },
    quantity: { type: 'integer', required: true },
  },
  rowKey: 'key',
} as const;
const fixture = {
  id: 'orders.save', path: '/orders', input: identity, output: identity,
  fields: { reference: { type: 'string', required: true } },
  collections: { items: { ...row, maxItems: 300 }, 'extras.empty': { ...row, maxItems: 0 }, 'extras.items': { ...row, maxItems: 30 } },
} as const;
const entriesFor = (rows: number): FormEntry[] => [
  { key: 'reference', value: 'R1' },
  ...Array.from({ length: rows }, (_, index) => [
    { key: `items[${index}].key`, value: `row-${index}` },
    { key: `items[${index}].label`, value: 'Item' },
    { key: `items[${index}].quantity`, value: '2' },
  ]).flat().reverse(),
  { key: 'extras.items[0].key', value: 'extra' },
  { key: 'extras.items[0].quantity', value: '3' },
];

function fixtureFor(runtime: Runtime, entries: FormEntry[]) {
  const form = runtime.defineSchemaForm(fixture);
  const transport = runtime.getPreparedFormTransport(form.fields, form.collections);
  const runDecode = (input = entries) => runtime.decodeFormTransport(transport, input);
  const { raw } = runDecode();
  const issues = [{ field: 'items[0].quantity', code: 'REQUIRED', message: 'Add a quantity' }];
  // A fresh state includes the first lookup of submitted row keys for every response.
  const runRender = (input = raw) => runtime.renderNativeForm(form, 'token', { state: runtime.createFormState(input, issues), mode: 'invalid' });
  return { runDecode, runRender };
}

function p95(samples: number[]) {
  return samples.sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;
}

function measure(oldRun: () => unknown, newRun: () => unknown) {
  const samples: [number[], number[]] = [[], []];
  const functions = [oldRun, newRun] as const;
  const iterations = 64;
  function batch(index: 0 | 1) {
    const start = performance.now();
    for (let run = 0; run < iterations; run++) functions[index]();
    return (performance.now() - start) / iterations;
  }
  for (let warm = 0; warm < 40; warm++) { batch(0); batch(1); }
  for (let index = 0; index < 100; index++) {
    const first = index % 2 as 0 | 1;
    const second = first === 0 ? 1 : 0;
    samples[first].push(batch(first));
    samples[second].push(batch(second));
  }
  const [before, after] = samples.map(p95) as [number, number];
  return { oldP95Ms: before, newP95Ms: after, improvementPercent: 100 * (1 - after / before) };
}

const [beforeDirectory, afterDirectory] = process.argv.slice(2);
if (beforeDirectory === undefined || afterDirectory === undefined) {
  throw new Error('Usage: bun scripts/active-row-benchmark.ts <previous package dist> <current package dist>');
}
const [before, after] = await Promise.all([loadRuntime(beforeDirectory), loadRuntime(afterDirectory)]);
const results = [1, 3].map((rows) => {
  const entries = entriesFor(rows);
  const old = fixtureFor(before, entries);
  const current = fixtureFor(after, entries);
  deepStrictEqual(current.runDecode(), old.runDecode());
  strictEqual(current.runRender(), old.runRender());
  const edge = [
    { key: 'items[2].quantity', value: 'wrong' }, { key: 'items[2].key', value: 'duplicate' },
    { key: 'items[0].key', value: 'duplicate' }, { key: 'items[0].quantity', value: '1' },
    { key: 'extras.empty[0].key', value: 'disabled' }, { key: 'items[2].other', value: 'unknown' },
    { key: 'extras.items[1].key', value: 'sparse' },
  ];
  deepStrictEqual(current.runDecode(edge), old.runDecode(edge));
  strictEqual(current.runRender(current.runDecode(edge).raw), old.runRender(old.runDecode(edge).raw));
  return { activeRows: rows + 1, boundedRows: 330, activeSlots: 1 + (rows + 1) * 3, boundedSlots: 991,
    decode: measure(old.runDecode, current.runDecode), render: measure(old.runRender, current.runRender) };
});
process.stdout.write(`${JSON.stringify({ runtime: process.versions.bun ?? process.version, results }, null, 2)}\n`);
if (results.some(({ decode, render }) => decode.improvementPercent < 20 || render.improvementPercent < 20)) process.exitCode = 1;
