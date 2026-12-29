import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSelectedHtml, runDoctor, runDoctorEvidence, watchDoctorEvidence, writeRenderedCollection } from '../../src/doctor/index.ts';
import { generateFiles } from '../../src/generate.ts';
import { defineWireForm } from '../../src/form/wire-manifest.ts';
import { keyedFieldName } from '../../src/form/row-address.ts';
import { createDoctorAnalysis, inspectDoctorEvidence } from '../../src/doctor/analyze.ts';
import { IncrementalBindings } from '../../src/doctor/incremental.ts';
import { measureVerification } from '../../src/verify-metrics.ts';
import type { DoctorBindingConfig, DoctorCaptureEvidenceConfig, DoctorEvidenceReport } from '../../src/doctor/index.ts';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const origin = 'https://example.test';
const binding: DoctorBindingConfig = {
  formId: 'greeting', actionId: 'greeting.send', required: true,
  submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning',
};
const both = { ...binding, additionalActionIds: ['greeting.preview'] };
const markup = '<form id="greeting" action="/send" method="post"><input name="_bc_csrf" value="fixture-token">' +
  '<input name="name" value="private-name" required><button type="submit">Send</button>$button</form>';
const previewButton = '<button type="submit" formaction="/preview">Preview</button>';

async function fixture({ verifyEvidence = true, previewOnError = false, defectOnPreview = false, fallback = '',
  initialQuery = '?name=private-name', redactFields = ['name'],
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-evidence-'));
  dirs.push(root);
  const inputs = await Promise.all(['send', 'preview'].map(async (action) => {
    const contractPath = join(root, `${action}.json`);
    await writeFile(contractPath, JSON.stringify(defineWireForm({
      id: `greeting.${action}`, path: `/${action}`,
      fields: { name: { type: 'string', required: true, minLength: 2 } },
    }).definition));
    await generateFiles({ contractPath, outDir: join(root, action), rootDir: root });
    return { kind: 'form-projection' as const, path: `${action}/form-check.generated.json` };
  }));
  const collection = await collectSelectedHtml({
    allowedOrigins: [origin],
    redactFields,
    selections: [
      { id: 'initial', expectedStatus: 200, url: origin + '/greeting' + initialQuery, bindings: [both] },
      { id: 'invalid', expectedStatus: 422, url: origin + '/preview', bindings: [previewOnError ? both : binding] },
    ],
    render: ({ id }) => new Response(markup.replace('$button', id === 'initial' || previewOnError
      ? (defectOnPreview ? previewButton.replace('formaction', 'formmethod="get" formaction') : previewButton) : '') + fallback,
    { status: id === 'initial' ? 200 : 422, headers: { 'content-type': 'text/html' } }),
  });
  const directory = join(root, 'capture');
  const { configPath, config } = await writeRenderedCollection(collection, { root, directory, inputs, verifyEvidence });
  const metadataPath = join(directory, 'capture-metadata.json');
  const updateConfig = async ({
    captures = config.documents.map((document) => document.captureEvidence), required = [] as string[],
  }: { captures?: (DoctorCaptureEvidenceConfig | undefined)[]; required?: string[] } = {}) => {
    await writeFile(configPath, JSON.stringify({ ...config,
      documents: config.documents.map((document, index) => ({ ...document, captureEvidence: captures[index] })),
      audit: { releaseRequiredRuleGroups: config.releaseRequiredRuleGroups,
        requiredActionEvidence: required.map((stateId) => ({ stateId, formId: 'greeting', actionId: 'greeting.preview' })) },
    }));
  };
  return { config, configPath, directory, metadataPath, updateConfig };
}

test('masks and verifies keyed URL parameters under the collection redaction policy', async () => {
  const first = keyedFieldName('items', 'one', 'name');
  const second = keyedFieldName('items', 'two', 'name');
  const publicField = keyedFieldName('items', 'one', 'description');
  const query = new URLSearchParams([[first, 'example'], [publicField, 'visible'], [second, 'example']]);
  const { configPath, metadataPath } = await fixture({ initialQuery: `?${query}`, redactFields: ['name', 'items[].name'] });
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  for (const recorded of [config.documents[0].documentUrl, metadata.snapshots[0].url]) {
    const params = new URL(recorded).searchParams;
    expect(params.get(first)).toBe('[REDACTED]');
    expect(params.get(second)).toBe('[REDACTED]');
    expect(params.get(publicField)).toBe('visible');
  }
  expect((await runDoctorEvidence(configPath)).states[0]?.capture?.status).toBe('verified');

  const oldUrl = new URL(metadata.snapshots[0].url);
  oldUrl.searchParams.set(second, 'example');
  metadata.snapshots[0].url = oldUrl.href;
  config.documents[0].documentUrl = oldUrl.href;
  await writeFile(metadataPath, JSON.stringify(metadata));
  await writeFile(configPath, JSON.stringify(config));
  expect((await runDoctorEvidence(configPath)).states[0]?.capture).toMatchObject({
    status: 'mismatch', reason: 'selected HTML or URL does not match the recorded redaction policy',
  });
});

test.each([false, true])('shares the scripted capture parse and preserves redaction checks (noscript: %s)', async (noscript) => {
  const fallback = noscript ? '<noscript><input type="password" value="fallback-secret"></noscript>' : '';
  const { configPath, directory, metadataPath, updateConfig } = await fixture({ fallback });
  const analyzed = await measureVerification(() => runDoctorEvidence(configPath));
  expect(analyzed.result.states.map(state => state.capture?.status)).toEqual(['verified', 'verified']);
  await updateConfig({ captures: [undefined, undefined] });
  const unverified = await measureVerification(() => runDoctorEvidence(configPath));
  expect(unverified.result.submissions).toEqual(analyzed.result.submissions);
  // The first parse serves both consumers. Evidence adds one metadata parse
  // for the bundle and one extra HTML parse per document only for noscript.
  expect(analyzed.phases.workspace!.parses - unverified.phases.workspace!.parses).toBe(noscript ? 3 : 1);
  await updateConfig();

  const path = join(directory, 'invalid.html');
  const original = await readFile(path, 'utf8');
  const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
  const incomplete = original + '<input name="name" value="unfinished"';
  const spoofed = noscript ? [
    incomplete,
    original.replace('<noscript><input type="password" value="[REDACTED]"></noscript>', '<noscript><input type="password" value="unmasked"></noscript>'),
  ] : [incomplete];
  for (const html of spoofed) {
    expect(html).not.toBe(original);
    metadata.snapshots[1].sha256 = createHash('sha256').update(html).digest('hex');
    await writeFile(path, html);
    await writeFile(metadataPath, JSON.stringify(metadata));
    expect((await runDoctorEvidence(configPath)).states[1]?.capture).toMatchObject({
      status: 'mismatch', reason: 'selected HTML or URL does not match the recorded redaction policy',
    });
  }
});

test('matches selected files and recorded HTTP statuses and requires actions per state', async () => {
  const { configPath, updateConfig } = await fixture();
  await updateConfig({ required: ['initial', 'invalid', 'unselected'] });
  const report = await runDoctorEvidence(configPath);
  expect(report.status).toBe('executed');
  expect(report.exitCode).toBe(3);
  expect(report.states.map(({ stateId, capture }) => [stateId, capture?.recordedStatus, capture?.status])).toEqual([
    ['initial', 200, 'verified'], ['invalid', 422, 'verified'],
  ]);
  expect(report.actionCoverage.map(({ stateId, actionId, status }) => [stateId, actionId, status])).toEqual([
    ['initial', 'greeting.send', 'verified'], ['initial', 'greeting.preview', 'verified'], ['invalid', 'greeting.send', 'verified'],
  ]);
  expect(report.actionRequirements.map(({ status }) => status)).toEqual(['verified', 'action-missing', 'state-missing']);
  for (const row of report.actionCoverage) {
    const [activation] = row.activations;
    expect(report.submissions[activation!.submissionIndex]?.intendedAction.id).toBe(row.actionId);
    expect(activation?.ruleGroups).toEqual({ target: 'checked', supply: 'checked', cardinality: 'checked', constraints: 'unknown' });
  }
  expect(JSON.stringify(report)).not.toMatch(/private-name|fixture-token/);
  expect((await runDoctor(configPath)).format).toBe('boundary-doctor-report/0.1-draft');
  expect((await runDoctor(configPath)).error).toContain('action-missing');
  await updateConfig({ required: ['initial'] });
  expect((await runDoctor(configPath)).exitCode).toBe(0);
});

test('distinguishes missing, mismatched and unmasked evidence with exact byte and policy checks', async () => {
  const { config, configPath, directory, metadataPath, updateConfig } = await fixture({ previewOnError: true });
  const [initial, invalid] = config.documents.map((document) => document.captureEvidence!);
  const htmlPath = join(directory, 'invalid.html');
  const html = await readFile(htmlPath, 'utf8');
  const metadata = await readFile(metadataPath, 'utf8');
  const status = async () => (await runDoctorEvidence(configPath)).states[1]?.capture;
  await writeFile(htmlPath, '\ufeff' + html);
  expect(await status()).toMatchObject({ status: 'mismatch', reason: 'HTML SHA-256 differs from metadata' });
  expect((await runDoctor(configPath)).exitCode).toBe(0);
  await updateConfig({ captures: [initial, { ...invalid!, required: true }] });
  expect((await runDoctor(configPath)).exitCode).toBe(3);

  const unmasked = html.replace('name="name" value="[REDACTED]"', 'name="name" value="unmasked"');
  expect(unmasked).not.toBe(html);
  const record = JSON.parse(metadata);
  record.snapshots[1].sha256 = createHash('sha256').update(unmasked).digest('hex');
  await writeFile(htmlPath, unmasked);
  await writeFile(metadataPath, JSON.stringify(record));
  expect(await status()).toMatchObject({ status: 'mismatch', reason: 'selected HTML or URL does not match the recorded redaction policy' });
  await writeFile(htmlPath, html);
  await writeFile(metadataPath, metadata);
  await updateConfig({ captures: [initial, { ...invalid!, expectedStatus: 200 }] });
  expect(await status()).toMatchObject({ expectedStatus: 200, recordedStatus: 422, status: 'mismatch' });
  await updateConfig({ captures: [initial, { ...invalid!, redactFields: ['other'] }] });
  expect(await status()).toMatchObject({ status: 'mismatch', reason: 'recorded redaction fields differ from the configured policy' });
  await updateConfig({ captures: [initial, { ...invalid!, stateId: 'different' }] });
  expect(await status()).toMatchObject({ status: 'missing', reason: 'state ID is absent from metadata' });
  const renamed = JSON.parse(metadata);
  renamed.snapshots[1].id = 'different';
  await writeFile(metadataPath, JSON.stringify(renamed));
  expect(await status()).toMatchObject({ status: 'mismatch', reason: 'state ID does not identify the selected HTML file beside the metadata' });
  await updateConfig({ required: ['invalid'] });
  await rm(metadataPath);
  const missing = await runDoctorEvidence(configPath);
  expect(missing.states[1]?.capture?.status).toBe('missing');
  expect(missing.actionRequirements[0]?.status).toBe('capture-unverified');
});

test('associates definite activation findings and truncated analysis with the right action', async () => {
  const { configPath, updateConfig } = await fixture({ previewOnError: true, defectOnPreview: true });
  await updateConfig({ required: ['invalid'] });
  const report = await runDoctorEvidence(configPath);
  expect(report.exitCode).toBe(1);
  const invalidPreview = report.actionCoverage.find((row) => row.stateId === 'invalid' && row.actionId === 'greeting.preview');
  expect(invalidPreview?.status).toBe('defect');
  expect(invalidPreview?.activations[0]?.findingIndices.map((index) => report.findings[index]?.subcode)).toContain('method-mismatch');
  expect(report.actionRequirements[0]?.status).toBe('action-unverified');
  const limited = await runDoctorEvidence(configPath, { maxPaths: 1 });
  expect(limited.analysisTruncated).toBe(true);
  expect(limited.actionCoverage[1]?.status).toBe('incomplete');
});

test('legacy captures and reports stay usable without evidence options', async () => {
  const { configPath, metadataPath } = await fixture({ verifyEvidence: false, previewOnError: true });
  const before = await runDoctor(configPath);
  expect(before.exitCode).toBe(0);
  expect(before).not.toHaveProperty('states');
  expect(before).not.toHaveProperty('actionCoverage');
  await rm(metadataPath);
  expect(await runDoctor(configPath)).toEqual(before);
  const extended = await runDoctorEvidence(configPath);
  expect(extended.states.map(({ stateId, capture }) => [stateId, capture])).toEqual([[null, null], [null, null]]);
  expect(extended.actionCoverage).toHaveLength(4);
});

test('watch reruns on evidence-only edits and rereads metadata despite cached HTML', async () => {
  const { configPath, metadataPath } = await fixture();
  const statuses: string[] = [];
  await watchDoctorEvidence(configPath, {
    signal: AbortSignal.timeout(4000), intervalMs: 10, maxRuns: 2,
    async onReport(report: DoctorEvidenceReport) {
      statuses.push(report.states[1]?.capture?.status ?? 'absent');
      if (statuses.length === 1) await rm(metadataPath);
    },
  });
  expect(statuses).toEqual(['verified', 'missing']);
});

test('replays state evidence and finding indices with every budget and invalidates changed inputs', async () => {
  const { config, configPath, directory, metadataPath, updateConfig } = await fixture({ previewOnError: true, defectOnPreview: true });
  const analyze = createDoctorAnalysis(configPath, true);
  const compare = async (limits = {}) => {
    const current = (await analyze(limits)).evidenceReport;
    expect(current).toEqual(await runDoctorEvidence(configPath, limits));
    return current!;
  };
  const first = await compare();
  expect(first.exitCode).toBe(1);
  await compare();
  (first.findings[0] as { note: string }).note = 'edited by report consumer';
  for (const limits of [{ maxPaths: 3 }, { maxControlVisits: 13 }, { maxSubmissionBytes: 2500 }, {}]) await compare(limits);

  const path = join(directory, 'initial.html');
  const html = await readFile(path, 'utf8');
  const times = await stat(path);
  await writeFile(path, html.replace('method="post"', 'method="head"'));
  await utimes(path, times.atime, times.mtime);
  expect((await compare()).states[0]?.capture?.status).toBe('mismatch');
  await writeFile(path, html);
  expect((await compare()).states[0]?.capture?.status).toBe('verified');

  const sourcePath = join(config.root, 'preview.json');
  const source = await readFile(sourcePath, 'utf8');
  await writeFile(sourcePath, source.replace('/preview', '/changed'));
  expect((await compare()).findings.some(({ subcode }) => subcode === 'stale-projection')).toBe(true);
  await generateFiles({ contractPath: sourcePath, outDir: join(config.root, 'preview'), rootDir: config.root });
  expect((await compare()).findings.some(({ subcode }) => subcode === 'undeclared-action')).toBe(true);

  await rm(metadataPath);
  await updateConfig({ required: ['invalid'], captures: config.documents.map((document) => document.captureEvidence).reverse() });
  expect((await compare()).actionRequirements[0]?.status).toBe('capture-unverified');
  analyze.reset();
  await compare();
});

test('persistent binding replay drops to full analysis for budget exhaustion and changed metadata', async () => {
  const { configPath, metadataPath } = await fixture({ previewOnError: true });
  const cold = new IncrementalBindings();
  const original = await inspectDoctorEvidence(configPath, {}, { bindings: cold });
  expect(original.exitCode).toBe(0);
  // Simulate the JSON round trip between CLI processes.
  const saved = JSON.parse(JSON.stringify(cold.snapshot()));
  const warm = new IncrementalBindings(saved);
  expect(await inspectDoctorEvidence(configPath, {}, { bindings: warm })).toEqual(original);
  expect(warm.reused).toBe(2);

  const tight = new IncrementalBindings(saved);
  const limited = await inspectDoctorEvidence(configPath, { maxPaths: 3 }, { bindings: tight });
  expect(limited).toEqual(await runDoctorEvidence(configPath, { maxPaths: 3 }));
  expect(limited.analysisTruncated).toBe(true);
  expect(tight.reused).toBe(0);

  await rm(metadataPath);
  const stale = new IncrementalBindings(saved);
  expect(await inspectDoctorEvidence(configPath, {}, { bindings: stale })).toEqual(await runDoctorEvidence(configPath));
  expect(stale.reused).toBe(0);
});

test('warm redaction validation follows metadata-only edits and rehashed unmasked bytes', async () => {
  const { configPath, directory, metadataPath } = await fixture({ previewOnError: true });
  const analyze = createDoctorAnalysis(configPath, true);
  const status = async () => {
    const result = (await analyze()).evidenceReport;
    expect(result).toEqual(await runDoctorEvidence(configPath));
    return result?.states[1]?.capture?.status;
  };
  expect(await status()).toBe('verified');
  expect(await status()).toBe('verified');

  const originalMetadata = await readFile(metadataPath, 'utf8');
  const metadata = JSON.parse(originalMetadata);
  metadata.snapshots[1].controls++;
  await writeFile(metadataPath, JSON.stringify(metadata));
  expect(await status()).toBe('mismatch');
  await writeFile(metadataPath, originalMetadata);
  expect(await status()).toBe('verified');

  const htmlPath = join(directory, 'invalid.html');
  const originalHtml = await readFile(htmlPath, 'utf8');
  const raw = originalHtml.replace('name="name" value="[REDACTED]"', 'name="name" value="unmasked"');
  expect(raw).not.toBe(originalHtml);
  metadata.snapshots[1].controls--;
  metadata.snapshots[1].sha256 = createHash('sha256').update(raw).digest('hex');
  await writeFile(htmlPath, raw);
  await writeFile(metadataPath, JSON.stringify(metadata));
  expect(await status()).toBe('mismatch');
  await writeFile(htmlPath, originalHtml);
  await writeFile(metadataPath, originalMetadata);
  expect(await status()).toBe('verified');
});
