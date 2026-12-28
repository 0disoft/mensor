import { canonicalJson } from '../contract/canonical-json.ts';
import { decodeStrictJson } from '../contract/strict-json-data.ts';
import { validateObjectSchema } from '../contract/schema-validation.ts';
import type { ObjectSchema } from '../contract/types.ts';
import { validateFormAddress } from './form-options.ts';
import { compileWireDefinition, finishWireDefinition, wireAtAddress, type DefinedWireForm, type WireFormDefinition } from './wire-definition.ts';
import type { FormActionIdentity } from './action-identity.ts';
import { compileActionValidation, type ActionCollections, type ActionFields, type ActionUploads, type FormActionValidation } from './contract-validation.ts';

export type { FormActionValidation } from './contract-validation.ts';

export const FORM_CONTRACT_FORMAT = 'typehtml-form/2';

export interface FormContractAction {
  readonly path: string;
  readonly label: string;
  readonly formNoValidate?: boolean;
  readonly validation?: FormActionValidation;
  readonly output: 'opaque' | ObjectSchema;
}

export interface FormContractDefinition extends Omit<WireFormDefinition, 'id' | 'path' | 'format'> {
  readonly format: typeof FORM_CONTRACT_FORMAT;
  readonly formId: string;
  readonly primaryActionId: string;
  readonly actions: Readonly<Record<string, FormContractAction>>;
}

export interface CompiledFormAction<Action extends FormContractAction = FormContractAction, Wire extends DefinedWireForm = DefinedWireForm> extends FormActionIdentity {
  readonly declaration: Action;
  readonly wire: Wire;
}

type ContractWire<D extends FormContractDefinition, K extends keyof D['actions']> = DefinedWireForm<
  ActionFields<D['fields'], D['actions'][K]>, ActionCollections<NonNullable<D['collections']>, D['actions'][K]>, ActionUploads<NonNullable<D['uploads']>, D['actions'][K]>
>;
export interface DefinedFormContract<D extends FormContractDefinition = FormContractDefinition> {
  readonly definition: D;
  readonly behaviorSha256: string;
  readonly actions: { readonly [K in keyof D['actions']]: CompiledFormAction<D['actions'][K], ContractWire<D, K>> };
}

const compiled = new WeakSet<object>();

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertKeys(value: unknown, keys: readonly string[], name: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new TypeError(`invalid ${name}`);
}

interface CompiledActionData {
  readonly actionId: string;
  readonly wire: ReturnType<typeof compileWireDefinition>;
  readonly declaration: FormContractAction;
  readonly behavior: Readonly<Record<string, unknown>>;
}

function validationKey({ fields, collections, uploads }: Pick<WireFormDefinition, 'fields' | 'collections' | 'uploads'>): string {
  return canonicalJson({ fields, ...(uploads === undefined ? {} : { uploads }), ...(collections === undefined ? {} : { collections }) });
}

