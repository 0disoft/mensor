import { comparison, fieldRule, limitText } from './comparison.ts';
import { catalogStyle, reportStyle } from '../render/document-style.ts';
import type { DefinedForm } from '../form/definition.ts';
import type { DefinedSchemaForm } from '../form/schema-form.ts';
import type { FormField } from '../form/fields.ts';
import type { FormReadLimits } from '../runtime/wire.ts';
import type { DefinedWireForm, WireFormDefinition } from '../form/wire-manifest.ts';

export const CATALOG_FORMAT = 'typehtml-catalog/1';
export const RICH_CATALOG_FORMAT = 'typehtml-catalog/2';
export const CATALOG_LIMITS = Object.freeze({ maxForms: 256, maxFields: 8_192, maxTitleLength: 200,
  maxBytes: 8 * 1_024 * 1_024, maxSourceBytes: 8 * 1_024 * 1_024 });
export type CatalogForm = DefinedForm | DefinedSchemaForm;
export interface CatalogField {
  readonly name: string;
  readonly required: boolean;
  readonly schema: FormField;
}
export interface CatalogEntry {
  readonly id: string;
  readonly method: 'POST';
  readonly path: string;
  readonly encoding: 'application/x-www-form-urlencoded';
  readonly fields: readonly CatalogField[];
  readonly protocolFields: readonly string[];
  readonly limits: Required<FormReadLimits>;
  readonly validation: 'static-json-profile' | 'standard-schema-not-statically-analyzed';
}
export interface FormCatalog {
  readonly format: typeof CATALOG_FORMAT;
  readonly title: string;
  readonly forms: readonly CatalogEntry[];
  readonly applicationCompleteness: 'not-evaluated';
}

export interface RichCatalogEntry extends Omit<CatalogEntry, 'encoding'> {
  readonly encoding: CatalogEntry['encoding'] | 'multipart/form-data';
  readonly collections?: WireFormDefinition['collections'];
  readonly uploads?: WireFormDefinition['uploads'];
  readonly multipart?: DefinedWireForm['definition']['multipart'];
}

export interface RichFormCatalog extends Omit<FormCatalog, 'format' | 'forms'> {
  readonly format: typeof RICH_CATALOG_FORMAT;
  readonly forms: readonly RichCatalogEntry[];
}

/** Explicit definitions only: never discover routes or introspect/execute vendor validators. */
export function createFormCatalog(forms: readonly CatalogForm[], options: Readonly<{ title?: string }> = {}): FormCatalog {
  return createCatalog(forms, CATALOG_FORMAT, options, describeLegacyForm);
}

function describeLegacyForm(form: CatalogForm): CatalogEntry {
  const rich = 'kind' in form;
  const declarations = rich ? form.fields : form.input.schema.properties;
  return {
    id: form.id, method: 'POST', path: form.path, encoding: 'application/x-www-form-urlencoded',
    fields: fieldsOf(declarations, rich ? undefined : new Set(form.input.schema.required)),
    protocolFields: protocolFields(rich ? form.protocol : form.definition.protocol),
    limits: { ...form.limits }, validation: rich ? 'standard-schema-not-statically-analyzed' : 'static-json-profile',
  };
}

/** Catalog version 2 consumes the same static wire data used by Doctor. */
export function createRichFormCatalog(forms: readonly (DefinedForm | DefinedWireForm)[], options: Readonly<{ title?: string }> = {}): RichFormCatalog {
  return createCatalog(forms, RICH_CATALOG_FORMAT, options, (form) => {
    if (!('prepared' in form)) return describeLegacyForm(form);
    const { collections, multipart, uploads, protocol, limits } = form.definition;
    return {
      id: form.id, method: 'POST', path: form.path,
      encoding: multipart === undefined ? 'application/x-www-form-urlencoded' : 'multipart/form-data',
      fields: fieldsOf(form.prepared.fixedDeclarations), protocolFields: protocolFields(protocol), limits: { ...limits },
      validation: 'standard-schema-not-statically-analyzed',
      ...(collections === undefined ? {} : { collections }), ...(uploads === undefined ? {} : { uploads }),
      ...(multipart === undefined ? {} : { multipart }),
    } satisfies RichCatalogEntry;
  });
}

function fieldsOf(declarations: Readonly<Record<string, FormField>>, required?: ReadonlySet<string>): CatalogField[] {
  return Object.entries(declarations).map(([name, schema]) => ({ name, required: required?.has(name) ?? (schema.required === true), schema }));
}

