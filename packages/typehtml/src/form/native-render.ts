import { getFormProps, getOptionProps, renderAttributes, type FieldControl, type HtmlAttributes } from './attributes.ts';
import { escapeHtml } from '../render/html-escape.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { getSchemaFieldId, getSchemaFieldProps } from './schema-field-props.ts';
import { createFormState, renderErrorSummary, renderFieldErrors, type FormState } from './state.ts';
import { getActiveTransportFields, getActiveTransportRows, getPreparedFormTransport, resolveTransportField } from './transport.ts';
import { getNativeSubmitterProps, validateNativeFormActions, type NativeFormAction } from './native-actions.ts';
import { prepareNativeCollectionRows, type NativeCollectionKeyInput, type NativeCollectionRows } from './native-rows.ts';
import { boundAction } from './contract-runtime.ts';
import { renderKeyedRows } from './keyed-transport.ts';

export { focusNativeErrorSummary } from './focus.ts';

export interface NativeChoice { readonly value: string; readonly label?: string; readonly disabled?: boolean }
export interface NativeFieldOptions {
  readonly label?: string;
  readonly hint?: string;
  readonly id?: string;
  readonly control?: FieldControl;
  readonly choices?: readonly NativeChoice[];
}
export interface NativeFieldsOptions {
  /** Explicit concrete names may include bounded collection rows; callers own row keys. */
  readonly names?: readonly string[];
  readonly fields?: Readonly<Record<string, NativeFieldOptions>>;
  /** Invalid fallback omits optional scalar values which were never submitted. */
  readonly mode?: 'initial' | 'invalid';
}
export interface NativeFormOptions extends NativeFieldsOptions {
  readonly state?: FormState;
  readonly collectionRows?: NativeCollectionRows;
  /** Localized file-picker message for an opted-in collection view on a 422. */
  readonly fileReselectHint?: string;
  readonly requestKey?: string;
  readonly submitLabel?: string;
  readonly summaryTitle?: string;
  readonly summaryId?: string;
  readonly summaryAutofocus?: boolean;
  /** Fixed same-origin form actions. The primary button remains first in document order. */
  readonly additionalActions?: readonly NativeFormAction[];
}

function textarea(props: HtmlAttributes, value: string): string {
  const { type: _type, value: _value, checked: _checked, ...attributes } = props;
  // HTML removes exactly one LF immediately after the start tag.
  return `<textarea${renderAttributes(attributes)}>\n${escapeHtml(value)}</textarea>`;
}

/** Shared initial/422 field markup. Text, labels, hints, attributes, and choice labels are escaped. */
export function renderNativeField(
  form: DefinedSchemaForm, name: string, state: FormState = createFormState({}, []), options: NativeFieldOptions = {},
): string {
  return renderField(form, name, state, options);
}

