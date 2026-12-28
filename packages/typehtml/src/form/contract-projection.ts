import { canonicalJson } from '../contract/canonical-json.ts';
import type { ContractSnapshot } from '../contract/json-snapshot.ts';
import type { ProjectionOptions } from '../contract/project.ts';
import { isActionIdentity, type FormActionIdentity } from './action-identity.ts';
import { contractAction, defineFormContract, FORM_CONTRACT_FORMAT, type DefinedFormContract, type FormContractDefinition } from './contract.ts';
import { projectWireForm, validateRichFormCheck, type RichFormCheck } from './wire-manifest.ts';

export const FORM_CONTRACT_PROJECTION_FORMAT = 'typehtml-form-check/2';
export const contractProjectionFile = (actionId: string) => `action-${actionId}.form-check.generated.json`;
export const projectionKey = (formId: string | undefined, actionId: string) => formId === undefined ? actionId : JSON.stringify([formId, actionId]);

interface ProjectionIdentity extends FormActionIdentity {
  readonly primaryActionId: string;
  readonly actionIds: readonly string[];
  readonly formSha256: string;
}

interface ContractProjection {
  readonly format: typeof FORM_CONTRACT_PROJECTION_FORMAT;
  readonly identity: ProjectionIdentity;
  readonly wire: RichFormCheck;
}

const projections = new WeakMap<RichFormCheck, ContractProjection>();
const contracts = new WeakMap<ContractSnapshot, DefinedFormContract>();

export function contractFromSnapshot(snapshot: ContractSnapshot): DefinedFormContract {
  const existing = contracts.get(snapshot);
  if (existing !== undefined) return existing;
  if (snapshot.format !== FORM_CONTRACT_FORMAT) throw new TypeError('expected a typehtml-form/2 contract');
  const parsed = defineFormContract(snapshot.value as unknown as FormContractDefinition);
  contracts.set(snapshot, parsed);
  return parsed;
}

export function projectContractAction(contract: DefinedFormContract, actionId: string, options: ProjectionOptions): ContractProjection {
  const { formId, contractSha256, wire } = contractAction(contract, actionId);
  return { format: FORM_CONTRACT_PROJECTION_FORMAT,
    identity: { formId, actionId, contractSha256, formSha256: contract.behaviorSha256, primaryActionId: contract.definition.primaryActionId, actionIds: Object.keys(contract.actions) },
    wire: projectWireForm(wire, options),
  };
}

export function loadContractProjection(snapshot: ContractSnapshot): RichFormCheck {
  const value = snapshot.value;
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value.format !== FORM_CONTRACT_PROJECTION_FORMAT || Object.keys(value).length !== 3) throw new TypeError('invalid v2 form projection');
  const { identity } = value;
  if (identity === null || typeof identity !== 'object' || Array.isArray(identity) || !isActionIdentity(identity) || Object.keys(identity).length !== 6 ||
      typeof identity.primaryActionId !== 'string' || !Array.isArray(identity.actionIds) || !identity.actionIds.every(id => typeof id === 'string') || typeof identity.formSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(identity.formSha256)) throw new TypeError('invalid v2 projection identity');
  const wire = validateRichFormCheck(value.wire);
  if (wire.action.id !== identity.actionId) throw new TypeError('projection action does not match its wire declaration');
  const { formId, actionId, contractSha256, primaryActionId, actionIds, formSha256 } = identity;
  projections.set(wire, { format: FORM_CONTRACT_PROJECTION_FORMAT, identity: Object.freeze({ formId, actionId, contractSha256, primaryActionId, actionIds: Object.freeze(actionIds), formSha256 }), wire });
  return wire;
}

export function projectionIdentity(check: RichFormCheck): ProjectionIdentity | undefined { return projections.get(check)?.identity; }

export function verifyContractProjection(check: RichFormCheck, snapshot: ContractSnapshot): void {
  const stored = projections.get(check);
  if (stored === undefined) throw new TypeError('expected a v2 form projection');
  const expected = projectContractAction(contractFromSnapshot(snapshot), check.action.id, {
    sourcePath: check.source.path, sourceSha256: snapshot.sourceSha256, generator: check.source.generator,
  });
  if (canonicalJson(expected) !== canonicalJson(stored)) throw new TypeError('v2 form projection does not match its authoritative source');
}
