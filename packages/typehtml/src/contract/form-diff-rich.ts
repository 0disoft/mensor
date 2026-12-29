import type { FormEntry } from '../runtime/wire.ts';
import type { FormField, ScalarFormField } from '../form/fields.ts';
import { decodeFormTransport, getActiveTransportFields, type NormalizedTransportField } from '../form/transport.ts';
import type { UploadedFile } from '../form/upload-storage.ts';
import { decodeUploadFields, uploadCountBounds } from '../form/uploads.ts';
import type { DefinedWireForm } from '../form/wire-manifest.ts';
import { ACTION_FIELD } from '../form/action-selector.ts';
import { renderKeyedRows } from '../form/keyed-transport.ts';
import type { ReplayTarget } from './form-diff-replay.ts';

type Counts = Readonly<{ min: number; max: number }>;
type CanonicalAction = Readonly<{ id: string; primary: boolean }>;
type CountTarget = Readonly<{ kind: 'collection' | 'upload'; name: string; count: number }> |
  Readonly<{ kind: 'multipart'; count: number }>;
export type CountEvidence = Readonly<{ before: Counts; after: Counts; witnessCount?: number }>;
export type AddFormChange = (path: string, effect: 'breaking' | 'compatible' | 'unknown', message: string,
  shape?: 'changed' | 'unchanged' | 'unknown', counts?: CountEvidence, targets?: readonly ReplayTarget[]) => void;

const encoder = new TextEncoder();
const MAX_WITNESS_PARTS = 256;
const MAX_WITNESS_VALUE = 256;

/** Pick small known wire values. Do not execute declared regexes during comparison. */
export function sampleScalar(field: ScalarFormField, rowIndex?: number): string | undefined {
  if (field.type === 'boolean') return field.trueValue ?? 'on';
  if (field.type === 'string' && field.pattern !== undefined) return;
  if (field.const !== undefined) return String(field.const);
  if (field.enum !== undefined) {
    const literal = field.enum[rowIndex ?? 0];
    return literal === undefined ? undefined : String(literal);
  }
  if (field.type === 'integer') return String(Math.max(field.minimum ?? -Infinity, Math.min(field.maximum ?? Infinity, 0)));
  const length = field.minLength ?? 0;
  if (length > MAX_WITNESS_VALUE) return;
  return rowIndex === undefined ? 'x'.repeat(length) : rowIndex.toString(36).padStart(length, '0');
}

export function sampleField(field: NormalizedTransportField, keyIndex?: number): string | undefined {
  const sample = sampleScalar(field.codec, keyIndex);
  // Only use printable ASCII samples so body sizes and multipart framing stay unambiguous.
  return sample !== undefined && sample.length <= MAX_WITNESS_VALUE && /^[ -~]*$/.test(sample) ? sample : undefined;
}

function containsIndex(name: string): boolean {
  return name.includes('[');
}

