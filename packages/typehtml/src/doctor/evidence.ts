import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { sourceSha256, type InputDigestSink } from '../contract/behavior.ts';
import { decodeStrictJson, type JsonValue } from '../contract/strict-json.ts';
import { readVerificationBytes, recordVerificationParse } from '../verify-metrics.ts';
import { CAPTURE_STATE_ID, marker, matchesRedactedField, redactCapturedHtml, redactionNames, type ParsedCaptureHtml } from './capture-redaction.ts';
import { MAX_DOCUMENT_BYTES, MAX_TOTAL_DOCUMENT_BYTES, withinRoot } from './config.ts';
import type {
  CoverageRow, Diagnostic, DoctorActionActivation, DoctorActionEvidence, DoctorActionEvidenceKey,
  DoctorActionRequirement, DoctorBindingConfig, DoctorDocumentConfig, DoctorEvidenceReport,
  DoctorReport, DoctorStateEvidence, LoadedDoctorConfig,
} from './types.ts';

type CaptureResult = NonNullable<DoctorStateEvidence['capture']>;
type Metadata = {
  readonly path: string;
  readonly sha256?: string;
  readonly redactedFields: readonly string[];
  readonly snapshots: ReadonlyMap<string, MetadataSnapshot>;
};
type MetadataSnapshot = { url: string; sha256: string; httpStatus: number; controls: number };
type MetadataResult = Metadata | { status: 'missing' | 'mismatch' | 'unavailable'; reason: string };

function parseMetadata(value: JsonValue, path: string, sha256?: string): Metadata {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      value.format !== 'typehtml-rendered-snapshots/2' || value.applicationCompleteness !== 'not-evaluated' ||
      !Array.isArray(value.redactedFields) || !Array.isArray(value.snapshots) || value.snapshots.length === 0) {
    throw new TypeError('invalid metadata');
  }
  const fields = value.redactedFields;
  if (!fields.every((field): field is string => typeof field === 'string')) throw new TypeError('invalid redaction policy');
  const canonical = redactionNames(fields.filter((field) => field !== '_bc_csrf' && field !== '_bc_request'));
  if (fields.length !== canonical.length || fields.some((field, index) => field !== canonical[index])) throw new TypeError('invalid redaction policy');
  const snapshots = new Map<string, MetadataSnapshot>();
  const filenames = new Set<string>();
  for (const row of value.snapshots) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new TypeError('invalid metadata snapshot');
    const { id, url, sha256, httpStatus, controls } = row;
    if (typeof id !== 'string' || !CAPTURE_STATE_ID.test(id) || filenames.has(id.toLowerCase()) ||
        typeof url !== 'string' || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256) ||
        typeof httpStatus !== 'number' || !Number.isInteger(httpStatus) || httpStatus < 200 || httpStatus > 499 ||
        typeof controls !== 'number' || !Number.isSafeInteger(controls) || controls < 0) throw new TypeError('invalid metadata snapshot');
    filenames.add(id.toLowerCase());
    snapshots.set(id, { url, sha256, httpStatus, controls });
  }
  return { path, sha256, redactedFields: fields, snapshots };
}

/** Session-owned cache of successful HTML checks. No HTML or report objects are retained. */
export class CaptureRedactionCache {
  private readonly verified = new Set<string>();

  matches(key: string, check: () => boolean): boolean {
    if (!this.verified.delete(key)) {
      if (!check()) return false;
      if (this.verified.size >= 128) this.verified.delete(this.verified.values().next().value!);
    }
    this.verified.add(key);
    return true;
  }
}

class CaptureMetadata {
  private readonly reads = new Map<string, MetadataResult>();
  private bytes = 0;

  constructor(
    private readonly root: string,
    private readonly onInput?: InputDigestSink,
    private readonly redactionCache?: CaptureRedactionCache,
  ) {}

  async read(file: string): Promise<MetadataResult> {
    const lexicalPath = withinRoot(this.root, resolve(this.root, file));
    const cached = this.reads.get(lexicalPath);
    if (cached !== undefined) return cached;
    const result = await this.readFile(lexicalPath);
    this.reads.set(lexicalPath, result);
    return result;
  }

