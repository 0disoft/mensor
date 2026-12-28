import { dirname, join } from 'node:path';
import { boundedResponseText, collectSelectedHtml, writeCaptureBundle, type CaptureWriteOptions, type CollectSelectedHtmlOptions } from '../doctor/capture.ts';
import type { DoctorBindingConfig } from '../doctor/types.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { successLocation } from '../form/location.ts';
import { CONTRACT_SUBMISSION_MEDIA_TYPE, readStructuredSubmission, STRUCTURED_SUBMISSION_MEDIA_TYPE } from '../form/submission-response.ts';
import { readFormActionIdentity, sameAction } from '../form/action-identity.ts';
import {
  BROWSER_SUBMISSION_FILE, BROWSER_SUBMISSION_FORMAT, BROWSER_SUBMISSION_V2_FORMAT, uniqueBrowserEvidenceId,
  type BrowserSubmissionReport, type BrowserSubmissionReportV2, type BrowserSubmissionScenario, type BrowserSubmissionStep,
} from './browser-report.ts';
import { BROWSER_SUBMISSION_V3_FORMAT, BROWSER_SUBMISSION_V4_FORMAT, BROWSER_SUBMISSION_MATRIX_FORMAT,
  browserEvidenceLocation, readBrowserHostObservations, uniqueBrowserEvidenceEngine,
  type BrowserEvidenceEngine, type BrowserSubmissionHostObservations, type BrowserSubmissionMatrixReport,
  type BrowserSubmissionReportV3, type BrowserSubmissionReportV4 } from './browser-pair-report.ts';
import { MAX_SUBMISSION_SCENARIOS } from './submission-report.ts';
import { fullSubmissionSteps, submissionSteps } from './submission-steps.ts';

interface BrowserResponseObservation {
  readonly request: Readonly<{ method: string; url: string }>;
  readonly response: Response;
}
interface BrowserStateObservation extends BrowserResponseObservation {
  readonly stateId: string;
}

interface BrowserSubmissionContext extends Pick<CollectSelectedHtmlOptions, 'redactFields' | 'signal' | 'timeoutMs' | 'maxBytes' | 'maxTotalBytes'> {
  readonly origin: string;
}
interface NativeBrowserSubmissionContext extends BrowserSubmissionContext {
  readonly javaScriptEnabled: false;
}
interface BrowserSubmissionSelection {
  readonly id: string;
  readonly binding: DoctorBindingConfig;
  readonly action: Readonly<{ id: string; path: string }>;
}
export interface BrowserSubmissionEvidenceOptions extends NativeBrowserSubmissionContext {
  readonly scenarios: readonly (BrowserSubmissionSelection & Readonly<{
    initial: BrowserStateObservation;
    invalid: BrowserStateObservation;
    corrected: BrowserResponseObservation;
  }>)[];
}
type BrowserObservation = BrowserResponseObservation & Readonly<{ stateId?: string }>;
export interface BrowserSubmissionEvidenceOptionsV2 extends NativeBrowserSubmissionContext {
  readonly format: typeof BROWSER_SUBMISSION_V2_FORMAT;
  readonly scenarios: readonly (BrowserSubmissionSelection & Readonly<{
    steps: readonly [BrowserStateObservation, BrowserObservation] |
      readonly [BrowserStateObservation, BrowserStateObservation, BrowserObservation];
  }>)[];
}

type BrowserSuccessObservation = BrowserResponseObservation & Readonly<{ destinationUrl: string }>;
export interface BrowserSubmissionEvidenceOptionsV3 extends BrowserSubmissionContext {
  readonly format: typeof BROWSER_SUBMISSION_V3_FORMAT;
  readonly scenarios: readonly (BrowserSubmissionSelection & Readonly<{
    native: Readonly<{
      initial: BrowserStateObservation;
      invalid: BrowserStateObservation;
      success: BrowserSuccessObservation;
    }>;
    enhanced: Readonly<{
      initial: BrowserStateObservation;
      invalid: BrowserResponseObservation & Readonly<{ dom: Readonly<{ stateId: string; url: string; html: string }> }>;
      /** Declared location from the structured response and the browser's final destination. */
      success: BrowserSuccessObservation & Readonly<{ location: string }>;
    }>;
    hostObservations: BrowserSubmissionHostObservations;
  }>)[];
}

export interface BrowserSubmissionEvidenceOptionsV4 extends Omit<BrowserSubmissionEvidenceOptionsV3, 'format'> {
  readonly format: typeof BROWSER_SUBMISSION_V4_FORMAT;
}

