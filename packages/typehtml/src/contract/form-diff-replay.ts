import { sourceSha256 } from './behavior.ts';
import { SUPPORTED_CSRF_FIELD, SUPPORTED_REQUEST_KEY_FIELD } from './types.ts';
import type { DefinedForm } from '../form/definition.ts';
import type { ScalarFormField } from '../form/fields.ts';
import type { DefinedFormContract } from '../form/contract-definition.ts';
import { bindContractAction } from '../form/bind-contract.ts';
import { bindSchemaForm } from '../form/schema-form.ts';
import { readSchemaRequest } from '../form/schema-request.ts';
import { getActiveTransportFields } from '../form/transport.ts';
import { ACTION_FIELD } from '../form/action-selector.ts';
import { renderKeyedRows } from '../form/keyed-transport.ts';
import type { TemporaryUploadStore } from '../form/upload-storage.ts';
import { uploadCountBounds } from '../form/uploads.ts';
import { urlEncodedLength } from '../form/url-encoded-size.ts';
import type { DefinedWireForm } from '../form/wire-manifest.ts';
import { validateBusinessInput } from '../runtime/input.ts';
import { readUrlEncodedForm, WireError, type FormEntry } from '../runtime/wire.ts';
import { rejectedField } from '../runtime/wire-rejection.ts';
import { sampleField, sampleScalar } from './form-diff-rich.ts';

export type ReplayForm = DefinedForm | DefinedWireForm;
const replayLimits = {
  '/limits/maxBytes': 'BODY_TOO_LARGE', '/limits/maxEntries': 'TOO_MANY_ENTRIES',
  '/limits/maxKeyBytes': 'KEY_TOO_LARGE', '/limits/maxValueBytes': 'VALUE_TOO_LARGE',
  '/multipart/maxBytes': 'BODY_TOO_LARGE', '/multipart/maxParts': 'TOO_MANY_PARTS',
  '/multipart/maxFiles': 'TOO_MANY_FILES', '/multipart/maxFileBytes': 'FILE_TOO_LARGE',
  '/multipart/maxTotalFileBytes': 'TOTAL_FILES_TOO_LARGE',
} as const;
type ReplayLimit = keyof typeof replayLimits;
export type ReplayTarget = Readonly<{ kind: 'collection' | 'upload'; name: string; count: number; narrowing: 'lower' | 'upper' }> |
  Readonly<{ kind: 'member'; collection: string; member: string; sample: 'omit' | 'empty' }> |
  Readonly<{ kind: 'limit'; path: ReplayLimit; threshold: number }>;

export type ReplayUnknownReason = 'out-of-scope' | 'no-candidate' | 'budget-exhausted' | 'before-rejected' | 'no-confirmed-rejection';

export function limitReplayTargets(domain: 'limits' | 'multipart', key: string, threshold: number): ReplayTarget[] {
  const path = `/${domain}/${key}`;
  return Object.hasOwn(replayLimits, path) ? [{ kind: 'limit', path: path as ReplayLimit, threshold }] : [];
}

type TextPart = FormEntry & { maxLength?: number };
type FilePart = { name: string; bytes: number };
type Mode = 'minimal' | 'text' | 'files' | 'rows' | 'combined';
const MAX_PARTS = 256;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_REPLAYS = 64;
export const replayPolicy = Object.freeze({ algorithm: 'strict-replay/1', maxParts: MAX_PARTS,
  maxBodyBytes: MAX_BODY_BYTES, maxReplays: MAX_REPLAYS });
const BOUNDARY = 'typehtml-compatibility-v4';
const PART_START = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="`;
const TEXT_HEADER_END = '"\r\n\r\n';
const FILE_HEADER_END = '"; filename="fixture.txt"\r\nContent-Type: text/plain\r\n\r\n';
const PART_END = '\r\n';
const BODY_END = `--${BOUNDARY}--\r\n`;
const ORIGIN = 'http://typehtml.invalid';
const encode = new TextEncoder();

const identity = { '~standard': { version: 1 as const, vendor: 'typehtml-compare', validate: (value: unknown) => ({ value }) } };
const discardUploads: TemporaryUploadStore = {
  async open(metadata) {
    let size = 0;
    return {
      async write(bytes) { size += bytes.byteLength; },
      async finish() {
        return { ...metadata, kind: 'typehtml-upload/1', size,
          stream() { throw new TypeError('comparison does not read upload contents'); } };
      },
      async dispose() { size = 0; },
    };
  },
};

function pattern(field: ScalarFormField): boolean {
  return field.type === 'string' && field.pattern !== undefined;
}