  private async readFile(file: string): Promise<MetadataResult> {
    try {
      const path = withinRoot(await realpath(this.root), await realpath(file));
      const info = await stat(path);
      if (!info.isFile()) return { status: 'unavailable', reason: 'metadata is not a regular file' };
      const remaining = MAX_TOTAL_DOCUMENT_BYTES - this.bytes;
      const limit = Math.min(MAX_DOCUMENT_BYTES, remaining);
      if (remaining === 0 || info.size > limit) return { status: 'unavailable', reason: 'metadata byte budget exceeded' };
      let bytes: Uint8Array;
      try { bytes = await readVerificationBytes(path, limit); }
      catch (error) { this.bytes += limit; throw error; }
      this.bytes += bytes.byteLength;
      const sha256 = this.redactionCache === undefined && this.onInput === undefined ? undefined : sourceSha256(bytes);
      if (sha256 !== undefined) this.onInput?.(path, sha256, file);
      recordVerificationParse();
      try { return parseMetadata(decodeStrictJson(bytes, { integerOnly: true }), path, sha256); }
      catch { return { status: 'mismatch', reason: 'metadata schema or redaction policy is invalid' }; }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return { status: 'missing', reason: 'metadata file is missing' };
      }
      return { status: 'unavailable', reason: 'metadata could not be read within the configured root and byte limits' };
    }
  }

  async verify(document: DoctorDocumentConfig, html: { html: string; path: string; sha256: string }, parsed?: ParsedCaptureHtml): Promise<CaptureResult> {
    const config = document.captureEvidence!;
    const { stateId, expectedStatus, required } = config;
    const result = { expectedStatus, required };
    const metadata = await this.read(config.metadata);
    if ('status' in metadata) return { ...result, ...metadata };
    const snapshot = metadata.snapshots.get(stateId);
    if (snapshot === undefined) return { ...result, status: 'missing', reason: 'state ID is absent from metadata' };
    const recorded = { ...result, recordedStatus: snapshot.httpStatus };
    if (dirname(html.path) !== dirname(metadata.path) || basename(html.path) !== `${stateId}.html`) {
      return { ...recorded, status: 'mismatch', reason: 'state ID does not identify the selected HTML file beside the metadata' };
    }
    if (snapshot.httpStatus !== expectedStatus) return { ...recorded, status: 'mismatch', reason: 'recorded HTTP status differs from the expected status' };
    const url = new URL(document.documentUrl);
    if (snapshot.url !== url.href) return { ...recorded, status: 'mismatch', reason: 'recorded URL differs from the configured document URL' };
    if (snapshot.sha256 !== html.sha256) return { ...recorded, status: 'mismatch', reason: 'HTML SHA-256 differs from metadata' };
    const { redactedFields } = metadata;
    const fields = config.redactFields;
    if (fields !== undefined && (fields.length !== redactedFields.length || fields.some((field) => !redactedFields.includes(field)))) {
      return { ...recorded, status: 'mismatch', reason: 'recorded redaction fields differ from the configured policy' };
    }
    try {
      const sensitive = new Set(redactedFields);
      if ([...url.searchParams].every(([name, value]) => value === marker || !matchesRedactedField(name, sensitive))) {
        const checkHtml = () => {
          const source = parsed?.html === html.html ? parsed : html.html;
          const masked = redactCapturedHtml(source, redactedFields.filter((field) => field !== '_bc_csrf' && field !== '_bc_request'), recordVerificationParse);
          return masked.html === html.html && masked.controls === snapshot.controls;
        };
        const matches = this.redactionCache === undefined ? checkHtml()
          : this.redactionCache.matches(JSON.stringify([html.sha256, metadata.sha256, stateId]), checkHtml);
        if (matches) return { ...recorded, status: 'verified', sha256: html.sha256, redactedFields };
      }
    } catch { /* The selected bytes could not be validated against the redaction policy. */ }
    return { ...recorded, status: 'mismatch', reason: 'selected HTML or URL does not match the recorded redaction policy' };
  }
}

type RuleGroups = DoctorActionActivation['ruleGroups'];
const statusRank = { checked: 0, 'not-evaluated': 1, unknown: 2, unsupported: 3 } as const;

export class ActivationEvidence {
  private readonly groups: { -readonly [K in keyof RuleGroups]?: RuleGroups[K] } = {};
  private readonly findings = new Set<number>();
  private defect = false;

  cover(row: CoverageRow): void {
    const group = row.ruleGroup;
    if (group !== 'target' && group !== 'supply' && group !== 'cardinality' && group !== 'constraints') return;
    const previous = this.groups[group];
    if (previous === undefined || statusRank[row.actualStatus] > statusRank[previous]) this.groups[group] = row.actualStatus;
  }

  add(finding: Diagnostic, index?: number): void {
    if (finding.outcome === 'defect' && finding.severity === 'error') this.defect = true;
    if (index !== undefined) this.findings.add(index);
  }

  complete(submissionIndex: number): DoctorActionActivation {
    const { target = 'not-evaluated', supply = 'not-evaluated', cardinality = 'not-evaluated', constraints = 'not-evaluated' } = this.groups;
    return { submissionIndex, findingIndices: [...this.findings], ruleGroups: { target, supply, cardinality, constraints },
      status: this.defect ? 'defect' : target === 'checked' && supply === 'checked' && cardinality === 'checked' ? 'verified' : 'incomplete' };
  }
}

