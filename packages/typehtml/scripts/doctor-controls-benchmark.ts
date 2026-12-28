import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runDoctorEvidence } from '../src/doctor/analyze.ts';
import { generateFiles } from '../src/generate.ts';

const [baselinePath] = process.argv.slice(2);
if (baselinePath === undefined || process.argv.length !== 3) {
  throw new TypeError('usage: bun scripts/doctor-controls-benchmark.ts <baseline doctor/analyze.js>');
}
const baseline: typeof runDoctorEvidence = (await import(pathToFileURL(resolve(baselinePath)).href)).runDoctorEvidence;
if (typeof baseline !== 'function') throw new TypeError('baseline must export runDoctorEvidence');

const parent = await realpath(tmpdir());
const directory = await mkdtemp(join(parent, 'typehtml-doctor-controls-'));
try {
  const selects = Array.from({ length: 84 }, (_, index) => `choice${index}`);
  const radios = Array.from({ length: 88 }, (_, index) => `radio${index}`);
  const fields = Object.fromEntries([...selects, ...radios].map((name) => [name, { type: 'string' }]));
  const contractPath = join(directory, 'wire.json');
  await writeFile(contractPath, JSON.stringify({ format: 'typehtml-wire-form/1', id: 'survey.save', path: '/save', fields,
    limits: { maxEntries: 200 } }));
  await generateFiles({ contractPath, rootDir: directory, outDir: join(directory, 'generated') });

  const options = Array.from({ length: 24 }, (_, index) => `<option> Option ${index} </option>`).join('');
  const controls = selects.map((name) => `<select name="${name}" required><option value=""></option>${options}</select>`).join('')
    + radios.map((name) => `<input name="${name}" type="radio" value="a" required><input name="${name}" type="radio" value="b" checked>`).join('');
  const now = (run: typeof runDoctorEvidence, config: string) => async (times: number[]) => {
    const start = performance.now();
    const result = await run(config);
    times.push(performance.now() - start);
    return result;
  };
  const percentile = (times: number[], fraction: number) => times.sort((left, right) => left - right)[Math.ceil(times.length * fraction) - 1];
  for (const submitters of [1, 12]) {
    const config = join(directory, 'doctor.json');
    const buttons = Array.from({ length: submitters }, (_, index) => `<button${index % 2 === 0 ? '' : ' formnovalidate'}>Save</button>`).join('');
    const html = `<form id="survey" action="/save" method="post"><input type="hidden" name="_bc_csrf" value="fixture">${controls}${buttons}</form>`;
    await writeFile(join(directory, 'form.html'), html);
    await writeFile(config, JSON.stringify({ format: 'boundary-doctor/0.5-draft', root: directory,
      inputs: [{ kind: 'form-projection', path: 'generated/form-check.generated.json' }],
      documents: [{ path: 'form.html', documentUrl: 'https://example.test/edit', sourceKind: 'rendered-snapshot',
        executionAssumption: 'selected-persisted-native-state',
        bindings: [{ formId: 'survey', actionId: 'survey.save', required: true, submitterPolicy: 'enumerate-native' }] }],
    }));
    const before = now(baseline, config);
    const after = now(runDoctorEvidence, config);
    const reference = await before([]);
    assert.equal(reference.exitCode, 0, JSON.stringify(reference.findings.slice(0, 3)));
    assert.equal(reference.submissions.length, submitters);
    for (let iteration = 0; iteration < 8; iteration++) {
      await before([]);
      await after([]);
    }
    const beforeTimes: number[] = [];
    const afterTimes: number[] = [];
    for (let iteration = 0; iteration < 48; iteration++) {
      const original = iteration % 2 === 0 ? await before(beforeTimes) : undefined;
      const updated = await after(afterTimes);
      assert.equal(JSON.stringify(updated), JSON.stringify(original ?? await before(beforeTimes)));
    }
    console.log(JSON.stringify({ submitters, selects: selects.length, radioGroups: radios.length, samples: beforeTimes.length,
      beforeP50Ms: percentile(beforeTimes, 0.5), afterP50Ms: percentile(afterTimes, 0.5),
      beforeP95Ms: percentile(beforeTimes, 0.95), afterP95Ms: percentile(afterTimes, 0.95), identicalReports: true,
      runtime: Bun.version, platform: process.platform }));
  }
} finally {
  if (dirname(directory) !== parent || await realpath(directory) !== directory) throw new Error('unexpected benchmark cleanup path');
  await rm(directory, { recursive: true, force: true });
}
