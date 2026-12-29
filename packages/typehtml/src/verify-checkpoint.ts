import { comparisonProfiles } from './contract/comparison-profiles.ts';
import { randomUUID } from 'node:crypto';
import { link, lstat, opendir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';
import { sourceSha256, type InputDigest } from './contract/behavior.ts';
import { decodeStrictJson, type JsonValue } from './contract/strict-json.ts';
import { withinRoot, type VerifiedProjection } from './doctor/config.ts';
import { IncrementalBindings, decodeDoctorBindings, encodeDoctorBindings } from './doctor/incremental.ts';
import type { DoctorEvidenceReport } from './doctor/types.ts';
import type { IncrementalComparison } from './contract/form-diff.ts';
import { MAX_OUTPUT_CONSUMER_SAMPLES, outputConsumerSampleId } from './testing/output-consumer-evidence.ts';
import { VERSION } from './version.ts';
import { readVerificationBytes, recordVerificationParse } from './verify-metrics.ts';

const FORMAT = 'typehtml-verify-checkpoint/1';
const MAX_CHECKPOINT_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_TRACKED_BYTES = 64 * 1024 * 1024;
const MAX_TRACKED_ENTRIES = 4096;
const sha256Pattern = /^[a-f0-9]{64}$/;

export function fingerprint(value: unknown): string {
  return sourceSha256(Buffer.from(JSON.stringify(value)));
}

export function environmentFingerprint(environment: string): string {
  if (environment.trim() === '' || environment.length > 256 || /[\x00-\x1f\x7f]/u.test(environment)) throw new TypeError('invalid verification environment key');
  return fingerprint([VERSION, process.versions.node, process.versions.bun ?? null, process.platform, process.arch, environment]);
}

/** A bounded inventory of host-owned inputs. Symlinks or unreadable inputs force a full run. */
export async function fingerprintRuntimeInputs(root: string, inputs: readonly string[] | undefined): Promise<string | undefined> {
  if (inputs === undefined) return;
  let visited = 0;
  let bytes = 0;
  const files = new Map<string, string | null>();
  try {
    async function visit(file: string, depth: number) {
      const key = relative(root, file).replaceAll('\\', '/');
      if (files.has(key)) return;
      if (++visited > MAX_TRACKED_ENTRIES || depth > 32 || key.length > 1024 ||
          withinRoot(root, await realpath(file)) !== file) throw new Error('unbounded or redirected verification input');
      const info = await lstat(file);
      if (info.isDirectory()) {
        files.set(key, null);
        const directory = await opendir(file);
        for await (const entry of directory) await visit(resolve(file, entry.name), depth + 1);
        return;
      }
      if (!info.isFile() || info.size > MAX_INPUT_BYTES) throw new Error('unsupported verification input');
      const contents = await readVerificationBytes(file, Math.min(MAX_INPUT_BYTES, MAX_TRACKED_BYTES - bytes));
      bytes += contents.byteLength;
      files.set(key, sourceSha256(contents));
    }
    for (const input of inputs) await visit(withinRoot(root, resolve(root, input)), 0);
    return fingerprint([...files].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  } catch {
    return undefined;
  }
}

interface ComparisonEntry { readonly key: string; readonly digest: string; readonly report: IncrementalComparison }
export interface ObservedVerifyInput extends InputDigest { readonly requestedPath: string }
export interface DoctorCheckpoint {
  readonly files: readonly ObservedVerifyInput[];
  readonly report: DoctorEvidenceReport;
  readonly projections: readonly VerifiedProjection[];
  readonly bindings?: string;
}
interface ConsumerEntry {
  readonly key: string;
  readonly digest: string;
  readonly sources: readonly string[];
  readonly samples: readonly string[];
}
interface BrowserEntry { readonly id: string; readonly digest: string }
export interface ProjectCheckpoint {
  readonly config: string;
  readonly runtime: string;
  readonly doctor?: DoctorCheckpoint;
  readonly comparisons: readonly ComparisonEntry[];
  readonly browser: readonly BrowserEntry[];
  readonly consumers?: readonly ConsumerEntry[];
}
interface Checkpoint {
  readonly workspace: string;
  readonly environment: string;
  readonly shared: string;
  readonly projects: Readonly<Record<string, ProjectCheckpoint>>;
}
interface CheckpointFile {
  readonly file: string;
  readonly bytesHash?: string;
  readonly value?: Checkpoint;
  readonly state: 'available' | 'missing' | 'unavailable';
}

const object = (value: JsonValue | undefined) => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
const hash = (value: JsonValue | undefined) => typeof value === 'string' && sha256Pattern.test(value);
const isMissing = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';
const list = (value: JsonValue | undefined, max: number) => Array.isArray(value) && value.length <= max ? value : undefined;

function validDoctor(value: JsonValue): boolean {
  const entry = object(value);
  const report = object(entry?.report);
  const files = list(entry?.files, MAX_TRACKED_ENTRIES);
  const projections = list(entry?.projections, MAX_TRACKED_ENTRIES);
  return report?.format === 'boundary-doctor-report/0.2-draft' && report.exitCode === 0
    && Array.isArray(report.states) && Array.isArray(report.actionCoverage) && Array.isArray(report.submissions)
    && Array.isArray(report.actionRequirements) && Array.isArray(report.findings)
    && files !== undefined && files.length > 0 && files.every(value => {
      const file = object(value);
      return typeof file?.path === 'string' && typeof file.requestedPath === 'string' && hash(file.sha256);
    })
    && (entry?.bindings === undefined || typeof entry.bindings === 'string' && entry.bindings.length <= 4 * 1024 * 1024)
    && projections !== undefined && projections.every(value => {
      const projection = object(value);
      const source = object(projection?.source);
      const artifact = object(projection?.projection);
      return typeof projection?.actionId === 'string' && typeof projection.actionPath === 'string' &&
        typeof source?.path === 'string' && hash(source.sha256) && hash(source.behaviorSha256) &&
        typeof artifact?.path === 'string' && hash(artifact.sha256);
    });
}

function decodeCheckpoint(bytes: Uint8Array): Checkpoint | undefined {
  recordVerificationParse();
  const envelope = object(decodeStrictJson(bytes, { maxBytes: MAX_CHECKPOINT_BYTES }));
  const checkpoint = object(envelope?.checkpoint);
  const projects = object(checkpoint?.projects);
  if (envelope?.format !== FORMAT || typeof envelope.checksum !== 'string' || envelope.checksum !== fingerprint(checkpoint) ||
      !hash(checkpoint?.workspace) || !hash(checkpoint?.environment) || !hash(checkpoint?.shared) ||
      projects === undefined || Object.keys(projects).length > 32) return;
  for (const value of Object.values(projects)) {
    const project = object(value);
    const comparisons = list(project?.comparisons, 1024);
    const browser = list(project?.browser, 1024);
    if (project === undefined || !hash(project.config) || !hash(project.runtime) ||
        (project.doctor !== undefined && !validDoctor(project.doctor)) || comparisons === undefined || browser === undefined) return;
    if (project.consumers !== undefined && !list(project.consumers, 64)?.every(value => {
      const entry = object(value);
      const sources = list(entry?.sources, 64);
      const samples = list(entry?.samples, MAX_OUTPUT_CONSUMER_SAMPLES);
      return typeof entry?.key === 'string' && hash(entry.digest) && sources?.length && sources.every(hash) &&
        samples?.length && new Set(samples).size === samples.length &&
        samples.every(id => typeof id === 'string' && outputConsumerSampleId.test(id));
    })) return;
    if (!comparisons.every(value => {
      const comparison = object(value);
      const report = object(comparison?.report);
      return typeof comparison?.key === 'string' && hash(comparison.digest) && Array.isArray(report?.changes) &&
        Object.values(comparisonProfiles).some(profile => profile.cacheable && profile.format === report.format) &&
        typeof report.status === 'string' && typeof report.decodedShape === 'string';
    }) || !browser.every(value => {
      const scenario = object(value);
      return typeof scenario?.id === 'string' && hash(scenario.digest);
    })) return;
  }
  return checkpoint as unknown as Checkpoint;
}

export async function readCheckpoint(path: string): Promise<CheckpointFile> {
  let file = resolve(path);
  try {
    file = resolve(await realpath(dirname(file)), basename(file));
    if (!(await lstat(file)).isFile()) return { file, state: 'unavailable' };
    const bytes = await readVerificationBytes(file, MAX_CHECKPOINT_BYTES);
    const value = decodeCheckpoint(bytes);
    return value === undefined ? { file, state: 'unavailable' } : { file, value, bytesHash: sourceSha256(bytes), state: 'available' };
  } catch (error) {
    return { file, state: isMissing(error) ? 'missing' : 'unavailable' };
  }
}

/** Keep the previous successful checkpoint if writing fails or another run updated it. */
export async function writeCheckpoint(previous: CheckpointFile, checkpoint: Checkpoint): Promise<'written' | 'unchanged' | 'unavailable'> {
  if (previous.state === 'unavailable') return 'unavailable';
  let temporary: string | undefined;
  try {
    const encode = (checkpoint: Checkpoint) => {
      const data = JSON.stringify(checkpoint);
      const checksum = sourceSha256(Buffer.from(data));
      return '{"format":"' + FORMAT + '","checksum":"' + checksum + '","checkpoint":' + data + '}';
    };
    let payload = encode(checkpoint);
    if (Buffer.byteLength(payload) > MAX_CHECKPOINT_BYTES) {
      const projects = Object.fromEntries(Object.entries(checkpoint.projects).map(([id, project]) => {
        if (project.doctor?.bindings === undefined) return [id, project];
        const { bindings, ...doctor } = project.doctor;
        return [id, { ...project, doctor }];
      }));
      payload = encode({ ...checkpoint, projects });
      if (Buffer.byteLength(payload) > MAX_CHECKPOINT_BYTES) return 'unavailable';
    }
    if (previous.bytesHash === sourceSha256(Buffer.from(payload))) return 'unchanged';
    temporary = resolve(dirname(previous.file), `.typehtml-verify-${randomUUID()}.tmp`);
    await writeFile(temporary, payload, { flag: 'wx', mode: 0o600 });
    if (previous.state === 'missing') await link(temporary, previous.file);
    else {
      const selected = resolve(await realpath(dirname(previous.file)), basename(previous.file));
      if (selected !== previous.file || !(await lstat(selected)).isFile() ||
          sourceSha256(await readVerificationBytes(selected, MAX_CHECKPOINT_BYTES)) !== previous.bytesHash) return 'unavailable';
      await rename(temporary, selected);
    }
    return 'written';
  } catch {
    return 'unavailable';
  } finally {
    if (temporary !== undefined) await unlink(temporary).catch(() => undefined);
  }
}

export function supportsProjectCheckpoint(version: number): boolean {
  return version === 4 || version === 5;
}

export class VerificationCheckpoint {
  private prior?: ProjectCheckpoint;
  private config?: string;
  private doctor?: DoctorCheckpoint;
  private reusedDoctorInputs?: readonly ObservedVerifyInput[];
  doctorBindingsReused = 0;
  private readonly comparisons: ComparisonEntry[] = [];
  private readonly consumers: ConsumerEntry[] = [];
  private readonly reusedConsumerInputs: ObservedVerifyInput[] = [];
  readonly reusedConsumers: string[] = [];
  private readonly browser: BrowserEntry[] = [];
  readonly reused = { doctor: false, comparisons: [] as string[], scenarios: [] as string[] };
  fallback?: string;

  constructor(private readonly root: string, private readonly runtime: string, private readonly candidate?: ProjectCheckpoint) {}

  start(configPath: string, config: string, version: number) {
    this.fallback = !supportsProjectCheckpoint(version) ? 'legacy-project' : this.candidate === undefined ? 'project-checkpoint-missing'
      : this.candidate.runtime !== this.runtime ? 'runtime-inputs-changed'
      : this.candidate.config !== fingerprint([configPath, config]) ? 'project-config-changed' : undefined;
    if (!supportsProjectCheckpoint(version)) return false;
    this.config = fingerprint([configPath, config]);
    if (this.fallback === undefined) this.prior = this.candidate;
    return true;
  }

  async comparison(key: string, digest: string, compute: () => Promise<IncrementalComparison>): Promise<IncrementalComparison> {
    const saved = this.prior?.comparisons.find(entry => entry.key === key && entry.digest === digest);
    if (saved !== undefined) {
      this.comparisons.push(saved);
      this.reused.comparisons.push(key);
      return saved.report;
    }
    const report = await compute();
    this.comparisons.push({ key, digest, report });
    return report;
  }

  consumer(key: string, digest: string) {
    return this.prior?.consumers?.find(entry => entry.key === key && entry.digest === digest);
  }

  recordConsumer(entry: ConsumerEntry, reusedFiles?: readonly ObservedVerifyInput[]) {
    this.consumers.push(entry);
    if (reusedFiles) {
      this.reusedConsumers.push(entry.key);
      this.reusedConsumerInputs.push(...reusedFiles);
    }
  }

  checkScenario(id: string, digest: string): boolean {
    if (!this.prior?.browser.some(entry => entry.id === id && entry.digest === digest)) return false;
    this.reused.scenarios.push(id);
    this.recordScenario(id, digest);
    return true;
  }

  recordScenario(id: string, digest: string) { this.browser.push({ id, digest }); }

  async reuseDoctor(observed: ReadonlyMap<string, string>): Promise<DoctorCheckpoint | undefined> {
    if (this.prior?.doctor === undefined || !await this.matches(this.prior.doctor.files, observed)) return;
    this.doctor = this.prior.doctor;
    this.reusedDoctorInputs = this.doctor.files;
    this.reused.doctor = true;
    return this.doctor;
  }

  doctorBindings() {
    return new IncrementalBindings(decodeDoctorBindings(this.prior?.doctor?.bindings));
  }

  recordDoctor(report: DoctorEvidenceReport, projections: readonly VerifiedProjection[], files: readonly ObservedVerifyInput[],
    trace: IncrementalBindings,
  ) {
    this.doctorBindingsReused = trace.reused;
    if (trace.reused > 0) this.reusedDoctorInputs = files.filter(({ requestedPath }) => trace.needsRecheck(requestedPath));
    if (report.exitCode === 0 && !report.analysisTruncated && !report.findingsTruncated && files.length > 0 && files.length <= MAX_TRACKED_ENTRIES &&
        report.states.every(({ capture }) => capture?.status === 'verified') &&
        report.actionCoverage.every(({ status }) => status === 'verified')) {
      const bindings = encodeDoctorBindings(trace.snapshot());
      this.doctor = { report, projections, files, ...(bindings === undefined ? {} : { bindings }) };
    }
  }

  async recheck() {
    return (this.reusedDoctorInputs === undefined || await this.matches(this.reusedDoctorInputs)) &&
      await this.matches(this.reusedConsumerInputs);
  }

  invalidate(reason: string) {
    this.fallback = reason;
    this.config = undefined;
    this.reused.doctor = false;
    this.doctorBindingsReused = 0;
    this.reusedConsumers.length = 0;
    this.reused.comparisons.length = 0;
    this.reused.scenarios.length = 0;
  }

  snapshot(): ProjectCheckpoint | undefined {
    if (this.config === undefined || this.comparisons.length > 1024 || this.browser.length > 1024) return;
    return { config: this.config, runtime: this.runtime, ...(this.doctor === undefined ? {} : { doctor: this.doctor }),
      comparisons: this.comparisons, browser: this.browser, ...(this.consumers.length ? { consumers: this.consumers } : {}) };
  }

  private async matches(files: readonly ObservedVerifyInput[], observed?: ReadonlyMap<string, string>): Promise<boolean> {
    try {
      let remaining = MAX_TRACKED_BYTES;
      const concurrency = 4;
      for (let start = 0; start < files.length; start += concurrency) {
        const batch = await Promise.all(files.slice(start, start + concurrency).map(async ({ path, requestedPath, sha256 }) => {
          try {
            const selected = withinRoot(this.root, await realpath(withinRoot(this.root, requestedPath)));
            if (selected !== path) return undefined;
            const info = await lstat(selected);
            return info.isFile() ? { path, sha256, size: info.size, known: observed?.get(path) } : undefined;
          } catch { return undefined; }
        }));
        const pending: { path: string; sha256: string; size: number }[] = [];
        for (const entry of batch) {
          if (entry === undefined || entry.size > Math.min(remaining, MAX_INPUT_BYTES)) return false;
          remaining -= entry.size;
          if (entry.known === undefined) pending.push(entry);
          else if (entry.known !== entry.sha256) return false;
        }
        const matches = await Promise.all(pending.map(async ({ path, sha256, size }) => {
          try {
            const bytes = await readVerificationBytes(path, size, size);
            return bytes.byteLength === size && sourceSha256(bytes) === sha256;
          } catch { return false; }
        }));
        if (!matches.every(Boolean)) return false;
      }
      return true;
    } catch { return false; }
  }
}