export interface BrowserSubmissionMatrixEvidenceOptions extends BrowserSubmissionContext {
  readonly format: typeof BROWSER_SUBMISSION_MATRIX_FORMAT;
  readonly engines: readonly Readonly<{ engine: BrowserEvidenceEngine; scenarios: BrowserSubmissionEvidenceOptionsV4['scenarios'] }>[];
}

function observedPath(observation: BrowserResponseObservation, origin: string, method: string, status: number): string {
  const url = new URL(observation.request.url);
  const response = observation.response;
  if (url.origin !== origin || url.username || url.password || url.hash || observation.request.method !== method ||
      !(response instanceof Response) || response.redirected || response.status !== status ||
      response.url !== '' && response.url !== url.href) {
    throw new TypeError('unexpected browser request or response');
  }
  validateFormAddress({ id: 'capture', path: url.pathname });
  return url.pathname;
}

type BrowserEvidenceDestination = Omit<CaptureWriteOptions, 'verifyEvidence' | 'portable'>;
type SavedBrowserEvidence<Report> = Awaited<ReturnType<typeof writeCaptureBundle>> & { reportPath: string; report: Report };
type ObservationPlan = NonNullable<ReturnType<typeof submissionSteps>>[number];
type ObservedStep = { step: ObservationPlan; path: string; stateId?: string };

function assertBrowserAction({ binding, action }: BrowserSubmissionSelection): void {
  validateFormAddress(action);
  validateFormAddress({ id: binding.formId, path: '/' });
  if (action.id !== binding.actionId && !binding.additionalActionIds?.includes(action.id)) {
    throw new TypeError('browser action must belong to the selected form binding');
  }
}

async function saveBrowserBundle<Report>(collection: Awaited<ReturnType<typeof collectSelectedHtml>>,
  destination: BrowserEvidenceDestination, report: Report,
): Promise<SavedBrowserEvidence<Report>> {
  const saved = await writeCaptureBundle(collection, { ...destination, portable: true, verifyEvidence: true },
    { file: BROWSER_SUBMISSION_FILE, json: JSON.stringify(report, null, 2) });
  return { ...saved, reportPath: join(dirname(saved.configPath), BROWSER_SUBMISSION_FILE), report };
}

