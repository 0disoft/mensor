import type { InputDigest } from './contract/behavior.ts';
import type { inspectFormComparison } from './contract/form-diff.ts';
import type { VerifiedProjection } from './doctor/config.ts';
import type { DoctorActionEvidenceKey, DoctorEvidenceReport } from './doctor/types.ts';
import type { GenerationEvidence } from './generate.ts';
import { projectionKey } from './form/contract-projection.ts';

export type VerifyStepKey = string | number;
export type ContractLink = DoctorActionEvidenceKey & Readonly<{ generation: VerifyStepKey; comparison: VerifyStepKey }>;
export type ComparedContract = Awaited<ReturnType<typeof inspectFormComparison>>['after'];
export type ContractLinkResult = DoctorActionEvidenceKey & {
  readonly generation?: VerifyStepKey;
  readonly comparison?: VerifyStepKey;
  readonly status: 'verified' | 'conflict' | 'incomplete';
  readonly reason?: string;
  readonly generatedSource?: InputDigest;
  readonly comparedAfter?: ComparedContract;
  readonly doctor?: VerifiedProjection;
};

export function actionKey({ stateId, formId, actionId }: DoctorActionEvidenceKey): string {
  return JSON.stringify([stateId, formId, actionId]);
}


function sameFile(left: InputDigest, right: InputDigest): boolean {
  return left.path === right.path && left.sha256 === right.sha256;
}

export function verifyLinks(
  links: readonly ContractLink[], selectedStates: readonly string[], report: DoctorEvidenceReport,
  generations: ReadonlyMap<VerifyStepKey, GenerationEvidence>, comparisons: ReadonlyMap<VerifyStepKey, ComparedContract>,
  projections: ReadonlyMap<string, VerifiedProjection>,
  canonical = false,
): ContractLinkResult[] {
  const states = new Map(report.states.map(({ stateId, capture }) => [stateId, capture]));
  const selected = new Set(selectedStates);
  const actions = new Map<string, DoctorActionEvidenceKey & { verified: boolean }>();
  for (const { stateId, formId, actionId, status } of report.actionCoverage) {
    if (stateId === null || !selected.has(stateId)) continue;
    const action = { stateId, formId, actionId };
    const key = actionKey(action);
    const previous = actions.get(key);
    actions.set(key, { ...action, verified: status === 'verified' && (previous?.verified ?? true) });
  }
  const results = links.map((link): ContractLinkResult => {
    const generated = generations.get(link.generation);
    const compared = comparisons.get(link.comparison);
    const doctor = projections.get(projectionKey(link.formId, link.actionId)) ?? (canonical ? undefined : projections.get(link.actionId));
    const evidence = { ...link, ...(generated === undefined ? {} : { generatedSource: generated.source }),
      ...(compared === undefined ? {} : { comparedAfter: compared }), ...(doctor === undefined ? {} : { doctor }) };
    const conflict = (reason: string): ContractLinkResult => ({ ...evidence, status: 'conflict', reason });
    const incomplete = (reason: string): ContractLinkResult => ({ ...evidence, status: 'incomplete', reason });

    if (generated === undefined) return incomplete('generation-unavailable');
    if (compared === undefined) return incomplete('comparison-unavailable');
    if (compared.actionId !== link.actionId) return conflict('comparison-action-mismatch');
    if (canonical && (compared.formId !== link.formId || doctor?.formId !== link.formId)) return conflict('canonical-form-mismatch');
    if (!sameFile(generated.source, compared)) return conflict('comparison-source-mismatch');
    const state = states.get(link.stateId);
    if (state === undefined) return incomplete('state-missing');
    if (state === null || state.status !== 'verified') return incomplete('capture-unverified');
    const action = actions.get(actionKey(link));
    if (action === undefined) return incomplete('action-missing');
    if (doctor === undefined) return incomplete('projection-unverified');
    if (!sameFile(generated.source, doctor.source)) return conflict('doctor-source-mismatch');
    if (compared.behaviorSha256 !== doctor.source.behaviorSha256 || compared.actionPath !== doctor.actionPath) {
      return conflict('doctor-contract-mismatch');
    }
    if (generated.projections.length === 0) return incomplete('generated-projection-unavailable');
    if (!generated.projections.some(({ sha256 }) => sha256 === doctor.projection.sha256)) return conflict('doctor-projection-mismatch');
    if (!action.verified) return incomplete('action-unverified');
    return { ...evidence, status: 'verified' };
  });
  const linked = new Set(links.map(actionKey));
  for (const [key, { stateId, formId, actionId }] of actions) if (!linked.has(key)) {
    results.push({ stateId, formId, actionId, status: 'conflict', reason: 'unlinked-action' });
  }
  return results;
}