function protocolFields(protocol: WireFormDefinition['protocol']): readonly string[] {
  return protocol?.requestKey === 'required' ? ['_bc_csrf', '_bc_request'] : ['_bc_csrf'];
}

function catalogFieldCount(form: CatalogForm | DefinedWireForm): number {
  if ('prepared' in form) {
    const collections = Object.values(form.definition.collections ?? {});
    return Object.keys(form.prepared.fixedDeclarations).length + Object.keys(form.definition.uploads ?? {}).length
      + collections.reduce((count, group) => count + Object.keys(group.fields).length, 0);
  }
  return Object.keys('kind' in form ? form.fields : form.input.schema.properties).length;
}

function createCatalog<Source extends CatalogForm | DefinedWireForm, Format extends FormCatalog['format'] | RichFormCatalog['format'], Entry extends RichCatalogEntry>(
  forms: readonly Source[], format: Format, options: Readonly<{ title?: string }>, describe: (form: Source) => Entry,
): Readonly<{ format: Format; title: string; forms: readonly Entry[]; applicationCompleteness: 'not-evaluated' }> {
  if (!Array.isArray(forms) || forms.length === 0 || forms.length > CATALOG_LIMITS.maxForms) throw new TypeError('invalid catalog form count');
  const title = options.title ?? 'TypeHTML form catalog';
  if (typeof title !== 'string' || title.trim().length === 0 || title.length > CATALOG_LIMITS.maxTitleLength) throw new TypeError('invalid catalog title');
  const ids = new Set<string>();
  const routes = new Set<string>();
  let fieldCount = 0;
  const catalog = { format, title, forms: [], applicationCompleteness: 'not-evaluated' } as const;
  const encoder = new TextEncoder();
  let bytes = encoder.encode(`${JSON.stringify(catalog, null, 2)}\n`).byteLength;
  const entries: Entry[] = [];
  for (const form of forms) {
    if (ids.has(form.id) || routes.has(form.path)) throw new TypeError('duplicate catalog form ID or route');
    ids.add(form.id); routes.add(form.path);
    fieldCount += catalogFieldCount(form);
    if (fieldCount > CATALOG_LIMITS.maxFields) throw new TypeError('catalog field limit exceeded');
    const entry = describe(form);
    // Count the exact pretty-JSON contribution before cloning this entry or visiting later forms.
    // Entries are indented four spaces; the first replaces [] with [\n...\n  ], later ones add ,\n.
    const json = JSON.stringify(entry, null, 2);
    let lines = 1;
    for (let index = 0; index < json.length; index++) if (json[index] === '\n') lines++;
    bytes += encoder.encode(json).byteLength + 4 * lines + (entries.length === 0 ? 4 : 2);
    if (bytes > CATALOG_LIMITS.maxBytes) throw new TypeError('catalog byte limit exceeded');
    entries.push(structuredClone(entry));
  }
  return freeze({ ...catalog, forms: entries });
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function serializeFormCatalog(catalog: FormCatalog | RichFormCatalog): string {
  const json = `${JSON.stringify(catalog, null, 2)}\n`;
  if (new TextEncoder().encode(json).byteLength > CATALOG_LIMITS.maxBytes) throw new TypeError('catalog byte limit exceeded');
  return json;
}

class CatalogHtml {
  private readonly parts: string[] = [];
  private readonly encoder = new TextEncoder();
  private bytes = 0;

  append(value: string): void {
    this.bytes += this.encoder.encode(value).byteLength;
    if (this.bytes > CATALOG_LIMITS.maxBytes) throw new TypeError('catalog HTML byte limit exceeded');
    this.parts.push(value);
  }

  text(value: string): void {
    // Bound escaped temporary strings as well as the retained output. Keep UTF-16 pairs together
    // so counting each chunk has exactly the same UTF-8 size as counting the joined document.
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + 1_024, value.length);
      const last = value.charCodeAt(end - 1);
      const next = value.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
      this.append(value.slice(start, end).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;'));
      start = end;
    }
  }

  finish(): string { return this.parts.join(''); }
}

function presence(field: CatalogField): string {
  if (field.required) return 'Required key';
  if (field.schema.type === 'array' && (field.schema.minItems ?? 0) > 0) return 'Required by minItems';
  if (field.schema.type === 'array') return 'Optional key (missing decodes to [])';
  if (field.schema.type === 'boolean') return 'Optional key (missing decodes to false)';
  return 'Optional key';
}