async function writePairedBrowserEvidence(options: BrowserSubmissionEvidenceOptionsV3 | BrowserSubmissionEvidenceOptionsV4 |
  BrowserSubmissionMatrixEvidenceOptions, destination: BrowserEvidenceDestination) {
  const { origin, redactFields, signal, timeoutMs, maxBytes, maxTotalBytes } = options;
  const base = new URL(origin);
  const matrix = options.format === BROWSER_SUBMISSION_MATRIX_FORMAT;
  const engines = new Set<BrowserEvidenceEngine>();
  if (matrix && (!Array.isArray(options.engines) || options.engines.length === 0)) throw new TypeError('invalid browser evidence engine groups');
  const groups = matrix ? options.engines : [{ engine: undefined, scenarios: options.scenarios }];
  let count = 0;
  for (const { engine, scenarios } of groups) {
    if (matrix) uniqueBrowserEvidenceEngine(engine, engines);
    if (!Array.isArray(scenarios) || scenarios.length === 0 || (count += scenarios.length) > MAX_SUBMISSION_SCENARIOS) {
      throw new TypeError('invalid paired browser evidence selection');
    }
  }
  if (base.origin !== origin || !['http:', 'https:'].includes(base.protocol)) throw new TypeError('invalid paired browser evidence selection');
  const states = new Set<string>();
  const responses = new Map<string, Response | string>();
  const selections: CollectSelectedHtmlOptions['selections'][number][] = [];
  const v4 = options.format !== BROWSER_SUBMISSION_V3_FORMAT;
  const observe = async (scenario: BrowserSubmissionEvidenceOptionsV3['scenarios'][number], ids: Set<string>) => {
    const { id, binding, action, native, enhanced } = scenario;
    uniqueBrowserEvidenceId(id, ids, 'browser scenario ID');
    assertBrowserAction(scenario);
    const post = <Status extends number>(observation: BrowserResponseObservation, httpStatus: Status) => {
      const path = observedPath(observation, origin, 'POST', httpStatus);
      if (new URL(observation.request.url).href !== origin + action.path) throw new TypeError('browser submitted to a different action');
      return { method: 'POST' as const, httpStatus, path };
    };
    const addCapture = <Status extends 200 | 422>(id: string, url: string, path: string, body: Response | string, httpStatus: Status) => {
      const stateId = uniqueBrowserEvidenceId(id, states, 'browser capture state ID');
      responses.set(stateId, body);
      selections.push({ id: stateId, url, expectedStatus: httpStatus, bindings: [binding] });
      return { stateId, path, httpStatus };
    };
    const initial = (observation: BrowserStateObservation) => ({ method: 'GET' as const, ...addCapture(observation.stateId,
      observation.request.url, observedPath(observation, origin, 'GET', 200), observation.response, 200) });
    const success = <Status extends 200 | 303>(observation: BrowserSuccessObservation, status: Status, declared: string) => {
      const step = post(observation, status);
      const location = browserEvidenceLocation(successLocation({ location: declared }, origin));
      const actual = new URL(observation.destinationUrl);
      if (actual.origin !== origin || actual.username || actual.password || actual.href !== new URL(location, origin).href) {
        throw new TypeError('observed browser URL does not match the response destination');
      }
      return { ...step, location };
    };
    const nativeInitial = initial(native.initial);
    const enhancedInitial = initial(enhanced.initial);
    const documentUrl = new URL(enhanced.initial.request.url).href;
    if (new URL(native.initial.request.url).href !== documentUrl || new URL(enhanced.invalid.dom.url).href !== documentUrl ||
        typeof enhanced.invalid.dom.html !== 'string') throw new TypeError('paired browser captures must share the initial document URL');
    const nativeInvalid = post(native.invalid, 422);
    const enhancedInvalid = post(enhanced.invalid, 422);
    for (const observation of [enhanced.invalid, enhanced.success]) {
      if (observation.response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== (v4 ? CONTRACT_SUBMISSION_MEDIA_TYPE : STRUCTURED_SUBMISSION_MEDIA_TYPE)) {
        throw new TypeError('enhanced browser observation must use the structured submission media type');
      }
    }
    const nativeSuccess = success(native.success, 303, native.success.response.headers.get('location') ?? '');
    const enhancedSuccess = success(enhanced.success, 200, enhanced.success.location);
    if (nativeSuccess.location !== enhancedSuccess.location) throw new TypeError('paired browser success destinations must match');
    const observedActions = v4 ? {
      nativeInvalid: readFormActionIdentity(native.invalid.response.headers), nativeSuccess: readFormActionIdentity(native.success.response.headers),
      enhancedInvalid: readFormActionIdentity(enhanced.invalid.response.headers), enhancedSuccess: readFormActionIdentity(enhanced.success.response.headers),
    } : undefined;
    if (observedActions !== undefined) {
      const expected = observedActions.nativeInvalid;
      if (expected.formId !== binding.formId || expected.actionId !== action.id || Object.values(observedActions).some(identity => !sameAction(expected, identity))) throw new TypeError('browser POSTs identify different contract actions');
      const timeout = AbortSignal.timeout(timeoutMs ?? 30_000);
      const deadline = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
      const read = async (response: Response) => {
        const text = await boundedResponseText(response, maxBytes ?? 2 * 1024 * 1024, deadline, () => deadline.throwIfAborted());
        return readStructuredSubmission(new Response(text, { status: response.status, headers: response.headers }), origin, { action: expected });
      };
      const invalid = await read(enhanced.invalid.response);
      const valid = await read(enhanced.success.response);
      if (invalid.status !== 'invalid' || valid.status !== 'success' || valid.location !== enhancedSuccess.location) throw new TypeError('observed structured result differs from browser navigation');
    }
    return { id, formId: binding.formId, action: { id: action.id, path: action.path }, native: {
      initial: nativeInitial, invalid: { ...nativeInvalid, ...addCapture(native.invalid.stateId, native.invalid.request.url, nativeInvalid.path, native.invalid.response, 422) },
      success: nativeSuccess,
    }, enhanced: {
      initial: enhancedInitial, invalid: { ...enhancedInvalid, dom: addCapture(enhanced.invalid.dom.stateId, documentUrl,
        enhancedInitial.path, enhanced.invalid.dom.html, 200) }, success: enhancedSuccess,
    }, hostObservations: readBrowserHostObservations({ ...scenario.hostObservations }), observedActions };
  };
  const observed = [];
  for (const group of groups) {
    const ids = new Set<string>();
    const scenarios = [];
    for (const item of group.scenarios) scenarios.push(await observe(item, ids));
    observed.push({ engine: group.engine, scenarios });
  }
  const collection = await collectSelectedHtml({ selections, allowedOrigins: [origin], redactFields, signal, timeoutMs, maxBytes, maxTotalBytes,
    maxSnapshots: MAX_SUBMISSION_SCENARIOS * 4, render: ({ id }) => responses.get(id)! });
  const digests = new Map(collection.snapshots.map(({ id, sha256 }) => [id, sha256]));
  const withDigest = <Capture extends { stateId: string }>(capture: Capture) => ({ ...capture, sha256: digests.get(capture.stateId)! });
  const withDigests = ({ native, enhanced, observedActions, ...scenario }: Awaited<ReturnType<typeof observe>>) => ({
    ...scenario, ...(observedActions === undefined ? {} : { observedActions }), native: { initial: withDigest(native.initial), invalid: withDigest(native.invalid), success: native.success },
    enhanced: { initial: withDigest(enhanced.initial), invalid: { ...enhanced.invalid, dom: withDigest(enhanced.invalid.dom) }, success: enhanced.success },
  });
  const canonical = (scenario: ReturnType<typeof withDigests>) => {
    if (scenario.observedActions === undefined) throw new TypeError('missing observed browser actions');
    return { ...scenario, observedActions: scenario.observedActions };
  };
  if (matrix) {
    const report: BrowserSubmissionMatrixReport = { format: BROWSER_SUBMISSION_MATRIX_FORMAT, engines: observed.map(({ engine, scenarios }) => {
      if (engine === undefined) throw new TypeError('missing observed browser engine');
      return { engine, scenarios: scenarios.map(withDigests).map(canonical) };
    }) };
    return saveBrowserBundle(collection, destination, report);
  }
  const scenarios = observed[0]!.scenarios.map(withDigests);
  if (v4) {
    const report: BrowserSubmissionReportV4 = { format: BROWSER_SUBMISSION_V4_FORMAT, scenarios: scenarios.map(canonical) };
    return saveBrowserBundle(collection, destination, report);
  }
  const report: BrowserSubmissionReportV3 = { format: BROWSER_SUBMISSION_V3_FORMAT, scenarios };
  return saveBrowserBundle(collection, destination, report);
}

