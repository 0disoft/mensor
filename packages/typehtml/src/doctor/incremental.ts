import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { sourceSha256 } from '../contract/behavior.ts';
import { decodeStrictJson, type JsonValue } from '../contract/strict-json.ts';
import { doctorProjectionIdentity, selectProjection } from './projection.ts';
import type { AnalysisCost } from './budget.ts';
import type { Collector, CollectorEvent } from './collector.ts';
import { ActivationEvidence, type BindingEvidence } from './evidence.ts';
import type { DoctorBindingConfig, DoctorProjection, LoadedDoctorConfig, SubmissionFact } from './types.ts';

export const DOCTOR_RECONCILE_MS = 30_000;
const MAX_BINDING_BYTES = 256 * 1024;
const MAX_SESSION_BYTES = 16 * 1024 * 1024;
const MAX_PERSISTED_BYTES = 2 * 1024 * 1024;
const digest = (value: unknown) => sourceSha256(Buffer.from(JSON.stringify(value)));
type Event = CollectorEvent | { kind: 'action'; actionId: string; index: number };
type BindingWork = {
  events: Event[];
  submissions: SubmissionFact[];
  finished: boolean;
  cost: AnalysisCost;
};

export class BindingTrace {
  private readonly events: Event[] = [];
  private bytes = 0;
  private overflowed = false;

  constructor(private readonly firstSubmission: number) {}

  action(actionId: string, submission: number): void {
    this.add({ kind: 'action', actionId, index: submission - this.firstSubmission });
  }

  add(event: Event): void {
    if (this.overflowed) return;
    this.bytes += Buffer.byteLength(JSON.stringify(event));
    if (this.bytes > MAX_BINDING_BYTES || this.events.length >= 1_024) {
      this.overflowed = true;
      this.events.length = 0;
      return;
    }
    this.events.push(event);
  }

  result(submissions: SubmissionFact[], finished: boolean, cost: AnalysisCost) {
    const bytes = this.bytes + cost.bytes;
    if (this.overflowed || bytes > MAX_BINDING_BYTES) return;
    // Cache storage is isolated from findings and submissions handed to host callbacks.
    return { work: structuredClone<BindingWork>({ events: this.events, submissions, finished, cost }), bytes };
  }
}

export function replayBinding(work: BindingWork, collector: Collector, submissions: SubmissionFact[], evidence?: BindingEvidence): void {
  const start = submissions.length;
  const owned = structuredClone(work);
  submissions.push(...owned.submissions);
  let observation: ActivationEvidence | undefined;
  for (const event of owned.events) {
    switch (event.kind) {
      case 'scope': collector.scope(event.required, event.activation, event.target); break;
      case 'finding': collector.add(event.finding); break;
      case 'coverage': collector.cover(event.row); break;
      case 'observe':
        observation = new ActivationEvidence();
        collector.observe(observation);
        break;
      case 'unobserve': collector.observe(); break;
      case 'action': evidence!.add(event.actionId, observation!.complete(start + event.index)); break;
    }
  }
  if (evidence !== undefined) evidence.finished = owned.finished;
}

type BindingEntry = { work: BindingWork; bytes: number; forms: number };
export type SavedDoctorBinding = Readonly<{ key: string } & BindingEntry>;

/** Check the trace envelope before using a checkpoint from disk. */
function validDoctorBindings(value: JsonValue): boolean {
  if (!Array.isArray(value) || value.length > 1024 || Buffer.byteLength(JSON.stringify(value)) > MAX_PERSISTED_BYTES) return false;
  const record = (value: JsonValue | undefined) =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
  const count = (value: JsonValue | undefined) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const seen = new Set<string>();
  return value.every(value => {
    const entry = record(value);
    const work = record(entry?.work);
    const cost = record(work?.cost);
    if (typeof entry?.key !== 'string' || !/^[a-f0-9]{64}$/.test(entry.key) || seen.has(entry.key) ||
        !count(entry.forms) || !count(entry.bytes) || Number(entry.bytes) > MAX_BINDING_BYTES ||
        !count(cost?.paths) || !count(cost?.controls) || !count(cost?.submissions) || !count(cost?.bytes) ||
        typeof work?.finished !== 'boolean' || !Array.isArray(work.submissions) || work.submissions.length !== cost?.submissions ||
        !Array.isArray(work.events) || work.events.length > 1024) return false;
    seen.add(entry.key);
    let observation: 'none' | 'open' | 'closed' = 'none';
    return work.submissions.every(value => record(value) !== undefined) && work.events.every(value => {
      const event = record(value);
      switch (event?.kind) {
        case 'observe':
          if (observation === 'open') return false;
          observation = 'open';
          return true;
        case 'unobserve':
          if (observation !== 'open') return false;
          observation = 'closed';
          return true;
        case 'scope': return typeof event.required === 'boolean' && typeof event.activation === 'string' &&
          (event.target === undefined || typeof event.target === 'string');
        case 'finding': return record(event.finding) !== undefined;
        case 'coverage': return record(event.row) !== undefined;
        case 'action':
          if (observation !== 'closed' || typeof event.actionId !== 'string' || !count(event.index) || Number(event.index) >= Number(cost?.submissions)) return false;
          observation = 'none';
          return true;
        default: return false;
      }
    });
  });
}

