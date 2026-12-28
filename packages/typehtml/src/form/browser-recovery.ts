import { focusNativeErrorSummary } from './focus.ts';
import { createFormState, type FormRawValue, type FormState } from './state.ts';
import { decodeRowKey, rowOrderCollection, splitRowAddress } from './row-address.ts';

export interface FormRecoveryOptions {
  /** Collection paths and their submitted key members, e.g. { items: 'rowId' }. */
  readonly rowKeys?: Readonly<Record<string, string>>;
}

export interface FormRecovery {
  /** Calculate a recovery state against the form's current controls, just before applying it. */
  plan(state: FormState): FormState;
  /** Call after the host renders the summary. An optional wrapper must own just this form. */
  focusSummary(root?: HTMLElement, options?: FocusOptions): boolean;
}

export type RecoveryControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
interface ControlState {
  readonly control: RecoveryControl;
  readonly value: FormRawValue;
  readonly checked?: boolean;
  readonly type?: string;
  readonly files?: readonly File[];
  readonly options?: readonly { option: HTMLOptionElement; value: string; selected: boolean; disabled: boolean }[];
}

const excludedInputs = new Set(['button', 'file', 'hidden', 'image', 'password', 'reset', 'submit']);
const collectionMember = /^([^\[]+)\[(0|[1-9]\d*)\]\.(.+)$/;

export function recoveryControls(form: HTMLFormElement, includeFiles = false): RecoveryControl[] {
  return Array.from(formControls(form)).filter((control): control is RecoveryControl =>
    (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)
    && control.name !== '' && !control.matches(':disabled')
    && (!(control instanceof HTMLInputElement && excludedInputs.has(control.type)) || includeFiles && control.type === 'file'));
}

function formControls(form: HTMLFormElement): HTMLFormControlsCollection {
  // HTMLFormElement's named properties can hide the elements getter.
  return Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements')!.get!.call(form);
}

function capture(form: HTMLFormElement, rowKeys: ReadonlyMap<string, string>, complex: boolean) {
  const fields = new Map<string, ControlState[]>();
  const blocked = new Set<string>();
  const keys = new Map<string, Map<string, string[]>>();
  const ordered = new Map<string, Map<string, number>>();
  const stableKeys = new Map<string, number>();
  for (const control of formControls(form)) {
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)
      || !control.name) continue;
    if (control.matches(':disabled')) {
      // A checked disabled radio can be cleared indirectly by enabling a sibling.
      if (complex && control instanceof HTMLInputElement && control.type === 'radio' && control.checked) blocked.add(control.name);
      continue;
    }

    const collectionOrder = rowOrderCollection(control.name);
    if (collectionOrder !== undefined && control instanceof HTMLInputElement && control.type === 'hidden') {
      const order = ordered.get(collectionOrder) ?? new Map<string, number>();
      order.set(control.value, (order.get(control.value) ?? 0) + 1);
      ordered.set(collectionOrder, order);
      continue;
    }

    const address = splitRowAddress(control.name);
    if (address !== undefined && rowKeys.get(address.collection) === address.member) {
      const id = `${address.collection}{${address.token}}`;
      const valid = control instanceof HTMLInputElement && control.type === 'hidden' && decodeRowKey(address.token) === control.value;
      stableKeys.set(id, (stableKeys.get(id) ?? 0) + (valid ? 1 : 2));
      continue;
    }

    const row = collectionMember.exec(control.name);
    if (row !== null && rowKeys.get(row[1]!) === row[3]) {
      const collection = row[1]!;
      const index = row[2]!;
      const group = keys.get(collection) ?? new Map<string, string[]>();
      keys.set(collection, group);
      const values = group.get(index) ?? [];
      group.set(index, values);
      values.push(control instanceof HTMLInputElement && ['hidden', 'text'].includes(control.type) ? control.value : '');
      continue;
    }

    if (complex && control instanceof HTMLInputElement && control.type === 'file') {
      const group = fields.get(control.name) ?? [];
      group.push({ control, value: '', type: control.type, files: Array.from(control.files ?? []) });
      fields.set(control.name, group);
      continue;
    }
    if (control instanceof HTMLInputElement && excludedInputs.has(control.type)) continue;
    const value = control instanceof HTMLSelectElement && control.multiple
      ? Array.from(control.selectedOptions, (option) => option.value) : control.value;
    const checked = control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type) ? control.checked : undefined;
    const group = fields.get(control.name) ?? [];
    const options = complex && control instanceof HTMLSelectElement
      ? Array.from(control.options, option => ({ option, value: option.value, selected: option.selected, disabled: option.matches(':disabled') }))
      : undefined;
    group.push({ control, value, checked, options, type: complex ? control.type : undefined });
    fields.set(control.name, group);
  }

  const rows = new Map<string, string>();
  for (const [collection, group] of keys) {
    const counts = new Map<string, number>();
    for (const values of group.values()) for (const key of values) counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const [index, values] of group) {
      const key = values[0];
      if (values.length === 1 && key && counts.get(key) === 1) rows.set(`${collection}[${index}]`, key);
    }
  }
  for (const name of blocked) fields.delete(name);
  return { fields, rows, ordered, stableKeys };
}