function browserStep({ step, path, stateId }: ObservedStep, digests: ReadonlyMap<string, string>): BrowserSubmissionStep {
  const { method, status: httpStatus, capture } = step;
  if (capture !== 'required') return { method, httpStatus, path };
  const sha256 = stateId === undefined ? undefined : digests.get(stateId);
  if (stateId === undefined || sha256 === undefined) throw new Error('browser capture was not collected');
  const evidence = { path, stateId, sha256 };
  if (method === 'GET') return { method, httpStatus, ...evidence };
  return { method, httpStatus, ...evidence };
}

function legacyScenario(scenario: { id: string; formId: string; action: BrowserSubmissionSelection['action']; steps: readonly BrowserSubmissionStep[] }): BrowserSubmissionScenario {
  const [initial, invalid, corrected] = scenario.steps;
  if (initial?.httpStatus !== 200 || invalid?.httpStatus !== 422 || corrected?.httpStatus !== 303) {
    throw new Error('legacy browser capture requires the full submission sequence');
  }
  return { ...scenario, steps: [initial, invalid, { ...corrected, httpStatus: corrected.httpStatus }] };
}

/** Persist host-observed responses using the same redaction and portable Doctor bundle as HTTP captures. */
export function writeBrowserSubmissionEvidence(options: BrowserSubmissionMatrixEvidenceOptions,
  destination: BrowserEvidenceDestination): Promise<SavedBrowserEvidence<BrowserSubmissionMatrixReport>>;
export function writeBrowserSubmissionEvidence(options: BrowserSubmissionEvidenceOptionsV4,
  destination: BrowserEvidenceDestination): Promise<SavedBrowserEvidence<BrowserSubmissionReportV4>>;
export function writeBrowserSubmissionEvidence(options: BrowserSubmissionEvidenceOptionsV3,
  destination: BrowserEvidenceDestination): Promise<SavedBrowserEvidence<BrowserSubmissionReportV3>>;
export function writeBrowserSubmissionEvidence(options: BrowserSubmissionEvidenceOptionsV2,
  destination: BrowserEvidenceDestination): Promise<SavedBrowserEvidence<BrowserSubmissionReportV2>>;