function prepareReplay(form: ReplayForm, canonical?: DefinedFormContract) {
  const requestKey = form.definition.protocol !== undefined;
  if ('prepared' in form) {
    if (form.prepared.fields.some(({ codec }) => pattern(codec))) return;
    const schema = canonical === undefined ? bindSchemaForm(form, { input: identity, output: identity })
      : canonical.actions[form.id]!.declaration.output === 'opaque'
        ? bindContractAction(canonical, form.id, { input: identity, output: identity })
        : bindContractAction(canonical, form.id, { input: identity });
    return async (request: Request) => {
      const input = await readSchemaRequest(schema, request, requestKey, discardUploads);
      try { return await input.validate(); }
      finally { await input.dispose?.(); }
    };
  }
  if (Object.values(form.input.schema.properties).some(pattern)) return;
  return async (request: Request) => {
    const parsed = await readUrlEncodedForm(request, { ...form.limits,
      csrfField: SUPPORTED_CSRF_FIELD, requestKeyField: SUPPORTED_REQUEST_KEY_FIELD, expectRequestKey: requestKey,
    });
    return validateBusinessInput(form.input, parsed.fields);
  };
}

function stretch(codec: ScalarFormField, value: string, limit: number) {
  if (codec.type !== 'string' || codec.const !== undefined || codec.enum !== undefined || !/^x*$/.test(value)) return undefined;
  return Math.min(codec.maxLength ?? Infinity, limit, MAX_BODY_BYTES);
}

function bodyFor(text: readonly TextPart[], files: readonly FilePart[], multipart: boolean) {
  if (!multipart) return new URLSearchParams(text.map(({ key, value }) => [key, value])).toString();
  const parts = text.map(({ key, value }) => PART_START + key + TEXT_HEADER_END + value + PART_END);
  for (const { name, bytes } of files) {
    parts.push(PART_START + name + FILE_HEADER_END + 'x'.repeat(bytes) + PART_END);
  }
  parts.push(BODY_END);
  return parts.join('');
}

function addedTextBytes({ key, value }: TextPart, multipart: boolean): number {
  // Each URL-encoded entry added after the initial protocol entry starts with &.
  return multipart ? PART_START.length + key.length + TEXT_HEADER_END.length + value.length + PART_END.length
    : urlEncodedLength(key) + urlEncodedLength(value) + 2;
}

function emptyFileBytes(name: string): number {
  return PART_START.length + name.length + FILE_HEADER_END.length + PART_END.length;
}

function sampleKeyedRows(form: DefinedWireForm, fields: ReturnType<typeof getActiveTransportFields>,
  active: Parameters<typeof renderKeyedRows>[2],
) {
  const keys: Record<string, string> = Object.create(null);
  for (const field of fields) {
    const { name, row } = field;
    if (row === undefined || form.prepared.collections[row.collection]!.rowKey !== row.member) continue;
    const key = sampleField(field, row.index);
    if (key === undefined) return;
    keys[name] = key;
  }
  try { return renderKeyedRows(form.prepared, keys, active); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return; // The synthetic row keys do not form a valid keyed layout.
  }
}

