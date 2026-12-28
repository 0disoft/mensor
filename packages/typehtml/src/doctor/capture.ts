import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { sourceSha256 } from '../contract/behavior.ts';
import { CAPTURE_STATE_ID, marker, matchesRedactedField, redactCapturedHtml, redactionNames } from './capture-redaction.ts';
import type { DoctorBindingConfig, DoctorConfig, DoctorDocumentConfig, DoctorInputConfig } from './types.ts';

export interface RenderedSnapshotSelection {
  /** Stable route/state identifier; each selected state must be declared separately. */
  readonly id: string;
  readonly url: string;
  readonly bindings: readonly DoctorBindingConfig[];
}

export interface RenderedSnapshot {
  readonly id: string;
  readonly html: string;
  readonly sha256: string;
  readonly document: DoctorDocumentConfig;
}

export interface RenderedCollection {
  readonly format: 'typehtml-rendered-snapshots/1';
  readonly applicationCompleteness: 'not-evaluated';
  readonly snapshots: readonly RenderedSnapshot[];
}

export interface SelectedSnapshot extends RenderedSnapshot {
  readonly capture: Readonly<{ httpStatus: number; controls: number }>;
}

export interface SelectedRenderedCollection {
  readonly format: 'typehtml-rendered-snapshots/2';
  readonly applicationCompleteness: 'not-evaluated';
  readonly redactedFields: readonly string[];
  readonly snapshots: readonly SelectedSnapshot[];
}

export interface CollectSelectedHtmlOptions extends CollectRenderedHtmlOptions {
  readonly selections: readonly (RenderedSnapshotSelection & Readonly<{ expectedStatus: number }>)[];
  readonly redactFields?: readonly string[];
}

export interface CollectRenderedHtmlOptions {
  readonly selections: readonly RenderedSnapshotSelection[];
  readonly allowedOrigins: readonly string[];
  /** Render a selected state inside the host framework. TypeHTML never imports or executes app modules. */
  readonly render?: (selection: RenderedSnapshotSelection, context: Readonly<{ signal: AbortSignal }>) => string | Response | Promise<string | Response>;
  readonly fetch?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
  readonly maxBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxSnapshots?: number;
}

type CaptureLimits = { timeoutMs: number; concurrency: number; maxBytes: number; maxTotalBytes: number; maxSnapshots: number };
type CaptureCallbacks = Readonly<{
  render: CollectRenderedHtmlOptions['render'];
  fetch: typeof globalThis.fetch;
  receiver: CollectRenderedHtmlOptions;
}>;
const DEFAULTS: Readonly<CaptureLimits> = Object.freeze({ timeoutMs: 30_000, concurrency: 4, maxBytes: 2 * 1024 * 1024, maxTotalBytes: 100 * 1024 * 1024, maxSnapshots: 100 });

function positive(value: number, name: string, maximum = Number.MAX_SAFE_INTEGER): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new RangeError(`invalid capture ${name}`);
  return value;
}

function validateOrigins(origins: readonly string[]): ReadonlySet<string> {
  const result = new Set<string>();
  for (const origin of origins) {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new TypeError('capture origins must be serialized HTTP(S) origins');
    result.add(origin);
  }
  if (result.size === 0) throw new TypeError('capture requires an explicit allowed origin');
  return result;
}

export async function boundedHtml(response: Response, maxBytes: number, signal: AbortSignal, assertActive: () => void, expectedStatus?: number): Promise<string> {
  try {
    if (expectedStatus !== undefined && response.status !== expectedStatus) throw new TypeError(`capture did not return declared HTTP ${expectedStatus}`);
    if (expectedStatus === undefined && !response.ok) throw new Error(`capture HTTP ${response.status}`);
    const contentType = response.headers.get('content-type') ?? '';
    if (!/^text\/html(?:\s*;|$)/i.test(contentType)) throw new TypeError('capture response must be text/html');
    for (const charset of contentType.matchAll(/;\s*charset\s*=\s*"?([^";\s]+)/gi)) {
      if (charset[1]!.toLowerCase() !== 'utf-8') throw new TypeError('capture response must use UTF-8');
    }
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^[0-9]+$/.test(declared) || BigInt(declared) > BigInt(maxBytes))) throw new RangeError('capture response exceeds maxBytes');
  } catch (error) { void response.body?.cancel().catch(() => undefined); throw error; }
  return boundedResponseText(response, maxBytes, signal, assertActive);
}

export async function boundedResponseText(response: Response, maxBytes: number, signal: AbortSignal, assertActive: () => void): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    assertActive();
    for (;;) {
      const result = await reader.read();
      assertActive();
      if (result.done) { done = true; break; }
      size += result.value.byteLength;
      if (size > maxBytes) throw new RangeError('capture response exceeds maxBytes');
      chunks.push(result.value.slice());
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!done) { try { void reader.cancel().catch(() => undefined); } catch { /* Preserve the capture failure. */ } }
    reader.releaseLock();
  }
}