/** Confirm a bounded example reaches the old declared decoders within the transport budgets. */
function hasCountWitness(form: DefinedWireForm, target: CountTarget, canonical?: CanonicalAction): boolean {
  const { prepared, definition } = form;
  const { limits, multipart, uploads = {} } = definition;
  const maxParts = Math.min(MAX_WITNESS_PARTS, limits.maxEntries, multipart?.maxParts ?? Infinity);
  // These fixed indexes can be filled jointly by text and file fields. Leave that case open.
  if (Object.keys(uploads).some(containsIndex) || Object.keys(prepared.fixedDeclarations).some(containsIndex)) return false;
  if (Object.values(prepared.collections).some(({ fields }) => Object.keys(fields).some(containsIndex))) return false;
  const protocol: FormEntry[] = [{ key: '_bc_csrf', value: 'fixture' }];
  if (definition.protocol !== undefined) protocol.push({ key: '_bc_request', value: 'fixture-request-1' });
  if (canonical !== undefined && !canonical.primary) protocol.push({ key: ACTION_FIELD, value: canonical.id });
  const active = Object.fromEntries(Object.entries(prepared.collections).map(([name, group]) => [
    name, Array.from({ length: target.kind === 'collection' && target.name === name ? target.count : group.minItems }, (_, index) => index),
  ]));
  const entries: FormEntry[] = [];
  for (const field of getActiveTransportFields(prepared, active)) {
    if (field.minOccurrences === 0) continue;
    if (protocol.length + entries.length + field.minOccurrences > maxParts) return false;
    const row = field.row;
    const isRowKey = row !== undefined && prepared.collections[row.collection]!.rowKey === row.member;
    const sample = sampleField(field, isRowKey ? row.index : undefined);
    if (sample === undefined) return false;
    for (let index = 0; index < field.minOccurrences; index++) entries.push({ key: field.name, value: sample });
  }
  // Do not use a sample that silently loses an activated row or overflows the wire limits.
  if (!decodeFormTransport(prepared, entries).validation.ok) return false;
  const keyed = canonical === undefined ? undefined
    : renderKeyedRows(prepared, Object.fromEntries(entries.map(({ key, value }) => [key, value])), active);
  const parts = keyed === undefined ? [...protocol, ...entries] : [
    ...protocol, ...keyed.order, ...entries.map(({ key, value }) => ({ key: keyed.names.get(key) ?? key, value })),
  ];
  if (parts.length > maxParts || parts.some(({ key, value }) => key.length > limits.maxKeyBytes || value.length > limits.maxValueBytes)) return false;
  if (multipart === undefined) {
    return target.kind !== 'upload' &&
      new URLSearchParams(parts.map(({ key, value }) => [key, value])).toString().length <= limits.maxBytes;
  }

  const files = new Map<string, readonly UploadedFile[]>();
  let fileCount = 0;
  const uploadBounds = Object.entries(uploads).map(([name, field]) => ({ name, ...uploadCountBounds(field) }));
  const requiredFiles = uploadBounds.reduce((total, { min }) => total + min, 0);
  let remaining = target.kind === 'multipart' ? Math.max(0, target.count - requiredFiles) : 0;
  const body: string[] = [];
  const boundary = 'typehtml-count-witness';
  for (const { key, value } of parts) body.push(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`);
  for (const { name, min, max } of uploadBounds) {
    const extra = Math.min(remaining, max - min);
    remaining -= extra;
    const count = target.kind === 'upload' && target.name === name ? target.count : min + extra;
    if (count === 0) continue;
    fileCount += count;
    if (name.length > limits.maxKeyBytes || parts.length + fileCount > maxParts || fileCount > multipart.maxFiles || fileCount > multipart.maxTotalFileBytes) return false;
    const sample: UploadedFile = { kind: 'typehtml-upload/1', field: name, name: 'fixture.txt', type: 'text/plain', size: 1,
      stream: () => new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([120])); controller.close(); } }),
    };
    files.set(name, Array.from({ length: count }, () => sample));
    const part = `--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="fixture.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n`;
    for (let index = 0; index < count; index++) body.push(part);
  }
  body.push(`--${boundary}--\r\n`);
  return remaining === 0 && encoder.encode(body.join('')).byteLength <= multipart.maxBytes && decodeUploadFields(uploads, files).issues.length === 0;
}

function compareCounts(path: string, kind: 'collection' | 'upload', name: string, before: Counts, after: Counts, form: DefinedWireForm,
  comparable: boolean, add: AddFormChange, syntheticWitness: boolean, canonical?: CanonicalAction): void {
  if (before.min === after.min && before.max === after.max) return;
  const counts = { before, after };
  if (!comparable) {
    add(path, 'unknown', 'The count bounds changed alongside a declaration that affects their interpretation.', 'unknown', counts);
    return;
  }
  const lower = after.min > before.min;
  const upper = after.max < before.max;
  if (!lower && !upper) {
    add(path, 'compatible', 'The declared count interval widened.', 'unchanged', counts);
    return;
  }
  const targets: Extract<ReplayTarget, { count: number }>[] = [];
  if (lower) targets.push({ kind, name, count: before.min, narrowing: 'lower' });
  if (upper) targets.push({ kind, name, count: Math.max(before.min, after.max + 1), narrowing: 'upper' });
  const witnessCount = syntheticWitness ? targets.find((target) => hasCountWitness(form, target, canonical))?.count : undefined;
  if (witnessCount === undefined) {
    add(path, 'unknown', 'The count interval narrowed. No previous submission was established within the other declaration limits.',
      'unchanged', counts, syntheticWitness ? undefined : targets);
  } else {
    add(path, 'breaking', 'The new count interval rejects a submission accepted by the previous declared transport.', 'unchanged', { ...counts, witnessCount });
  }
}

function pairs<T>(before: Readonly<Record<string, T>>, after: Readonly<Record<string, T>>) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().map((name) => [
    name, Object.hasOwn(before, name) ? before[name] : undefined, Object.hasOwn(after, name) ? after[name] : undefined,
  ] as const);
}

/** Replay only presence and the nonempty string bound added by action validation. */
function memberPresenceTargets(before: FormField, after: FormField, collection: string, member: string,
  equal: (a: unknown, b: unknown) => boolean,
): ReplayTarget[] {
  const targets: ReplayTarget[] = [];
  const { required: oldRequired, ...oldRule } = before;
  const { required: newRequired, ...newRule } = after;
  if (oldRule.type === 'string' && newRule.type === 'string') {
    const { minLength: oldMin = 0, ...left } = oldRule;
    const { minLength: newMin = 0, ...right } = newRule;
    if (!equal(left, right) || oldMin !== newMin && (oldMin !== 0 || newMin !== 1)) return [];
    if (oldMin !== newMin) targets.push({ kind: 'member', collection, member, sample: 'empty' });
  } else if (!equal(oldRule, newRule)) return [];
  if (!oldRequired && newRequired && !(oldRule.type === 'array' && (oldRule.minItems ?? 0) > 0)) {
    targets.unshift({ kind: 'member', collection, member, sample: 'omit' });
  }
  return targets;
}

