import type { DefinedSchemaForm } from './schema-form.ts';
import type { FormActionIdentity } from './action-identity.ts';
import type { AnyStandardSchema } from './standard-schema.ts';

export interface BoundActionIdentity extends FormActionIdentity {
  readonly primary: boolean;
  readonly multiple: boolean;
  readonly formNoValidate: boolean;
  readonly nativeUploadRequired?: (name: string) => boolean;
  readonly allowsAction: (target: Pick<DefinedSchemaForm, 'id' | 'path'>) => boolean;
}

const identities = new WeakMap<object, BoundActionIdentity>();
const decodedValidators = new WeakMap<object, AnyStandardSchema>();

export function registerBoundAction(form: DefinedSchemaForm, identity: BoundActionIdentity, decodedValidator?: AnyStandardSchema): void {
  identities.set(form, Object.freeze(identity));
  if (decodedValidator !== undefined) decodedValidators.set(form, decodedValidator);
}
export function boundAction(form: object): BoundActionIdentity | undefined { return identities.get(form); }
export function decodedActionValidator(form: DefinedSchemaForm): AnyStandardSchema | undefined { return decodedValidators.get(form); }
