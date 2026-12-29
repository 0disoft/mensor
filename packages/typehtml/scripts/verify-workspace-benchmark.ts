import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { collectSelectedHtml, writeRenderedCollection } from '../src/doctor/index.ts';
import { defineWireForm } from '../src/form/wire-manifest.ts';

const args = process.argv.slice(2);
if (args[0] === '--canonical') {
  const [, baseline, candidate, count = '7'] = args;
  const samples = Number(count);
  if (baseline === undefined || candidate === undefined || !Number.isSafeInteger(samples) || samples < 3) {
    throw new Error('usage: bun scripts/verify-workspace-benchmark.ts --canonical <baseline-dist> <candidate-dist> [samples]');
  }
  const { runCanonicalBenchmark } = await import('./verify-canonical-benchmark.ts');
  await runCanonicalBenchmark(baseline, candidate, samples);
} else {
  await runLegacyBenchmark(args);
}

async function runLegacyBenchmark(args: string[]) {
  const [baselineDist, candidateDist, sampleCount = '15'] = args;
  const samples = Number(sampleCount);
  if (baselineDist === undefined || !Number.isSafeInteger(samples) || samples < 3) {
    throw new Error('usage: bun scripts/verify-workspace-benchmark.ts <baseline-dist> [candidate-dist] [samples]');
  }
  function load<T>(dist: string, entry: string): Promise<T> {
    return import(pathToFileURL(resolve(dist, entry)).href);
  }
  const { generateFiles } = await load<typeof import('../src/generate.ts')>(baselineDist, 'generate.js');
  const { verifyWorkspace: before } = await load<typeof import('../src/verify-workspace.ts')>(baselineDist, 'verify-workspace.js');
  const after = candidateDist === undefined ? undefined
    : (await load<typeof import('../src/verify-workspace.ts')>(candidateDist, 'verify-workspace.js')).verifyWorkspace;

  const fields = Object.fromEntries(Array.from({ length: 384 }, (_, index) => [`field${index}`, { type: 'string' as const, maxLength: 160 }]));
  const contract = (maxLength: number) => JSON.stringify(defineWireForm({
    id: 'profile.save', path: '/save', limits: { maxEntries: 420 }, fields: { ...fields, field0: { type: 'string', maxLength } },
  }).definition);
  const source = contract(160);
  const widerBaseline = contract(200);
  const profiles = ['v2', 'v3', 'v4', 'v5'] as const;
  const comparisons = Array.from({ length: 16 }, (_, index) => ({
    id: `compare-${index}`, before: `baseline-${index}.json`, after: 'form.json', profile: profiles[index % profiles.length],
  }));
  const projects = Array.from({ length: 4 }, (_, index) => ({ id: `app-${index}`, root: `app-${index}`, config: 'verify.json' }));
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'typehtml-workspace-bench-'));
  const workspace = join(workspaceRoot, 'workspace.json');

  function stats(times: number[]) {
    const ordered = times.toSorted((a, b) => a - b);
    const at = (percentile: number) => Number(ordered[Math.ceil(times.length * percentile) - 1]!.toFixed(2));
    return { medianMs: at(0.5), p95Ms: at(0.95) };
  }

  try {
    for (const project of projects) {
      const root = join(workspaceRoot, project.root);
      await mkdir(root);
      const contractPath = join(root, 'form.json');
      await writeFile(contractPath, source);
      await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
      await Promise.all(comparisons.map(({ before }) => writeFile(join(root, before), source)));
      const collection = await collectSelectedHtml({
        allowedOrigins: ['https://example.test'],
        selections: [{ id: 'initial', url: 'https://example.test/edit', expectedStatus: 200,
          bindings: [{ formId: 'profile', actionId: 'profile.save', required: true,
            submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' }] }],
        render: () => new Response(`<form id="profile" method="post" action="/save"><input type="hidden" name="_bc_csrf" value="sample">${Object.keys(fields)
          .map((name) => `<input name="${name}" maxlength="160">`).join('')}<button>Save</button></form>`,
        { headers: { 'content-type': 'text/html' } }),
      });
      await writeRenderedCollection(collection, { directory: join(root, 'capture'), root, portable: true,
        verifyEvidence: true, inputs: [{ kind: 'form-projection', path: 'generated/form-check.generated.json' }] });
      await writeFile(join(root, project.config), JSON.stringify({ format: 'typehtml-verify/3',
        generation: [{ id: 'generate', source: 'form.json', outDir: 'generated' }], comparisons,
        doctor: { config: 'capture/doctor.config.json', states: ['initial'] },
        contracts: [{ generation: 'generate', comparison: 'compare-0', actions: [{ stateId: 'initial', formId: 'profile', actionId: 'profile.save' }] }],
      }));
    }
    await writeFile(workspace, JSON.stringify({ format: 'typehtml-verify-workspace/1', projects }));

    for (const mode of ['unchanged', 'mixed'] as const) {
      if (mode === 'mixed') {
        await Promise.all(projects.flatMap(({ root }) => comparisons.slice(-4)
          .map(({ before }) => writeFile(join(workspaceRoot, root, before), widerBaseline))));
      }
      const expected = await before(workspace);
      assert.equal(expected.exitCode, mode === 'mixed' ? 1 : 0, JSON.stringify({
        error: expected.error, projects: expected.projects.map((item) => ({ id: item.id, code: item.exitCode,
          errors: 'report' in item ? item.report.steps.filter((step) => step.exitCode !== 0).map((step) => ({
            kind: step.kind, error: 'error' in step ? step.error : step.kind === 'doctor'
              ? step.result.report.findings.slice(0, 3).map(({ note }) => note) : step.exitCode,
          })) : [item.error] })),
      }));
      for (let warmup = 0; warmup < 3; warmup++) {
        await before(workspace);
        if (after !== undefined) assert.deepEqual(await after(workspace), expected);
      }
      const baseline: number[] = [];
      const candidate: number[] = [];
      async function measure(run: typeof before, times: number[]) {
        const start = performance.now();
        const result = await run(workspace);
        times.push(performance.now() - start);
        assert.deepEqual(result, expected);
      }
      for (let index = 0; index < samples; index++) {
        if (after !== undefined && index % 2 !== 0) await measure(after, candidate);
        await measure(before, baseline);
        if (after !== undefined && index % 2 === 0) await measure(after, candidate);
      }
      console.log(JSON.stringify({ mode, projects: projects.length, fields: Object.keys(fields).length,
        comparisonsPerProject: comparisons.length, samples, baseline: stats(baseline),
        ...(candidate.length === 0 ? {} : { candidate: stats(candidate) }), reportExitCode: expected.exitCode }));
    }
  } finally {
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}
