import { parse, type DefaultTreeAdapterTypes } from "parse5";
import type { RuntimeAction, RuntimePage, ScalarDecoder, ScalarSchema } from "@0disoft/mensor-contract";
import { associatedForm, attribute, collectElementIndex, controlInputType } from "./html-forms.js";
import { submissions, type PageCause } from "./partial-manifest.js";

type Element = DefaultTreeAdapterTypes.Element;
interface RadioGroup {
  required: boolean;
  validates: boolean;
  checkedDisabled: boolean;
  enabled: boolean;
}

export interface Field {
  min: number;
  max: number;
  values: string[];
  open: boolean;
}

export interface ControlCause {
  readonly code: "image-input" | "direction-field" | "skip-validation" | "select-options" | "named-submitter" | "file-input";
  readonly field: string | null;
}

export interface Submission {
  causes?: ControlCause[];
  page: string;
  formId: string;
  path: string;
  fields: Map<string, Field>;
  uncertain: boolean;
}

function uncertain(item: Submission, code: ControlCause["code"], field: string | null) {
  item.uncertain = true;
  item.causes?.push({ code, field });
}

function isSingleRowSelect(select: Element): boolean {
  // HTML reads the leading unsigned integer after ASCII whitespace and an optional plus.
  // Missing, invalid, zero and overflowing sizes fall back to one for a single select.
  const raw = attribute(select, "size") ?? "";
  const size = Number(/^[\t\n\f\r ]*\+?([0-9]+)/u.exec(raw)?.[1] ?? 0);
  return size <= 1 || size > 0xffff_ffff;
}

function optionsOf(select: Element): string[] | undefined {
  const options: string[] = [];
  const stack = [...select.childNodes];
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    if (attribute(node, "disabled") !== null) return;
    if (node.tagName === "optgroup") {
      for (const child of node.childNodes) stack.push(child);
    } else if (node.tagName === "option") {
      const value = attribute(node, "value");
      if (value === null || value === "") return;
      options.push(value);
    } else return;
  }
  return options.length ? options : undefined;
}

// Native, constraint-valid submissions. Keep per-name cardinalities and
// alternatives independent, never enumerate a Cartesian product of values.
export function pageSubmissions(page: RuntimePage, pageCauses?: PageCause[]): Submission[] | undefined {
  let document, routes;
  try {
    document = parse(page.html);
    routes = submissions(document, page.path, pageCauses);
  } catch {
    pageCauses?.push({ code: "invalid-page", formId: null, field: null });
    return;
  }
  if (!routes) return;
  const index = collectElementIndex(document.childNodes);
  const forms = new Map<Element, Submission>();
  const radio = new Map<Submission, Map<string, RadioGroup>>();
  for (const form of index.forms) {
    const formId = attribute(form, "id")!;
    const item: Submission = { page: page.path, formId, path: routes.get(formId)!,
      fields: new Map(), uncertain: false, ...(pageCauses ? { causes: [] } : {}) };
    forms.set(form, item);
    radio.set(item, new Map());
  }
  for (const control of index.controls) {
    const owner = associatedForm(control, index);
    const item = owner && forms.get(owner);
    if (!item) continue;
    const disabled = attribute(control, "disabled") !== null || index.disabledByAncestor.get(control) === true;
    const name = attribute(control, "name");
    const type = controlInputType(control);
    // Disabled radios participate in group validity but never supply a value.
    if (type === "radio" && name) {
      const groups = radio.get(item)!;
      const group = groups.get(name) ?? {
        required: false, validates: false, checkedDisabled: false, enabled: false,
      };
      groups.set(name, group);
      group.required ||= attribute(control, "required") !== null && attribute(owner, "novalidate") === null;
      group.validates ||= !disabled && attribute(control, "readonly") === null;
      if (attribute(control, "checked") !== null) group.checkedDisabled = disabled;
    }
    if (disabled) continue;
    if (type === "reset" || type === "button") continue;
    if (type === "image") uncertain(item, "image-input", name);
    if (attribute(control, "dirname") !== null) uncertain(item, "direction-field", name);
    if (attribute(control, "formnovalidate") !== null) uncertain(item, "skip-validation", name);
    if (!name) continue;
    const required = attribute(control, "required") !== null && attribute(owner, "novalidate") === null;
    const value = attribute(control, "value");
    const field = item.fields.get(name) ?? { min: 0, max: 0, values: [], open: false };
    item.fields.set(name, field);
    if (type === "radio") {
      const group = radio.get(item)!.get(name)!;
      if (!group.enabled) field.max++;
      group.enabled = true;
      field.values.push(value ?? "on");
    } else if (type === "checkbox") {
      field.min += Number(required && attribute(control, "readonly") === null);
      field.max++;
      field.values.push(value ?? "on");
    } else if (control.tagName === "select") {
      const choices = optionsOf(control);
      if (!choices) { uncertain(item, "select-options", name); continue; }
      const multiple = attribute(control, "multiple") !== null;
      field.min += Number(required || (!multiple && isSingleRowSelect(control)));
      field.max += multiple ? choices.length : 1;
      for (const choice of choices) field.values.push(choice);
    } else if (type === "hidden" && name !== "_charset_") {
      field.min++;
      field.max++;
      field.values.push(value ?? "");
    } else if (type === "submit" || type === "image" || type === "file") {
      if (type !== "image") uncertain(item, type === "file" ? "file-input" : "named-submitter", name);
    } else {
      field.min++;
      field.max++;
      field.open = true;
    }
  }
  for (const [item, groups] of radio) {
    for (const [name, group] of groups) {
      if (group.required && group.validates && !group.checkedDisabled) item.fields.get(name)!.min++;
    }
  }
  return [...forms.values()];
}