function candidate(form: ReplayForm, target: ReplayTarget, mode: Mode, keyed: boolean, nextFileLimit?: number) {
  const rich = 'prepared' in form ? form : undefined;
  const { limits } = form.definition;
  const multipart = rich?.definition.multipart;
  const maxParts = Math.min(MAX_PARTS, limits.maxEntries, multipart?.maxParts ?? Infinity);
  const maxBytes = Math.min(MAX_BODY_BYTES, multipart?.maxBytes ?? limits.maxBytes);
  const uploads = Object.entries(rich?.definition.uploads ?? {}).map(([name, field]) => ({ name, ...uploadCountBounds(field) }));
  const text: TextPart[] = [{ key: SUPPORTED_CSRF_FIELD, value: 'fixture' }];
  if (form.definition.protocol !== undefined) text.push({ key: SUPPORTED_REQUEST_KEY_FIELD, value: 'typehtml-fixture-1' });
  if (keyed) text.push({ key: ACTION_FIELD, value: form.id });
  const optional: { part: TextPart; copies: number }[] = [];
  function add(key: string, min: number, max: number, codec: ScalarFormField, value: string | undefined, rowKey = false) {
    if (value === undefined || !/^[ -~]*$/.test(value) || Buffer.byteLength(key) > limits.maxKeyBytes ||
        Buffer.byteLength(value) > limits.maxValueBytes) return min === 0;
    if (text.length + min > maxParts) return false;
    const part = { key, value, maxLength: rowKey ? undefined : stretch(codec, value, limits.maxValueBytes) };
    for (let index = 0; index < min; index++) text.push(part);
    if (max > min) optional.push({ part, copies: Math.min(max - min, maxParts) });
    return true;
  }
  if (rich !== undefined) {
    const groups = Object.entries(rich.prepared.collections);
    const firstRows = Object.fromEntries(groups.map(([name, group]) => [name, group.maxItems === 0 ? [] : [0]]));
    const widths = new Map<string, number>();
    let minimum = text.length + uploads.reduce((total, { name, min }) =>
      total + (target.kind === 'upload' && target.name === name ? target.count : min), 0);
    for (const { row, minOccurrences } of getActiveTransportFields(rich.prepared, firstRows)) {
      if (row === undefined) minimum += minOccurrences;
      else widths.set(row.collection, (widths.get(row.collection) ?? 0) + minOccurrences);
    }
    const rows = groups.map(([name, group]) => ({
      name, maximum: group.maxItems, width: Math.max(1, widths.get(name) ?? 0) + Number(keyed),
      count: target.kind === 'collection' && target.name === name ? target.count
        : target.kind === 'member' && target.collection === name ? Math.max(1, group.minItems) : group.minItems,
    }));
    if (rows.some(({ count, maximum }) => count > maximum)) return;
    minimum += rows.reduce((total, row) => total + row.count * row.width, 0);
    if (minimum > maxParts) return;
    let room = maxParts - minimum;
    let wanted = target.kind === 'limit' && ['/limits/maxEntries', '/multipart/maxParts'].includes(target.path)
      ? Math.max(0, target.threshold + 1 - minimum) : room;
    const active = Object.fromEntries(rows.map(({ name, maximum, width, count }) => {
      const more = mode !== 'rows' && mode !== 'combined' ? 0 : Math.min(maximum - count, Math.floor(room / width), Math.ceil(wanted / width));
      room -= more * width;
      wanted = Math.max(0, wanted - more * width);
      return [name, Array.from({ length: count + more }, (_, index) => index)];
    }));
    const fields = getActiveTransportFields(rich.prepared, active);
    const layout = keyed ? sampleKeyedRows(rich, fields, active) : undefined;
    if (keyed) {
      if (layout === undefined || layout.order.some(({ key, value }) => key.length > limits.maxKeyBytes || value.length > limits.maxValueBytes)) return;
      text.push(...layout.order);
    }
    for (const field of fields) {
      const { row } = field;
      const name = layout?.names.get(field.name) ?? field.name;
      if (target.kind === 'member' && row?.collection === target.collection && row.member === target.member && row.index === 0) {
        if (target.sample === 'empty' && !add(name, 1, 1, field.codec, '')) return;
        continue;
      }
      const rowKey = field.row !== undefined && rich.prepared.collections[field.row.collection]!.rowKey === field.row.member;
      if (!add(name, field.minOccurrences, field.maxOccurrences ?? maxParts, field.codec,
        sampleField(field, rowKey ? field.row!.index : undefined), rowKey)) return;
    }
  } else if ('input' in form) {
    const required = new Set(form.input.schema.required);
    for (const [name, field] of Object.entries(form.input.schema.properties)) {
      if (!add(name, Number(required.has(name)), 1, field, sampleScalar(field))) return;
    }
  }
  const files: FilePart[] = [];
  for (const { name, min } of uploads) {
    const count = target.kind === 'upload' && target.name === name ? target.count : min;
    if (text.length + files.length + count > maxParts || files.length + count > (multipart?.maxFiles ?? 0)) return;
    for (let index = 0; index < count; index++) files.push({ name, bytes: 0 });
  }
  const partRoom = () => maxParts - text.length - files.length;
  if (target.kind === 'limit' && mode !== 'minimal') {
    // Names and samples are ASCII. Count candidate bytes without materializing each prefix.
    let bodyBytes = multipart === undefined ? -1 : BODY_END.length;
    for (const part of text) bodyBytes += addedTextBytes(part, multipart !== undefined);
    for (const { name } of files) bodyBytes += emptyFileBytes(name);
    if (bodyBytes > maxBytes) return;
    const { path, threshold } = target;
    const bodyLimit = path.endsWith('/maxBytes');
    const partLimit = path === '/limits/maxEntries' || path === '/multipart/maxParts';
    const fileSize = path === '/multipart/maxFileBytes' || path === '/multipart/maxTotalFileBytes';
    const maxFiles = path === '/multipart/maxFiles';
    // Isolate an aggregate rejection even when the per-file limit also decreased.
    const fileLimit = Math.min(multipart?.maxFileBytes ?? Infinity,
      path === '/multipart/maxTotalFileBytes' ? nextFileLimit ?? Infinity : Infinity);
    if ((mode === 'text' || mode === 'combined') && (partLimit || bodyLimit || path === '/limits/maxKeyBytes' || path === '/limits/maxValueBytes')) {
      for (const { part, copies } of optional) {
        if (path === '/limits/maxKeyBytes' && part.key.length <= threshold ||
            path === '/limits/maxValueBytes' && (part.maxLength ?? part.value.length) <= threshold) continue;
        // One optional value suffices to try a key/value limit; count probes can fill repeated fields.
        const count = Math.min(copies, partRoom(), partLimit ? Math.max(0, threshold + 1 - text.length - files.length) : 1);
        const size = addedTextBytes(part, multipart !== undefined);
        for (let index = 0; index < count; index++) {
          if (bodyBytes + size > maxBytes) break;
          text.push(part);
          bodyBytes += size;
          if (bodyLimit && bodyBytes > threshold) break;
        }
        if (bodyLimit && bodyBytes > threshold) break;
      }
    }
    if ((mode === 'files' || mode === 'combined') && multipart !== undefined && (partLimit || bodyLimit || fileSize || maxFiles)) {
      for (const { name, min, max } of uploads) {
        const needed = maxFiles ? threshold + 1 - files.length : partLimit ? threshold + 1 - text.length - files.length :
          path === '/multipart/maxFileBytes' ? Number(files.length === 0) :
          fileSize && nextFileLimit !== undefined ? Math.ceil((threshold + 1) / fileLimit) - files.length : Infinity;
        const count = Math.min(max - min, partRoom(), multipart.maxFiles - files.length, Math.max(0, needed));
        const size = emptyFileBytes(name);
        for (let index = 0; index < count; index++) {
          if (bodyBytes + size > maxBytes) break;
          files.push({ name, bytes: 0 });
          bodyBytes += size;
          if (bodyLimit && bodyBytes > threshold) break;
        }
        if (bodyLimit && bodyBytes > threshold) break;
      }
    }
    if ((mode === 'text' || mode === 'rows') && (bodyLimit || path === '/limits/maxValueBytes')) {
      for (const [index, part] of text.entries()) {
        const needed = bodyLimit ? threshold + 1 - bodyBytes : threshold + 1 - part.value.length;
        const extra = Math.min(needed, (part.maxLength ?? part.value.length) - part.value.length, maxBytes - bodyBytes);
        if (extra <= 0) continue;
        text[index] = { ...part, value: part.value + 'x'.repeat(extra) };
        bodyBytes += extra;
        if (!bodyLimit || bodyBytes > threshold) break;
      }
    }
    if (mode === 'files' && multipart !== undefined && (bodyLimit || fileSize)) {
      let total = 0;
      for (const file of files) {
        const needed = bodyLimit ? threshold + 1 - bodyBytes : path === '/multipart/maxFileBytes' ? threshold + 1 : threshold + 1 - total;
        file.bytes = Math.max(0, Math.min(needed, fileLimit, multipart.maxTotalFileBytes - total, maxBytes - bodyBytes));
        total += file.bytes;
        bodyBytes += file.bytes;
        if (bodyLimit ? bodyBytes > threshold : path === '/multipart/maxFileBytes' && file.bytes > threshold) break;
      }
    }
  }
  const body = bodyFor(text, files, multipart !== undefined);
  if (body.length > maxBytes) return;
  const contentType = multipart === undefined ? 'application/x-www-form-urlencoded' : `multipart/form-data; boundary=${BOUNDARY}`;
  return { contentType, bytes: encode.encode(body), entries: text.length + files.length, files: files.length };
}

