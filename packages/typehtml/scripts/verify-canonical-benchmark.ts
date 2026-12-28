import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { bindContractAction, createSchemaFormHandler, defineContractFormView, defineFormContract } from '../src/index.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE } from '../src/browser.ts';
import { generateFiles } from '../src/generate.ts';
import { defineContractBrowserVerification, writeBrowserSubmissionEvidence, type BrowserSubmissionEvidenceOptionsV4 } from '../src/testing/index.ts';
import type { verifyWorkspace } from '../src/verify-workspace.ts';
import type { measureVerification } from '../src/verify-metrics.ts';

const origin = 'https://benchmark.invalid';
const csrf = 'benchmark-token';
const engines = ['chromium', 'firefox'] as const;
const forms = ['contact', 'profile'] as const;
const fieldCount = 96;
const fields = Object.fromEntries(Array.from({ length: fieldCount }, (_, index) =>
  ['field' + index, { type: 'string' as const, required: true, minLength: 1, maxLength: 80 }]));
const input = z.object(Object.fromEntries(Object.keys(fields).map(name => [name, z.string().min(1)])));
const projects = ['first', 'second'].map(id => ({ id, root: id, config: 'verify.json', runtimeInputs: ['host.mjs'] }));

async function formFixture(root: string, id: string, version: number) {
  const source = id + '.json';
  const baseline = id + '.baseline.json';
  const outDir = 'generated-' + id;
  const actionPath = '/' + id + '/submit';
  const contract = defineFormContract({
    format: 'typehtml-form/2', formId: id, primaryActionId: 'save',
    actions: { save: { path: actionPath, label: 'Save', output: {
      type: 'object', additionalProperties: false, required: ['receipt'],
      properties: { receipt: { type: 'string', maxLength: 16 + version } },
    } } },
    fields, limits: { maxEntries: fieldCount + 10 },
  });
  const plan = defineContractBrowserVerification(contract, { source, baseline, outDir,
    requiredEngines: engines, stableIds: true, scenarios: [{ id, actionId: 'save', location: '/done' }],
  });
  const contractPath = join(root, source);
  const definition = JSON.stringify(contract.definition);
  await Promise.all([writeFile(contractPath, definition), writeFile(join(root, baseline), definition)]);
  await generateFiles({ contractPath, rootDir: root, outDir: join(root, outDir) });
  const bound = bindContractAction(contract, 'save', { input });
  const { view, binding } = defineContractFormView(contract, bound);
  const submit = createSchemaFormHandler(bound, {
    allowedOrigins: [origin], authenticate: () => ({}), csrfToken: () => csrf, authorize: () => true,
    execute: () => ({ receipt: 'fixture' }), project: value => value, success: () => ({ location: '/done' }), errors: { view },
    structuredSubmission: { fields: ['field0'], values: ['field0'] },
  });
  const recordings = await Promise.all(plan.runs.map(async ({ engine, captureIds, location, action }) => {
    const page = origin + '/' + id;
    const initial = (stateId: string) => ({ stateId, request: { url: page, method: 'GET' },
      response: new Response(view.render(csrf), { headers: { 'content-type': 'text/html' } }),
    });
    async function post(valid: boolean, enhanced: boolean) {
      const body = new URLSearchParams({ _bc_csrf: csrf, _bc_action: 'save' });
      for (const name of Object.keys(fields)) body.set(name, valid || name !== 'field0' ? 'fixture' : '');
      const url = origin + actionPath;
      return { request: { url, method: 'POST' }, response: await submit(new Request(url, { method: 'POST',
        headers: { Origin: origin, ...(enhanced ? { Accept: CONTRACT_SUBMISSION_MEDIA_TYPE } : {}) }, body,
      })) };
    }
    const invalid = await post(false, false);
    const destinationUrl = origin + location;
    return { engine, scenario: { id, binding, action,
      native: { initial: initial(captureIds.nativeInitialStateId), invalid: { ...invalid, stateId: captureIds.nativeInvalidStateId },
        success: { ...await post(true, false), destinationUrl } },
      enhanced: { initial: initial(captureIds.enhancedInitialStateId),
        invalid: { ...await post(false, true),
          dom: { stateId: captureIds.enhancedDomStateId, url: page, html: await invalid.response.clone().text() } },
        success: { ...await post(true, true), location, destinationUrl } },
      hostObservations: { nativeInvalidPosts: 1, nativeSuccessPosts: 1, enhancedInvalidPosts: 1, enhancedSuccessPosts: 1, enhancedSummaryFocused: true },
    } satisfies BrowserSubmissionEvidenceOptionsV4['scenarios'][number] };
  }));
  return { plan, recordings };
}

