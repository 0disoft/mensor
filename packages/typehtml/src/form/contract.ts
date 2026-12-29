import { canonicalJson } from '../contract/canonical-json.ts';
import { sha256Hex } from '../contract/behavior.ts';
import { compileContractDefinition, finishContractDefinition, type DefinedFormContract, type FormContractDefinition } from './contract-definition.ts';

export { contractAction, FORM_CONTRACT_FORMAT, type CompiledFormAction, type DefinedFormContract,
  type FormActionValidation, type FormContractAction, type FormContractDefinition } from './contract-definition.ts';

function digest(data: unknown) { return sha256Hex(new TextEncoder().encode(canonicalJson(data))); }

export function defineFormContract<const D extends FormContractDefinition>(definition: D): DefinedFormContract<D>;
export function defineFormContract(definition: FormContractDefinition): DefinedFormContract {
  const draft = compileContractDefinition(definition);
  return finishContractDefinition(draft, digest(draft.definition), draft.actions.map(action => ({
    contractSha256: digest(action.behavior), wireSha256: digest(action.wire.definition),
  })));
}
