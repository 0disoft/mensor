import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { escapeHtml } from '../render/html-escape.ts';
import { splitRowAddress } from '../form/row-address.ts';

type Element = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.Node;
type Patch = Readonly<{ start: number; end: number; text: string }>;
export const marker = '[REDACTED]';
export const CAPTURE_STATE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,100}$/;

export function redactionNames(fields: readonly string[] = []): readonly string[] {
  if (!Array.isArray(fields) || fields.length > 1024 || fields.some((field) => typeof field !== 'string' || field.length === 0 || field.length > 1024)) throw new TypeError('invalid capture redaction fields');
  return Object.freeze([...new Set(['_bc_csrf', '_bc_request', ...fields])]);
}

export function matchesRedactedField(name: string, fields: ReadonlySet<string>): boolean {
  if (fields.has(name)) return true;
  const row = splitRowAddress(name);
  return row !== undefined && fields.has(`${row.collection}[].${row.member}`);
}

export interface ParsedCaptureHtml {
  readonly html: string;
  readonly document: DefaultTreeAdapterTypes.Document;
  readonly incompleteTag: boolean;
}

function parseCapture(html: string, scriptingEnabled: boolean, onParse?: () => void): ParsedCaptureHtml {
  let incompleteTag = false;
  onParse?.();
  const document = parse(html, {
    scriptingEnabled, sourceCodeLocationInfo: true,
    onParseError: error => { if (error.code === 'eof-in-tag') incompleteTag = true; },
  });
  return { html, document, incompleteTag };
}

/** Scripted tree with source locations and parse errors for read-only analysis and redaction. */
export function parseCapturedHtml(html: string, onParse?: () => void): ParsedCaptureHtml {
  return parseCapture(html, true, onParse);
}

/** Remove only declared control values, preserving native structural flags and surrounding source. */
export function redactCapturedHtml(source: string | ParsedCaptureHtml, fields: readonly string[] = [], onParse?: () => void): Readonly<{ html: string; fields: readonly string[]; controls: number }> {
  const names = redactionNames(fields);
  const sensitive = new Set(names);
  const matches = (name: string) => matchesRedactedField(name, sensitive);
  const { html, document, incompleteTag } = typeof source === 'string' ? parseCapturedHtml(source, onParse) : source;
  const elements: Element[] = [];
  const visit = (node: Node) => {
    if ('tagName' in node) elements.push(node);
    if ('childNodes' in node) for (const child of node.childNodes) visit(child);
    if ('content' in node && node.tagName === 'template') visit(node.content);
  };
  visit(document);
  // The scripting-enabled parser treats the controls inside noscript as raw text.
  const fallback = elements.some(element => element.tagName === 'noscript') ? parseCapture(html, false, onParse) : undefined;
  if (fallback !== undefined) visit(fallback.document);
  if (incompleteTag || fallback?.incompleteTag) throw new TypeError('capture HTML contains an incomplete tag that cannot be safely redacted');
  const attribute = (element: Element, name: string) => element.attrs.find((attr) => attr.name === name)?.value;
  const lists = new Set<string>();
  for (const element of elements) if (element.tagName === 'input' && (matches(attribute(element, 'name') ?? '') || attribute(element, 'type')?.toLowerCase() === 'password')) {
    const list = attribute(element, 'list'); if (list !== undefined) lists.add(list);
  }
  const patches: Patch[] = [];
  const handled = new Set<number>();
  let controls = 0;
  const redactElement = (element: Element, contents: boolean) => {
    const location = element.sourceCodeLocation;
    if (location?.startTag === undefined) throw new TypeError('sensitive capture control has no source location');
    const start = location.startTag.startOffset;
    if (handled.has(start)) return;
    handled.add(start);
    const sensitiveAttribute = (name: string) => name === 'value' || element.tagName === 'option' && name === 'label';
    if (element.attrs.some((attr) => sensitiveAttribute(attr.name))) {
      // Native option labels can contain the same private data as values/text. Regeneration
      // also removes duplicate raw value/label attributes which the parser already discarded.
      const attributes = element.attrs.map((attr) => ` ${attr.prefix ? `${attr.prefix}:` : ''}${attr.name}="${escapeHtml(sensitiveAttribute(attr.name) ? marker : attr.value)}"`).join('');
      patches.push({ start, end: location.startTag.endOffset, text: `<${element.tagName}${attributes}>` });
    }
    if (contents) patches.push({ start: location.startTag.endOffset, end: location.endTag?.startOffset ?? location.endOffset, text: marker });
    controls++;
  };
  const redactOptions = (element: Element) => {
    for (const child of element.childNodes) {
      if (!('tagName' in child)) continue;
      if (child.tagName === 'option') redactElement(child, true); else redactOptions(child);
    }
  };
  for (const element of elements) {
    const named = matches(attribute(element, 'name') ?? '');
    if (element.tagName === 'input' && (named || attribute(element, 'type')?.toLowerCase() === 'password')) redactElement(element, false);
    else if (named && ['textarea', 'button', 'output'].includes(element.tagName)) redactElement(element, true);
    else if (element.tagName === 'select' && named || element.tagName === 'datalist' && lists.has(attribute(element, 'id') ?? '')) redactOptions(element);
  }
  patches.sort((left, right) => left.start - right.start || right.end - left.end);
  let offset = 0; const chunks: string[] = [];
  for (const patch of patches) {
    if (patch.start < offset) continue; // An enclosing redacted text region already removes this patch.
    chunks.push(html.slice(offset, patch.start), patch.text); offset = patch.end;
  }
  chunks.push(html.slice(offset));
  return Object.freeze({ html: chunks.join(''), fields: names, controls });
}