async function materialize(root: string, version: number) {
  const selected = await Promise.all(forms.map((id, index) => formFixture(root, id, index === 0 ? version : 0)));
  const directory = join(root, 'capture');
  await rm(directory, { recursive: true, force: true });
  const saved = await writeBrowserSubmissionEvidence({ format: 'typehtml-browser-submission-matrix/1', origin, redactFields: ['field0'],
    engines: engines.map(engine => ({ engine, scenarios: selected.flatMap(({ recordings }) => recordings
      .filter(recording => recording.engine === engine).map(({ scenario }) => scenario)) })),
  }, { root, directory, inputs: selected.flatMap(({ plan }) => plan.inputs) });
  const configs = selected.map(({ plan }, index) => ({ id: 'form-' + forms[index],
    config: plan.config({ doctorConfig: saved.configPath, browserReport: saved.reportPath }),
  }));
  await writeFile(join(root, 'verify.json'), JSON.stringify({
    format: 'typehtml-verify/4',
    generation: configs.flatMap(({ id, config }) => config.generation.map(step => ({ ...step, id }))),
    comparisons: configs.flatMap(({ config }) => config.comparisons),
    doctor: { config: saved.configPath, states: configs.flatMap(({ config }) => config.doctor.states) },
    contracts: configs.flatMap(({ id, config }) => config.contracts.map(link => ({ ...link, generation: id }))),
    browserEvidence: { ...configs[0]!.config.browserEvidence, required: configs.flatMap(({ config }) => config.browserEvidence.required) },
  }));
}

type Measured = Awaited<ReturnType<typeof measureVerification<Awaited<ReturnType<typeof verifyWorkspace>>>>>;
const percentile = (values: number[], quantile: number) =>
  Number(values.toSorted((left, right) => left - right)[Math.ceil(values.length * quantile) - 1]!.toFixed(2));
const stats = (values: number[]) => ({ p50: percentile(values, 0.5), p95: percentile(values, 0.95) });

function phaseStats(runs: Measured[]) {
  return Object.fromEntries([...new Set(runs.flatMap(run => Object.keys(run.phases)))].sort().map(name => {
    const metric = (key: 'elapsedMs' | 'reads' | 'bytes' | 'parses') => runs.map(run => run.phases[name]?.[key] ?? 0);
    return [name, { ms: stats(metric('elapsedMs')), reads: stats(metric('reads')), bytes: stats(metric('bytes')), parses: stats(metric('parses')) }];
  }));
}

export async function runCanonicalBenchmark(baselineDist: string, candidateDist: string, samples: number) {
  const load = (dist: string, file: string) => import(pathToFileURL(resolve(dist, file)).href);
  const baseline: typeof verifyWorkspace = (await load(baselineDist, 'verify-workspace.js')).verifyWorkspace;
  const candidate: typeof verifyWorkspace = (await load(candidateDist, 'verify-workspace.js')).verifyWorkspace;
  const measureBefore: typeof measureVerification = (await load(baselineDist, 'verify-metrics.js')).measureVerification;
  const measureAfter: typeof measureVerification = (await load(candidateDist, 'verify-metrics.js')).measureVerification;
  const root = await mkdtemp(join(tmpdir(), 'typehtml-canonical-bench-'));
  const workspace = join(root, 'workspace.json');
  const environment = 'canonical-benchmark';
  const priorOptions = { environment, checkpoint: join(root, 'before.json') };
  const nextOptions = { environment, checkpoint: join(root, 'after.json') };
  const summary = ({ incremental, ...report }: Awaited<ReturnType<typeof verifyWorkspace>>) => JSON.parse(JSON.stringify(report));
  try {
    for (const project of projects) {
      const directory = join(root, project.root);
      await mkdir(directory);
      await writeFile(join(directory, 'host.mjs'), '// synthetic benchmark host\n');
      await materialize(directory, 0);
    }
    await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/2', sharedInputs: [], projects }));

    for (const mode of ['full', 'warm', 'one-action-change'] as const) {
      const incremental = mode !== 'full';
      if (mode === 'warm') {
        assert.equal((await baseline(workspace, priorOptions)).exitCode, 0);
        assert.equal((await candidate(workspace, nextOptions)).exitCode, 0);
      }
      const before: Measured[] = [];
      const after: Measured[] = [];
      for (let index = -1; index < samples; index++) {
        if (mode === 'one-action-change') await materialize(join(root, projects[0]!.root), index % 2 === 0 ? 1 : 0);
        async function prior() {
          const result = await measureBefore(() => baseline(workspace, incremental ? priorOptions : undefined));
          if (index >= 0) before.push(result);
          return result.result;
        }
        async function next() {
          const result = await measureAfter(() => candidate(workspace, incremental ? nextOptions : undefined));
          if (index >= 0) after.push(result);
          return result.result;
        }
        const firstReport = index % 2 === 0 ? await prior() : undefined;
        const newReport = await next();
        const oldReport = firstReport ?? await prior();
        assert.equal(oldReport.exitCode, 0, JSON.stringify(summary(oldReport)));
        assert.deepEqual(summary(newReport), summary(oldReport));
        if (index >= 0 && mode === 'one-action-change') {
          assert.equal(newReport.incremental?.projects[0]?.doctorBindingsReused, 8);
          assert.equal(newReport.incremental?.projects[1]?.reused.doctor, true);
        }
      }
      console.log(JSON.stringify({ mode, projects: projects.length, formsPerProject: forms.length, engines, fieldsPerForm: fieldCount, samples,
        baselineMs: stats(before.map(({ elapsedMs }) => elapsedMs)), candidateMs: stats(after.map(({ elapsedMs }) => elapsedMs)),
        baselinePhases: phaseStats(before), candidatePhases: phaseStats(after),
        doctorBindingsReused: after.at(-1)?.result.incremental?.projects[0]?.doctorBindingsReused ?? 0,
      }));
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
