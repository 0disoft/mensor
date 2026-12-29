import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDoctorAnalysis, runDoctor } from '../src/doctor/analyze.ts';
import { generateFiles } from '../src/generate.ts';

const args = process.argv.slice(2);
const largeFixture = args.includes('--64');
const baselinePath = args.find((arg) => arg !== '--64');
const projectionHeavy = baselinePath !== undefined;
const baselineFactory: typeof createDoctorAnalysis | undefined = baselinePath === undefined
  ? undefined : (await import(pathToFileURL(resolve(baselinePath)).href)).createDoctorAnalysis;
if (projectionHeavy && typeof baselineFactory !== 'function') throw new TypeError('expected a baseline Doctor analyze.js module');

const parent = await realpath(tmpdir());
const directory = await mkdtemp(join(parent, 'typehtml-doctor-edit-'));
try {
  const config = join(directory, 'doctor.json');
  const fields = projectionHeavy ? Object.fromEntries(Array.from({ length: 32 }, (_, index) => [
    `contact.field${index}`, { type: 'string', minLength: 1, maxLength: 80, required: true },
  ])) : { name: { type: 'string', required: true } };
  const inputs = [];
  for (let index = 0; index < (projectionHeavy ? 16 : 1); index++) {
    const contract = join(directory, `wire-${index}.json`);
    const outDir = join(directory, `generated-${index}`);
    await writeFile(contract, JSON.stringify({ format: 'typehtml-wire-form/1', id: `profile.save${index}`, path: `/profile${index}`, fields,
      limits: { maxEntries: 128 } }));
    await generateFiles({ contractPath: contract, rootDir: directory, outDir });
    inputs.push({ kind: 'form-projection', path: `generated-${index}/form-check.generated.json` });
  }
  const documents = Array.from({ length: largeFixture ? 64 : 16 }, (_, index) => ({
    path: `profile-${index}.html`, documentUrl: 'https://example.test/edit',
    sourceKind: 'rendered-snapshot', executionAssumption: 'selected-persisted-native-state',
    bindings: [{ formId: 'profile', actionId: `profile.save${index % inputs.length}`, required: true }],
  }));
  const page = (edit: number, index = 0) => `<main>${'<p class="copy"><span>Update your contact settings</span></p>'.repeat(projectionHeavy ? 4 : 700)}<form id="profile" action="/profile${index % inputs.length}" method="post"><input type="hidden" name="_bc_csrf" value="fixture">${Object.keys(fields).map((field, fieldIndex) => `<input ${largeFixture && fieldIndex >= 8 ? 'type="hidden" ' : ''}name="${field}" value="Name ${edit}" required>`).join('')}<button type="submit">Save</button>${largeFixture ? '<button type="submit">Save and continue</button>' : ''}</form></main>`;
  await Promise.all(documents.map(({ path }, index) => writeFile(join(directory, path), page(0, index))));
  await writeFile(config, JSON.stringify({ format: 'boundary-doctor/0.5-draft', root: directory,
    inputs, documents,
  }));
  const reused = createDoctorAnalysis(config);
  const previous = baselineFactory?.(config);
  const first = (await reused()).report;
  assert.equal(first.exitCode, 0, first.error ?? JSON.stringify(first.findings.slice(0, 3)));
  assert.equal(first.scope.documents, documents.length);
  if (previous !== undefined) assert.deepEqual((await previous()).report, first);
  const cold: number[] = [];
  const warm: number[] = [];
  const previousWarm: number[] = [];
  const timed = async <T>(samples: number[], run: () => Promise<T>) => {
    const start = performance.now();
    const result = await run();
    samples.push(performance.now() - start);
    return result;
  };
  for (let edit = 1; edit <= (largeFixture ? 40 : 20); edit++) {
    const edited = largeFixture ? (edit * 17) % documents.length : 0;
    await writeFile(join(directory, documents[edited]!.path), page(edit, edited));
    const runWarm = async () => (await reused()).report;
    const runPrior = async () => (await previous!()).report;
    const priorFirst = previous !== undefined && edit % 2 === 0;
    const firstPrior = priorFirst ? await timed(previousWarm, runPrior) : undefined;
    const report = await timed(warm, runWarm);
    const prior = firstPrior ?? (previous === undefined ? undefined : await timed(previousWarm, runPrior));
    assert.deepEqual(report, await timed(cold, () => runDoctor(config)));
    if (prior !== undefined) assert.deepEqual(prior, report);
  }
  const p95 = (samples: number[]) => samples.sort((left, right) => left - right)[Math.ceil(samples.length * 0.95) - 1]!;
  const coldP95 = p95(cold);
  const warmP95 = p95(warm);
  console.log(JSON.stringify({ documents: documents.length, projections: inputs.length, fieldsPerProjection: Object.keys(fields).length,
    bytesPerDocument: Buffer.byteLength(page(0)), samples: cold.length,
    coldP95Ms: coldP95, warmP95Ms: warmP95, reductionPercent: 100 * (1 - warmP95 / coldP95), identicalReports: true,
    ...(previousWarm.length === 0 ? {} : { baselineWarmP95Ms: p95(previousWarm),
      releaseReductionPercent: 100 * (1 - warmP95 / p95(previousWarm)) }),
    finalRssBytes: process.memoryUsage.rss(), runtime: Bun.version, platform: process.platform,
  }));
  if (largeFixture && previousWarm.length > 0) {
    assert.ok(warmP95 <= p95(previousWarm) * 0.7, '64-document warm p95 must improve at least 30% over the supplied baseline');
  }
} finally {
  if (dirname(directory) !== parent || await realpath(directory) !== directory) throw new Error('unexpected benchmark cleanup path');
  await rm(directory, { recursive: true, force: true });
}
