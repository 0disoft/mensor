import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { bindContractAction, defineContractFormView, defineFormContract } from '../src/index.ts';
import { collectSelectedHtml, writeRenderedCollection } from '../src/doctor/index.ts';
import { writeFormOutputConsumerEvidence } from '../src/testing/index.ts';
import { generateFiles } from '../src/generate.ts';
import { verifyWorkspace } from '../src/verify-workspace.ts';
import { measureVerification } from '../src/verify-metrics.ts';

const origin = 'https://benchmark.invalid';
const fields = Object.fromEntries(Array.from({ length: 96 }, (_, i) =>
  ['field' + i, { type: 'string' as const, required: true, minLength: 1, maxLength: 80 }]));
const projects = Array.from({ length: 10 }, (_, i) => ({
  id: 'project' + i, root: 'project' + i, config: 'verify.json', runtimeInputs: ['host.js'],
}));

async function materialize(root: string, project: string, changed = false) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'host.js'), '// host');
  const forms = [];
  for (let i = 0; i < 10; i++) {
    const id = project + 'form' + i;
    const source = id + '.json';
    const before = id + '-baseline.json';
    const outDir = 'generated-' + id;
    const path = id + '-output.json';
    const sources = [id + '-consumer.js'];
    const form = (maximum: number) => defineFormContract({
      format: 'typehtml-form/2', formId: id, primaryActionId: 'submit', fields, limits: { maxEntries: 110 },
      actions: { submit: { path: '/' + id, label: 'Submit', output: {
        type: 'object', required: ['amount'], additionalProperties: false,
        properties: { amount: { type: 'integer', minimum: 1, maximum } },
      } } },
    });
    const baseline = form(400);
    const candidate = form(changed && i === 0 ? 402 : 401);
    await writeFile(join(root, before), JSON.stringify(baseline.definition));
    await writeFile(join(root, source), JSON.stringify(candidate.definition));
    await writeFile(join(root, sources[0]!), '// synthetic consumer');
    await generateFiles({ contractPath: join(root, source), outDir: join(root, outDir), rootDir: root });
    const bound = bindContractAction(candidate, 'submit', { validateDecoded: input => ({ value: input }) });
    const { view, binding } = defineContractFormView(candidate, bound);
    await rm(join(root, path), { force: true });
    await writeFormOutputConsumerEvidence({
      baseline, candidate, actionId: 'submit', samples: [{ id: 'example', output: { amount: 401 } }],
      consumer: { schema: z.object({ amount: z.number() }), consume() {} },
    }, { root, comparisonId: id, path, sources });
    forms.push({ id, html: view.render('fixture'), binding, generation: { id, source, outDir },
      comparison: { id, before, after: source, actionId: 'submit', profile: i % 2 ? 'v5' : 'v6' },
      consumer: { comparison: id, path, requiredSamples: ['example'], sources } });
  }
  const pages = new Map(forms.map(form => [form.id, form.html]));
  const capture = await collectSelectedHtml({ allowedOrigins: [origin], redactFields: ['field0'],
    selections: forms.map(({ id, binding }) => ({ id, url: origin + '/' + id, expectedStatus: 200, bindings: [binding] })),
    render: ({ id }) => new Response(pages.get(id)!, { headers: { 'content-type': 'text/html' } }),
  });
  const directory = join(root, 'capture');
  await rm(directory, { force: true, recursive: true });
  await writeRenderedCollection(capture, { root, directory, verifyEvidence: true,
    inputs: forms.map(({ generation }) => ({ kind: 'form-projection', path: generation.outDir + '/action-submit.form-check.generated.json' })) });
  await writeFile(join(root, 'verify.json'), JSON.stringify({ format: 'typehtml-verify/5',
    generation: forms.map(form => form.generation), comparisons: forms.map(form => form.comparison),
    doctor: { config: 'capture/doctor.config.json', states: forms.map(form => form.id) },
    contracts: forms.map(({ id }) => ({ generation: id, comparison: id, actions: [{ stateId: id, formId: id, actionId: 'submit' }] })),
    outputConsumers: forms.map(form => form.consumer),
  }));
}

const root = await mkdtemp(join(tmpdir(), 'typehtml-verify-consumer-'));
try {
  const workspace = join(root, 'workspace.json');
  const options = { checkpoint: join(root, 'checkpoint.json'), environment: 'consumer-benchmark' };
  await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [], projects }));
  for (const project of projects) await materialize(join(root, project.root), project.id);
  const cold = await verifyWorkspace(workspace, options);
  assert.equal(cold.exitCode, 0, JSON.stringify(cold.projects[0]).slice(-1400));
  assert.equal(cold.incremental?.checkpoint, 'written');
  const seed = await readFile(options.checkpoint);
  const first = projects[0]!;
  await materialize(join(root, first.root), first.id, true);
  const full = () => measureVerification(() => verifyWorkspace(workspace));
  const partial = () => measureVerification(() => verifyWorkspace(workspace, options));
  const runs: { full: number; incremental: number }[] = [];
  for (let index = 0; index < 5; index++) {
    await writeFile(options.checkpoint, seed);
    const [a, b] = index % 2 ? [await partial(), await full()] : [await full(), await partial()];
    const [baseline, warm] = index % 2 ? [b, a] : [a, b];
    const { incremental, ...result } = warm.result;
    assert.equal(result.exitCode, 0);
    assert.equal(JSON.stringify(result), JSON.stringify(baseline.result));
    assert.equal(incremental?.projects.flatMap(p => p.reused.comparisons).length, 99);
    assert.equal(incremental?.projects.flatMap(p => p.reused.outputConsumers ?? []).length, 99);
    runs.push({ full: baseline.elapsedMs, incremental: warm.elapsedMs });
  }
  const median = (key: 'full' | 'incremental') => runs.map(run => run[key]).sort((a, b) => a - b)[2]!;
  console.log(JSON.stringify({ runs, fullMs: median('full'), incrementalMs: median('incremental'),
    reductionPercent: 100 * (1 - median('incremental') / median('full')) }));
} finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
