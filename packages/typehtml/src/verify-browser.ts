import type { InputDigestSink } from './contract/behavior.ts';
import type { DoctorStateEvidence } from './doctor/types.ts';
import { readBrowserSubmissionReport } from './testing/browser-report.ts';
import { browserScenarioKey, readBrowserSubmissionMatrix, readBrowserSubmissionPairs, type BrowserEvidenceEngine, type BrowserSubmissionPair } from './testing/browser-pair-report.ts';
import { checkSubmissionCapture, readSubmissionEvidence } from './verify-submission.ts';
import { actionKey, type ContractLinkResult } from './verify-links.ts';
import { sameAction } from './form/action-identity.ts';
import { fingerprint, type VerificationCheckpoint } from './verify-checkpoint.ts';

export type RequiredBrowserScenario = Readonly<{
  readonly id: string;
  readonly engine?: BrowserEvidenceEngine;
  readonly formId: string;
  readonly actionId: string;
  readonly captureStateIds: readonly string[];
}> & (Readonly<{ statuses: readonly number[] }> | Readonly<{ location: string }>);

export interface RequiredBrowserEvidence {
  readonly path: string;
  readonly profile: 'v1' | 'v2' | 'v3' | 'v4';
  readonly required: readonly RequiredBrowserScenario[];
  readonly matrix: boolean;
  readonly details: boolean;
}

type ScenarioProblem = Readonly<{ exitCode: 2 | 3; result: {
  status: 'conflict' | 'incomplete'; reason: string; scenarioId: string; engine?: BrowserEvidenceEngine; stateId?: string;
} }>;