export function compareRichDeclarations(before: DefinedWireForm, after: DefinedWireForm, add: AddFormChange,
  equal: (a: unknown, b: unknown) => boolean, pointer: (name: string) => string,
  syntheticWitness = true, canonical?: CanonicalAction, keyedReplay = false,
): void {
  for (const [name, oldGroup, newGroup] of pairs(before.prepared.collections, after.prepared.collections)) {
    const path = `/collections/${pointer(name)}`;
    if (oldGroup === undefined || newGroup === undefined) {
      add(path, 'unknown', 'The collection was added or removed. Review submitted paths and decoded rows.', 'unknown');
      continue;
    }
    const sameKey = oldGroup.rowKey === newGroup.rowKey;
    const sameFields = equal(oldGroup.fields, newGroup.fields);
    if (!sameKey) add(`${path}/rowKey`, 'unknown', 'The row identity field changed. Review uniqueness and restored row IDs.', 'unknown');
    if (!sameFields) {
      let otherChanges = !keyedReplay || !sameKey;
      if (!otherChanges) for (const [member, oldField, newField] of pairs(oldGroup.fields, newGroup.fields)) {
        if (equal(oldField, newField)) continue;
        const targets = oldField === undefined || newField === undefined ? [] : memberPresenceTargets(oldField, newField, name, member, equal);
        if (targets.length === 0) otherChanges = true;
        else add(`${path}/fields/${pointer(member)}`, 'unknown', 'The member presence or nonempty requirement changed. No replay has established a rejection.',
          'unchanged', undefined, targets);
      }
      if (otherChanges) add(`${path}/fields`, 'unknown', 'Collection member declarations changed.', 'unknown');
    }
    compareCounts(`${path}/items`, 'collection', name, { min: oldGroup.minItems, max: oldGroup.maxItems },
      { min: newGroup.minItems, max: newGroup.maxItems }, before, sameKey && (sameFields || keyedReplay), add, syntheticWitness, canonical);
  }

  for (const [name, oldField, newField] of pairs(before.definition.uploads ?? {}, after.definition.uploads ?? {})) {
    const path = `/uploads/${pointer(name)}`;
    if (oldField === undefined || newField === undefined) {
      add(path, 'unknown', 'The upload was added or removed. Review submitted file parts and decoded input.', 'unknown');
      continue;
    }
    const independent = !containsIndex(name);
    compareCounts(`${path}/files`, 'upload', name, uploadCountBounds(oldField), uploadCountBounds(newField), before, independent, add, syntheticWitness, canonical);
    if (Boolean(oldField.multiple) !== Boolean(newField.multiple)) {
      add(`${path}/multiple`, independent ? 'compatible' : 'unknown',
        'The decoded upload changed between a single file or omission and a file array.', independent ? 'changed' : 'unknown');
    }
    if (!equal(oldField.accept ?? [], newField.accept ?? [])) {
      add(`${path}/accept`, 'compatible', 'The browser file-picker hint changed. File contents remain opaque.');
    }
  }
}

export function compareMultipartFileLimit(before: DefinedWireForm, after: DefinedWireForm, add: AddFormChange,
  equal: (a: unknown, b: unknown) => boolean, canonical?: CanonicalAction,
): void {
  if (before.definition.multipart === undefined || after.definition.multipart === undefined) return;
  const { maxFiles: oldMax, ...oldLimits } = before.definition.multipart;
  const { maxFiles: newMax, ...newLimits } = after.definition.multipart;
  if (!equal(oldLimits, newLimits)) add('/multipart', 'unknown', 'Multipart limits other than file count changed. Review existing uploads.');
  if (oldMax === newMax) return;
  const counts = { before: { min: 0, max: oldMax }, after: { min: 0, max: newMax } };
  if (newMax > oldMax) {
    add('/multipart/maxFiles', 'compatible', 'The total multipart file limit was raised.', 'unchanged', counts);
  } else {
    const required = Object.values(before.definition.uploads ?? {}).reduce((total, field) => total + uploadCountBounds(field).min, 0);
    const count = Math.max(required, newMax + 1);
    if (hasCountWitness(before, { kind: 'multipart', count }, canonical)) {
      add('/multipart/maxFiles', 'breaking', 'The new total file limit rejects a submission accepted by the previous declared transport.',
        'unchanged', { ...counts, witnessCount: count });
    } else {
      add('/multipart/maxFiles', 'unknown', 'The total file limit was reduced. No previous submission exceeding it was established.',
        'unchanged', counts);
    }
  }
}
