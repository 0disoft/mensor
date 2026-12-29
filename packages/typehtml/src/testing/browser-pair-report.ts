import type { JsonValue } from '../contract/strict-json.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { successLocation } from '../form/location.ts';
import { browserEvidenceRecord, uniqueBrowserEvidenceId } from './browser-report.ts';
import { MAX_SUBMISSION_SCENARIOS } from './submission-report.ts';
import { isActionIdentity, type FormActionIdentity } from '../form/action-identity.ts';

export const BROWSER_SUBMISSION_V3_FORMAT = 'typehtml-browser-submission/3';
export const BROWSER_SUBMISSION_V4_FORMAT = 'typehtml-browser-submission/4';
export const BROWSER_SUBMISSION_MATRIX_FORMAT = 'typehtml-browser-submission-matrix/1';

export type BrowserEvidenceEngine = 'chromium' | 'firefox' | 'webkit';

export function uniqueBrowserEvidenceEngine(value: unknown, engines: Set<BrowserEvidenceEngine>): BrowserEvidenceEngine {
  if ((value !== 'chromium' && value !== 'firefox' && value !== 'webkit') || engines.has(value)) {
    throw new TypeError('expected a unique browser evidence engine (chromium, firefox, or webkit)');
  }
  engines.add(value);
  return value;
}

export function browserScenarioKey(id: string, engine?: BrowserEvidenceEngine): string {
  return engine === undefined ? id : engine + ':' + id;
}
const postObservations = ['nativeInvalid', 'nativeSuccess', 'enhancedInvalid', 'enhancedSuccess'] as const;
export type ObservedBrowserActions = Readonly<Record<(typeof postObservations)[number], FormActionIdentity>>;

type Capture<Status extends number> = Readonly<{ path: string; stateId: string; sha256: string; httpStatus: Status }>;
type Post<Status extends number> = Readonly<{ method: 'POST'; path: string; httpStatus: Status }>;
type Initial = Capture<200> & Readonly<{ method: 'GET' }>;
type Success<Status extends number> = Post<Status> & Readonly<{ location: string }>;
export interface BrowserSubmissionHostObservations {
  readonly nativeInvalidPosts: number;
  readonly nativeSuccessPosts: number;
  readonly enhancedInvalidPosts: number;
  readonly enhancedSuccessPosts: number;
  readonly enhancedSummaryFocused: boolean;
}

export interface BrowserSubmissionPair {
  readonly id: string;
  readonly formId: string;
  readonly action: Readonly<{ id: string; path: string }>;
  readonly native: Readonly<{
    initial: Initial; invalid: Capture<422> & Post<422>; success: Success<303>;
  }>;
  readonly enhanced: Readonly<{
    initial: Initial; invalid: Post<422> & Readonly<{ dom: Capture<200> }>; success: Success<200>;
  }>;
  readonly hostObservations: BrowserSubmissionHostObservations;
  readonly observedActions?: ObservedBrowserActions;
}

export interface BrowserSubmissionReportV3 {
  readonly format: typeof BROWSER_SUBMISSION_V3_FORMAT;
  readonly scenarios: readonly BrowserSubmissionPair[];
}

export interface BrowserSubmissionReportV4 {
  readonly format: typeof BROWSER_SUBMISSION_V4_FORMAT;
  readonly scenarios: readonly (BrowserSubmissionPair & { readonly observedActions: ObservedBrowserActions })[];
}

export interface BrowserSubmissionMatrixReport {
  readonly format: typeof BROWSER_SUBMISSION_MATRIX_FORMAT;
  readonly engines: readonly Readonly<{ engine: BrowserEvidenceEngine; scenarios: BrowserSubmissionReportV4['scenarios'] }>[];
}

export const pairedCaptureKeys = ['nativeInitialStateId', 'nativeInvalidStateId', 'enhancedInitialStateId', 'enhancedDomStateId'] as const;

export function browserEvidenceLocation(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f]/u.test(value)) {
    throw new TypeError('invalid browser success destination');
  }
  const normalized = successLocation({ location: value }, 'https://typehtml.invalid');
  if (normalized !== value) throw new TypeError('browser success destination must be canonical');
  return normalized;
}

export function readBrowserHostObservations(value: JsonValue | undefined): BrowserSubmissionHostObservations {
  const observed = browserEvidenceRecord(value,
    ['nativeInvalidPosts', 'nativeSuccessPosts', 'enhancedInvalidPosts', 'enhancedSuccessPosts', 'enhancedSummaryFocused']);
  const { nativeInvalidPosts, nativeSuccessPosts, enhancedInvalidPosts, enhancedSuccessPosts, enhancedSummaryFocused } = observed;
  const count = (input: unknown): input is number => typeof input === 'number' && Number.isSafeInteger(input) && input >= 0;
  if (!count(nativeInvalidPosts) || !count(nativeSuccessPosts) || !count(enhancedInvalidPosts) || !count(enhancedSuccessPosts) ||
      typeof enhancedSummaryFocused !== 'boolean') throw new TypeError('invalid browser host observations');
  return { nativeInvalidPosts, nativeSuccessPosts, enhancedInvalidPosts, enhancedSuccessPosts, enhancedSummaryFocused };
}

function readObservedActions(value: JsonValue | undefined): ObservedBrowserActions {
  const entries = browserEvidenceRecord(value, postObservations);
  const read = (key: (typeof postObservations)[number]) => {
    const identity = browserEvidenceRecord(entries[key], ['formId', 'actionId', 'contractSha256']);
    if (!isActionIdentity(identity)) throw new TypeError('invalid observed browser action identity');
    return identity;
  };
  return { nativeInvalid: read('nativeInvalid'), nativeSuccess: read('nativeSuccess'), enhancedInvalid: read('enhancedInvalid'), enhancedSuccess: read('enhancedSuccess') };
}