export function createTransportReplay(before: ReplayForm, after: ReplayForm, strictAttribution = false,
  canonical?: Readonly<{ before: DefinedFormContract; after: DefinedFormContract }>,
) {
  const parseBefore = prepareReplay(before, canonical?.before);
  const parseAfter = prepareReplay(after, canonical?.after);
  let budget = MAX_REPLAYS;
  async function outcome(parse: NonNullable<typeof parseBefore>, request: Request) {
    try {
      const result = await parse(request);
      if (result.ok) return { status: 'accepted' as const, codes: [] };
      return { status: 'rejected' as const, codes: [...result.issues.map(({ code }) => code),
        ...(result.unknownKeys.length === 0 ? [] : ['UNKNOWN_FIELD'])], unknownKeys: result.unknownKeys, issues: result.issues };
    } catch (error) {
      if (!(error instanceof WireError)) throw error;
      return { status: 'rejected' as const, codes: [error.code], httpStatus: error.status, field: rejectedField(error) };
    }
  }
  const unknown = (reason: ReplayUnknownReason) => ({ status: 'unknown' as const, reason });
  return async (target: ReplayTarget) => {
    if (parseBefore === undefined || parseAfter === undefined || before.path !== after.path ||
        before.definition.protocol?.requestKey !== after.definition.protocol?.requestKey ||
        ('prepared' in before && before.definition.multipart !== undefined) !== ('prepared' in after && after.definition.multipart !== undefined)) return unknown('out-of-scope');
    const canonicalMultipart = canonical !== undefined && 'prepared' in before && before.definition.multipart !== undefined;
    if (canonical !== undefined && !canonicalMultipart && (target.kind === 'upload' ||
      target.kind === 'limit' && target.path !== '/limits/maxBytes' && target.path !== '/limits/maxEntries')) return unknown('out-of-scope');
    const modes: Mode[] = target.kind === 'limit' ? ['minimal', 'text', 'files', 'rows'] : ['minimal'];
    if (canonicalMultipart && target.kind === 'limit' && (target.path === '/multipart/maxParts' || target.path === '/limits/maxEntries')) {
      modes.push('combined');
    }
    const seen = new Set<string>();
    let acceptedBefore = false;
    for (const mode of modes) {
      if (!strictAttribution && budget <= 0) break;
      const sample = candidate(before, target, mode, canonical !== undefined,
        canonicalMultipart && 'prepared' in after ? after.definition.multipart?.maxFileBytes : undefined);
      if (sample === undefined) continue;
      const sha256 = sourceSha256(sample.bytes);
      if (seen.has(sha256)) continue;
      if (budget <= 0) return unknown('budget-exhausted');
      seen.add(sha256);
      budget--;
      const request = () => new Request(ORIGIN + before.path, { method: 'POST', body: sample.bytes,
        headers: { 'content-type': sample.contentType } });
      if ((await outcome(parseBefore, request())).status !== 'accepted') continue;
      acceptedBefore = true;
      const rejected = await outcome(parseAfter, request());
      if (rejected.status !== 'rejected') continue;
      const codes = target.kind === 'limit' ? [replayLimits[target.path]] : target.kind === 'member' ?
        [target.sample === 'omit' ? 'REQUIRED' : 'MIN_LENGTH'] : target.kind === 'upload' ?
        target.narrowing === 'lower' ? ['MIN_FILES', 'REQUIRED'] : ['MAX_FILES'] :
        target.narrowing === 'lower' ? ['MIN_ITEMS'] : canonical === undefined ? ['UNKNOWN_FIELD', 'INVALID_KEY'] : ['INVALID_ROW_ORDER'];
      const code = codes.find((code) => {
        if (!rejected.codes.includes(code)) return false;
        if (!strictAttribution || target.kind === 'limit') return true;
        if (target.kind === 'member') return rejected.issues?.some(issue =>
          issue.code === code && issue.field === `${target.collection}[0].${target.member}`);
        if (target.kind === 'upload') return rejected.issues?.some((issue) => issue.code === code && issue.field === target.name);
        if (target.narrowing === 'lower') return rejected.issues?.some((issue) =>
          issue.code === code && rejectedField(issue) === target.name);
        if (canonical !== undefined) return rejected.field === target.name;
        const prefix = `${target.name}[`;
        return rejected.field?.startsWith(prefix) || rejected.unknownKeys?.some((key) => key.startsWith(prefix));
      });
      if (code === undefined || target.kind === 'collection' && target.narrowing === 'upper' &&
          rejected.unknownKeys !== undefined && !rejected.unknownKeys.some((key) => key.startsWith(target.name + '['))) continue;
      return { status: 'witness' as const, witness: { contentType: sample.contentType, bodySha256: sha256, bodyBytes: sample.bytes.byteLength,
        entries: sample.entries, files: sample.files, ...('count' in target ? { count: target.count } : {}),
        before: 'accepted' as const, after: { code, ...(rejected.httpStatus === undefined ? {} : { httpStatus: rejected.httpStatus }) } } };
    }
    return unknown(acceptedBefore ? 'no-confirmed-rejection' : seen.size > 0 ? 'before-rejected' : 'no-candidate');
  };
}

export type TransportWitness = Extract<Awaited<ReturnType<ReturnType<typeof createTransportReplay>>>, { status: 'witness' }>['witness'];
