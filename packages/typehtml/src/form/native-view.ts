import { formHead } from '../render/document-style.ts';
import { escapeHtml } from '../render/html-escape.ts';
import { renderNativeForm, type NativeFormOptions } from './native-render.ts';
import { snapshotNativeAction, type NativeFormActionTarget } from './native-actions.ts';
import type { DefinedSchemaForm } from './schema-form.ts';
import { createFormState } from './state.ts';
import type { NativeCollectionRows } from './native-rows.ts';

type RenderState = Pick<NativeFormOptions, 'mode' | 'requestKey' | 'state'> & Readonly<{ title?: string }>;
type DocumentContext = Readonly<{ title: string; locale: string; mode: 'initial' | 'invalid' }>;

export interface NativeFormViewOptions extends Omit<NativeFormOptions, 'mode' | 'requestKey' | 'state' | 'collectionRows'> {
  readonly title?: string;
  readonly document?: (markup: string, context: DocumentContext) => string;
  readonly collectionRows?: (context: DocumentContext & Readonly<{ state: NonNullable<NativeFormOptions['state']> }>) => NativeCollectionRows;
}

export interface NativeFormView {
  readonly render: (csrfToken: string, input?: RenderState) => string;
  readonly hasAction: (form: NativeFormActionTarget) => boolean;
}

export function renderNativeFormDocument(markup: string, { title, locale }: DocumentContext): string {
  const text = escapeHtml(title);
  return `<!doctype html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8">${formHead}<title>${text}</title></head><body><main><h1>${text}</h1>${markup}</main></body></html>`;
}

/** Share a host-owned page and native submit controls across initial and invalid states. */
export function defineNativeFormView(form: DefinedSchemaForm, options: NativeFormViewOptions = {}): NativeFormView {
  const { title, document = renderNativeFormDocument, collectionRows, ...appearance } = options;
  const additionalActions = appearance.additionalActions?.map(({ form: target, label, formNoValidate }) =>
    Object.freeze({ form: snapshotNativeAction(target), label, formNoValidate }));
  const fields = appearance.fields === undefined ? undefined : Object.freeze(Object.fromEntries(
    Object.entries(appearance.fields).map(([name, field]) => [name, Object.freeze({
      ...field, choices: field.choices === undefined ? undefined : Object.freeze(field.choices.map((choice) => Object.freeze({ ...choice }))),
    })]),
  ));
  const settings = Object.freeze({ ...appearance, fields,
    names: appearance.names === undefined ? undefined : Object.freeze([...appearance.names]),
    additionalActions: additionalActions === undefined ? undefined : Object.freeze(additionalActions),
  });
  const actions = [snapshotNativeAction(form), ...(additionalActions ?? []).map((button) => button.form)];
  return Object.freeze({
    hasAction(candidate: NativeFormActionTarget) {
      return actions.some((entry) => entry.id === candidate.id && entry.path === candidate.path
        && (entry.multipart === undefined) === (candidate.multipart === undefined)
        && entry.protocol?.requestKey === candidate.protocol?.requestKey);
    },
    render(csrfToken: string, input: RenderState = {}) {
      const { state = createFormState({}, []), mode = 'initial', requestKey } = input;
      const context = Object.freeze({
        mode, locale: state.locale, title: input.title ?? title ?? (mode === 'invalid' ? 'Check your form' : 'Submit your form'),
      });
      const rows = collectionRows?.(Object.freeze({ ...context, state }));
      const html = document(renderNativeForm(form, csrfToken, { ...settings, state, mode, requestKey, collectionRows: rows }), context);
      if (typeof html !== 'string') throw new TypeError('native form view document must return HTML');
      return html;
    },
  });
}