export class BindingEvidence {
  private readonly activations = new Map<string, DoctorActionActivation[]>();
  finished = false;

  constructor(
    private readonly documentIndex: number,
    private readonly bindingIndex: number,
    private readonly stateId: string | null,
    private readonly binding: DoctorBindingConfig,
  ) {}

  add(actionId: string, activation: DoctorActionActivation): void {
    const activations = this.activations.get(actionId);
    if (activations === undefined) this.activations.set(actionId, [activation]);
    else activations.push(activation);
  }

  rows(): DoctorActionEvidence[] {
    const { documentIndex, bindingIndex, stateId, binding } = this;
    return [binding.actionId, ...binding.additionalActionIds ?? []].map((actionId) => {
      const activations = this.activations.get(actionId) ?? [];
      const status = activations.some((activation) => activation.status === 'defect') ? 'defect'
        : !this.finished || activations.some((activation) => activation.status === 'incomplete') ? 'incomplete'
        : activations.length === 0 ? 'missing' : 'verified';
      return { documentIndex, bindingIndex, stateId, formId: binding.formId, actionId, status, activations };
    });
  }
}

type EvidenceDetails = Pick<DoctorEvidenceReport, 'states' | 'actionCoverage' | 'actionRequirements'>;

export function evidenceProfile(report: DoctorReport, details?: EvidenceDetails): DoctorEvidenceReport {
  return { ...report, format: 'boundary-doctor-report/0.2-draft',
    states: details?.states ?? [], actionCoverage: details?.actionCoverage ?? [], actionRequirements: details?.actionRequirements ?? [] };
}

function actionKey({ stateId, formId, actionId }: DoctorActionEvidenceKey): string {
  return JSON.stringify([stateId, formId, actionId]);
}

export class DoctorEvidence {
  private readonly metadata: CaptureMetadata;
  private readonly states: DoctorStateEvidence[];
  private readonly bindings: BindingEvidence[][];

  constructor(loaded: LoadedDoctorConfig, private readonly extended: boolean, onInput?: InputDigestSink, redactionCache?: CaptureRedactionCache) {
    this.metadata = new CaptureMetadata(loaded.baseDir, onInput, redactionCache);
    this.states = loaded.config.documents.map(({ path, captureEvidence }, documentIndex) => ({
      documentIndex, path, stateId: captureEvidence?.stateId ?? null, capture: captureEvidence === undefined ? null : {
        status: 'unavailable', reason: 'selected HTML was not analyzed', expectedStatus: captureEvidence.expectedStatus, required: captureEvidence.required,
      },
    }));
    this.bindings = extended || (loaded.config.requiredActionEvidence?.length ?? 0) > 0
      ? loaded.config.documents.map(({ bindings }, i) => bindings.map((binding, j) => new BindingEvidence(i, j, this.states[i]!.stateId, binding)))
      : [];
  }

  binding(i: number, j: number): BindingEvidence | undefined {
    return this.bindings[i]?.[j];
  }

  async verify(i: number, document: DoctorDocumentConfig, html: { html: string; path: string; sha256: string }, parsed?: ParsedCaptureHtml): Promise<void> {
    this.states[i] = { ...this.states[i]!, capture: await this.metadata.verify(document, html, parsed) };
  }

  complete(required: readonly DoctorActionEvidenceKey[] = []) {
    const states = this.states;
    const actionCoverage = this.bindings.flatMap((bindings) => bindings.flatMap((binding) => binding.rows()));
    const stateById = new Map(states.map((state) => [state.stateId, state]));
    const actions = new Map<string, DoctorActionEvidence['status']>();
    for (const { stateId, formId, actionId, status } of actionCoverage) {
      if (stateId === null) continue;
      const key = actionKey({ stateId, formId, actionId });
      // Repeated form bindings must agree before a single policy tuple can be verified.
      const previous = actions.get(key);
      actions.set(key, previous === undefined || previous === status ? status : 'incomplete');
    }
    const actionRequirements = required.map((key): DoctorActionRequirement => {
      const state = stateById.get(key.stateId);
      const action = actions.get(actionKey(key));
      const status = state === undefined ? 'state-missing' : state.capture?.status !== 'verified' ? 'capture-unverified'
        : action === undefined || action === 'missing' ? 'action-missing' : action === 'verified' ? 'verified' : 'action-unverified';
      return { ...key, status };
    });
    const failures = [
      ...states.flatMap(({ stateId, capture }) => capture?.required && capture.status !== 'verified'
        ? [`required capture ${JSON.stringify(stateId)}: ${capture.reason}`] : []),
      ...actionRequirements.filter(({ status }) => status !== 'verified').map((key) =>
        `required action evidence ${actionKey(key)}: ${key.status}`),
    ];
    return { failures, details: this.extended ? { states, actionCoverage, actionRequirements } : undefined };
  }
}
