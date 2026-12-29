import { open, realpath, stat } from 'node:fs/promises';
import { readVerificationBytes, recordVerificationRead, recordVerificationParse } from '../verify-metrics.ts';
import { readUpTo } from '../file-bytes.ts';
import { dirname, isAbsolute, posix, relative, resolve, win32 } from 'node:path';
import { decodeStrictJson } from '../contract/strict-json.ts';
import { boundaryFromSnapshot, formCheckFromSnapshot } from '../contract/load.ts';
import { ContractSnapshotCache, decodeContractSnapshot, readContractSnapshot, type ContractSnapshot } from '../contract/json-snapshot.ts';
import { sourceSha256, type InputDigest, type InputDigestSink } from '../contract/behavior.ts';
import { verifyFormCheckSource } from '../contract/project.ts';
import { FORM_FORMAT } from '../form/definition.ts';
import { formFromSnapshot, verifyFormSource } from '../form/manifest.ts';
import { RICH_FORM_CHECK_FORMAT, validateRichFormCheck, wireFormFromSnapshot, verifyWireFormSource } from '../form/wire-manifest.ts';
import { doctorProjectionIdentity, doctorProjectionKey } from './projection.ts';
import { FORM_CONTRACT_PROJECTION_FORMAT, loadContractProjection, verifyContractProjection } from '../form/contract-projection.ts';
import { CAPTURE_STATE_ID, redactionNames } from './capture-redaction.ts';
import type { JsonObject, JsonValue } from '../contract/strict-json.ts';
import type {
  DoctorBindingConfig,
  DoctorConfig,
  DoctorDocumentConfig,
  DoctorInputConfig,
  LoadedDoctorConfig,
  CoverageRow,
  DoctorProjection,
  DoctorActionEvidenceKey,
  DoctorCaptureEvidenceConfig,
} from './types.ts';

export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_DOCUMENT_BYTES = 100 * 1024 * 1024;

export class DoctorConfigError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DoctorConfigError';
    this.code = code;
  }
}

function object(value: JsonValue | undefined, path: string): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DoctorConfigError('CONFIG_INVALID', `${path} must be an object`);
  }
  return value;
}

function array(value: JsonValue | undefined, path: string): JsonValue[] {
  if (!Array.isArray(value)) throw new DoctorConfigError('CONFIG_INVALID', `${path} must be an array`);
  return value;
}

function string(value: JsonValue | undefined, path: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new DoctorConfigError('CONFIG_INVALID', `${path} must be a non-empty string`);
  }
  return value;
}

function boolean(value: JsonValue | undefined, path: string): boolean {
  if (typeof value !== 'boolean') throw new DoctorConfigError('CONFIG_INVALID', `${path} must be a boolean`);
  return value;
}

function severity(value: JsonValue | undefined, path: string): 'error' | 'warning' | 'info' {
  const text = string(value, path);
  if (text !== 'error' && text !== 'warning' && text !== 'info') {
    throw new DoctorConfigError('CONFIG_INVALID', `${path} must be error, warning, or info`);
  }
  return text;
}

export function withinRoot(rootDir: string, candidate: string, label = 'the Doctor root'): string {
  const absoluteRoot = resolve(rootDir);
  const absolute = resolve(candidate);
  const rel = relative(absoluteRoot, absolute);
  if (rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) {
    throw new DoctorConfigError('CONFIG_PATH_ESCAPE', `configured path escapes ${label}`);
  }
  return absolute;
}

const ALLOWED_RULE_GROUPS: readonly CoverageRow['ruleGroup'][] = ['binding', 'target', 'supply', 'cardinality', 'constraints', 'runtime-security', 'bypass'];
const DEFAULT_REQUIRED_RULE_GROUPS = ['binding', 'target', 'supply', 'cardinality'] as const;

function parseInputs(value: JsonValue | undefined): DoctorInputConfig[] {
  const inputs = array(value, '$.inputs').map((item, index): DoctorInputConfig => {
    const entry = object(item, `$.inputs[${index}]`);
    if (entry.kind !== 'form-projection') {
      throw new DoctorConfigError('CONFIG_INPUT_KIND', 'only form-projection inputs are supported');
    }
    return { kind: 'form-projection', path: string(entry.path, `$.inputs[${index}].path`) };
  });
  if (inputs.length === 0) throw new DoctorConfigError('CONFIG_INPUTS', 'at least one form projection is required');
  return inputs;
}

