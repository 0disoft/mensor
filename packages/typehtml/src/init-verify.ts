import type { StarterRuntime } from './init.ts';

export function starterVerifyScript(runtime: StarterRuntime, withScenarios = false): string {
  const selection = withScenarios ? `origin, redactFields: ['contact.name'], scenarios: plan.scenarios,` : `origin, formId: wireForm.id, action: preview, submitter: 1, redactFields: ['contact.name'],
    initial: { id: states[0], path: '/', bindings: [binding] },
    invalid: { id: states[1], entries: [['contact.name', '   '], ['quantity', '2']], bindings: [binding] },
    corrected: {
      entries: [['contact.name', 'Fixture'], ['quantity', '2']],
      location: '/thanks?message=' + encodeURIComponent('Hello Fixture! Quantity: 2') + '&preview=1',
    },`;
  const fixtureType = withScenarios ? 'Suite' : 'Fixture';
  return `import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runFormSubmission${fixtureType}, writeFormSubmission${fixtureType}${withScenarios ? ', defineNativeFormVerification' : ''} } from '@0disoft/typehtml/testing';
import { createApp, origin${withScenarios ? ', nativeActions' : ''} } from './app.ts';
import { wireForm } from './generated/form-definition.ts';
import { wireForm as preview } from './generated-preview/form-definition.ts';

const root = fileURLToPath(new URL('${runtime === 'node' ? '../' : './'}', import.meta.url));
${withScenarios ? NAMED_ACTIONS : `const generation = [
  { source: 'form.json', outDir: 'generated' },
  { source: 'preview.form.json', outDir: 'generated-preview' },
];
const states = ['initial', 'invalid'] as const;
const binding = {
  formId: wireForm.id, actionId: wireForm.id, additionalActionIds: [preview.id],
  required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning',
} as const;`}

async function verify(): Promise<number> {
  const app = createApp(await readFile(join(root, 'index.html'), 'utf8'));
  let sessionCookie: string | undefined;
  const fixture = await runFormSubmission${fixtureType}({${withScenarios ? "\n    format: 'typehtml-submission-fixture/3'," : ''}
    ${selection}
    async handler(request) {
      if (request.method === 'GET') {
        const response = await app(request);
        sessionCookie = response.headers.get('set-cookie')?.split(';', 1)[0];
        return response;
      }
      if (sessionCookie === undefined) throw new Error('The fixture did not receive a session cookie');
      request.headers.set('cookie', sessionCookie);
      return app(request);
    },
  });
  if (fixture.report.status !== 'passed') {
    console.error(JSON.stringify(fixture.report, null, 2));
    return 1;
  }

  const workspace = await mkdtemp(join(root, '.typehtml-verify-'));
  try {
    const saved = await writeFormSubmission${fixtureType}(fixture, {
      root, directory: join(workspace, 'capture'),
      inputs: ${withScenarios ? 'plan.inputs' : "generation.map(({ outDir }) => ({ kind: 'form-projection', path: outDir + '/form-check.generated.json' }))"},
    });
    const config = join(workspace, 'verify.json');
    await writeFile(config, JSON.stringify(${withScenarios ? `plan.config({
      root: '..', doctorConfig: saved.configPath, submissionReport: saved.reportPath,
    })` : `{
      format: 'typehtml-verify/2', root: '..', generation,
      comparisons: generation.map(({ source }) => ({
        before: 'baselines/' + source, after: source, failOn: 'any-risk', profile: 'v3',
      })),
      doctor: { config: saved.configPath, states },
      contracts: [wireForm, preview].map(({ id }, index) => ({
        generation: index, comparison: index,
        actions: states.map((stateId) => ({ stateId, formId: wireForm.id, actionId: id })),
      })),
      submissionFixtures: [saved.reportPath],
    }`}), { flag: 'wx' });

    const manifestPath = createRequire(import.meta.url).resolve('@0disoft/typehtml/package.json');
    const manifest: { bin: { typehtml: string } } = JSON.parse(await readFile(manifestPath, 'utf8'));
    const cli = resolve(dirname(manifestPath), manifest.bin.typehtml);
    const result = spawnSync(process.execPath, [cli, 'verify', '--config', config], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 2;
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

process.exitCode = await verify();
`;
}

export const NAMED_ACTIONS = `const plan = defineNativeFormVerification(wireForm, nativeActions, {
  contracts: {
    [wireForm.id]: { stepId: 'generated', source: 'form.json', baseline: 'baselines/form.json', outDir: 'generated', profile: 'v4' },
    [preview.id]: { stepId: 'generated-preview', source: 'preview.form.json', baseline: 'baselines/preview.form.json', outDir: 'generated-preview', profile: 'v4' },
  },
  scenarios: [{ id: 'final', actionId: wireForm.id }, { id: 'preview', actionId: preview.id }].map(({ id, actionId }) => ({
    id, actionId,
    initial: { id: id + '-initial', path: '/' },
    invalid: { id: id + '-invalid', entries: [['contact.name', ''], ['quantity', '2']] },
    corrected: {
      entries: [['contact.name', 'Fixture'], ['quantity', '2']],
      location: '/thanks?message=' + encodeURIComponent('Hello Fixture! Quantity: 2') + (id === 'preview' ? '&preview=1' : ''),
    },
  })),
});
`;

export const CONTRACT_STARTER_SCENARIOS = `[
    { id: 'send-greeting', actionId: 'greeting.create', location: '/thanks?message=' + encodeURIComponent('Hello Fixture! Quantity: 2') },
    { id: 'preview-greeting', actionId: 'greeting.preview', location: '/thanks?message=' + encodeURIComponent('Hello Fixture! Quantity: 2') + '&preview=1' },
  ]`;

