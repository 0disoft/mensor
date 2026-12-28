import { parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import { attribute, hasAttribute, isElement, walkElements } from './control-choices.ts';
import type { ParsedCaptureHtml } from './capture-redaction.ts';
import type { SourceLocation } from './types.ts';

export { attribute, hasAttribute } from './control-choices.ts';
export { collectFormEntries } from './flat-controls.ts';

type P5Node = DefaultTreeAdapterTypes.Node;
type P5Element = DefaultTreeAdapterTypes.Element;
type P5Parent = DefaultTreeAdapterTypes.ParentNode;

function parentOf(node: P5Node): P5Parent | null {
  return (node as { parentNode?: P5Parent | null }).parentNode ?? null;
}

export interface ControlFact {
  readonly element: P5Element;
  readonly tagName: 'input' | 'select' | 'textarea' | 'button';
  readonly type: string;
  readonly name: string | null;
  readonly disabled: boolean;
  readonly readonly: boolean;
  readonly required: boolean;
  readonly multiple: boolean;
  readonly order: number;
  readonly location: SourceLocation;
}

export interface FormFact {
  readonly element: P5Element;
  readonly id: string | null;
  readonly order: number;
  readonly location: SourceLocation;
  readonly controls: readonly ControlFact[];
  readonly documentUrl: string;
  readonly baseUrl: string;
  readonly hasDynamicControls: boolean;
}

export interface ParsedDocument {
  readonly documentUrl: string;
  readonly baseUrl: string;
  readonly forms: readonly FormFact[];
  readonly formIds: ReadonlyMap<string, readonly FormFact[]>;
  readonly controls: readonly ControlFact[];
  readonly hasScript: boolean;
  readonly duplicateIds: ReadonlySet<string>;
}

export interface HtmlEntry {
  readonly name: string;
  readonly value: string;
  readonly control: ControlFact;
  readonly via: 'control' | 'dirname' | 'submitter';
}

export interface CollectionResult {
  readonly entries: readonly HtmlEntry[];
  readonly possibleCounts: ReadonlyMap<string, number>;
  readonly unsupportedNames: ReadonlySet<string>;
  readonly unsupportedControls: readonly { readonly control: ControlFact; readonly reason: string }[];
  /** A native user choice can omit these names even though a successful entry is possible. */
  readonly conditionalNames: ReadonlySet<string>;
  readonly submitter: ControlFact | null;
}

export interface EffectiveTarget {
  readonly url: URL;
  readonly method: string;
  readonly encoding: string;
  readonly skipValidation: boolean;
  readonly hasActionAttribute: boolean;
  readonly hasSubmitterOverride: boolean;
}

export interface TargetProblem {
  readonly code: 'INVALID_URL' | 'UNSUPPORTED_METHOD' | 'UNSUPPORTED_ENCODING' | 'EXTERNAL_ORIGIN' | 'NONCANONICAL_PATH';
  readonly message: string;
}

export interface TargetResult {
  readonly target: EffectiveTarget | null;
  readonly problem: TargetProblem | null;
}

function locationOf(element: P5Element, path: string): SourceLocation {
  const loc = element.sourceCodeLocation;
  if (!loc) return { path, line: 1, column: 1, offset: 0 };
  return { path, line: loc.startLine, column: loc.startCol, offset: loc.startOffset };
}

function firstBaseUrl(documentUrl: string, elements: readonly P5Element[]): string {
  const base = elements.find((element) => element.tagName === 'base' && attribute(element, 'href') !== null);
  if (!base) return documentUrl;
  try {
    return new URL(attribute(base, 'href') as string, documentUrl).href;
  } catch {
    return documentUrl;
  }
}

function isDisabledByFieldset(control: P5Element, legends: Map<P5Element, P5Element | null>): boolean {
  let child: P5Node = control;
  let parent = parentOf(child);
  while (parent) {
    if (parent.nodeName === 'fieldset' && isElement(parent) && hasAttribute(parent, 'disabled')) {
      let firstLegend = legends.get(parent);
      if (firstLegend === undefined) {
        firstLegend = parent.childNodes.find(
          (node): node is P5Element => isElement(node) && node.tagName === 'legend',
        ) ?? null;
        legends.set(parent, firstLegend);
      }
      if (child !== firstLegend) return true;
    }
    child = parent;
    parent = parentOf(parent);
  }
  return false;
}

function nearestForm(element: P5Element): P5Element | null {
  let parent = parentOf(element);
  while (parent) {
    if (parent.nodeName === 'form' && isElement(parent)) return parent;
    parent = parentOf(parent);
  }
  return null;
}

function makeControl(element: P5Element, order: number, path: string, legends: Map<P5Element, P5Element | null>): ControlFact {
  const tag = element.tagName;
  if (tag !== 'input' && tag !== 'select' && tag !== 'textarea' && tag !== 'button') {
    throw new Error('unsupported form control');
  }
  const name = attribute(element, 'name');
  const type = normalizedControlType(element);
  return {
    element,
    tagName: tag,
    type,
    name: name === null || name === '' ? null : name,
    disabled: hasAttribute(element, 'disabled') || isDisabledByFieldset(element, legends),
    readonly: hasAttribute(element, 'readonly'),
    required: hasAttribute(element, 'required'),
    multiple: (tag === 'select' || type === 'file') && hasAttribute(element, 'multiple'),
    order,
    location: locationOf(element, path),
  };
}

function normalizedControlType(element: P5Element): string {
  const value = (attribute(element, 'type') ?? '').toLowerCase();
  if (element.tagName === 'button') return ['button', 'reset'].includes(value) ? value : 'submit';
  if (element.tagName !== 'input') return element.tagName;
  return ['hidden', 'text', 'search', 'tel', 'url', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number', 'range', 'color', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button'].includes(value) ? value : 'text';
}

function insideDatalist(element: P5Element): boolean {
  let parent = parentOf(element);
  while (parent) {
    if (parent.nodeName === 'datalist') return true;
    parent = parentOf(parent);
  }
  return false;
}

function indexDynamicControls(elements: readonly P5Element[]): {
  readonly descendants: ReadonlySet<P5Element>;
  readonly formAttributes: ReadonlySet<string | null>;
} {
  const descendants = new Set<P5Element>();
  const formAttributes = new Set<string | null>();
  // Reverse document order visits children before their parents, including non-form ancestors.
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]!;
    if (element.tagName.includes('-')) {
      descendants.add(element);
      formAttributes.add(attribute(element, 'form'));
    }
    const parent = parentOf(element);
    if (descendants.has(element) && parent !== null && isElement(parent)) descendants.add(parent);
  }
  return { descendants, formAttributes };
}