export function writeBrowserSubmissionEvidence(options: BrowserSubmissionEvidenceOptions,
  destination: BrowserEvidenceDestination): Promise<SavedBrowserEvidence<BrowserSubmissionReport>>;
export async function writeBrowserSubmissionEvidence(options: BrowserSubmissionEvidenceOptions | BrowserSubmissionEvidenceOptionsV2 |
  BrowserSubmissionEvidenceOptionsV3 | BrowserSubmissionEvidenceOptionsV4 | BrowserSubmissionMatrixEvidenceOptions,
  destination: BrowserEvidenceDestination,
) {
  if ('format' in options && (options.format === BROWSER_SUBMISSION_V3_FORMAT || options.format === BROWSER_SUBMISSION_V4_FORMAT ||
      options.format === BROWSER_SUBMISSION_MATRIX_FORMAT)) return writePairedBrowserEvidence(options, destination);
  const { origin, redactFields, signal, timeoutMs, maxBytes, maxTotalBytes } = options;
  const parsedOrigin = new URL(origin);
  if (options.javaScriptEnabled !== false || parsedOrigin.origin !== origin || !['http:', 'https:'].includes(parsedOrigin.protocol) ||
      !Array.isArray(options.scenarios) || options.scenarios.length < 1 || options.scenarios.length > MAX_SUBMISSION_SCENARIOS) {
    throw new TypeError('browser evidence requires one to ' + MAX_SUBMISSION_SCENARIOS + ' no-JavaScript scenarios at one HTTP(S) origin');
  }
  const ids = new Set<string>();
  const states = new Set<string>();
  const responses = new Map<string, Response>();
  const selections: CollectSelectedHtmlOptions['selections'][number][] = [];
  const extended = 'format' in options;
  if (extended && options.format !== BROWSER_SUBMISSION_V2_FORMAT) throw new TypeError('invalid browser submission evidence profile');
  const scenarios: readonly (BrowserSubmissionSelection & { steps: readonly BrowserObservation[] })[] = extended ? options.scenarios :
    options.scenarios.map(({ id, binding, action, initial, invalid, corrected }) => ({ id, binding, action, steps: [initial, invalid, corrected] }));
  const observed = scenarios.map(({ id, binding, action, steps }) => {
    uniqueBrowserEvidenceId(id, ids, 'browser scenario ID');
    assertBrowserAction({ id, binding, action });
    if (!Array.isArray(steps) || steps.length < 2 || steps.length > 3) throw new TypeError('invalid browser submission request or status sequence');
    const plan = extended ? submissionSteps(steps.map((observation: BrowserObservation) => observation?.response?.status), true) : fullSubmissionSteps;
    if (plan === undefined) throw new TypeError('invalid browser submission request or status sequence');
    const observedSteps: ObservedStep[] = plan.map((step, index) => {
      const observation: BrowserObservation = steps[index]!;
      const path = observedPath(observation, origin, step.method, step.status);
      if (step.method === 'POST' && path !== action.path) throw new TypeError('browser submitted to a different action');
      if (step.capture !== 'required') {
        if (extended && observation.stateId !== undefined) throw new TypeError('status-only browser steps cannot supply a capture');
        return { step, path };
      }
      const stateId = uniqueBrowserEvidenceId(observation.stateId, states, 'browser capture state ID');
      responses.set(stateId, observation.response);
      selections.push({ id: stateId, url: origin + path, bindings: [binding], expectedStatus: step.status });
      return { step, path, stateId };
    });
    return { id, formId: binding.formId, action: { id: action.id, path: action.path }, steps: observedSteps };
  });
  const collection = await collectSelectedHtml({
    selections, allowedOrigins: [origin], redactFields, signal, timeoutMs, maxBytes, maxTotalBytes,
    render: ({ id }) => responses.get(id)!,
  });
  const digests = new Map(collection.snapshots.map(({ id, sha256 }) => [id, sha256]));
  const savedScenarios = observed.map(({ steps, ...scenario }) => ({ ...scenario, steps: steps.map((step) => browserStep(step, digests)) }));
  const report: BrowserSubmissionReport | BrowserSubmissionReportV2 = extended
    ? { format: BROWSER_SUBMISSION_V2_FORMAT, javaScriptEnabled: false, scenarios: savedScenarios }
    : { format: BROWSER_SUBMISSION_FORMAT, javaScriptEnabled: false, scenarios: savedScenarios.map(legacyScenario) };
  return saveBrowserBundle(collection, destination, report);
}