function parseBinding(item: JsonValue, path: string): DoctorBindingConfig {
  const value = object(item, path);
  const policy = string(value.submitterPolicy ?? 'enumerate-native', `${path}.submitterPolicy`);
  if (policy !== 'enumerate-native' && policy !== 'implicit-only') {
    throw new DoctorConfigError('CONFIG_SUBMITTER_POLICY', 'unsupported submitterPolicy');
  }
  const formId = string(value.formId, `${path}.formId`);
  const actionId = string(value.actionId, `${path}.actionId`);
  const alternatives = value.additionalActionIds === undefined ? undefined : array(value.additionalActionIds, `${path}.additionalActionIds`);
  if (alternatives !== undefined && (alternatives.length === 0 || alternatives.length > 7)) {
    throw new DoctorConfigError('CONFIG_ACTIONS', 'additionalActionIds requires one to seven action IDs');
  }
  const additionalActionIds = alternatives?.map((id, index) => string(id, `${path}.additionalActionIds[${index}]`));
  if (additionalActionIds !== undefined && new Set([actionId, ...additionalActionIds]).size !== additionalActionIds.length + 1) {
    throw new DoctorConfigError('CONFIG_ACTIONS', 'action IDs must be unique within a binding');
  }
  return {
    formId,
    actionId,
    ...(additionalActionIds === undefined ? {} : { additionalActionIds }),
    required: boolean(value.required ?? true, `${path}.required`),
    submitterPolicy: policy,
    constraintMismatchSeverity: severity(value.constraintMismatchSeverity ?? 'warning', `${path}.constraintMismatchSeverity`),
  };
}

function stateId(value: JsonValue | undefined, path: string): string {
  const id = string(value, path);
  if (!CAPTURE_STATE_ID.test(id)) throw new DoctorConfigError('CONFIG_CAPTURE_EVIDENCE', `${path} must be a capture state ID`);
  return id;
}

function parseCaptureEvidence(value: JsonValue, path: string, baseDir: string): DoctorCaptureEvidenceConfig {
  const entry = object(value, path);
  const metadata = string(entry.metadata, `${path}.metadata`);
  withinRoot(baseDir, resolve(baseDir, metadata));
  const { expectedStatus } = entry;
  if (typeof expectedStatus !== 'number' || !Number.isInteger(expectedStatus) || expectedStatus < 200 || expectedStatus > 499) {
    throw new DoctorConfigError('CONFIG_CAPTURE_EVIDENCE', `${path}.expectedStatus must be an integer from 200 through 499`);
  }
  const fields = entry.redactFields === undefined ? undefined : redactionNames(
    array(entry.redactFields, `${path}.redactFields`).map((field) => string(field, `${path}.redactFields[]`)),
  );
  return { metadata, stateId: stateId(entry.stateId, `${path}.stateId`), expectedStatus,
    required: boolean(entry.required ?? false, `${path}.required`), ...(fields === undefined ? {} : { redactFields: fields }) };
}