export function parseHtmlDocument(html: string | ParsedCaptureHtml, documentUrl: string, path = '<html>'): ParsedDocument {
  let parsed: URL;
  try {
    parsed = new URL(documentUrl);
  } catch {
    throw new Error('DOCUMENT_URL_INVALID');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('DOCUMENT_URL_UNSUPPORTED');
  }
  const document = typeof html === 'string' ? parse(html, { scriptingEnabled: true, sourceCodeLocationInfo: true }) : html.document;
  const elements: P5Element[] = [];
  walkElements(document, elements);
  const baseUrl = firstBaseUrl(documentUrl, elements);
  const dynamic = indexDynamicControls(elements);
  const elementOrder = new Map<P5Element, number>();
  let order = 0;
  const forms: P5Element[] = [];
  const elementsById = new Map<string, P5Element[]>();
  for (const element of elements) {
    elementOrder.set(element, elementOrder.size);
    const elementId = attribute(element, 'id');
    if (elementId) {
      const list = elementsById.get(elementId) ?? [];
      list.push(element);
      elementsById.set(elementId, list);
    }
    if (element.tagName !== 'form') continue;
    forms.push(element);
  }
  const legends = new Map<P5Element, P5Element | null>();
  const controls = elements
    .filter((element) => !insideDatalist(element) && ['input', 'select', 'textarea', 'button'].includes(element.tagName))
    .map((element) => makeControl(element, order++, path, legends));
  const controlByForm = new Map<P5Element, ControlFact[]>();
  for (const form of forms) controlByForm.set(form, []);
  for (const control of controls) {
    const formAttribute = attribute(control.element, 'form');
    let owner: P5Element | null = null;
    if (formAttribute !== null) {
      const candidate = elementsById.get(formAttribute)?.[0];
      if (candidate?.tagName === 'form') owner = candidate;
    } else {
      owner = nearestForm(control.element);
    }
    if (owner) controlByForm.get(owner)?.push(control);
  }
  const formIdFact = new Map<string, FormFact[]>();
  const formFacts: FormFact[] = forms.map((element) => {
    const id = attribute(element, 'id');
    const fact: FormFact = {
      element,
      id: id === '' ? null : id,
      order: elementOrder.get(element)!,
      location: locationOf(element, path),
      controls: (controlByForm.get(element) ?? []).sort((a, b) => a.order - b.order),
      documentUrl,
      baseUrl,
      hasDynamicControls: dynamic.descendants.has(element) || dynamic.formAttributes.has(id),
    };
    if (id !== null && id !== '') {
      const list = formIdFact.get(id) ?? [];
      list.push(fact);
      formIdFact.set(id, list);
    }
    return fact;
  });
  return {
    documentUrl,
    baseUrl,
    forms: formFacts,
    formIds: formIdFact,
    controls,
    hasScript: elements.some((element) => element.tagName === 'script' || element.attrs.some((attr) => attr.name.startsWith('on'))),
    duplicateIds: new Set([...elementsById].filter(([, list]) => list.length > 1).map(([id]) => id)),
  };
}