function sameValue(before: FormRawValue, after: FormRawValue): boolean {
  if (typeof before === 'string' || typeof after === 'string') return before === after;
  return before.length === after.length && before.every((value, index) => value === after[index]);
}

/** Capture synchronously for one submission; the host owns rendering and applying recoverable values. */
export function captureFormRecovery(form: HTMLFormElement, options: FormRecoveryOptions = {}): FormRecovery {
  return captureRecovery(form, options, false);
}

export function captureRecovery(form: HTMLFormElement, options: FormRecoveryOptions, complex: boolean): FormRecovery {
  const rowKeys = new Map(Object.entries(options.rowKeys ?? {}));
  const submitted = capture(form, rowKeys, complex);

  return Object.freeze({
    plan(state: FormState): FormState {
      const current = capture(form, rowKeys, complex);
      const unchanged = (name: string) => {
        if (!form.isConnected) return false;
        const before = submitted.fields.get(name);
        const after = current.fields.get(name);
        if (before === undefined || after === undefined || before.length !== after.length) return false;
        const address = splitRowAddress(name);
        if (address !== undefined) {
          const { collection, token } = address;
          if (decodeRowKey(token) === undefined || submitted.ordered.get(collection)?.get(token) !== 1 || current.ordered.get(collection)?.get(token) !== 1) return false;
          if (rowKeys.has(collection)) {
            const id = `${collection}{${token}}`;
            if (submitted.stableKeys.get(id) !== 1 || current.stableKeys.get(id) !== 1) return false;
          }
        } else if (name.includes('[')) {
          const member = collectionMember.exec(name);
          if (member === null) return false;
          const row = `${member[1]}[${member[2]}]`;
          const key = submitted.rows.get(row);
          if (key === undefined || key !== current.rows.get(row)) return false;
        }
        return before.every(({ control, value, checked, type, files, options }, index) => {
          const field = after[index]!;
          if (field.control !== control || field.type !== type || field.checked !== checked || !sameValue(value, field.value)) return false;
          if (files && (files.length !== field.files?.length || files.some((file, i) => field.files?.[i] !== file))) return false;
          return !options || options.length === field.options?.length && options.every((item, i) => {
            const next = field.options?.[i];
            return next?.option === item.option && next.value === item.value && next.selected === item.selected && next.disabled === item.disabled;
          });
        });
      };
      const values: Record<string, FormRawValue> = Object.create(null);
      for (const [name, value] of Object.entries(state.rawValues)) if (unchanged(name) && !current.fields.get(name)?.some(field => field.files)) values[name] = value;
      const issues = state.issues.map((issue) => issue.field === null || unchanged(issue.field) ? issue : { ...issue, field: null });
      return createFormState(values, issues, { locale: state.locale });
    },
    focusSummary(root: HTMLElement = form, options: FocusOptions = {}): boolean {
      if (!form.isConnected) return false;
      if (root !== form) {
        const forms = root.querySelectorAll('form');
        if (forms.length !== 1 || forms[0] !== form) return false;
      }
      return focusNativeErrorSummary({ querySelector: Element.prototype.querySelector.bind(root) }, options);
    },
  });
}
