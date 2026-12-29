import { deepStrictEqual } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [baselinePath, candidatePath] = process.argv.slice(2);
if (!baselinePath) {
  throw new Error('Usage: node scripts/contract-compile-benchmark.mjs <baseline entry> [candidate entry]');
}
const load = async path => (await import(pathToFileURL(resolve(path)).href)).defineFormContract;
const baseline = await load(baselinePath);
const candidate = candidatePath === undefined ? undefined : await load(candidatePath);

function fixture(actionCount, scoped) {
  return {
    format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'action0',
    fields: Object.fromEntries(Array.from({ length: 16 }, (_, index) => [
      `note${index}`, { type: 'string', maxLength: 80 },
    ])),
    collections: { items: { maxItems: 24, rowKey: 'id', fields: {
      id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
      description: { type: 'string', maxLength: 80 },
      quantity: { type: 'integer', minimum: 1 },
      cost: { type: 'integer', minimum: 0 },
      urgent: { type: 'boolean' },
    } } },
    actions: Object.fromEntries(Array.from({ length: actionCount }, (_, index) => [
      `action${index}`, {
        path: `/purchase/${index}`, label: `Action ${index}`, output: 'opaque',
        ...(scoped && index % 3 !== 0 ? { validation: {
          requiredFields: ['note0'], minRows: { items: index % 3 },
          requiredRowFields: { items: ['quantity', 'description'] },
        } } : {}),
      },
    ])),
  };
}

function elapsed(compile, definition, iterations) {
  const start = performance.now();
  for (let index = 0; index < iterations; index++) compile(definition);
  return (performance.now() - start) / iterations;
}

function summarize(samples) {
  samples.sort((a, b) => a - b);
  return {
    medianMs: Number(((samples[samples.length / 2 - 1] + samples[samples.length / 2]) / 2).toFixed(4)),
    p95Ms: Number(samples[Math.ceil(samples.length * 0.95) - 1].toFixed(4)),
  };
}

const compilers = candidate === undefined ? [baseline] : [baseline, candidate];
const sampleCount = 160;
const iterations = 6;
const results = {};
for (const [name, definition] of Object.entries({
  single: fixture(1, false), shared: fixture(8, false), scoped: fixture(8, true),
})) {
  if (candidate) deepStrictEqual(candidate(definition), baseline(definition));
  const samples = compilers.map(() => []);
  for (let round = -48; round < sampleCount; round++) {
    const order = candidate === undefined || round % 2 === 0 ? [0, 1] : [1, 0];
    for (const index of order) {
      if (compilers[index] === undefined) continue;
      const ms = elapsed(compilers[index], definition, iterations);
      if (round >= 0) samples[index].push(ms);
    }
  }
  const [before, after] = samples.map(summarize);
  results[name] = { baseline: before, ...(after === undefined ? {} : { candidate: after }) };
}

console.log(JSON.stringify({ node: process.version, sampleCount, iterations, results }, null, 2));