function renderField(form: DefinedSchemaForm, name: string, state: FormState, options: NativeFieldOptions = {}, autofocus?: boolean, wireName?: string): string {
  const normalized = resolveTransportField(getPreparedFormTransport(form.fields, form.collections), name);
  const upload = Object.hasOwn(form.uploads, name);
  if (normalized === null && !upload) throw new TypeError(`unknown form field: ${name}`);
  const id = options.id ?? getSchemaFieldId(form, name, state);
  const label = options.label ?? name;
  const raw = state.rawValues[name];
  const hasErrors = (state.fieldErrors[name]?.length ?? 0) > 0;
  const describedBy = [options.hint === undefined ? undefined : `${id}-hint`, hasErrors ? `${id}-error` : undefined].filter(Boolean).join(' ') || undefined;
  const hint = options.hint === undefined ? '' : `<span id="${escapeHtml(id)}-hint">${escapeHtml(options.hint)}</span>`;
  const errors = renderFieldErrors(state, name, `${id}-error`);
  const wrap = (markup: string) => `<p><label for="${escapeHtml(id)}">${escapeHtml(label)}</label>${markup}${hint}${errors}</p>`;
  const group = (markup: string, empty = false) => `<fieldset${renderAttributes({ id: empty ? id : `${id}-group`, tabindex: empty ? -1 : undefined, autofocus: empty && autofocus || undefined, 'aria-describedby': describedBy })}><legend>${escapeHtml(label)}</legend>${markup}${hint}${errors}</fieldset>`;

  if (upload) {
    if (options.choices !== undefined) throw new TypeError('file controls cannot have choices');
    return wrap(`<input${renderAttributes({ ...getSchemaFieldProps(form, name, { state, id, control: options.control, describedBy }), 'aria-describedby': describedBy, autofocus })}>`);
  }
  const field = normalized!.declaration;
  const item = field.type === 'array' ? field.items : field;
  const control = options.control ?? field.control ?? (item.type === 'boolean' ? 'checkbox' : 'text');
  if (!['text', 'number', 'textarea', 'select', 'checkbox', 'radio'].includes(control)) throw new TypeError('unsupported field control');
  if (field.type !== 'array' && item.type === 'boolean' && !['checkbox', 'select'].includes(control)) throw new TypeError('scalar boolean controls require checkbox or an explicit falseValue select');
  if (field.type !== 'array' && item.type === 'boolean' && control === 'select' && item.falseValue === undefined) throw new TypeError('boolean select controls require an explicit falseValue');
  const props = (kind = control, controlId = id, optionValue?: string, fieldState = state): HtmlAttributes => Object.freeze({
    ...getSchemaFieldProps(form, name, { state: fieldState, control: kind, id: controlId, optionValue }), 'aria-describedby': describedBy,
    ...(wireName === undefined ? {} : { name: wireName }),
    autofocus: controlId === id ? autofocus : undefined,
  });
  const choices: NativeChoice[] = options.choices === undefined
    ? 'enum' in item && item.enum !== undefined ? [...new Set(item.enum.map(String))].map((value) => ({ value })) : []
    : options.choices.map((choice) => ({ ...choice }));
  const choiceValues = new Set<string>();
  for (const choice of choices) {
    if (typeof choice.value !== 'string' || choice.label !== undefined && typeof choice.label !== 'string') throw new TypeError('choice values and labels must be strings');
    if (choiceValues.has(choice.value)) throw new TypeError('choice values must be unique');
    choiceValues.add(choice.value);
  }

  if (field.type === 'array') {
    const values = typeof raw === 'string' ? [raw] : raw ?? [];
    const selected = new Set(values);
    const successfulChoices = choices.filter((choice) => !choice.disabled && selected.has(choice.value));
    // Native choice controls submit in document order and cannot repeat an equal value.
    const representable = values.length === selected.size && successfulChoices.length === values.length && successfulChoices.every((choice, index) => choice.value === values[index]);
    if (choices.length > 0 && representable && control === 'select') {
      const { value: _value, type: _type, checked: _checked, ...attributes } = props('select');
      return wrap(`<select${renderAttributes({ ...attributes, multiple: true })}>${choices.map((choice) => `<option${renderAttributes({ value: choice.value, selected: selected.has(choice.value), disabled: choice.disabled })}>${escapeHtml(choice.label ?? choice.value)}</option>`).join('')}</select>`);
    }
    if (choices.length > 0 && representable && control === 'checkbox') {
      const choiceState = { ...state, rawValues: {} };
      return group(choices.map((choice, index) => {
        const controlId = index === 0 ? id : `${id}-${index}`;
        return `<label for="${escapeHtml(controlId)}"><input${renderAttributes({ ...props('checkbox', controlId, choice.value, choiceState), checked: selected.has(choice.value), disabled: choice.disabled })}>${escapeHtml(choice.label ?? choice.value)}</label>`;
      }).join(''));
    }
    // Fall back to ordered controls whenever a choice set would discard/reorder submitted values.
    const visible = values.length === 0 && (field.required || (field.minItems ?? 0) > 0) ? [''] : values;
    return group(visible.map((value, index) => {
      const controlId = index === 0 ? id : `${id}-${index}`;
      const attributes = { ...props('text', controlId), value };
      const input = /[\r\n]/.test(value) ? textarea(attributes, value) : `<input${renderAttributes(attributes)}>`;
      return `<label for="${escapeHtml(controlId)}">${escapeHtml(label)} ${index + 1}</label>${input}`;
    }).join(''), visible.length === 0);
  }

  // A selected disabled option/radio is omitted by native submission. Preserve the rejected
  // scalar in an editable text control, as the repeated-field fallback already does.
  const selectedScalar = typeof raw === 'string' ? raw : item.type === 'boolean' ? item.falseValue : item.const === undefined ? undefined : String(item.const);
  if ((['select', 'radio'].includes(control) || item.type === 'boolean' && item.falseValue !== undefined) && choices.some((choice) => choice.disabled && choice.value === selectedScalar)) {
    const { checked: _checked, ...original } = props('text');
    const attributes = item.type === 'boolean' ? { ...original, type: 'text', value: selectedScalar, required: undefined } : original;
    return wrap(typeof selectedScalar === 'string' && /[\r\n]/.test(selectedScalar)
      ? textarea(attributes, selectedScalar) : `<input${renderAttributes(attributes)}>`);
  }

  if ('const' in item && item.const !== undefined && !choiceValues.has(String(item.const))) { choices.push({ value: String(item.const) }); choiceValues.add(String(item.const)); }
  if (typeof raw === 'string' && !choiceValues.has(raw)) { choices.push({ value: raw }); choiceValues.add(raw); }
  if (control === 'radio') {
    if (choices.length === 0) choices.push({ value: String('const' in item && item.const !== undefined ? item.const : 'on') });
    return group(choices.map((choice, index) => {
      const controlId = index === 0 ? id : `${id}-${index}`;
      return `<label for="${escapeHtml(controlId)}"><input${renderAttributes({ ...props('radio', controlId, choice.value), disabled: choice.disabled })}>${escapeHtml(choice.label ?? choice.value)}</label>`;
    }).join(''));
  }

  // A number input sanitizes malformed text to empty; preserve rejected wire text for correction.
  const attributes = props(control === 'number' && typeof raw === 'string' && !/^(0|-?[1-9][0-9]*)$/.test(raw) ? 'text' : control);
  const explicitFalse = item.type === 'boolean' && item.falseValue !== undefined;
  const unknownCheckbox = attributes.type === 'checkbox' && typeof raw === 'string' && raw !== attributes.value;
  if (control === 'select' || explicitFalse || unknownCheckbox) {
    if (item.type === 'boolean') {
      for (const value of [item.trueValue ?? 'on', item.falseValue]) if (value !== undefined && !choiceValues.has(value)) { choices.push({ value }); choiceValues.add(value); }
    }
    const selected = typeof raw === 'string' ? raw : item.type === 'boolean' ? item.falseValue : item.const === undefined ? undefined : String(item.const);
    const { value: _value, type: _type, checked: _checked, required: required, ...rest } = attributes;
    const select = { ...rest, required: item.type === 'boolean' ? undefined : required };
    const blank = choiceValues.has('') || item.type === 'boolean' ? '' : '<option value=""></option>';
    return wrap(`<select${renderAttributes(select)}>${blank}${choices.map((choice) => `<option${renderAttributes({ ...getOptionProps(choice.value, selected), disabled: choice.disabled })}>${escapeHtml(choice.label ?? choice.value)}</option>`).join('')}</select>`);
  }
  if (control === 'textarea' || typeof raw === 'string' && /[\r\n]/.test(raw)) return wrap(textarea(attributes, typeof raw === 'string' ? raw : String(attributes.value ?? '')));
  return wrap(`<input${renderAttributes(attributes)}>`);
}

