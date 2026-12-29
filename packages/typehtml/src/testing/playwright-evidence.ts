import { open, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { DoctorBindingConfig } from '../doctor/types.ts';
import { writeBrowserSubmissionEvidence, type BrowserSubmissionEvidenceOptionsV4 } from './browser-submission.ts';
import { BROWSER_SUBMISSION_MATRIX_FORMAT, BROWSER_SUBMISSION_V4_FORMAT, browserScenarioKey, type BrowserEvidenceEngine } from './browser-pair-report.ts';
import type { defineContractBrowserVerification, defineContractVerification } from './contract-verification.ts';

interface PlaywrightRequest {
  method(): string;
}
interface PlaywrightResponse {
  request(): PlaywrightRequest;
  url(): string;
  status(): number;
  headerValue(name: string): Promise<string | null>;
  text(): Promise<string>;
}
interface PlaywrightRequests {
  on(event: 'request', listener: (request: PlaywrightRequest) => void): unknown;
  off(event: 'request', listener: (request: PlaywrightRequest) => void): unknown;
}
interface PlaywrightDocument {
  url(): string;
  content(): Promise<string>;
  locator(selector: string): { count(): Promise<number> };
}

/** Copy only headers understood by the evidence recorder. Navigation may discard a body already read by the host. */
export async function observePlaywrightResponse(response: PlaywrightResponse, body?: string | null) {
  const headers = new Headers();
  for (const name of ['content-type', 'location', 'typehtml-form', 'typehtml-action', 'typehtml-contract']) {
    const value = await response.headerValue(name);
    if (value !== null) headers.set(name, value);
  }
  const status = response.status();
  const noBody = status === 204 || status === 205 || status >= 300 && status < 400;
  return {
    request: { method: response.request().method(), url: response.url() },
    response: new Response(body === undefined ? noBody ? null : await response.text() : body, { status, headers }),
  };
}

/** Count all POSTs by the page, including accidental duplicate sends. */
export function trackPlaywrightPosts(page: PlaywrightRequests) {
  let total = 0;
  const listener = (request: PlaywrightRequest) => { if (request.method() === 'POST') total++; };
  page.on('request', listener);
  return { count: () => total, dispose: () => { page.off('request', listener); } };
}

export async function observePlaywrightInvalidDom(page: PlaywrightDocument) {
  const url = page.url();
  const html = await page.content();
  const summaryFocused = await page.locator('[data-typehtml-error-summary]:focus').count() === 1;
  if (url !== page.url()) throw new TypeError('page navigated during the invalid DOM observation');
  return { url, html, summaryFocused };
}

type Observation = Awaited<ReturnType<typeof observePlaywrightResponse>>;
type BrowserFlow = Readonly<{
  initial: Observation;
  invalid: Observation;
  success: Observation & Readonly<{ destinationUrl: string }>;
  invalidPosts: number;
  successPosts: number;
}>;
export interface ContractPlaywrightRecording {
  readonly id: string;
  readonly engine?: BrowserEvidenceEngine;
  readonly binding: DoctorBindingConfig;
  readonly native: BrowserFlow;
  readonly enhanced: BrowserFlow & Readonly<{ dom: Awaited<ReturnType<typeof observePlaywrightInvalidDom>> }>;
}

type LegacyPlan = ReturnType<typeof defineContractBrowserVerification>;
type BrowserPlan = ReturnType<ReturnType<typeof defineContractVerification>['browser']>;
type RecordingOptions = Omit<BrowserSubmissionEvidenceOptionsV4, 'format' | 'scenarios'> & Readonly<{ recordings: readonly ContractPlaywrightRecording[] }>;
type Destination = Readonly<{ root: string; directory: string; configPath: string }>;
type Saved<P extends BrowserPlan> = Promise<{ configPath: string; config: ReturnType<P['config']> }>;

/** Write the paired observations and their matching verify/4 configuration in one step. */
export function writeContractPlaywrightEvidence(plan: LegacyPlan, options: RecordingOptions, destination: Destination): Saved<LegacyPlan>;
export function writeContractPlaywrightEvidence(plan: BrowserPlan, options: RecordingOptions, destination: Destination): Saved<BrowserPlan>;
export async function writeContractPlaywrightEvidence(plan: BrowserPlan, options: RecordingOptions, destination: Destination) {
  const { recordings, ...context } = options;
  const indexed = new Map(recordings.map(recording => [browserScenarioKey(recording.id, recording.engine), recording]));
  if (indexed.size !== recordings.length || indexed.size !== plan.runs.length) {
    throw new TypeError(plan.requiredEngines.length === 0 ? 'expected one Playwright recording per scenario' :
      'expected one Playwright recording per scenario and engine');
  }
  const scenarios = plan.runs.map(({ id, engine, action, location, captureIds }) => {
    const key = browserScenarioKey(id, engine);
    const recording = indexed.get(key);
    if (recording?.id !== id || recording.engine !== engine) throw new TypeError('missing Playwright recording: ' + key);
    const { binding, native, enhanced } = recording;
    const { summaryFocused, ...dom } = enhanced.dom;
    return { id, engine, action, binding,
      native: { initial: { ...native.initial, stateId: captureIds.nativeInitialStateId },
        invalid: { ...native.invalid, stateId: captureIds.nativeInvalidStateId }, success: native.success },
      enhanced: { initial: { ...enhanced.initial, stateId: captureIds.enhancedInitialStateId },
        invalid: { ...enhanced.invalid, dom: { ...dom, stateId: captureIds.enhancedDomStateId } },
        success: { ...enhanced.success, location } },
      hostObservations: { nativeInvalidPosts: native.invalidPosts, nativeSuccessPosts: native.successPosts,
        enhancedInvalidPosts: enhanced.invalidPosts, enhancedSuccessPosts: enhanced.successPosts, enhancedSummaryFocused: summaryFocused },
    };
  });
  const configPath = resolve(destination.configPath);
  const root = relative(dirname(configPath), resolve(destination.root)).replaceAll('\\', '/') || '.';
  const capture = { root: destination.root, directory: destination.directory, inputs: plan.inputs };
  const saved = plan.requiredEngines.length === 0
    ? await writeBrowserSubmissionEvidence({ ...context, format: BROWSER_SUBMISSION_V4_FORMAT, scenarios }, capture)
    : await writeBrowserSubmissionEvidence({ ...context, format: BROWSER_SUBMISSION_MATRIX_FORMAT, engines: plan.requiredEngines.map(engine => ({
      engine, scenarios: scenarios.filter(scenario => scenario.engine === engine),
    })) }, capture);
  const temporary = join(dirname(configPath), '.typehtml-verify-' + crypto.randomUUID() + '.tmp');
  let staged = false;
  try {
    const config = plan.config({ root, doctorConfig: saved.configPath, browserReport: saved.reportPath });
    const handle = await open(temporary, 'wx', 0o600);
    staged = true;
    try { await handle.writeFile(JSON.stringify(config, null, 2) + '\n'); }
    finally { await handle.close(); }
    await rename(temporary, configPath);
    return { config, configPath };
  } catch (cause) {
    // The bundle writer only publishes to a new directory. Leave unrelated files intact.
    const directory = dirname(saved.configPath);
    const cleanup: unknown[] = [];
    const files = [saved.configPath, saved.reportPath, join(directory, 'capture-metadata.json'),
      ...saved.config.documents.map(document => join(directory, basename(document.path)))];
    if (staged) files.push(temporary);
    for (const file of files) {
      try { await rm(file, { force: true }); } catch (error) { cleanup.push(error); }
    }
    try { await rmdir(directory); } catch (error) { cleanup.push(error); }
    if (cleanup.length) throw new AggregateError([cause, ...cleanup], 'Verification config failed and capture rollback was incomplete', { cause });
    throw cause;
  }
}