export async function inspectBrowserEvidence(root: string, { path, profile, required, matrix, details }: RequiredBrowserEvidence,
  states: ReadonlyMap<string | null, DoctorStateEvidence['capture']>, paths: ReadonlyMap<string, string>,
  links: ReadonlyMap<string, ContractLinkResult>, onInput: InputDigestSink, checkpoint?: VerificationCheckpoint,
  artifactPaths?: ReadonlyMap<string, string>,
) {
  const diagnostics = (checks?: readonly (ScenarioProblem | undefined)[]) => details ? {
    scenarioDiagnostics: required.map(({ id, engine, formId, actionId }, index) => {
      const problem = checks?.[index]?.result;
      const reason = checks === undefined ? 'browser-evidence-missing' : problem?.reason;
      const stateId = problem?.stateId;
      return { id, formId, actionId, ...(engine === undefined ? {} : { engine }),
        status: checks === undefined ? 'incomplete' as const : problem?.status ?? 'verified' as const,
        ...(reason === undefined ? {} : { reason }), path: stateId === undefined ? path : artifactPaths?.get(stateId) ?? path,
        ...(stateId === undefined ? {} : { stateId }),
      };
    }),
  } : {};
  let value;
  try { value = await readSubmissionEvidence(root, path, onInput); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { exitCode: 3, result: { status: 'incomplete', reason: 'browser-evidence-missing', ...diagnostics() } } as const;
    }
    throw error;
  }
  const byId = new Map<string, BrowserSubmissionPair | ReturnType<typeof readBrowserSubmissionReport>[number]>();
  if (matrix) {
    for (const { engine, scenarios } of readBrowserSubmissionMatrix(value)) {
      for (const scenario of scenarios) byId.set(browserScenarioKey(scenario.id, engine), scenario);
    }
  } else {
    const scenarios = profile === 'v3' || profile === 'v4' ? readBrowserSubmissionPairs(value, profile) : readBrowserSubmissionReport(value, profile);
    for (const scenario of scenarios) byId.set(scenario.id, scenario);
  }
  const checks = required.map((rule): ScenarioProblem | undefined => {
    const { id, engine, formId, actionId, captureStateIds } = rule;
    const key = browserScenarioKey(id, engine);
    const scope = engine === undefined ? {} : { engine };
    const scenario = byId.get(key);
    if (scenario === undefined) return { exitCode: 3, result: { status: 'incomplete', reason: 'scenario-missing', scenarioId: id, ...scope } } as const;
    const digest = profile !== 'v4' || checkpoint === undefined ? undefined :
      fingerprint([rule, scenario, captureStateIds.map(stateId => {
        const link = links.get(actionKey({ stateId, formId, actionId }));
        const state = states.get(stateId);
        return [paths.get(stateId), state?.status, state?.sha256, state?.recordedStatus, link?.status,
          link?.comparedAfter?.actionPath, link?.doctor?.formId, link?.doctor?.source.behaviorSha256];
      })]);
    if (digest !== undefined && checkpoint?.checkScenario(key, digest)) return;
    const conflict = (reason: string, stateId?: string) => ({ exitCode: 2, result: {
      status: 'conflict', reason, scenarioId: id, ...scope, ...(stateId === undefined ? {} : { stateId }),
    } } as const);
    const posts = 'native' in scenario ? [scenario.native.invalid, scenario.native.success, scenario.enhanced.invalid, scenario.enhanced.success]
      : scenario.steps.filter(({ method }) => method === 'POST');
    if (scenario.formId !== formId || scenario.action.id !== actionId || posts.some(({ path }) => path !== scenario.action.path)) {
      return conflict('browser-action-mismatch');
    }
    let selectedCaptures;
    if ('native' in scenario && 'location' in rule) {
      const { native, enhanced, hostObservations } = scenario;
      if (native.success.location !== rule.location || enhanced.success.location !== rule.location) return conflict('browser-destination-mismatch');
      if (native.initial.path !== enhanced.initial.path || enhanced.initial.path !== enhanced.invalid.dom.path) return conflict('browser-document-path-mismatch');
      const { enhancedSummaryFocused, ...counts } = hostObservations;
      if (Object.values(counts).some((count) => count !== 1)) return conflict('browser-post-count-mismatch');
      if (!enhancedSummaryFocused) return conflict('browser-summary-focus-missing');
      if (profile === 'v4') {
        const identity = links.get(actionKey({ stateId: captureStateIds[0]!, formId, actionId }))?.doctor;
        if (identity?.formId !== formId || scenario.observedActions === undefined ||
          Object.values(scenario.observedActions).some(observed => !sameAction({ formId, actionId, contractSha256: identity.source.behaviorSha256 }, observed))) {
          return conflict('browser-contract-action-mismatch');
        }
      }
      selectedCaptures = [native.initial, native.invalid, enhanced.initial, enhanced.invalid.dom];
    } else if ('steps' in scenario && 'statuses' in rule) {
      if (scenario.steps.length !== rule.statuses.length || scenario.steps.some(({ httpStatus }, index) => httpStatus !== rule.statuses[index])) {
        return conflict('browser-status-sequence-mismatch');
      }
      selectedCaptures = scenario.captures;
    } else {
      return conflict('browser-profile-mismatch');
    }
    if (selectedCaptures.length !== captureStateIds.length || selectedCaptures.some(({ stateId }, index) => stateId !== captureStateIds[index])) {
      return conflict('browser-state-selection-mismatch');
    }
    const captures = selectedCaptures.map((capture) => {
      const check = checkSubmissionCapture(scenario, capture, states, links);
      if (check !== undefined) return { ...check, result: { ...check.result, scenarioId: id, ...scope } };
      if (paths.get(capture.stateId) !== capture.path) return conflict('browser-capture-path-mismatch', capture.stateId);
    });
    const problem = captures.find((check) => check?.exitCode === 2) ?? captures.find((check) => check !== undefined);
    if (problem === undefined && digest !== undefined) checkpoint?.recordScenario(key, digest);
    return problem;
  });
  const problem = checks.find((check) => check?.exitCode === 2) ?? checks.find((check) => check !== undefined);
  const summary = diagnostics(checks);
  if (problem !== undefined) return { ...problem, result: { ...problem.result, ...summary } };
  return { exitCode: 0, result: { status: 'verified', ...summary, scenarios: required.map(({ id, engine }) => {
      const scenario = byId.get(browserScenarioKey(id, engine))!;
      return engine === undefined ? scenario : { ...scenario, engine };
    }) } } as const;
}
