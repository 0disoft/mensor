import type { DoctorBindingConfig } from '../doctor/types.ts';
import { validateFormAddress } from './form-options.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { boundAction } from './contract-runtime.ts';
import { ACTION_FIELD } from './action-selector.ts';

export type NativeFormActionTarget = Pick<DefinedSchemaForm, 'id' | 'path' | 'multipart' | 'protocol'>;
export type NativeFormAction = Readonly<{
  form: NativeFormActionTarget;
  label: string;
  /** Skip browser constraint validation for this button. Server validation still applies. */
  formNoValidate?: boolean;
}>;

export interface NativeFormActionOptions extends Partial<Pick<DoctorBindingConfig, 'required' | 'constraintMismatchSeverity'>> {
  readonly additionalActions?: readonly NativeFormAction[];
}

export interface NativeFormActions {
  readonly viewOptions: Readonly<{ additionalActions: readonly NativeFormAction[] }>;
  readonly binding: DoctorBindingConfig;
}

/** Button attributes for a custom layout, using the same selection protocol as the native renderer. */
export function getNativeSubmitterProps(primary: NativeFormActionTarget, additional?: NativeFormAction) {
  const identity = boundAction(primary);
  if (additional === undefined) return {
    type: 'submit' as const,
    ...(identity?.multiple ? { name: ACTION_FIELD, value: identity.actionId } : {}),
    formnovalidate: identity?.formNoValidate,
  };
  validateNativeFormActions(primary, [additional]);
  const { form, formNoValidate } = additional;
  return {
    type: 'submit' as const, formaction: form.path, formmethod: 'post' as const,
    formenctype: form.multipart === undefined ? 'application/x-www-form-urlencoded' : 'multipart/form-data',
    formnovalidate: formNoValidate,
    ...(identity === undefined ? {} : { name: ACTION_FIELD, value: form.id }),
  };
}

export function validateNativeFormActions(primary: NativeFormActionTarget, additional: readonly NativeFormAction[]): void {
  if (additional.length > 7) throw new TypeError('a form supports at most seven additional actions');
  const paths = new Set([primary.path]);
  const ids = new Set([primary.id]);
  const canonical = boundAction(primary);
  for (const { form: target, formNoValidate } of additional) {
    validateFormAddress(target);
    if (ids.has(target.id) || (paths.has(target.path) && !canonical?.allowsAction(target))) throw new TypeError('native form actions must have distinct paths and IDs');
    if (target.protocol?.requestKey !== primary.protocol?.requestKey) throw new TypeError('native actions sharing a form must agree on request-key fields');
    if (formNoValidate !== undefined && typeof formNoValidate !== 'boolean') throw new TypeError('formNoValidate must be a boolean');
    paths.add(target.path);
    ids.add(target.id);
  }
}

export function snapshotNativeAction({ id, path, multipart, protocol }: NativeFormActionTarget): NativeFormActionTarget {
  return Object.freeze({ id, path, multipart, protocol: protocol === undefined ? undefined : Object.freeze({ ...protocol }) });
}

/** Build native view options and an explicit Doctor binding for the same rendered form. */
export function defineNativeFormActions(primary: NativeFormActionTarget, options: NativeFormActionOptions = {}): NativeFormActions {
  validateFormAddress(primary);
  const additional = options.additionalActions ?? [];
  validateNativeFormActions(primary, additional);
  const additionalActions = Object.freeze(additional.map(({ form, label, formNoValidate }) =>
    Object.freeze({ form: snapshotNativeAction(form), label, formNoValidate })));
  const binding: DoctorBindingConfig = Object.freeze({
    formId: primary.id,
    actionId: primary.id,
    ...(additionalActions.length === 0 ? {} : { additionalActionIds: Object.freeze(additionalActions.map(({ form }) => form.id)) }),
    required: options.required ?? true,
    constraintMismatchSeverity: options.constraintMismatchSeverity ?? 'warning',
    submitterPolicy: 'enumerate-native',
  });
  return Object.freeze({ viewOptions: Object.freeze({ additionalActions }), binding });
}