function parseDocument(item: JsonValue, index: number, baseDir: string): DoctorDocumentConfig {
  const path = `$.documents[${index}]`;
  const entry = object(item, path);
  const bindings = array(entry.bindings, `${path}.bindings`).map((binding, bindingIndex) => parseBinding(binding, `${path}.bindings[${bindingIndex}]`));
  const documentUrl = string(entry.documentUrl, `${path}.documentUrl`);
  try {
    const url = new URL(documentUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('not http');
  } catch {
    throw new DoctorConfigError('CONFIG_DOCUMENT_URL', `invalid documentUrl: ${documentUrl}`);
  }
  const sourceKind = string(entry.sourceKind, `${path}.sourceKind`);
  const captureEvidence = entry.captureEvidence === undefined ? undefined : parseCaptureEvidence(entry.captureEvidence, `${path}.captureEvidence`, baseDir);
  if (captureEvidence !== undefined && sourceKind !== 'redacted-snapshot') {
    throw new DoctorConfigError('CONFIG_CAPTURE_EVIDENCE', `${path}.captureEvidence requires sourceKind redacted-snapshot`);
  }
  return {
    path: string(entry.path, `${path}.path`),
    documentUrl,
    sourceKind,
    executionAssumption: string(entry.executionAssumption, `${path}.executionAssumption`),
    bindings,
    ...(captureEvidence === undefined ? {} : { captureEvidence }),
  };
}

function parseDocuments(value: JsonValue | undefined, baseDir: string): DoctorDocumentConfig[] {
  const documents = array(value, '$.documents').map((item, index) => parseDocument(item, index, baseDir));
  if (documents.length === 0) throw new DoctorConfigError('CONFIG_DOCUMENTS', 'at least one document is required');
  if (documents.every((document) => document.bindings.length === 0)) {
    throw new DoctorConfigError('CONFIG_ZERO_BINDINGS', 'explicit bindings are required');
  }
  const states = new Set<string>();
  for (const { captureEvidence } of documents) {
    if (captureEvidence === undefined) continue;
    if (states.has(captureEvidence.stateId)) throw new DoctorConfigError('CONFIG_CAPTURE_EVIDENCE', 'capture state IDs must be unique');
    states.add(captureEvidence.stateId);
  }
  return documents;
}

function parseActionRequirements(value: JsonValue): DoctorActionEvidenceKey[] {
  const path = '$.audit.requiredActionEvidence';
  const entries = array(value, path).map((item, index) => {
    const location = `${path}[${index}]`;
    const entry = object(item, location);
    return { stateId: stateId(entry.stateId, `${location}.stateId`),
      formId: string(entry.formId, `${location}.formId`), actionId: string(entry.actionId, `${location}.actionId`) };
  });
  if (new Set(entries.map((entry) => JSON.stringify(entry))).size !== entries.length) {
    throw new DoctorConfigError('CONFIG_CAPTURE_EVIDENCE', 'required action evidence entries must be unique');
  }
  return entries;
}

function parseAudit(value: JsonValue | undefined): Pick<DoctorConfig, 'releaseRequiresCompleteDeclaredBoundary' | 'releaseRequiredRuleGroups' | 'requiredActionEvidence'> {
  const audit = value === undefined ? undefined : object(value, '$.audit');
  const requiredGroups = audit?.releaseRequiredRuleGroups === undefined
    ? [...DEFAULT_REQUIRED_RULE_GROUPS]
    : array(audit.releaseRequiredRuleGroups, '$.audit.releaseRequiredRuleGroups').map((item) => {
      const name = string(item, '$.audit.releaseRequiredRuleGroups[]');
      if (!ALLOWED_RULE_GROUPS.includes(name as CoverageRow['ruleGroup'])) throw new DoctorConfigError('CONFIG_RULE_GROUP', `unknown required rule group ${name}`);
      return name as CoverageRow['ruleGroup'];
    });
  return {
    releaseRequiresCompleteDeclaredBoundary: boolean(audit?.releaseRequiresCompleteDeclaredBoundary ?? true, '$.audit.releaseRequiresCompleteDeclaredBoundary'),
    releaseRequiredRuleGroups: requiredGroups,
    ...(audit?.requiredActionEvidence === undefined ? {} : { requiredActionEvidence: parseActionRequirements(audit.requiredActionEvidence) }),
  };
}

/** Session-owned validated results; every lookup follows a fresh bounded read and path check. */
export class DoctorProjectionCache {
  private readonly checks = new Map<string, { check: DoctorProjection; bytes: number }>();
  private readonly sources = new WeakMap<DoctorProjection, { digest: string; issue: string | null }>();
  private bytes = 0;

  projection(bytes: Uint8Array, read: (snapshot: ContractSnapshot) => DoctorProjection, digest = sourceSha256(bytes)): DoctorProjection {
    const cached = this.checks.get(digest);
    if (cached !== undefined) {
      this.checks.delete(digest);
      this.checks.set(digest, cached);
      return cached.check;
    }
    const check = read(decodeContractSnapshot(bytes, digest));
    const maxBytes = 4 * 1024 * 1024;
    while (this.checks.size >= 128 || this.bytes + bytes.byteLength > maxBytes) {
      const oldest = this.checks.keys().next().value!;
      this.bytes -= this.checks.get(oldest)!.bytes;
      this.checks.delete(oldest);
    }
    this.checks.set(digest, { check, bytes: bytes.byteLength });
    this.bytes += bytes.byteLength;
    return check;
  }

  source(check: DoctorProjection, bytes: Uint8Array, snapshots?: ContractSnapshotCache): string | null {
    const digest = sourceSha256(bytes);
    const cached = this.sources.get(check);
    if (cached?.digest === digest) return cached.issue;
    let issue: string | null = null;
    try { verifySource(check, snapshots?.decode(bytes, digest) ?? decodeContractSnapshot(bytes, digest)); }
    catch (error) { issue = error instanceof Error ? error.message : 'authoritative source cannot be verified'; }
    if (issue === null || issue.length <= 1024) this.sources.set(check, { digest, issue });
    return issue;
  }
}

function projectionFromSnapshot(snapshot: ContractSnapshot): DoctorProjection {
  if (snapshot.format === FORM_CONTRACT_PROJECTION_FORMAT) return loadContractProjection(snapshot);
  return snapshot.format === RICH_FORM_CHECK_FORMAT ? validateRichFormCheck(snapshot.value) : formCheckFromSnapshot(snapshot).formCheck;
}

async function readProjection(
  baseDir: string, realBaseDir: string, input: DoctorInputConfig, cache?: DoctorProjectionCache, onInput?: InputDigestSink,
): Promise<{ check: DoctorProjection; input: InputDigest }> {
  const lexicalPath = withinRoot(baseDir, resolve(baseDir, input.path));
  let path: string;
  try {
    path = await realpath(lexicalPath);
  } catch (error) {
    throw new DoctorConfigError('CONFIG_INPUT_UNREADABLE', error instanceof Error ? error.message : 'cannot read form projection');
  }
  withinRoot(realBaseDir, path);
  if ((await stat(path)).size > MAX_DOCUMENT_BYTES) throw new DoctorConfigError('CONFIG_INPUT_TOO_LARGE', 'form projection exceeds the file size limit');
  try {
    const bytes = await readVerificationBytes(path);
    const sha256 = sourceSha256(bytes);
    onInput?.(path, sha256, lexicalPath);
    if (cache === undefined) recordVerificationParse();
    const check = cache === undefined ? projectionFromSnapshot(decodeContractSnapshot(bytes, sha256)) : cache.projection(bytes, projectionFromSnapshot, sha256);
    return { check, input: { path, sha256 } };
  } catch (error) {
    throw new DoctorConfigError('CONFIG_FORM_CHECK', error instanceof Error ? error.message : 'cannot load form projection');
  }
}

function verifySource(check: DoctorProjection, snapshot: ContractSnapshot): void {
  if (check.format === RICH_FORM_CHECK_FORMAT) {
    if (doctorProjectionIdentity(check) !== undefined) verifyContractProjection(check, snapshot);
    else verifyWireFormSource(check, wireFormFromSnapshot(snapshot));
  }
  else if (snapshot.format === FORM_FORMAT) verifyFormSource(check, formFromSnapshot(snapshot));
  else verifyFormCheckSource(check, boundaryFromSnapshot(snapshot));
}

async function sourceIssue(
  baseDir: string, realBaseDir: string, check: DoctorProjection, cache?: DoctorProjectionCache, onInput?: InputDigestSink,
  onVerified?: InputDigestSink, snapshots?: ContractSnapshotCache,
): Promise<string | null> {
  try {
    const sourcePath = withinRoot(baseDir, resolve(baseDir, check.source.path));
    const realSourcePath = await realpath(sourcePath);
    withinRoot(realBaseDir, realSourcePath);
    if ((await stat(realSourcePath)).size > MAX_DOCUMENT_BYTES) throw new Error('authoritative source exceeds the file size limit');
    if (cache !== undefined) return cache.source(check, await readVerificationBytes(realSourcePath), snapshots);
    const snapshot = await readContractSnapshot(realSourcePath, onInput === undefined ? undefined :
      (path, sha256) => onInput(path, sha256, sourcePath), snapshots);
    verifySource(check, snapshot);
    onVerified?.(realSourcePath, snapshot.sourceSha256);
    return null;
  } catch (error) {
    if (error instanceof DoctorConfigError) throw error;
    return error instanceof Error ? error.message : 'authoritative source cannot be verified';
  }
}

export type VerifiedProjection = Readonly<{
  actionId: string;
  actionPath: string;
  source: InputDigest & { behaviorSha256: string };
  projection: InputDigest;
  formId?: string;
}>;
type VerifiedProjectionSink = (value: VerifiedProjection) => void;

async function loadProjections(
  baseDir: string, inputs: readonly DoctorInputConfig[], cache?: DoctorProjectionCache, onInput?: InputDigestSink,
  onVerifiedProjection?: VerifiedProjectionSink, snapshots?: ContractSnapshotCache,
) {
  const formChecks = new Map<string, DoctorProjection>();
  const sourceIssues = new Map<string, string>();
  // Reuse immutable parses across action projections after each source's fresh read and hash.
  const sourceSnapshots = snapshots ?? (inputs.length > 1 ? new ContractSnapshotCache(recordVerificationRead, recordVerificationParse) : undefined);
  let realBaseDir: string;
  try {
    realBaseDir = await realpath(baseDir);
  } catch (error) {
    throw new DoctorConfigError('CONFIG_ROOT_UNREADABLE', error instanceof Error ? error.message : 'cannot read Doctor root');
  }
  const recordProjection = (check: DoctorProjection) => {
    const key = doctorProjectionKey(check);
    if (formChecks.has(key)) {
      throw new DoctorConfigError('CONFIG_DUPLICATE_ACTION', `duplicate form projection for ${check.action.id}`);
    }
    formChecks.set(key, check);
  };
  const recordIssue = (check: DoctorProjection, issue: string | null) => {
    if (issue !== null) sourceIssues.set(doctorProjectionKey(check), issue);
  };
  if (cache === undefined) {
    for (const input of inputs) {
      const { check, input: projection } = await readProjection(baseDir, realBaseDir, input, undefined, onInput);
      recordProjection(check);
      const identity = doctorProjectionIdentity(check);
      const onVerified: InputDigestSink | undefined = onVerifiedProjection && ((path, sha256) => onVerifiedProjection({
        actionId: check.action.id, actionPath: check.action.path,
        source: { path, sha256, behaviorSha256: identity?.contractSha256 ?? check.source.behaviorSha256 }, projection,
        ...(identity === undefined ? {} : { formId: identity.formId }),
      }));
      recordIssue(check, await sourceIssue(baseDir, realBaseDir, check, undefined, onInput, onVerified, sourceSnapshots));
    }
  } else {
    // Overlap bounded reads in a session. Observe all projection and source outcomes
    // in declaration order, keeping duplicate checks ahead of source errors.
    const width = 4;
    for (let start = 0; start < inputs.length; start += width) {
      const batch = await Promise.allSettled(inputs.slice(start, start + width).map(async (input) => {
        const { check } = await readProjection(baseDir, realBaseDir, input, cache);
        const [source] = await Promise.allSettled([sourceIssue(baseDir, realBaseDir, check, cache, undefined, undefined, sourceSnapshots)]);
        return { check, source };
      }));
      for (const result of batch) {
        if (result.status === 'rejected') throw result.reason;
        const { check, source } = result.value;
        recordProjection(check);
        if (source.status === 'rejected') throw source.reason;
        recordIssue(check, source.value);
      }
    }
  }
  return { formChecks, sourceIssues };
}

export async function loadDoctorConfig(configPath: string): Promise<LoadedDoctorConfig> {
  return readDoctorConfig(configPath);
}

export async function resolveDoctorRoot(config: JsonObject, configPath: string, rootBase = process.cwd()) {
  const root = string(config.root ?? '.', '$.root');
  const { rootRelativeTo } = config;
  if (rootRelativeTo === undefined) return { root, baseDir: resolve(rootBase, root) };
  if (rootRelativeTo !== 'config' || posix.isAbsolute(root) || win32.parse(root).root !== '' || root.includes('\\')) {
    throw new DoctorConfigError('CONFIG_INVALID', '$.rootRelativeTo requires "config" and a relative $.root with forward slashes');
  }
  return { root, rootRelativeTo, baseDir: resolve(dirname(await realpath(configPath)), root) } as const;
}

export async function readDoctorConfig(
  configPath: string, cache?: DoctorProjectionCache, onInput?: InputDigestSink, rootBase = process.cwd(),
  onVerifiedProjection?: VerifiedProjectionSink, snapshots?: ContractSnapshotCache, inputRoot?: string,
): Promise<LoadedDoctorConfig> {
  const absoluteConfig = resolve(configPath);
  let selected = absoluteConfig;
  let value: JsonValue;
  try {
    if (inputRoot !== undefined) withinRoot(inputRoot, absoluteConfig, 'the workspace project root');
    if (onInput !== undefined) selected = await realpath(absoluteConfig);
    if (inputRoot !== undefined) withinRoot(inputRoot, selected, 'the workspace project root');
    const bytes = await readVerificationBytes(selected);
    onInput?.(selected, sourceSha256(bytes), absoluteConfig);
    recordVerificationParse();
    value = decodeStrictJson(bytes);
  } catch (error) {
    throw new DoctorConfigError('CONFIG_UNREADABLE', error instanceof Error ? error.message : 'cannot read Doctor config');
  }
  const root = object(value, '$');
  if (root.format !== 'boundary-doctor/0.5-draft') {
    throw new DoctorConfigError('CONFIG_FORMAT', 'unsupported Doctor config format');
  }
  const { baseDir, ...rootSpec } = await resolveDoctorRoot(root, selected, rootBase);
  if (inputRoot !== undefined) {
    const contained = withinRoot(inputRoot, baseDir, 'the workspace project root');
    withinRoot(inputRoot, await realpath(contained), 'the workspace project root');
  }
  const inputs = parseInputs(root.inputs);
  const { formChecks, sourceIssues } = await loadProjections(baseDir, inputs, cache, onInput, onVerifiedProjection, snapshots);
  const documents = parseDocuments(root.documents, baseDir);
  const audit = parseAudit(root.audit);
  const config: DoctorConfig = {
    format: 'boundary-doctor/0.5-draft',
    ...rootSpec,
    inputs,
    documents,
    ...audit,
  };
  return { config, configPath: absoluteConfig, baseDir, formChecks, sourceIssues };
}

export async function readConfiguredDocument(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig): Promise<string> {
  return (await readConfiguredDocumentSnapshot(loaded, document)).html;
}

export async function readConfiguredDocumentSnapshot(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig) {
  const lexicalPath = withinRoot(loaded.baseDir, resolve(loaded.baseDir, document.path));
  let path: string;
  try {
    path = await realpath(lexicalPath);
    withinRoot(await realpath(loaded.baseDir), path);
    const info = await stat(path);
    if (!info.isFile()) throw new DoctorConfigError('CONFIG_DOCUMENT_UNREADABLE', 'configured document is not a regular file');
    if (info.size > MAX_DOCUMENT_BYTES) {
      throw new DoctorConfigError('CONFIG_DOCUMENT_TOO_LARGE', `document exceeds ${MAX_DOCUMENT_BYTES} bytes`);
    }
    const handle = await open(path, 'r');
    try {
      const bytes = await readUpTo(handle, MAX_DOCUMENT_BYTES + 1, info.size);
      recordVerificationRead(bytes.byteLength);
      if (bytes.length > MAX_DOCUMENT_BYTES) throw new DoctorConfigError('CONFIG_DOCUMENT_TOO_LARGE', `document exceeds ${MAX_DOCUMENT_BYTES} bytes`);
      return { path, requestedPath: lexicalPath, size: bytes.length, sha256: sourceSha256(bytes),
        html: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
    } finally { await handle.close(); }
  } catch (error) {
    if (error instanceof DoctorConfigError) throw error;
    throw new DoctorConfigError('CONFIG_DOCUMENT_UNREADABLE', error instanceof Error ? error.message : 'cannot read document');
  }
}