export function findSubmitters(form: FormFact): ControlFact[] {
  return form.controls.filter((control) => {
    if (control.disabled) return false;
    if (control.tagName === 'button') return control.type === 'submit';
    if (control.tagName === 'input') return control.type === 'submit' || control.type === 'image';
    return false;
  });
}

export function canImplicitlySubmit(form: FormFact): boolean {
  if (form.controls.some((control) => (control.tagName === 'button' && control.type === 'submit') || (control.tagName === 'input' && ['submit', 'image'].includes(control.type)))) return false;
  const blocking = form.controls.filter(
    (control) =>
      !control.disabled &&
      control.tagName === 'input' &&
      ['text', 'search', 'tel', 'url', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number'].includes(control.type),
  );
  return blocking.length <= 1;
}

function resolveAction(form: FormFact, submitter: ControlFact | null): { raw: string | null; override: boolean } {
  if (submitter) {
    const override = attribute(submitter.element, 'formaction');
    if (override !== null) return { raw: override, override: true };
  }
  const action = attribute(form.element, 'action');
  return { raw: action, override: false };
}

export function resolveEffectiveTarget(form: FormFact, submitter: ControlFact | null): TargetResult {
  const { raw, override } = resolveAction(form, submitter);
  const documentUrl = new URL(form.documentUrl);
  let target: URL;
  try {
    target = raw === null || raw === '' ? new URL(form.documentUrl) : new URL(raw, form.baseUrl);
  } catch {
    return { target: null, problem: { code: 'INVALID_URL', message: 'form action does not resolve to a URL' } };
  }
  const method = (submitter ? attribute(submitter.element, 'formmethod') : null) ?? attribute(form.element, 'method') ?? 'get';
  const normalizedMethod = ['post', 'dialog'].includes(method.toLowerCase()) ? method.toLowerCase() : 'get';
  const encoding =
    (submitter ? attribute(submitter.element, 'formenctype') : null) ??
    attribute(form.element, 'enctype') ??
    'application/x-www-form-urlencoded';
  const normalizedEncoding = ['multipart/form-data', 'text/plain'].includes(encoding.toLowerCase()) ? encoding.toLowerCase() : 'application/x-www-form-urlencoded';
  const effective: EffectiveTarget = {
    url: target,
    method: normalizedMethod,
    encoding: normalizedEncoding,
    skipValidation: submitter
      ? hasAttribute(submitter.element, 'formnovalidate') || hasAttribute(form.element, 'novalidate')
      : hasAttribute(form.element, 'novalidate'),
    hasActionAttribute: raw !== null,
    hasSubmitterOverride: override,
  };
  if (normalizedMethod === 'dialog') return { target: effective, problem: { code: 'UNSUPPORTED_METHOD', message: 'dialog method is outside the native form submission profile' } };
  if (normalizedEncoding !== 'application/x-www-form-urlencoded') return { target: effective, problem: { code: 'UNSUPPORTED_ENCODING', message: 'only application/x-www-form-urlencoded is supported' } };
  if (target.origin !== documentUrl.origin) {
    return {
      target: effective,
      problem: { code: 'EXTERNAL_ORIGIN', message: 'effective action points outside the document origin' },
    };
  }
  return { target: effective, problem: null };
}
