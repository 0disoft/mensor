export interface FormActionIdentity {
  readonly formId: string;
  readonly actionId: string;
  readonly contractSha256: string;
}

export const ACTION_HEADER_NAMES = Object.freeze(['typehtml-form', 'typehtml-action', 'typehtml-contract'] as const);

export function isActionIdentity(value: unknown): value is FormActionIdentity {
  if (value === null || typeof value !== 'object') return false;
  const identity = value as Partial<FormActionIdentity>;
  const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,79}$/.test(value);
  return id(identity.formId) && id(identity.actionId) && typeof identity.contractSha256 === 'string' && /^[a-f0-9]{64}$/.test(identity.contractSha256);
}

export function readFormActionIdentity(headers: Headers): FormActionIdentity {
  const [form, action, contract] = ACTION_HEADER_NAMES;
  const identity = { formId: headers.get(form), actionId: headers.get(action), contractSha256: headers.get(contract) };
  if (!isActionIdentity(identity)) throw new TypeError('response does not identify its TypeHTML action');
  return identity;
}

export function sameAction(expected: FormActionIdentity, actual: FormActionIdentity): boolean {
  return expected.formId === actual.formId && expected.actionId === actual.actionId && expected.contractSha256 === actual.contractSha256;
}