export function encodeDoctorBindings(entries: SavedDoctorBinding[]): string | undefined {
  if (entries.length === 0) return;
  return deflateRawSync(JSON.stringify(entries), { level: 1 }).toString('base64');
}

export function decodeDoctorBindings(encoded?: string): SavedDoctorBinding[] {
  if (encoded === undefined) return [];
  try {
    const bytes = inflateRawSync(Buffer.from(encoded, 'base64'), { maxOutputLength: MAX_PERSISTED_BYTES });
    const value = decodeStrictJson(bytes, { maxBytes: MAX_PERSISTED_BYTES });
    if (validDoctorBindings(value)) return value as unknown as SavedDoctorBinding[];
  } catch { /* The whole report and full verification remain available. */ }
  return [];
}

export class IncrementalBindings {
  private config?: string;
  private readonly bindings = new Map<string, BindingEntry>();
  private readonly previous: ReadonlyMap<string, SavedDoctorBinding>;
  private readonly projectionDigests = new WeakMap<DoctorProjection, string>();
  private bytes = 0;
  private readonly documents = new Map<string, boolean>();
  reused = 0;

  constructor(entries: readonly SavedDoctorBinding[] = []) {
    this.previous = new Map(entries.map(entry => [entry.key, entry]));
  }

  document(path: string, reused: boolean) {
    this.documents.set(path, reused || this.documents.get(path) === true);
  }

  needsRecheck(path: string) { return this.documents.get(path) !== false; }

  snapshot(): SavedDoctorBinding[] {
    const selected: SavedDoctorBinding[] = [];
    let bytes = 2;
    for (const [key, entry] of this.bindings) {
      const saved = { key, ...entry };
      bytes += Buffer.byteLength(JSON.stringify(saved)) + 1;
      if (bytes > MAX_PERSISTED_BYTES) break;
      selected.push(saved);
    }
    return selected;
  }

  configure(loaded: LoadedDoctorConfig): void {
    const config = digest([loaded.baseDir, loaded.config]);
    if (this.config !== config) this.clear();
    this.config = config;
  }

  clear(): void {
    this.config = undefined;
    this.bindings.clear();
    this.documents.clear();
    this.reused = 0;
    this.bytes = 0;
  }

  key(loaded: LoadedDoctorConfig, document: number, binding: number, hash: string, config: DoctorBindingConfig): string {
    const dependencies = [config.actionId, ...config.additionalActionIds ?? []].map((id) => {
      const { check: projection, sourceIssue: issue } = selectProjection(loaded, config.formId, id);
      if (projection === undefined) return null;
      let identity = this.projectionDigests.get(projection);
      if (identity === undefined) {
        // Include the source digest and canonical identity because replay also returns provenance.
        identity = digest([projection, doctorProjectionIdentity(projection)]);
        this.projectionDigests.set(projection, identity);
      }
      return [identity, issue === undefined || issue.length <= 128 ? issue ?? null : { sha256: sourceSha256(Buffer.from(issue)) }];
    });
    return digest([this.config, document, binding, hash, dependencies]);
  }

  get(key: string): BindingEntry | undefined {
    const entry = this.bindings.get(key);
    if (entry === undefined) return this.previous.get(key);
    this.bindings.delete(key);
    this.bindings.set(key, entry);
    return entry;
  }

  remember(key: string, entry: BindingEntry): void {
    if (this.bindings.has(key)) return;
    while (this.bindings.size >= 1_024 || this.bytes + entry.bytes > MAX_SESSION_BYTES) {
      const oldest = this.bindings.keys().next().value!;
      this.bytes -= this.bindings.get(oldest)!.bytes;
      this.bindings.delete(oldest);
    }
    this.bindings.set(key, entry);
    this.bytes += entry.bytes;
  }
}
