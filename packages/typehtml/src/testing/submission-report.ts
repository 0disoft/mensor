import type { JsonValue } from '../contract/strict-json.ts';
import { CAPTURE_STATE_ID } from '../doctor/capture-redaction.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { fullSubmissionSteps, submissionSteps, type SubmissionPhase } from './submission-steps.ts';

export const SUBMISSION_FIXTURE_FORMAT = 'typehtml-submission-fixture/1';
export const SUBMISSION_SUITE_FORMAT = 'typehtml-submission-fixture/2';
export const SUBMISSION_SUITE_V3_FORMAT = 'typehtml-submission-fixture/3';
export const MAX_SUBMISSION_SCENARIOS = 32;
export type { SubmissionPhase } from './submission-steps.ts';
export type SubmissionPhaseV3 = SubmissionPhase | 'rejected';
export type SubmissionFailure = 'handler-error' | 'unexpected-status' | 'capture-invalid' | 'wrong-secondary-action' |
  'redirect-mismatch' | 'upload-not-observed' | 'upload-cleanup-failed';

export interface SubmissionObservation<Phase extends SubmissionPhaseV3 = SubmissionPhase> {
  readonly phase: Phase;
  readonly httpStatus?: number;
  readonly stateId?: string;
  readonly sha256?: string;
  readonly uploads?: number;
}

export interface FormSubmissionReport {
  readonly format: typeof SUBMISSION_FIXTURE_FORMAT;
  readonly status: 'passed' | 'failed';
  readonly formId: string;
  readonly action: Readonly<{ id: string; path: string }>;
  readonly steps: readonly SubmissionObservation[];
  readonly failure?: Readonly<{ phase: SubmissionPhase; reason: SubmissionFailure }>;
}

export type SubmissionSuiteScenario<Phase extends SubmissionPhaseV3 = SubmissionPhase> =
  Omit<FormSubmissionReport, 'format' | 'failure' | 'steps'> & Readonly<{
    id: string;
    steps: readonly SubmissionObservation<Phase>[];
    uploadCleanup?: 'verified';
    failure?: Readonly<{ phase: Phase; reason: SubmissionFailure | 'wrong-action' }>;
  }>;

export interface FormSubmissionSuiteReport {
  readonly format: typeof SUBMISSION_SUITE_FORMAT;
  readonly status: 'passed' | 'failed';
  readonly scenarios: readonly SubmissionSuiteScenario[];
}

export interface FormSubmissionSuiteReportV3 {
  readonly format: typeof SUBMISSION_SUITE_V3_FORMAT;
  readonly status: 'passed' | 'failed';
  readonly scenarios: readonly SubmissionSuiteScenario<SubmissionPhaseV3>[];
}

export interface SubmissionCaptureEvidence {
  readonly stateId: string;
  readonly sha256: string;
  readonly httpStatus: number;
}

export interface SubmissionEvidence {
  readonly formId: string;
  readonly action: Readonly<{ id: string; path: string }>;
  readonly captures: readonly SubmissionCaptureEvidence[];
}

function record(value: JsonValue | undefined, keys: readonly string[]) {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !keys.includes(key))) throw new TypeError('invalid submission fixture record');
  return value;
}

/** A passed fixture contains exactly the three observations needed by verify. */
export function readPassedSubmissionReport(value: JsonValue) {
  const report = record(value, ['format', 'status', 'formId', 'action', 'steps', 'failure']);
  if (report.format !== SUBMISSION_FIXTURE_FORMAT || !Array.isArray(report.steps)
      || typeof report.formId !== 'string' || report.formId.length === 0) throw new TypeError('invalid submission fixture report');
  const action = record(report.action, ['id', 'path']);
  if (typeof action.id !== 'string' || typeof action.path !== 'string') throw new TypeError('invalid submission fixture action');
  const target = { id: action.id, path: action.path };
  validateFormAddress(target);
  if (report.status === 'failed') return undefined;
  if (report.status !== 'passed' || report.failure !== undefined || report.steps.length !== fullSubmissionSteps.length) throw new TypeError('invalid passed submission fixture');
  const steps = report.steps;
  const captures = fullSubmissionSteps.flatMap(({ phase, status, capture }, index) => {
    const row = record(steps[index], ['phase', 'httpStatus', 'stateId', 'sha256', 'uploads']);
    if (row.phase !== phase || row.httpStatus !== status || row.uploads !== undefined &&
        (phase === 'initial' || typeof row.uploads !== 'number' || !Number.isSafeInteger(row.uploads) || row.uploads < 0)) {
      throw new TypeError('invalid submission fixture step');
    }
    if (capture === 'none') {
      if (row.stateId !== undefined || row.sha256 !== undefined) throw new TypeError('redirect cannot supply capture evidence');
      return [];
    }
    if (typeof row.stateId !== 'string' || !CAPTURE_STATE_ID.test(row.stateId) ||
        typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) throw new TypeError('invalid submission fixture capture');
    return [{ stateId: row.stateId, sha256: row.sha256, httpStatus: status }];
  });
  if (captures[0]!.stateId.toLowerCase() === captures[1]!.stateId.toLowerCase()) throw new TypeError('submission fixture captures must be distinct');
  return { formId: report.formId, action: target, captures };
}