/** Render only declared fields and activated collection rows; never invent an identity or row. */
export function renderNativeFields(form: DefinedSchemaForm, state: FormState, options: NativeFieldsOptions = {}): string {
  return renderFields(form, state, options);
}

function renderFields(form: DefinedSchemaForm, state: FormState, options: NativeFormOptions,
  hidden?: Readonly<Record<string, NativeCollectionKeyInput | undefined>>, keyedNames?: ReadonlyMap<string, string>,
): string {
  const transport = getPreparedFormTransport(form.fields, form.collections);
  const names = options.names ?? [...getActiveTransportFields(transport, getActiveTransportRows(transport, Object.keys(state.rawValues))).filter(({ name, declaration }) =>
    options.mode !== 'invalid' || declaration.required || declaration.type === 'boolean' || declaration.type === 'array' || Object.hasOwn(state.rawValues, name) || (state.fieldErrors[name]?.length ?? 0) > 0,
  ).map(({ name }) => name), ...Object.keys(form.uploads)];
  const selected = new Set(names);
  if (selected.size !== names.length) throw new TypeError('rendered field names must be unique');
  const invalidRows = hidden !== undefined && options.mode === 'invalid';
  const focus = invalidRows && options.summaryAutofocus !== true
    ? state.issues.find(({ field }) => field !== null && hidden[field] === undefined && selected.has(field))?.field : undefined;
  const requiredKeys = new Set(Object.keys(hidden ?? {}));
  if (keyedNames !== undefined) for (const name of keyedNames.keys()) {
    const row = transport.byName[name]!.row!;
    if (transport.collections[row.collection]!.rowKey === row.member) requiredKeys.add(name);
  }
  const included = options.names === undefined ? names : [...names, ...[...requiredKeys].filter(name => !selected.has(name))];
  return included.map((name) => {
    const keyInput = hidden?.[name];
    const wireName = keyedNames?.get(name);
    if (keyInput !== undefined) return `<input${renderAttributes(wireName === undefined ? keyInput : { ...keyInput, name: wireName })}>`;
    if (keyedNames !== undefined) {
      const row = resolveTransportField(transport, name)?.row;
      if (row !== undefined && wireName === undefined) throw new TypeError('rendered row has no stable key');
      if (row !== undefined && transport.collections[row.collection]!.rowKey === row.member) {
        return `<input${renderAttributes({ type: 'hidden', name: wireName, value: String(state.rawValues[name]), id: getSchemaFieldId(form, name, state) })}>`;
      }
    }
    const appearance = options.fields !== undefined && Object.hasOwn(options.fields, name) ? options.fields[name] : undefined;
    const hint = invalidRows && Object.hasOwn(form.uploads, name)
      ? [appearance?.hint, options.fileReselectHint ?? 'Select the file again before submitting.'].filter(Boolean).join(' ') : undefined;
    return renderField(form, name, state, hint === undefined ? appearance : { ...appearance, hint }, name === focus ? true : undefined, wireName);
  }).join('\n');
}