export function readBrowserSubmissionMatrix(value: JsonValue) {
  const report = browserEvidenceRecord(value, ['format', 'engines']);
  if (report.format !== BROWSER_SUBMISSION_MATRIX_FORMAT || !Array.isArray(report.engines) || report.engines.length === 0) {
    throw new TypeError('invalid browser submission matrix');
  }
  const engines = new Set<BrowserEvidenceEngine>();
  const states = new Set<string>();
  let count = 0;
  return report.engines.map(value => {
    const group = browserEvidenceRecord(value, ['engine', 'scenarios']);
    const engine = uniqueBrowserEvidenceEngine(group.engine, engines);
    if (!Array.isArray(group.scenarios) || (count += group.scenarios.length) > MAX_SUBMISSION_SCENARIOS) {
      throw new TypeError('too many browser submission matrix scenarios');
    }
    const scenarios = readBrowserSubmissionPairs({ format: BROWSER_SUBMISSION_V4_FORMAT, scenarios: group.scenarios }, 'v4');
    for (const { native, enhanced } of scenarios) {
      for (const { stateId } of [native.initial, native.invalid, enhanced.initial, enhanced.invalid.dom]) {
        uniqueBrowserEvidenceId(stateId, states, 'matrix capture state ID');
      }
    }
    return { engine, scenarios };
  });
}

export function readBrowserSubmissionPairs(value: JsonValue, profile: 'v3' | 'v4' = 'v3'): BrowserSubmissionPair[] {
  const report = browserEvidenceRecord(value, ['format', 'scenarios']);
  if (report.format !== (profile === 'v4' ? BROWSER_SUBMISSION_V4_FORMAT : BROWSER_SUBMISSION_V3_FORMAT) || !Array.isArray(report.scenarios) ||
      report.scenarios.length < 1 || report.scenarios.length > MAX_SUBMISSION_SCENARIOS) {
    throw new TypeError('invalid paired browser submission evidence profile');
  }
  const ids = new Set<string>();
  const states = new Set<string>();
  const pathOf = (path: JsonValue | undefined) => {
    if (typeof path !== 'string') throw new TypeError('invalid browser evidence path');
    validateFormAddress({ id: 'capture', path });
    return path;
  };
  const capture = <Status extends number>(step: ReturnType<typeof browserEvidenceRecord>, httpStatus: Status): Capture<Status> => {
    const stateId = uniqueBrowserEvidenceId(step.stateId, states, 'browser capture state ID');
    if (step.httpStatus !== httpStatus || typeof step.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(step.sha256)) {
      throw new TypeError('invalid paired browser capture status or digest');
    }
    return { path: pathOf(step.path), stateId, sha256: step.sha256, httpStatus };
  };
  const captureKeys = ['path', 'httpStatus', 'stateId', 'sha256'];
  const initial = (value: JsonValue | undefined): Initial => {
    const step = browserEvidenceRecord(value, ['method', ...captureKeys]);
    if (step.method !== 'GET') throw new TypeError('paired browser initial request must be GET');
    return { method: 'GET', ...capture(step, 200) };
  };
  const post = <Status extends number>(step: ReturnType<typeof browserEvidenceRecord>, httpStatus: Status): Post<Status> => {
    if (step.method !== 'POST' || step.httpStatus !== httpStatus) throw new TypeError('invalid paired browser POST or status');
    return { method: 'POST', path: pathOf(step.path), httpStatus };
  };
  const success = <Status extends number>(value: JsonValue | undefined, httpStatus: Status): Success<Status> => {
    const step = browserEvidenceRecord(value, ['method', 'path', 'httpStatus', 'location']);
    return { ...post(step, httpStatus), location: browserEvidenceLocation(step.location) };
  };
  return report.scenarios.map((value) => {
    const row = browserEvidenceRecord(value, ['id', 'formId', 'action', 'native', 'enhanced', 'hostObservations', ...(profile === 'v4' ? ['observedActions'] : [])]);
    const id = uniqueBrowserEvidenceId(row.id, ids, 'browser scenario ID');
    const target = browserEvidenceRecord(row.action, ['id', 'path']);
    if (typeof row.formId !== 'string' || typeof target.id !== 'string') throw new TypeError('invalid paired browser form or action ID');
    validateFormAddress({ id: row.formId, path: '/' });
    const action = { id: target.id, path: pathOf(target.path) };
    validateFormAddress(action);
    const native = browserEvidenceRecord(row.native, ['initial', 'invalid', 'success']);
    const enhanced = browserEvidenceRecord(row.enhanced, ['initial', 'invalid', 'success']);
    const nativeInvalid = browserEvidenceRecord(native.invalid, ['method', ...captureKeys]);
    const enhancedInvalid = browserEvidenceRecord(enhanced.invalid, ['method', 'path', 'httpStatus', 'dom']);
    return { id, formId: row.formId, action, native: {
      initial: initial(native.initial), invalid: { ...post(nativeInvalid, 422), ...capture(nativeInvalid, 422) }, success: success(native.success, 303),
    }, enhanced: {
      initial: initial(enhanced.initial), invalid: { ...post(enhancedInvalid, 422), dom: capture(browserEvidenceRecord(enhancedInvalid.dom, captureKeys), 200) },
      success: success(enhanced.success, 200),
    }, hostObservations: readBrowserHostObservations(row.hostObservations),
      ...(profile === 'v4' ? { observedActions: readObservedActions(row.observedActions) } : {}),
    };
  });
}
