import { realpath } from 'node:fs/promises';
import { sourceSha256, type InputDigestSink } from './contract/behavior.ts';
import { decodeStrictJson } from './contract/strict-json.ts';
import { readVerificationBytes, recordVerificationParse } from './verify-metrics.ts';
import { withinRoot } from './doctor/config.ts';
import type { DoctorStateEvidence } from './doctor/types.ts';
import { readPassedSubmissionReport, readPassedSubmissionSuite, type SubmissionCaptureEvidence, type SubmissionEvidence } from './testing/submission-report.ts';
import { submissionRejection } from './testing/submission-steps.ts';
import { actionKey, type ContractLinkResult } from './verify-links.ts';

type States = ReadonlyMap<string | null, DoctorStateEvidence['capture']>;
type Links = ReadonlyMap<string, ContractLinkResult>;
export type RequiredSubmissionScenario = Readonly<{
  id: string; formId: string; actionId: string; statuses?: readonly number[]; requireUploadCleanup?: boolean; requireRejectionCapture?: boolean;
}>;

export async function readSubmissionEvidence(root: string, file: string, onInput: InputDigestSink) {
  const path = withinRoot(await realpath(root), await realpath(withinRoot(root, file)));
  const bytes = await readVerificationBytes(path);
  onInput(path, sourceSha256(bytes));
  recordVerificationParse();
  return decodeStrictJson(bytes, { integerOnly: true });
}

export function checkSubmissionCapture({ action, formId }: Pick<SubmissionEvidence, 'action' | 'formId'>,
  { stateId, httpStatus, sha256 }: SubmissionCaptureEvidence, states: States, links: Links,
) {
  const evidence = states.get(stateId);
  if (evidence?.status !== 'verified') return { exitCode: 3, result: { status: 'incomplete', reason: 'capture-unverified', stateId } } as const;
  if (evidence.recordedStatus !== httpStatus || evidence.sha256 !== sha256) {
    return { exitCode: 2, result: { status: 'conflict', reason: 'capture-digest-or-status-mismatch', stateId } } as const;
  }
  const link = links.get(actionKey({ stateId, formId, actionId: action.id }));
  if (link === undefined || link.comparedAfter !== undefined && link.comparedAfter.actionPath !== action.path) {
    return { exitCode: 2, result: { status: 'conflict', reason: 'fixture-action-mismatch', stateId } } as const;
  }
  if (link.status !== 'verified') return { exitCode: 3, result: { status: 'incomplete', reason: 'contract-unverified', stateId } } as const;
}

function checkSubmissionCaptures(saved: SubmissionEvidence, states: States, links: Links) {
  for (const capture of saved.captures) {
    const check = checkSubmissionCapture(saved, capture, states, links);
    if (check !== undefined) return check;
  }
}

export async function inspectSubmissionFixture(root: string, file: string, states: States, links: Links, onInput: InputDigestSink) {
  const saved = readPassedSubmissionReport(await readSubmissionEvidence(root, file, onInput));
  if (saved === undefined) return { exitCode: 1, result: { status: 'failed', reason: 'fixture-did-not-pass' } } as const;
  return checkSubmissionCaptures(saved, states, links) ?? { exitCode: 0, result: { status: 'verified', ...saved } } as const;
}

export async function inspectSubmissionSuite(root: string, file: string, required: readonly RequiredSubmissionScenario[],
  states: States, links: Links, onInput: InputDigestSink, allowV3 = false,
) {
  const scenarios = readPassedSubmissionSuite(await readSubmissionEvidence(root, file, onInput), allowV3);
  if (scenarios === undefined) return { exitCode: 1, result: { status: 'failed', reason: 'suite-did-not-pass' } } as const;
  const byId = new Map(scenarios.map((scenario) => [scenario.id, scenario]));
  for (const { id, formId, actionId, statuses, requireUploadCleanup, requireRejectionCapture } of required) {
    const scenario = byId.get(id);
    if (scenario === undefined) return { exitCode: 3, result: { status: 'incomplete', reason: 'scenario-missing', scenarioId: id } } as const;
    if (scenario.formId !== formId || scenario.action.id !== actionId) {
      return { exitCode: 2, result: { status: 'conflict', reason: 'scenario-action-mismatch', scenarioId: id } } as const;
    }
    if (statuses !== undefined && (statuses.length !== scenario.steps.length ||
        scenario.steps.some(({ httpStatus }, index) => httpStatus !== statuses[index]))) {
      return { exitCode: 2, result: { status: 'conflict', reason: 'scenario-status-mismatch', scenarioId: id } } as const;
    }
    if (requireUploadCleanup === true && scenario.uploadCleanup !== 'verified') {
      return { exitCode: 3, result: { status: 'incomplete', reason: 'upload-cleanup-unverified', scenarioId: id } } as const;
    }
    if (requireRejectionCapture === true && !scenario.captures.some(({ httpStatus }) => submissionRejection(httpStatus) !== undefined)) {
      return { exitCode: 3, result: { status: 'incomplete', reason: 'rejection-capture-missing', scenarioId: id } } as const;
    }
  }
  const checks = scenarios.flatMap((scenario) => {
    const check = checkSubmissionCaptures(scenario, states, links);
    return check === undefined ? [] : [{ ...check, result: { ...check.result, scenarioId: scenario.id } }];
  });
  return checks.find(({ exitCode }) => exitCode === 2) ?? checks[0] ??
    { exitCode: 0, result: { status: 'verified', scenarios } } as const;
}