export const starterVerificationPlan = `import { defineContractVerification } from '@0disoft/typehtml/testing';
import { formContract } from './generated/form-definition.ts';

export const plan = defineContractVerification(formContract, {
  source: 'form.json', outDir: 'generated', baseline: 'baselines/form.json',
  comparison: { profile: 'v6', failOn: 'any-risk' },
});
export const cases = ${CONTRACT_STARTER_SCENARIOS} as const;
`;

export function starterCanonicalVerifyScript(runtime: StarterRuntime, shared = false): string {
  return `${shared ? `import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { plan, cases } from './verification.ts';
` : ''}import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getKeyedRowProps } from '@0disoft/typehtml/v1';
import { ${shared ? '': 'loadDoctorConfig, '}runDoctorEvidence } from '@0disoft/typehtml/doctor';
import { runFormSubmissionSuite, writeFormSubmissionSuite${shared ? '' : ', type FormSubmissionScenarioV3'} } from '@0disoft/typehtml/testing';
import { createApp, nativeActions, origin } from './app.ts';
${shared ? '' : "import { formContract } from './generated/form-definition.ts';"}

const root = fileURLToPath(new URL('${runtime === 'node' ? '../' : './'}', import.meta.url));
const bindings = [nativeActions.binding];
const row = getKeyedRowProps('lines', 'sample-line', 'key');
const otherRow = getKeyedRowProps('lines', 'other-line', 'key');
function entries(quantity: string) {
  return [
    ['contact.name', 'Fixture'], ['quantity', '2'],
    [row.order.name, row.order.value], [row.identity.name, row.identity.value], [row.field('quantity').name, quantity],
    [otherRow.order.name, otherRow.order.value], [otherRow.identity.name, otherRow.identity.value], [otherRow.field('quantity').name, '3'],
  ] as const;
}
${shared ? `const scenarios = plan.native(cases.map(({ id, actionId, location }) => ({
  id, actionId,
  initial: { id: id + '-initial', path: '/', bindings },
  invalid: { id: id + '-invalid', entries: entries('0'), bindings },
  corrected: { entries: entries('2'), location },
})));` : `const cases = ${CONTRACT_STARTER_SCENARIOS} as const;
if (Object.keys(formContract.actions).some(actionId => !cases.some(item => item.actionId === actionId))) {
  throw new Error('Add an in-process scenario for each contract action');
}
const scenarios = cases.map(({ id, actionId, location }) => {
  const action = formContract.actions[actionId];
  return {
    id, formId: action.formId, action: { id: actionId, path: action.wire.path }, actionIdentity: action,
    submitter: actionId === formContract.definition.primaryActionId ? 'primary' : 'secondary',
    skipValidation: 'formNoValidate' in action.declaration && action.declaration.formNoValidate === true,
    initial: { id: id + '-initial', path: '/', bindings },
    invalid: { id: id + '-invalid', entries: entries('0'), bindings },
    corrected: { entries: entries('2'), location },
  } satisfies FormSubmissionScenarioV3;
});`}

async function verify(): Promise<number> {${shared ? `
  const manifestPath = createRequire(import.meta.url).resolve('@0disoft/typehtml/package.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const cli = resolve(dirname(manifestPath), manifest.bin.typehtml);
  const { source, outDir, withFetch } = plan.generation;
  const checks = [
    ['generate', '--check', '--form', source, '--out-dir', outDir, '--root', '.', ...(withFetch ? ['--with-fetch'] : [])],
    ...plan.comparisons.map(step => ['compare', '--action', step.actionId, '--before', step.before,
      '--after', step.after, '--format', step.profile, '--fail-on', step.failOn]),
  ];
  for (const args of checks) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) return result.status ?? 2;
  }` : ''}
  const app = createApp(await readFile(join(root, 'index.html'), 'utf8'));
  let cookie: string | undefined;
  const suite = await runFormSubmissionSuite({
    format: 'typehtml-submission-fixture/3', origin, scenarios, redactFields: ['contact.name'],
    async handler(request) {
      if (request.method === 'GET') {
        const response = await app(request);
        cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
        return response;
      }
      if (cookie === undefined) throw new Error('The fixture did not receive a session cookie');
      request.headers.set('cookie', cookie);
      return app(request);
    },
  });
  if (suite.report.status !== 'passed') {
    console.error(JSON.stringify(suite.report, null, 2));
    return 1;
  }

  const workspace = await mkdtemp(join(root, '.typehtml-verify-'));
  try {
    ${shared ? 'const config = plan, baseDir = root;' : "const { config, baseDir } = await loadDoctorConfig(join(root, 'doctor.config.json'));"}
    const saved = await writeFormSubmissionSuite(suite, { root: baseDir, directory: join(workspace, 'capture'), inputs: config.inputs });
    const doctor = await runDoctorEvidence(saved.configPath);
    const missing = scenarios.flatMap(({ formId, action, initial, invalid }) => [initial.id, invalid.id]
      .filter(stateId => !doctor.actionCoverage.some(item => item.stateId === stateId && item.formId === formId &&
        item.actionId === action.id && item.status === 'verified'))
      .map(stateId => ({ stateId, formId, actionId: action.id })));
    if (doctor.exitCode !== 0 || missing.length > 0) {
      console.error(JSON.stringify({ doctor, missing }, null, 2));
      return doctor.exitCode || 3;
    }
    console.log(JSON.stringify(suite.report));
    return 0;
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
}

process.exitCode = await verify();
`;
}
