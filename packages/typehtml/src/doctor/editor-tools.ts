import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sourceSha256 } from '../contract/behavior.ts';
import { decodeRowKey, splitRowAddress } from '../form/row-address.ts';
import { selectProjection } from './projection.ts';
import type { previewDoctorDocument } from './analyze.ts';
import { MAX_DOCUMENT_BYTES } from './config.ts';
import { hasAttribute, type FormFact } from './html.ts';
import type { DoctorDocumentConfig, LoadedDoctorConfig } from './types.ts';

type Preview = ReturnType<typeof previewDoctorDocument>;
interface Position { line: number; character: number }
function position(text: string, offset: number) {
  const lines = text.slice(0, offset).split(/\r\n?|\n/);
  return { line: lines.length - 1, character: lines.at(-1)!.length };
}
function range(text: string, start: number, end: number) {
  return { start: position(text, start), end: position(text, end) };
}

// Scan verified strict JSON only. Match the complete object path, including escaped keys.
function declaration(text: string, path: string[]) {
  const parents: (string | undefined)[] = [];
  let key: string | undefined;
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}\[\],]/g)) {
    if (token[1]) {
      key = JSON.parse(token[0].slice(0, -token[1].length));
      if (parents.length === path.length && key === path.at(-1) && parents.every((p, i) => i === 0 || p === path[i - 1])) {
        return range(text, token.index, token.index + token[0].length - token[1].length);
      }
    } else if (token[0] === '{' || token[0] === '[') {
      parents.push(key);
      key = undefined;
    } else if (token[0] === '}' || token[0] === ']') parents.pop();
    else if (token[0] === ',') key = undefined;
  }
}

function oneEdit(a: string, b: string) {
  if (a.length > b.length) return oneEdit(b, a);
  if (b.length - a.length > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + Number(a.length === b.length)) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function target(form: FormFact, point: Position) {
  const elements = [form, ...form.controls];
  return elements.find(item => {
    const loc = item.element.sourceCodeLocation?.startTag;
    if (!loc || point.line < loc.startLine - 1 || point.line > loc.endLine - 1) return false;
    return (point.line > loc.startLine - 1 || point.character >= loc.startCol - 1) &&
      (point.line < loc.endLine - 1 || point.character < loc.endCol - 1);
  });
}

export async function editorTools(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig, preview: Preview,
  uri: string, version: number, html: string, point: Position, definition: boolean) {
  const none = definition ? null : [];
  if (!point || !Number.isInteger(point.line) || !Number.isInteger(point.character) || preview.incomplete) return none;
  for (const form of preview.parsed.forms) {
    const item = target(form, point);
    if (!item || !form.id || preview.parsed.formIds.get(form.id)?.length !== 1) continue;
    const bindings = document.bindings.filter(binding => binding.formId === form.id);
    const binding = bindings[0];
    if (!binding || bindings.length !== 1) return none;
    const { check, canonical, sourceIssue } = selectProjection(loaded, form.id, binding.actionId);
    if (!check || sourceIssue !== undefined) return none;
    if (binding.additionalActionIds?.length) {
      // Only shared declarations of one verified canonical contract are unambiguous.
      if (!canonical || !definition) return none;
      for (const id of binding.additionalActionIds) {
        const action = selectProjection(loaded, form.id, id);
        if (!action.canonical || action.sourceIssue !== undefined || action.check?.source.sha256 !== check.source.sha256) return none;
      }
    }
    const name = 'name' in item ? item.name : null;
    const fields = 'transport' in check ? check.transport.fixedDeclarations : check.input.schema.properties;
    const findings = preview.findings.filter(f => f.evidenceRef?.offset === item.location.offset);
    const path = resolve(loaded.baseDir, check.source.path);
    let text: string;
    try {
      const info = await stat(path);
      if (!info.isFile() || info.size > MAX_DOCUMENT_BYTES) return none;
      const bytes = await readFile(path);
      if (sourceSha256(bytes) !== check.source.sha256) return none;
      text = bytes.toString('utf8');
    } catch { return none; }
    if (definition) {
      let keys = canonical ? ['actions', binding.actionId] : ['path'];
      if (name && Object.hasOwn(fields, name)) keys = 'transport' in check ? ['fields', name] : ['input', 'properties', name];
      else if (name && 'uploads' in check && Object.hasOwn(check.uploads, name)) keys = ['uploads', name];
      else if (name) {
        const address = canonical ? splitRowAddress(name) : undefined;
        if (address) {
          if (decodeRowKey(address.token) === undefined) return null;
          keys = ['collections', address.collection, 'fields', address.member];
        } else {
          const row = /^([^\[]+)\[\d+\]\.(.+)$/.exec(name);
          if (!row) return null;
          keys = ['collections', row[1]!, 'fields', row[2]!];
        }
      } else {
        const pointer = findings.find(f => f.schemaPath)?.schemaPath;
        if (pointer?.startsWith('/transport/declarations/')) keys = ['fields', pointer.split('/')[3]!.replaceAll('~1','/').replaceAll('~0','~')];
        if (pointer === '/action/encoding' && 'uploads' in check) keys = ['multipart'];
      }
      const location = declaration(text, keys);
      return location && { uri: pathToFileURL(path).href, range: location };
    }
    const action = (title: string, start: number, end: number, newText: string) => [{
      title, kind: 'quickfix', edit: { documentChanges: [{ textDocument: { uri, version },
        edits: [{ range: range(html, start, end), newText }] }] },
    }];
    const encodingMismatch = preview.findings.some(f => f.subcode === 'encoding-mismatch' &&
      (f.evidenceRef?.offset === item.location.offset || (item === form && form.controls.some(c => c.location.offset === f.evidenceRef?.offset))));
    if (encodingMismatch && check.action.encoding === 'multipart' &&
        !hasAttribute(form.element, 'enctype') && !form.controls.some(c => hasAttribute(c.element, 'formenctype'))) {
      const offset = form.location.offset + '<form'.length;
      return action('Add multipart form encoding', offset, offset, ' enctype="multipart/form-data"');
    }
    if (name && 'type' in item && item.type !== 'file' && findings.some(f => f.subcode === 'unknown-wire-field' || f.subcode === 'unregistered-field')) {
      const candidates = Object.keys(fields).filter(field => oneEdit(name, field));
      const next = candidates[0];
      const attr = item.element.sourceCodeLocation?.attrs?.name;
      if (!attr || candidates.length !== 1 || !next || !/^[\w.-]+$/.test(next) ||
          form.controls.some(c => c.name === next) || form.controls.filter(c => c.name === name).length !== 1) return [];
      return action('Rename field to ' + next, attr.startOffset, attr.endOffset, 'name="' + next + '"');
    }
  }
  return none;
}