export interface SubmissionIssue {
  readonly code: "missing-post" | "wrong-action" | "required" | "unexpected" | "multiplicity" |
    "enum" | "value" | "unknown-values" | "unknown-form" | "no-pages";
  readonly field?: string;
}

function accepts(value: string, decoder: ScalarDecoder, schema: ScalarSchema): boolean {
  if (decoder.kind === "checkbox") return schema.kind === "boolean" && decoder.trueValues.includes(value);
  if (decoder.kind === "enum" && !decoder.values.includes(value)) return false;
  if (decoder.kind === "text") {
    if (decoder.trim) value = value.trim();
    if (decoder.empty === "reject" && !value.length) return false;
  }
  if (decoder.kind === "integer-base10" || decoder.kind === "decimal") {
    const pattern = decoder.kind === "integer-base10" ? /^-?(?:0|[1-9][0-9]*)$/u
      : /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/u;
    const n = Number(value);
    return (schema.kind === "integer" || schema.kind === "number") && pattern.test(value) && Number.isFinite(n) &&
      ((schema.kind !== "integer" && decoder.kind !== "integer-base10") || Number.isSafeInteger(n)) &&
      n >= (schema.minimum ?? -Infinity) && n <= (schema.maximum ?? Infinity);
  }
  if (schema.kind === "enum") return schema.values.includes(value);
  const length = [...value].length;
  return schema.kind === "string" && length >= (schema.minLength ?? 0) && length <= (schema.maxLength ?? Infinity);
}

export function compareSubmission<T extends RuntimeAction>(
  form: Submission, expected: string | undefined, target: T | undefined,
  fields: (form: Submission, action: T) => SubmissionIssue[] = compareFields,
): SubmissionIssue[] {
  if (!target) return [{ code: "missing-post" }];
  if (!expected) return [{ code: "unknown-form" }];
  if (target.id !== expected) return [{ code: "wrong-action" }];
  return fields(form, target);
}

export function compareFields(form: Submission, server: RuntimeAction): SubmissionIssue[] {
  if (form.uncertain) return [{ code: "unknown-form" }];
  const issues: SubmissionIssue[] = [];
  const { formCodec, schema } = server.input;
  const required = new Set(schema.required);
  const bindings = new Map(formCodec.bindings.map(b => [b.name, b]));
  const ignored = new Set(formCodec.ignoredFields?.map(f => f.name));
  const properties = new Set<string>();
  if (bindings.size !== formCodec.bindings.length) return [{ code: "unknown-form" }];
  for (const binding of bindings.values()) {
    const key = binding.path[0];
    if (!key || binding.path.length !== 1 || !Object.hasOwn(schema.properties, key) ||
        properties.has(key) || ignored.has(binding.name) ||
        ["constructor", "prototype", "__proto__"].includes(key) ||
        (binding.decode.kind === "repeat") !== (schema.properties[key]?.kind === "array")) {
      return [{ code: "unknown-form" }];
    }
    properties.add(key);
  }
  for (const key of required) if (!properties.has(key)) return [{ code: "unknown-form" }];
  for (const binding of bindings.values()) {
    if (required.has(binding.path[0]!) && binding.decode.kind !== "checkbox" &&
        !form.fields.get(binding.name)?.min) issues.push({ code: "required", field: binding.name });
  }
  for (const [name, field] of form.fields) {
    if (["constructor", "prototype", "__proto__"].includes(name)) return [{ code: "unknown-form" }];
    const binding = bindings.get(name);
    if (!binding && !ignored.has(name)) {
      issues.push({ code: "unexpected", field: name });
      continue;
    }
    if (field.max > 1 && binding?.decode.kind !== "repeat") issues.push({ code: "multiplicity", field: name });
    if (!binding) continue;
    const property = schema.properties[binding.path[0]!]!;
    if (property.kind === "array" && (Math.max(1, field.min) < (property.minItems ?? 0) ||
        field.max > (property.maxItems ?? Infinity))) issues.push({ code: "multiplicity", field: name });
    const decoder = binding.decode.kind === "repeat" ? binding.decode.items : binding.decode;
    const scalar = property.kind === "array" ? property.items : property;
    if (field.open || field.values.some(v => /[\r\n]/u.test(v))) issues.push({ code: "unknown-values", field: name });
    else if (field.values.some(v => !accepts(v, decoder, scalar))) {
      issues.push({ code: decoder.kind === "enum" || scalar.kind === "enum" ? "enum" : "value", field: name });
    }
  }
  return issues;
}