/** Host-owned native form fragment for both GET and invalid responses; no JavaScript is required. */
export function renderNativeForm(form: DefinedSchemaForm, csrfToken: string, options: NativeFormOptions = {}): string {
  const original = options.state ?? createFormState({}, []);
  const rows = options.collectionRows === undefined ? undefined : prepareNativeCollectionRows(form, original, options.collectionRows);
  const state = rows?.state ?? original;
  const fieldId = rows?.fieldId ?? ((name: string) => getSchemaFieldId(form, name, state));
  const summary = renderNativeErrorSummary(state, { title: options.summaryTitle, id: options.summaryId, autofocus: options.summaryAutofocus,
    fieldId: (name) => options.fields?.[name]?.id ?? fieldId(name) });
  const additional = options.additionalActions ?? [];
  validateNativeFormActions(form, additional);
  const identity = boundAction(form);
  const transport = identity === undefined ? undefined : getPreparedFormTransport(form.fields, form.collections);
  const keyed = transport === undefined ? undefined : renderKeyedRows(transport, state.rawValues, getActiveTransportRows(transport, Object.keys(state.rawValues)));
  const order = keyed === undefined ? '' : keyed.order.map(({ key, value }) => `<input${renderAttributes({ type: 'hidden', name: key, value })}>`).join('');
  const buttons = additional.map((action) =>
    `<button${renderAttributes(getNativeSubmitterProps(form, action))}>${escapeHtml(action.label)}</button>`).join('');
  const formProps = getFormProps(form);
  const attributes = identity === undefined ? formProps : { ...formProps, id: identity.formId };
  const { type: _type, ...submitter } = getNativeSubmitterProps(form);
  const primary = renderAttributes(submitter);
  return `${summary}<form${renderAttributes(attributes)}><input type="hidden" name="_bc_csrf" value="${escapeHtml(csrfToken)}">${options.requestKey === undefined ? '' : `<input type="hidden" name="_bc_request" value="${escapeHtml(options.requestKey)}">`}${order}${renderFields(form, state, options, rows?.hiddenKeys, keyed?.names)}<button type="submit"${primary}>${escapeHtml(options.submitLabel ?? 'Submit')}</button>${buttons}</form>`;
}

/** Focusable native summary; autofocus is opt-in and no submit handler is installed. */
export function renderNativeErrorSummary(state: FormState, options: Readonly<{ title?: string; id?: string; autofocus?: boolean; fieldId?: (name: string) => string }> = {}): string {
  if (state.issues.length === 0) return '';
  const id = options.id ?? 'typehtml-errors';
  const summary = renderErrorSummary(state, { title: options.title, id: `${id}-title`, fieldId: options.fieldId });
  return summary.replace('<section', `<section${renderAttributes({ id, tabindex: -1, autofocus: options.autofocus, 'data-typehtml-error-summary': true })}`);
}
