import type { InputIssue } from '../runtime/input.ts';
import type { RawFormValues } from './boundary.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { createFormState, type FormStateOptions } from './state.ts';
import { renderNativeForm } from './native-render.ts';
import { renderNativeFormDocument, type NativeFormView } from './native-view.ts';

export { getSchemaFieldId, getSchemaFieldProps } from './schema-field-props.ts';

export interface SchemaFormErrorOptions extends FormStateOptions {
  readonly title?: string;
  readonly summaryTitle?: string;
  readonly submitLabel?: string;
  readonly view?: NativeFormView;
}

export function renderSchemaFormErrors(
  form: DefinedSchemaForm, raw: RawFormValues, issues: readonly InputIssue[], csrfToken: string,
  options: SchemaFormErrorOptions = {},
  requestKey?: string,
): string {
  const state = createFormState(raw, issues, options);
  if (options.view !== undefined) return options.view.render(csrfToken, { state, mode: 'invalid', requestKey, title: options.title });
  const title = options.title ?? 'Check your form';
  const markup = renderNativeForm(form, csrfToken, { state, mode: 'invalid', requestKey,
    summaryTitle: options.summaryTitle, submitLabel: options.submitLabel,
  });
  return renderNativeFormDocument(markup, { title, locale: state.locale, mode: 'invalid' });
}