async function captureOne(selection: RenderedSnapshotSelection, callbacks: CaptureCallbacks, limits: CaptureLimits, parent: AbortSignal, expectedStatus?: number): Promise<RenderedSnapshot> {
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const deadline = performance.now() + limits.timeoutMs;
  const timeoutError = new DOMException('rendered HTML capture timed out', 'TimeoutError');
  const assertActive = () => {
    signal.throwIfAborted();
    // Ready promises and synchronous rendering can prevent the timeout callback from running.
    if (performance.now() >= deadline) controller.abort(timeoutError);
    signal.throwIfAborted();
  };
  let rejectAbort: ((error: unknown) => void) | undefined;
  const abort = () => rejectAbort?.(signal.reason);
  const timeout = setTimeout(() => controller.abort(timeoutError), limits.timeoutMs);
  signal.addEventListener('abort', abort, { once: true });
  try {
    assertActive();
    const work = async () => {
      const rendered = callbacks.render
        ? await Reflect.apply(callbacks.render, callbacks.receiver, [selection, { signal }])
        : await Reflect.apply(callbacks.fetch, undefined, [selection.url, { signal, redirect: 'manual', headers: { Accept: 'text/html' } }]);
      try {
        assertActive();
        if (rendered instanceof Response && rendered.url !== '' && new URL(rendered.url).origin !== new URL(selection.url).origin) throw new TypeError('capture response origin changed');
        if (expectedStatus !== undefined && typeof rendered === 'string' && expectedStatus !== 200) {
          throw new TypeError('non-200 selected states require a Response with the declared status');
        }
        const fromString = typeof rendered === 'string';
        const html = fromString ? rendered : await boundedHtml(rendered, limits.maxBytes, signal, assertActive, expectedStatus);
        assertActive();
        // The response reader already bounds and strictly decodes its UTF-8 bytes.
        if (fromString) {
          if (Buffer.byteLength(html) > limits.maxBytes) throw new RangeError('capture HTML exceeds maxBytes');
          if (!html.isWellFormed()) throw new TypeError('capture HTML contains invalid Unicode');
        }
        const snapshot = Object.freeze({ id: selection.id, html, sha256: sourceSha256(Buffer.from(html)), document: Object.freeze({
          path: `${selection.id}.html`, documentUrl: selection.url, sourceKind: 'rendered-html',
          executionAssumption: 'selected-rendered-state-only; no-script-execution; other-routes-and-states-not-evaluated', bindings: selection.bindings,
        }) });
        assertActive();
        return snapshot;
      } catch (error) {
        // A timed-out host callback may still return a response later; do not leave its body open.
        if (rendered instanceof Response && !rendered.body?.locked) void rendered.body?.cancel().catch(() => undefined);
        throw error;
      }
    };
    return await Promise.race([work(), new Promise<never>((_, reject) => { rejectAbort = reject; if (signal.aborted) reject(signal.reason); })]);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

/** Collect explicit rendered states with bounded fan-out; never discovers routes or executes scripts. */
export async function collectRenderedHtml(options: CollectRenderedHtmlOptions): Promise<RenderedCollection> {
  return Object.freeze({ format: 'typehtml-rendered-snapshots/1', applicationCompleteness: 'not-evaluated',
    snapshots: await collectSnapshots(options) });
}

/** Collect explicitly selected HTTP states and redact control values before exposing or writing HTML. */
export function collectSelectedHtml(options: CollectSelectedHtmlOptions): Promise<SelectedRenderedCollection> {
  return collectRedactedHtml(options);
}

export async function collectRedactedHtml(options: CollectSelectedHtmlOptions, framework?: 'hono' | 'astro' | 'sveltekit',
  additionalStatus?: (status: number) => boolean,
): Promise<SelectedRenderedCollection> {
  const fields = redactionNames(options.redactFields);
  // The HTML redactor adds the two protocol names itself.
  const customFields = fields.slice(2);
  const maxBytes = options.maxBytes ?? DEFAULTS.maxBytes;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULTS.maxTotalBytes;
  const statuses = new Map(options.selections.map(({ id, expectedStatus }) => {
    if (!Number.isSafeInteger(expectedStatus) || (framework === undefined
      ? expectedStatus !== 200 && expectedStatus !== 422 && additionalStatus?.(expectedStatus) !== true : expectedStatus < 200 || expectedStatus > 499)) {
      throw new TypeError(framework === undefined ? 'capture expectedStatus must be 200 or 422' : 'capture expectedStatus must be between 200 and 499');
    }
    return [id, expectedStatus];
  }));
  const raw = await collectSnapshots(options, statuses);
  const sensitive = new Set(fields);
  let totalBytes = 0;
  const snapshots = raw.map((snapshot) => {
    const redacted = redactCapturedHtml(snapshot.html, customFields);
    const size = Buffer.byteLength(redacted.html);
    totalBytes += size;
    if (size > maxBytes || totalBytes > maxTotalBytes) throw new RangeError('redacted capture exceeds byte limits');
    const url = new URL(snapshot.document.documentUrl);
    for (const name of new Set(url.searchParams.keys())) {
      if (matchesRedactedField(name, sensitive)) url.searchParams.set(name, marker);
    }
    const httpStatus = statuses.get(snapshot.id)!;
    const provenance = framework === undefined ? '' : `; framework:${framework}; original-http-status:${httpStatus}`;
    return Object.freeze({ ...snapshot, html: redacted.html, sha256: sourceSha256(Buffer.from(redacted.html)),
      capture: Object.freeze({ httpStatus, controls: redacted.controls }),
      document: Object.freeze({ ...snapshot.document, documentUrl: url.href, sourceKind: 'redacted-snapshot' as const,
        executionAssumption: `${snapshot.document.executionAssumption}${provenance}; redacted-fields:${JSON.stringify(fields)}; value-dependent-constraints-not-evaluated`,
      }),
    });
  });
  return Object.freeze({ format: 'typehtml-rendered-snapshots/2', applicationCompleteness: 'not-evaluated',
    redactedFields: fields, snapshots: Object.freeze(snapshots) });
}

async function collectSnapshots(options: CollectRenderedHtmlOptions, statuses?: ReadonlyMap<string, number>): Promise<readonly RenderedSnapshot[]> {
  const callbacks: CaptureCallbacks = Object.freeze({ render: options.render, fetch: options.fetch ?? globalThis.fetch, receiver: options });
  const limits = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
    limits[key] = positive(options[key] ?? DEFAULTS[key], key, key === 'timeoutMs' ? 2_147_483_647 : Number.MAX_SAFE_INTEGER);
  }
  const origins = validateOrigins(options.allowedOrigins);
  if (options.selections.length === 0 || options.selections.length > limits.maxSnapshots) throw new RangeError('capture selection count exceeds bounds');
  const ids = new Set<string>();
  const selections = options.selections.map((item) => {
    if (!CAPTURE_STATE_ID.test(item.id) || ids.has(item.id.toLowerCase())) throw new TypeError('capture ids must be unique safe filenames');
    ids.add(item.id.toLowerCase());
    const url = new URL(item.url);
    if (!origins.has(url.origin) || url.username || url.password || url.hash) throw new TypeError('capture URL is outside the allowed origin profile');
    if (item.bindings.length === 0) throw new TypeError('capture requires explicit form bindings for every state');
    return Object.freeze({ id: item.id, url: url.href, bindings: Object.freeze(item.bindings.map((binding) => Object.freeze({
      ...binding, ...(binding.additionalActionIds === undefined ? {} : { additionalActionIds: Object.freeze([...binding.additionalActionIds]) }),
    }))) });
  });
  const controller = new AbortController();
  const signal = options.signal === undefined ? controller.signal : AbortSignal.any([options.signal, controller.signal]);
  const snapshots: RenderedSnapshot[] = new Array(selections.length);
  let next = 0;
  let totalBytes = 0;
  const worker = async () => {
    for (;;) {
      signal.throwIfAborted();
      const index = next++;
      const selection = selections[index];
      if (!selection) return;
      const snapshot = await captureOne(selection, callbacks, limits, signal, statuses?.get(selection.id));
      totalBytes += Buffer.byteLength(snapshot.html);
      if (totalBytes > limits.maxTotalBytes) throw new RangeError('capture HTML exceeds maxTotalBytes');
      snapshots[index] = snapshot;
    }
  };
  try { await Promise.all(Array.from({ length: Math.min(limits.concurrency, selections.length) }, worker)); }
  catch (error) { controller.abort(error); throw error; }
  return Object.freeze(snapshots);
}

/** Write only to a new directory, staged atomically; never overwrites application or source files. */
export interface CaptureWriteOptions {
  directory: string; root: string; inputs: readonly DoctorInputConfig[]; verifyEvidence?: boolean;
  /** Write paths relative to the generated Doctor config and its declared root. */
  portable?: boolean;
}
export const SUBMISSION_FIXTURE_FILE = 'submission-fixture.json';

export function writeRenderedCollection(collection: RenderedCollection | SelectedRenderedCollection, options: Readonly<CaptureWriteOptions>) {
  return writeCaptureBundle(collection, options);
}

function portablePath(path: string): string {
  const portable = path.split(sep).join('/');
  if (portable.includes('\\')) throw new TypeError('portable capture paths must use forward slashes');
  return portable || '.';
}

export async function writeCaptureBundle(collection: RenderedCollection | SelectedRenderedCollection, options: Readonly<CaptureWriteOptions>,
  evidence?: Readonly<{ file: 'submission-fixture.json' | 'browser-submissions.json'; json: string }>,
): Promise<Readonly<{ configPath: string; config: DoctorConfig }>> {
  const root = resolve(options.root);
  const directory = resolve(options.directory);
  const rel = relative(root, directory);
  if (rel === '..' || rel.startsWith('..\\') || rel.startsWith('../') || isAbsolute(rel)) throw new TypeError('capture directory must stay inside Doctor root');
  if (options.inputs.length === 0) throw new TypeError('capture requires form projection inputs');
  const realParent = await realpath(dirname(directory));
  const realRoot = await realpath(root);
  const realRel = relative(realRoot, realParent);
  if (realRel === '..' || realRel.startsWith('..\\') || realRel.startsWith('../') || isAbsolute(realRel)) throw new TypeError('capture directory resolves outside Doctor root');
  if (options.portable !== undefined && typeof options.portable !== 'boolean') throw new TypeError('portable must be a boolean');
  const portable = options.portable === true;
  const actualDirectory = join(realParent, basename(directory));
  const outputPath = (file: string) => portable ? portablePath(relative(realRoot, join(actualDirectory, file))) : join(rel, file);
  const inputs = options.inputs.map((input) => {
    if (!portable) return { ...input };
    const path = portablePath(relative(root, resolve(root, input.path)));
    if (path === '..' || path.startsWith('../') || isAbsolute(path)) throw new TypeError('portable capture inputs must stay inside Doctor root');
    return { ...input, path };
  });
  if (options.verifyEvidence && collection.format !== 'typehtml-rendered-snapshots/2') throw new TypeError('Doctor evidence requires redacted capture metadata');
  const documents = collection.snapshots.map((snapshot): DoctorDocumentConfig => {
    if (!CAPTURE_STATE_ID.test(snapshot.id) || snapshot.document.path !== `${snapshot.id}.html`) throw new TypeError('invalid captured snapshot filename');
    const document = { ...snapshot.document, path: outputPath(snapshot.document.path) };
    if (!options.verifyEvidence || collection.format !== 'typehtml-rendered-snapshots/2' || !('capture' in snapshot)) return document;
    return { ...document, captureEvidence: {
      metadata: outputPath('capture-metadata.json'), stateId: snapshot.id, expectedStatus: snapshot.capture.httpStatus,
      redactFields: collection.redactedFields.filter((field) => field !== '_bc_csrf' && field !== '_bc_request'), required: false,
    } };
  });
  const config: DoctorConfig = {
    format: 'boundary-doctor/0.5-draft',
    root: portable ? portablePath(relative(actualDirectory, realRoot)) : root,
    ...(portable ? { rootRelativeTo: 'config' as const } : {}),
    inputs,
    documents,
    releaseRequiresCompleteDeclaredBoundary: true, releaseRequiredRuleGroups: ['binding', 'target', 'supply', 'cardinality'],
  };
  const stage = join(dirname(directory), `.typehtml-capture-${crypto.randomUUID()}`);
  const privateFile = { flag: 'wx', mode: 0o600 } as const;
  await mkdir(stage, { mode: 0o700 });
  try {
    for (const snapshot of collection.snapshots) await writeFile(join(stage, snapshot.document.path), snapshot.html, privateFile);
    if (collection.format === 'typehtml-rendered-snapshots/2') {
      const { format, applicationCompleteness, redactedFields } = collection;
      const snapshots = collection.snapshots.map(({ id, sha256, document, capture }) => ({ id, sha256, url: document.documentUrl, ...capture }));
      await writeFile(join(stage, 'capture-metadata.json'), JSON.stringify({ format, applicationCompleteness, redactedFields, snapshots }, null, 2), privateFile);
    }
    await writeFile(join(stage, 'doctor.config.json'), JSON.stringify({ ...config, audit: {
      releaseRequiresCompleteDeclaredBoundary: config.releaseRequiresCompleteDeclaredBoundary,
      releaseRequiredRuleGroups: config.releaseRequiredRuleGroups,
    } }, null, 2), privateFile);
    if (evidence !== undefined) await writeFile(join(stage, evidence.file), evidence.json, privateFile);
    // rename cannot replace a nonempty directory. Refuse even an existing empty target explicitly.
    try { await lstat(directory); throw new Error('capture output directory already exists'); }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    await rename(stage, directory);
    return Object.freeze({ configPath: join(directory, 'doctor.config.json'), config });
  } finally { await rm(stage, { recursive: true, force: true }); }
}
