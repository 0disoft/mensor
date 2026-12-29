import type { JsonValue } from '../contract/strict-json.ts';
import { CAPTURE_STATE_ID } from '../doctor/capture-redaction.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { MAX_SUBMISSION_SCENARIOS, type SubmissionCaptureEvidence } from './submission-report.ts';
import { fullSubmissionSteps, submissionSteps, type SubmissionRejectionStatus } from './submission-steps.ts';

export const BROWSER_SUBMISSION_FORMAT = 'typehtml-browser-submission/1';
export const BROWSER_SUBMISSION_V2_FORMAT = 'typehtml-browser-submission/2';
export const BROWSER_SUBMISSION_FILE = 'browser-submissions.json';

type BrowserCapture = Readonly<{ path: string; stateId: string; sha256: string }>;
type InitialBrowserStep = BrowserCapture & Readonly<{ method: 'GET'; httpStatus: 200 }>;
type InvalidBrowserStep = BrowserCapture & Readonly<{ method: 'POST'; httpStatus: 422 }>;
type BrowserStatusStep<Status extends number> = Readonly<{ method: 'POST'; path: string; httpStatus: Status }>;
export type BrowserSubmissionStep = InitialBrowserStep | InvalidBrowserStep | BrowserStatusStep<303 | SubmissionRejectionStatus>;

export interface BrowserSubmissionScenario {
  readonly id: string;
  readonly formId: string;
  readonly action: Readonly<{ id: string; path: string }>;
  readonly steps: readonly [InitialBrowserStep, InvalidBrowserStep, BrowserStatusStep<303>];
}

export interface BrowserSubmissionReport {
  readonly format: typeof BROWSER_SUBMISSION_FORMAT;
  readonly javaScriptEnabled: false;
  readonly scenarios: readonly BrowserSubmissionScenario[];
}

export interface BrowserSubmissionScenarioV2 extends Omit<BrowserSubmissionScenario, 'steps'> {
  readonly steps: readonly BrowserSubmissionStep[];
}

export interface BrowserSubmissionReportV2 {
  readonly format: typeof BROWSER_SUBMISSION_V2_FORMAT;
  readonly javaScriptEnabled: false;
  readonly scenarios: readonly BrowserSubmissionScenarioV2[];
}

export function browserEvidenceRecord(value: JsonValue | undefined, keys: readonly string[]) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new TypeError('invalid browser submission evidence record');
  }
  return value;
}

export function uniqueBrowserEvidenceId(value: unknown, ids: Set<string>, label: string, scope?: string): string {
  if (typeof value !== 'string' || !CAPTURE_STATE_ID.test(value)) throw new TypeError(label + ' must be a unique evidence ID');
  const key = (scope === undefined ? value : scope + ':' + value).toLowerCase();
  if (ids.has(key)) {
    throw new TypeError(label + ' must be a unique evidence ID');
  }
  ids.add(key);
  return value;
}

export function readBrowserSubmissionReport(value: JsonValue, profile: 'v1' | 'v2' = 'v1') {
  const report = browserEvidenceRecord(value, ['format', 'javaScriptEnabled', 'scenarios']);
  const expectedFormat = profile === 'v2' ? BROWSER_SUBMISSION_V2_FORMAT : BROWSER_SUBMISSION_FORMAT;
  if (report.format !== expectedFormat || report.javaScriptEnabled !== false ||
      !Array.isArray(report.scenarios) || report.scenarios.length < 1 || report.scenarios.length > MAX_SUBMISSION_SCENARIOS) {
    throw new TypeError('invalid browser submission evidence profile');
  }
  const ids = new Set<string>();
  const states = new Set<string>();
  return report.scenarios.map((value) => {
    const row = browserEvidenceRecord(value, ['id', 'formId', 'action', 'steps']);
    const id = uniqueBrowserEvidenceId(row.id, ids, 'browser scenario ID');
    const action = browserEvidenceRecord(row.action, ['id', 'path']);
    const { formId, steps: observations } = row;
    if (typeof formId !== 'string' || typeof action.id !== 'string' || typeof action.path !== 'string' ||
        !Array.isArray(observations) || observations.length > fullSubmissionSteps.length ||
        observations.length < (profile === 'v1' ? fullSubmissionSteps.length : 2)) {
      throw new TypeError('invalid browser submission scenario');
    }
    const target = { id: action.id, path: action.path };
    validateFormAddress(target);
    validateFormAddress({ id: formId, path: '/' });
    const plan = profile === 'v1' ? fullSubmissionSteps : submissionSteps(observations.map((step) =>
      step !== null && typeof step === 'object' && !Array.isArray(step) ? step.httpStatus : undefined), true);
    if (plan === undefined) throw new TypeError('invalid browser submission request or status sequence');
    const captures: (SubmissionCaptureEvidence & { path: string })[] = [];
    const steps = plan.map(({ method, status, capture }, index) => {
      const step = browserEvidenceRecord(observations[index], capture === 'required'
        ? ['method', 'path', 'httpStatus', 'stateId', 'sha256'] : ['method', 'path', 'httpStatus']);
      if (step.method !== method || step.httpStatus !== status || typeof step.path !== 'string') {
        throw new TypeError('invalid browser submission request or status sequence');
      }
      validateFormAddress({ id: formId, path: step.path });
      if (capture === 'required') {
        const stateId = uniqueBrowserEvidenceId(step.stateId, states, 'browser capture state ID');
        if (typeof step.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(step.sha256)) throw new TypeError('invalid browser capture digest');
        captures.push({ path: step.path, stateId, sha256: step.sha256, httpStatus: status });
      }
      return { method, httpStatus: status, path: step.path };
    });
    return { id, formId, action: target, steps, captures };
  });
}