export function compileContractDefinition(definition: unknown) {
  const data = decodeStrictJson(canonicalJson(definition), { integerOnly: true }) as unknown as FormContractDefinition;
  assertKeys(data, ['format', 'formId', 'primaryActionId', 'actions', 'fields', 'collections', 'uploads', 'multipart', 'limits', 'protocol'], 'form contract');
  const { format, formId, primaryActionId, actions, ...transport } = data;
  if (format !== FORM_CONTRACT_FORMAT) throw new TypeError('unsupported form contract format');
  validateFormAddress({ id: formId, path: '/' });
  if (formId.length > 80 || actions === null || typeof actions !== 'object' || Array.isArray(actions) || !Object.hasOwn(actions, primaryActionId)) throw new TypeError('expected a declared primary action');
  const actionEntries = Object.entries(actions);
  if (actionEntries.length > 8) throw new TypeError('a form supports at most eight actions');
  const normalizedActions: Record<string, FormContractAction> = Object.create(null);
  const compiledActions: CompiledActionData[] = [];
  const names = new Set<string>();
  const sharedOptions = {
    ...transport,
    ...(Object.keys(transport.collections ?? {}).length === 0 ? {} : { limits: { maxKeyBytes: 512, ...transport.limits } }),
  };
  let sharedWire: ReturnType<typeof compileWireDefinition> | undefined;
  let validationWires: Map<string, ReturnType<typeof compileWireDefinition>> | undefined;
  for (const [actionId, action] of actionEntries) {
    assertKeys(action, ['path', 'label', 'formNoValidate', 'output', 'validation'], 'form action');
    validateFormAddress({ id: actionId, path: action.path });
    if (actionId.length > 80 || names.has(actionId.toLowerCase())) throw new TypeError('form actions must have distinct case-insensitive IDs');
    if (typeof action.label !== 'string' || action.label.trim() === '' || (action.formNoValidate !== undefined && typeof action.formNoValidate !== 'boolean')) throw new TypeError('invalid form action appearance');
    names.add(actionId.toLowerCase());
    const output = action.output === 'opaque' ? 'opaque' as const : validateObjectSchema(action.output, '/actions/output');
    const baseWire = sharedWire ??= compileWireDefinition({ ...sharedOptions, id: actionId, path: action.path });
    const validation = action.validation === undefined ? undefined : compileActionValidation(action.validation, baseWire.definition, actionId !== primaryActionId);
    const declaration = freeze({ path: action.path, label: action.label, ...(action.formNoValidate === undefined ? {} : { formNoValidate: action.formNoValidate }),
      output, ...(validation === undefined ? {} : { validation: validation.declaration }),
    });
    let wire = baseWire;
    if (validation !== undefined) {
      if (actionEntries.length === 1) {
        wire = compileWireDefinition({ ...sharedOptions, ...validation.transport, id: actionId, path: action.path });
      } else {
        // Only the effective input declarations can differ within one contract.
        validationWires ??= new Map([[validationKey(baseWire.definition), baseWire]]);
        const key = validationKey(validation.transport);
        const cached = validationWires.get(key);
        if (cached === undefined) {
          wire = compileWireDefinition({ ...sharedOptions, ...validation.transport, id: actionId, path: action.path });
          validationWires.set(key, wire);
        } else {
          wire = cached;
        }
      }
    }
    wire = wireAtAddress(wire, actionId, action.path);
    const behavior = { format, formId, primaryActionId, wire: wire.definition, output: declaration.output, formNoValidate: declaration.formNoValidate === true };
    normalizedActions[actionId] = declaration;
    compiledActions.push({ actionId, wire, declaration, behavior });
  }
  const { format: _format, id: _id, path: _path, ...normalizedTransport } = sharedWire!.definition;
  const normalized = freeze({ format, formId, primaryActionId, actions: normalizedActions, ...normalizedTransport });
  return { definition: normalized, actions: compiledActions };
}

export function finishContractDefinition(
  draft: ReturnType<typeof compileContractDefinition>,
  behaviorSha256: string,
  actionDigests: readonly Readonly<{ contractSha256: string; wireSha256: string }>[],
): DefinedFormContract {
  const actions: Record<string, CompiledFormAction> = Object.create(null);
  for (const [index, { actionId, declaration, wire }] of draft.actions.entries()) {
    const { contractSha256, wireSha256 } = actionDigests[index]!;
    actions[actionId] = Object.freeze({
      formId: draft.definition.formId, actionId, contractSha256, wire: finishWireDefinition(wire, wireSha256), declaration,
    });
  }
  const contract = Object.freeze({ definition: draft.definition, behaviorSha256, actions: Object.freeze(actions) });
  compiled.add(contract);
  return contract;
}

export function contractAction<const D extends FormContractDefinition, K extends Extract<keyof D['actions'], string>>(contract: DefinedFormContract<D>, actionId: K): DefinedFormContract<D>['actions'][K] {
  if (!compiled.has(contract) || !Object.hasOwn(contract.actions, actionId)) throw new TypeError('unknown form contract action');
  return contract.actions[actionId];
}