/** Read-only HTML, with no scripts, active forms, remote assets, or hidden sections. */
export function renderFormCatalog(catalog: FormCatalog | RichFormCatalog): string {
  const sourceLength = serializeFormCatalog(catalog).length;
  const html = new CatalogHtml();
  const panel = catalog.forms.length > 1 && sourceLength <= 512 * 1024
    ? comparison(catalog.forms, presence) : undefined;
  html.append(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>`);
  html.text(catalog.title);
  html.append(`</title><style>${reportStyle}${catalogStyle}${panel?.css ?? ''}</style></head>
<body><header><strong>TypeHTML</strong>${catalog.forms.length} registered form${catalog.forms.length === 1 ? "" : "s"}</header><main><h1>`);
  html.text(catalog.title);
  html.append('</h1><p>Only explicitly registered declarations are shown. Native submissions normally return HTML 422 for invalid input or a 303 redirect after success.</p>');
  if (catalog.forms.length > 1) {
    html.append('<div class="directory"><nav id="forms" aria-label="Jump to form"><strong>Forms</strong>');
    if (panel) html.append('<a class="compare-link" href="#compare">Compare declarations</a>');
    catalog.forms.forEach((form, index) => {
      html.append('<a href="#form-' + index + '">'); html.text(form.id);
      html.append('<small>'); html.text(form.method); html.append(' '); html.text(form.path); html.append('</small></a>');
    });
    html.append('</nav><div>');
    if (panel) html.append(panel.markup);
  }
  for (const [index, form] of catalog.forms.entries()) {
    if (index > 0) html.append('\n');
    html.append('<section id="form-' + index + '"><h2>'); html.text(form.id); html.append('</h2><p class="route"><code>');
    html.text(form.method); html.append(' '); html.text(form.path);
    html.append('</code></p>\n<dl><div><dt>Encoding</dt><dd><code>'); html.text(form.encoding);
    html.append('</code></dd></div><div><dt>Validation</dt><dd><code>'); html.text(form.validation);
    html.append('</code></dd></div><div><dt>Protocol fields</dt><dd>');
    for (const [protocolIndex, name] of form.protocolFields.entries()) {
      if (protocolIndex > 0) html.append(', ');
      html.append('<code>'); html.text(name); html.append('</code>');
    }
    html.append('</dd></div></dl>\n<nav aria-label="Declaration sections"><a href="#fields-' + index + '">Fields (' + form.fields.length + ')</a><a href="#limits-' + index + '">Transport limits</a></nav>');
    html.append('<table id="fields-' + index + '" tabindex="-1"><caption>Declared wire fields</caption><thead><tr><th scope="col">Name</th><th scope="col">Presence</th><th scope="col">Codec and constraints</th></tr></thead><tbody>');
    for (const [fieldIndex, field] of form.fields.entries()) {
      if (fieldIndex > 0) html.append('\n');
      html.append('<tr><th scope="row"><code>'); html.text(field.name);
      html.append('</code></th><td>'); html.text(presence(field));
      html.append('</td><td><pre>');
      const schema = fieldRule(field);
      html.text(schema.length < 110 ? schema.replace(/\n */g, ' ') : schema);
      html.append('</pre></td></tr>');
    }
    html.append('</tbody></table>\n<h3 id="limits-' + index + '" tabindex="-1">Transport limits</h3><dl class="limits">');
    for (const [key, value] of Object.entries(form.limits)) {
      html.append('<div><dt><code>'); html.text(key);
      html.append('</code></dt><dd>'); html.text(limitText(key, value)); html.append('</dd></div>');
    }
    html.append('</dl>');
    for (const [label, value] of [
      ['Collections', 'collections' in form ? form.collections : undefined],
      ['File fields', 'uploads' in form ? form.uploads : undefined],
      ['Multipart limits', 'multipart' in form ? form.multipart : undefined],
    ] as const) {
      if (value === undefined) continue;
      html.append('<h3>'); html.text(label); html.append('</h3><pre>');
      html.text(JSON.stringify(value, null, 2)); html.append('</pre>');
    }
    if (catalog.forms.length > 1) html.append('<a class="back" href="#forms">Back to index</a>');
    html.append('</section>');
  }
  if (catalog.forms.length > 1) html.append('</div></div>');
  html.append('</main><footer>The catalog does not run application code or check completeness. Token values are omitted. The host handles authentication, authorization, CSRF tokens, persistence and redirected GET pages. Required keys, empty values and browser selections can differ by codec. Standard Schema refinements, transforms and output types are not inferred.</footer></body></html>\n');
  return html.finish();
}
