import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceSha256 } from '../src/contract/behavior.ts';
import { createDoctorAnalysis, runDoctorEvidence } from '../src/doctor/analyze.ts';
import { collectSelectedHtml, writeRenderedCollection } from '../src/doctor/capture.ts';
import type { DoctorBindingConfig, DoctorDocumentConfig } from '../src/doctor/types.ts';
import { defineWireForm } from '../src/form/wire-manifest.ts';
import { generateFiles } from '../src/generate.ts';

const baseline = process.argv[2];
if (baseline === undefined || process.argv.length !== 3) throw new TypeError('usage: bun scripts/doctor-capture-benchmark.ts <v0.10.0 dist/doctor/analyze.js>');
const { createDoctorAnalysis: baselineFactory } = await import(pathToFileURL(resolve(baseline)).href) as { createDoctorAnalysis: typeof createDoctorAnalysis };
assert.equal(typeof baselineFactory, 'function', 'expected the archived Doctor analysis module');

const evidenceGroups = 8;
const statesPerGroup = 8;
const samples = 40;
const origin = 'https://example.test';
const binding: DoctorBindingConfig = {
  formId: 'settings', actionId: 'settings.save', required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning',
};
const surrounding = '<p><span>Change the contact settings, then submit the form below.</span></p>'.repeat(245);
const markup = `<main>${surrounding}<form id="settings" action="/settings" method="post">
  <input type="hidden" name="_bc_csrf" value="fixture"><label for="contact">Name</label>
  <input id="contact" name="contact.name" value="Example" required><button>Save</button></form></main>`;

const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, 'typehtml-capture-benchmark-'));
try {
  const contractPath = join(root, 'form.json');
  const configPath = join(root, 'doctor.json');
  await writeFile(contractPath, JSON.stringify(defineWireForm({
    id: binding.actionId, path: '/settings', fields: { 'contact.name': { type: 'string', required: true, minLength: 2 } },
  }).definition));
  await generateFiles({ contractPath, outDir: join(root, 'generated'), rootDir: root });
  const inputs = [{ kind: 'form-projection' as const, path: 'generated/form-check.generated.json' }];
  const documents: DoctorDocumentConfig[] = [];
  for (let group = 0; group < evidenceGroups; group++) {
    const collection = await collectSelectedHtml({
      allowedOrigins: [origin], redactFields: ['contact.name'],
      selections: Array.from({ length: statesPerGroup }, (_, index) => ({
        id: `state-${group}-${index}`, url: `${origin}/settings?fixture=${group}-${index}`,
        bindings: [binding], expectedStatus: index % 2 === 0 ? 200 : 422,
      })),
      render: ({ id }) => new Response(`<!-- revision-0 -->${markup}`, {
        status: Number(id.at(-1)) % 2 === 0 ? 200 : 422, headers: { 'Content-Type': 'text/html' },
      }),
    });
    const { config } = await writeRenderedCollection(collection, {
      directory: join(root, `snapshots-${group}`), root, inputs, verifyEvidence: true,
    });
    documents.push(...config.documents);
  }
  await writeFile(configPath, JSON.stringify({
    format: 'boundary-doctor/0.5-draft', root, inputs, documents,
    audit: { requiredActionEvidence: documents.map(({ captureEvidence }) => ({
      stateId: captureEvidence!.stateId, formId: binding.formId, actionId: binding.actionId,
    })) },
  }));
  const runCurrent = createDoctorAnalysis(configPath, true);
  const runBaseline = baselineFactory(configPath, true);
  const initial = await runDoctorEvidence(configPath);
  assert.equal(initial.exitCode, 0, initial.error ?? 'initial capture report must pass');
  assert.equal(initial.states.length, 64);
  assert.deepEqual((await runCurrent()).evidenceReport, initial);
  assert.deepEqual((await runBaseline()).evidenceReport, initial);

  const warm: number[] = [];
  const previous: number[] = [];
  const timed = async (run: typeof runCurrent, timings: number[]) => {
    const started = performance.now();
    const { evidenceReport } = await run();
    timings.push(performance.now() - started);
    return evidenceReport;
  };
  for (let edit = 1; edit <= samples; edit++) {
    const document = documents[(edit * 17) % documents.length]!;
    const htmlPath = join(root, document.path);
    const { metadata, stateId } = document.captureEvidence!;
    const metadataPath = join(root, metadata);
    const html = (await readFile(htmlPath, 'utf8')).replace(/<!-- revision-[0-9]+ -->/, `<!-- revision-${edit} -->`);
    const record = JSON.parse(await readFile(metadataPath, 'utf8')) as { snapshots: { id: string; sha256: string }[] };
    const entry = record.snapshots.find(({ id }) => id === stateId);
    assert.ok(entry);
    entry.sha256 = sourceSha256(Buffer.from(html));
    await writeFile(htmlPath, html);
    await writeFile(metadataPath, JSON.stringify(record, null, 2));

    const oldFirst = edit % 2 === 0;
    const old = oldFirst ? await timed(runBaseline, previous) : undefined;
    const current = await timed(runCurrent, warm);
    assert.deepEqual(oldFirst ? old : await timed(runBaseline, previous), current);
    const full = await runDoctorEvidence(configPath);
    assert.equal(full.exitCode, 0, full.error ?? 'edited capture report must pass');
    assert.deepEqual(current, full);
  }
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!;
  const baselineP95Ms = p95(previous);
  const warmP95Ms = p95(warm);
  const reductionPercent = 100 * (1 - warmP95Ms / baselineP95Ms);
  console.log(JSON.stringify({ captures: documents.length, evidenceGroups, approxHtmlBytes: Buffer.byteLength(markup),
    samples, baselineP95Ms, warmP95Ms, reductionPercent, identicalReports: true, runtime: Bun.version, platform: process.platform }));
  assert.ok(reductionPercent >= 25, 'warm p95 must improve at least 25% over the supplied v0.10.0 baseline');
} finally {
  if (dirname(root) !== parent || await realpath(root) !== root) throw new Error('unexpected benchmark cleanup path');
  await rm(root, { recursive: true, force: true });
}
