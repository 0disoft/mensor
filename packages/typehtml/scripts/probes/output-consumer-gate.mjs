import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bindContractAction, defineContractFormView, defineFormContract } from '@0disoft/typehtml/v1';
import { collectSelectedHtml, writeRenderedCollection } from '@0disoft/typehtml/doctor';
import { writeFormOutputConsumerEvidence } from '@0disoft/typehtml/testing';

const require = createRequire(import.meta.url);
const manifestPath = require.resolve('@0disoft/typehtml/package.json');
const { bin } = JSON.parse(await readFile(manifestPath, 'utf8'));
const cli = resolve(dirname(manifestPath), bin.typehtml);
if (process.argv[2] === 'record') {
  const root = process.cwd();
  const { consumer } = await import(pathToFileURL(join(root, 'consumer.mjs')).href);
  const load = async (file) => defineFormContract(JSON.parse(await readFile(join(root, file), 'utf8')));
  const [baseline, candidate] = await Promise.all([load('baseline.json'), load('form.json')]);
  await writeFormOutputConsumerEvidence({
    baseline, candidate, actionId: 'submit', samples: [{ id: 'maximum', output: { amount: 401 } }], consumer,
  }, { root, comparisonId: 'legacy', path: 'output.json', sources: ['consumer.mjs'] });
  process.exit(0);
}
const root = await mkdtemp(join(process.cwd(), '.typehtml-consumer-gate-'));
function runProcess(args, expected) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, expected, args.join(' ') + '\n' + output.slice(-5000));
  return result.stdout;
}
const run = (args, expected = 0) => runProcess([cli, ...args], expected);
const record = () => runProcess([fileURLToPath(import.meta.url), 'record'], 0);
function form(maximum) {
  return defineFormContract({
    format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit',
    fields: { name: { type: 'string', required: true } },
    actions: { submit: { path: '/purchase', label: 'Submit', output: {
      type: 'object', additionalProperties: false, required: ['amount'],
      properties: { amount: { type: 'integer', minimum: 1, maximum } },
    } } },
  });
}

try {
  const baseline = form(400);
  const candidate = form(401);
  await writeFile(join(root, 'baseline.json'), JSON.stringify(baseline.definition));
  await writeFile(join(root, 'form.json'), JSON.stringify(candidate.definition));
  run(['generate', '--form', 'form.json', '--out-dir', 'generated', '--root', '.']);

  const bound = bindContractAction(candidate, 'submit', { validateDecoded: input => ({ value: input }) });
  const { view, binding } = defineContractFormView(candidate, bound);
  const origin = 'https://purchase.example.test';
  const capture = await collectSelectedHtml({
    allowedOrigins: [origin], redactFields: ['name'],
    selections: [{ id: 'initial', url: origin + '/', expectedStatus: 200, bindings: [binding] }],
    render: () => new Response(view.render('synthetic-csrf'), { headers: { 'content-type': 'text/html' } }),
  });
  await writeRenderedCollection(capture, {
    root, directory: join(root, 'capture'), verifyEvidence: true,
    inputs: [{ kind: 'form-projection', path: 'generated/action-submit.form-check.generated.json' }],
  });
  const config = {
    format: 'typehtml-verify/5',
    generation: [{ id: 'purchase', source: 'form.json', outDir: 'generated' }],
    comparisons: [{ id: 'legacy', before: 'baseline.json', after: 'form.json', actionId: 'submit', profile: 'v3' }],
    doctor: { config: 'capture/doctor.config.json', states: ['initial'] },
    contracts: [{ generation: 'purchase', comparison: 'legacy', actions: [{ stateId: 'initial', formId: 'purchase', actionId: 'submit' }] }],
    outputConsumers: [{ comparison: 'legacy', path: 'output.json', sources: ['consumer.mjs'], requiredSamples: ['maximum'] }],
  };
  const configPath = join(root, 'verify.json');
  await writeFile(configPath, JSON.stringify(config));
  const verify = ['verify', '--config', 'verify.json'];
  const output = (report) => report.steps.find(step => step.kind === 'output-consumer');
  assert.equal(output(JSON.parse(run(verify, 3))).result.reason, 'evidence-missing');

  const source = join(root, 'consumer.mjs');
  const implementation = (max) => `export const consumer = {
    schema: { '~standard': { version: 1, vendor: 'fixture', validate(value) {
      return value.amount <= ${max} ? { value } : { issues: [{ message: 'Amount exceeds the old maximum' }] };
    } } },
    consume({ amount }) { if (!Number.isInteger(amount)) throw new Error('Receipt requires an integer'); },
  };`;
  await writeFile(source, implementation(400));
  record();
  const failed = JSON.parse(run(verify, 1));
  assert.equal(failed.format, 'typehtml-verify-report/5');
  assert.equal(failed.steps.find(step => step.kind === 'comparison').exitCode, 0);
  assert.equal(output(failed).result.samples[0].status, 'consumer-rejected');
  assert.match(run([...verify, '--format', 'text'], 1), /sample "maximum" — consumer-rejected/);

  await writeFile(source, implementation(401));
  assert.equal(output(JSON.parse(run(verify, 3))).result.reason, 'tracked-source-changed');
  record();
  const passed = JSON.parse(run(verify));
  assert.equal(output(passed).result.status, 'verified');
  assert.equal(output(passed).inputs.length, 2);
  assert.ok(passed.steps.find(step => step.kind === 'comparison').result.changes
    .some(change => change.path === '/output' && change.wireEffect === 'unknown'));
  await writeFile(join(root, 'workspace.json'), JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [],
    projects: [{ id: 'purchase', root: '.', config: 'verify.json', runtimeInputs: [] }] }));
  const incremental = ['verify', '--workspace', 'workspace.json', '--incremental', 'cache.json', '--environment', 'installed'];
  const plan = JSON.parse(run([...incremental, '--explain']));
  assert.equal(plan.projects[0].steps.find(step => step.kind === 'output-consumer').checkpointEligible, true);
  assert.equal(JSON.parse(run(incremental)).incremental.checkpoint, 'written');
  const warm = JSON.parse(run(incremental));
  assert.deepEqual(warm.projects[0].report, passed);
  assert.deepEqual(warm.incremental.projects[0].reused.outputConsumers, ['legacy']);
  assert.match(run([...incremental, '--format', 'text']), /reused output consumer "legacy"/);
  const compare = ['compare', '--before', 'baseline.json', '--after', 'form.json', '--action', 'submit', '--format', 'v3', '--fail-on'];
  assert.equal(run([...compare, 'breaking']).includes('"wireEffect":"unknown"'), true);
  run([...compare, 'any-risk'], 1);
  config.comparisons[0].failOn = 'any-risk';
  await writeFile(configPath, JSON.stringify(config));
  assert.equal(output(JSON.parse(run(verify, 1))).result.status, 'verified');
  const { outputConsumers, ...legacy } = config;
  await writeFile(configPath, JSON.stringify({ ...legacy, format: 'typehtml-verify/4' }));
  assert.equal(JSON.parse(run(verify, 2)).error, 'verify/4 requires browser evidence profile v4');
  console.log(JSON.stringify({ passed: true }));
} finally { await rm(root, { recursive: true, force: true }); }