/** A suite links each named action to one or two captured states. */
export function readPassedSubmissionSuite(value: JsonValue, allowV3 = false) {
  const report = record(value, ['format', 'status', 'scenarios']);
  const rejection = allowV3 && report.format === SUBMISSION_SUITE_V3_FORMAT;
  if (!rejection && report.format !== SUBMISSION_SUITE_FORMAT || !Array.isArray(report.scenarios) ||
      report.scenarios.length < 1 || report.scenarios.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError('invalid submission suite report');
  if (report.status === 'failed') return undefined;
  if (report.status !== 'passed') throw new TypeError('invalid submission suite status');
  const ids = new Set<string>();
  const states = new Set<string>();
  return report.scenarios.map((value) => {
    const row = record(value, ['id', 'status', 'formId', 'action', 'steps', 'uploadCleanup']);
    const { id, formId, steps } = row;
    if (typeof id !== 'string' || !CAPTURE_STATE_ID.test(id) || ids.has(id.toLowerCase()) || row.status !== 'passed' ||
        typeof formId !== 'string' || formId.length === 0 || !Array.isArray(steps) || steps.length < 2 || steps.length > 3 ||
        row.uploadCleanup !== undefined && row.uploadCleanup !== 'verified') throw new TypeError('invalid passed submission scenario');
    ids.add(id.toLowerCase());
    const action = record(row.action, ['id', 'path']);
    if (typeof action.id !== 'string' || typeof action.path !== 'string') throw new TypeError('invalid submission fixture action');
    const target = { id: action.id, path: action.path };
    validateFormAddress(target);
    const captures: SubmissionCaptureEvidence[] = [];
    const records = steps.map((step) => record(step, ['phase', 'httpStatus', 'stateId', 'sha256', 'uploads']));
    const plan = submissionSteps(records.map(({ httpStatus }) => httpStatus), rejection);
    if (plan === undefined) throw new TypeError('invalid submission scenario step');
    const observations = records.map(({ phase, httpStatus, stateId, sha256, uploads }, index) => {
      const { phase: expectedPhase, status, capture } = plan[index]!;
      const tracked = index > 0 && row.uploadCleanup === 'verified';
      if (phase !== expectedPhase || httpStatus !== status || (tracked ? typeof uploads !== 'number' || !Number.isSafeInteger(uploads) || uploads < 0 : uploads !== undefined)) {
        throw new TypeError('invalid submission scenario step');
      }
      if (capture === 'none') {
        if (stateId !== undefined || sha256 !== undefined) throw new TypeError('redirect cannot supply capture evidence');
      } else if (capture === 'required' || stateId !== undefined || sha256 !== undefined) {
        if (typeof stateId !== 'string' || !CAPTURE_STATE_ID.test(stateId) || states.has(stateId.toLowerCase()) ||
            typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new TypeError('invalid submission scenario capture');
        states.add(stateId.toLowerCase());
        captures.push({ stateId, sha256, httpStatus: status });
      }
      return { phase, httpStatus, ...(uploads === undefined ? {} : { uploads }) };
    });
    return { id, formId, action: target, captures, steps: observations,
      ...(row.uploadCleanup === undefined ? {} : { uploadCleanup: row.uploadCleanup }) };
  });
}
