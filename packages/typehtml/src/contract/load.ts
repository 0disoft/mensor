import { computeBehaviorSha256 } from './behavior.ts';
import { freezeSnapshot, readContractSnapshot, type ContractSnapshot } from './json-snapshot.ts';
import type { JsonObject, JsonValue } from './strict-json.ts';
import { validateBoundaryContract, validateFormCheck } from './validate.ts';
import type {
  BoundaryContract,
  FormCheck,
  LoadedBoundaryContract,
  LoadedFormCheck,
} from './types.ts';

function asObject(value: JsonValue): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('contract document must be a JSON object');
  }
  return value;
}

export async function loadBoundaryContract(path: string): Promise<LoadedBoundaryContract> {
  return boundaryFromSnapshot(await readContractSnapshot(path));
}

export function boundaryFromSnapshot(snapshot: ContractSnapshot): LoadedBoundaryContract {
  const value = asObject(snapshot.value);
  const contract: BoundaryContract = validateBoundaryContract(value);
  return freezeSnapshot({
    contract,
    value,
    sourceSha256: snapshot.sourceSha256,
    behaviorSha256: computeBehaviorSha256(value),
  });
}

export async function loadFormCheck(path: string): Promise<LoadedFormCheck> {
  return formCheckFromSnapshot(await readContractSnapshot(path));
}

export function formCheckFromSnapshot(snapshot: ContractSnapshot): LoadedFormCheck {
  const value = asObject(snapshot.value);
  const formCheck: FormCheck = validateFormCheck(value);
  return freezeSnapshot({ formCheck, value });
}
