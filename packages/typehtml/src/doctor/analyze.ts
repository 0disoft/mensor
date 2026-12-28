import { recordVerificationParse } from '../verify-metrics.ts';
import { parseCapturedHtml, type ParsedCaptureHtml } from './capture-redaction.ts';
import { makeCollector, type Collector } from './collector.ts';
import { AnalysisBudget, type AnalysisLimits } from './budget.ts';
import type { FormCheck } from '../contract/types.ts';
import { RICH_FORM_CHECK_FORMAT, type RichFormCheck } from '../form/wire-manifest.ts';
import { analyzeRichForm } from './rich-analyze.ts';
import { checkFlatConstraints, checkFlatSupply } from './flat-analyze.ts';
import { contractControlFacts } from './contract-controls.ts';
import { doctorProjectionIdentity, selectProjection } from './projection.ts';
import { ACTION_FIELD, selectFormAction } from '../form/action-selector.ts';
import { collectRichFormControls, type RichCollectionResult } from './rich-controls.ts';
import { FormControlChoices } from './control-choices.ts';
import { collectFormEntriesWithChoices } from './flat-controls.ts';
import {
  canImplicitlySubmit,
  findSubmitters,
  parseHtmlDocument,
  resolveEffectiveTarget,
  attribute,
} from './html.ts';
import type { CollectionResult, ControlFact, EffectiveTarget, FormFact, ParsedDocument, TargetResult } from './html.ts';
import { DoctorProjectionCache, readDoctorConfig, readConfiguredDocumentSnapshot, MAX_TOTAL_DOCUMENT_BYTES, type VerifiedProjection } from './config.ts';
import { ActivationEvidence, CaptureRedactionCache, DoctorEvidence, evidenceProfile, type BindingEvidence } from './evidence.ts';
import { BindingTrace, IncrementalBindings, replayBinding } from './incremental.ts';
import type { InputDigestSink } from '../contract/behavior.ts';
import type { DoctorBindingConfig, DoctorDocumentConfig, DoctorProjection, LoadedDoctorConfig } from './types.ts';
import type {
  DoctorEvidenceReport,
  DoctorReport,
  SourceLocation,
  SubmissionFact,
} from './types.ts';
import { diagnosticError, diagnosticUnknown } from './types.ts';
import { indexEntries, type IndexedEntries } from './entries.ts';

const DOCTOR_EXIT = { success: 0, defect: 1, executionError: 2, incomplete: 3 } as const;

function targetPath(documentPath: string, binding: { formId: string }): string {
  return `${documentPath}#${binding.formId}`;
}

function noteForName(name: string): string {
  return JSON.stringify(name);
}

function configErrorReport(configPath: string, message: string): DoctorReport {
  return {
    format: 'boundary-doctor-report/0.1-draft',
    status: 'configuration-error',
    productRun: false,
    configPath,
    scope: { documents: 0, forms: 0, bindings: 0, paths: 0, applicationCompleteness: 'not-evaluated' },
    findings: [],
    coverage: [],
    submissions: [],
    findingsTruncated: false,
    exitCode: DOCTOR_EXIT.executionError,
    error: message,
  };
}

function actionPathMatches(actual: string, expected: string): boolean {
  return actual === expected;
}

function compareTarget(
  collector: Collector,
  check: Readonly<{ action: Pick<FormCheck['action'], 'id' | 'path' | 'method'> }>,
  target: { url: URL; method: string },
  documentPath: string,
  formId: string,
  location: SourceLocation,
): boolean {
  let ok = true;
  const cause = `${check.action.id}/native/target`;
  if (target.method.toLowerCase() !== check.action.method.toLowerCase()) {
    collector.add(
      diagnosticError(
        'BC011',
        'method-path-mismatch',
        `${cause}/method`,
        'method-mismatch',
        `native method ${target.method.toUpperCase()} does not match contract method ${check.action.method}`,
        location,
      ),
    );
    ok = false;
  }
  if (!actionPathMatches(target.url.pathname, check.action.path)) {
    collector.add(
      diagnosticError(
        'BC011',
        'method-path-mismatch',
        `${cause}/path`,
        'path-mismatch',
        `native path ${target.url.pathname} does not match contract path ${check.action.path}`,
        location,
      ),
    );
    ok = false;
  }
  if (target.url.search !== '') {
    collector.add(
      diagnosticError(
        'BC011',
        'method-path-mismatch',
        `${cause}/query`,
        'query-not-in-contract',
        'native action carries a query that the contract path does not define',
        location,
      ),
    );
    ok = false;
  }
  if (target.url.hash !== '') collector.add(diagnosticError('BC011', 'method-path-mismatch', `${cause}/fragment`, 'fragment-not-in-request', 'action fragment is preserved as URL evidence but is not sent in the HTTP request path', location, 'warning'));
  collector.cover({
    target: `${documentPath}#${formId}`,
    ruleGroup: 'target',
    actualStatus: 'checked',
    evidenceRef: location,
    note: ok ? 'native target compared with the selected projection' : 'target mismatch recorded as a defect',
  });
  return ok;
}

interface AnalysisState {
  readonly collector: Collector;
  readonly budget: AnalysisBudget;
  readonly submissions: SubmissionFact[];
  readonly executionErrors: string[];
  readonly cache?: DocumentParseCache;
  readonly bindingCache?: IncrementalBindings;
  readonly evidence?: DoctorEvidence;
  readonly onInput?: InputDigestSink;
  totalBytes: number;
  documents: number;
  forms: number;
  bindings: number;
  paths: number;
}

type DocumentSnapshot = Readonly<{
  document: DoctorDocumentConfig;
  parsed: ParsedDocument;
  artifactHash: string;
}>;

type BoundForm = Readonly<{
  snapshot: DocumentSnapshot;
  binding: DoctorBindingConfig;
  form: FormFact;
  check: DoctorProjection;
}>;

type ParsedSnapshot = Readonly<{ hash: string; bytes: number; parsed: ParsedDocument }>;
type ExtractedActivation = {
  readonly resolved: TargetResult;
  flat?: ReturnType<typeof flatEntries>;
  rich?: RichCollectionResult;
  redacted?: RichCollectionResult;
};

function flatEntries(form: FormFact, submitter: ControlFact | null, resolved: TargetResult, choices?: FormControlChoices) {
  const collection = collectFormEntriesWithChoices(form, submitter, resolved.target?.skipValidation ?? false, choices);
  return { collection, entriesByName: indexEntries(collection.entries) };
}

/** Retain only verified parses. Every run still reads the exact bytes and applies its own budgets. */
class DocumentParseCache {
  readonly projections = new DoctorProjectionCache();
  readonly bindings = new IncrementalBindings();
  readonly verifiedRedactions = new CaptureRedactionCache();
  private readonly entries = new Map<string, ParsedSnapshot>();
  private readonly activations = new WeakMap<FormFact, Map<ControlFact | null, ExtractedActivation>>();
  private bytes = 0;

  get(key: string, hash: string): ParsedDocument | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    if (entry.hash !== hash) {
      this.bytes -= entry.bytes;
      return;
    }
    this.entries.set(key, entry);
    return entry.parsed;
  }

  remember(key: string, entry: ParsedSnapshot): void {
    const maxBytes = 2 * 1024 * 1024;
    if (entry.bytes > maxBytes || this.entries.has(key)) return;
    while (this.entries.size >= 64 || this.bytes + entry.bytes > maxBytes) {
      this.remove(this.entries.keys().next().value!);
    }
    this.entries.set(key, entry);
    this.bytes += entry.bytes;
  }

  remove(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }

  activation(form: FormFact, submitter: ControlFact | null): ExtractedActivation {
    if (form.controls.length > 256) return { resolved: resolveEffectiveTarget(form, submitter) };
    let entries = this.activations.get(form);
    if (entries === undefined) {
      entries = new Map();
      this.activations.set(form, entries);
    }
    const cached = entries.get(submitter);
    if (cached !== undefined) return cached;
    const extracted = { resolved: resolveEffectiveTarget(form, submitter) };
    if (entries.size < 4) entries.set(submitter, extracted);
    return extracted;
  }
}

function analyzeSnapshot(loaded: LoadedDoctorConfig, snapshot: DocumentSnapshot, state: AnalysisState, documentIndex: number) {
  const { document } = snapshot;
  state.documents += 1;
  state.forms += snapshot.parsed.forms.length;
  for (const [bindingIndex, binding] of document.bindings.entries()) {
    if (state.budget.exhausted) break;
    state.collector.scope(binding.required, 'binding', targetPath(document.path, binding));
    state.bindings += 1;
    analyzeSelectedBinding(loaded, snapshot, binding, state, documentIndex, bindingIndex);
  }
}

/** Editor-only input. No evidence collector, verification cache or report escapes this path. */
export function previewDoctorDocument(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig, html: string) {
  const parsed = parseHtmlDocument(html, document.documentUrl, document.path);
  const state: AnalysisState = {
    collector: makeCollector(loaded), budget: new AnalysisBudget({}), submissions: [], executionErrors: [],
    totalBytes: 0, documents: 0, forms: 0, bindings: 0, paths: 0,
  };
  analyzeSnapshot(loaded, { document, parsed, artifactHash: 'editor-preview' }, state, 0);
  return { parsed, findings: state.collector.findings, incomplete: state.budget.exhausted || state.collector.truncated() };
}

async function analyzeLoaded(
  loaded: LoadedDoctorConfig, limits: Partial<AnalysisLimits>, cache: DocumentParseCache | undefined, extended: boolean, onInput?: InputDigestSink,
  bindings = cache?.bindings,
) {
  bindings?.configure(loaded);
  const documents = loaded.config.documents;
  const needsEvidence = extended || documents.some((document) => document.captureEvidence !== undefined) || !!loaded.config.requiredActionEvidence?.length;
  const state: AnalysisState = {
    collector: makeCollector(loaded), budget: new AnalysisBudget(limits), submissions: [], executionErrors: [], cache, bindingCache: bindings, onInput,
    evidence: needsEvidence ? new DoctorEvidence(loaded, extended, onInput, cache?.verifiedRedactions) : undefined,
    totalBytes: 0, documents: 0, forms: 0, bindings: 0, paths: 0,
  };
  // Sessions can overlap a small number of bounded reads while applying all analysis budgets in order.
  const readConcurrency = cache === undefined ? 1 : 4;
  for (let start = 0; start < documents.length && !state.budget.exhausted; start += readConcurrency) {
    const group = documents.slice(start, start + readConcurrency);
    const sources = await Promise.all(group.map((document) => readSelectedHtml(loaded, document)));
    for (const [index, document] of group.entries()) {
      if (state.budget.exhausted) break;
      const source = sources[index]!;
      const reused = bindings?.reused ?? 0;
      const snapshot = await readStableDocument(loaded, document, source, state, start + index, cache);
      if (snapshot === 'budget-exceeded') return completeReport(loaded, state);
      if (snapshot === null) continue;
      if (snapshot === 'replayed') {
        if (!('error' in source)) bindings?.document(source.requestedPath, true);
        continue;
      }
      analyzeSnapshot(loaded, snapshot, state, start + index);
      if (bindings !== undefined && !('error' in source)) bindings.document(source.requestedPath, bindings.reused > reused);
    }
  }
  return completeReport(loaded, state);
}

function analyzeSelectedBinding(
  loaded: LoadedDoctorConfig, snapshot: DocumentSnapshot, binding: DoctorBindingConfig, state: AnalysisState,
  documentIndex: number, bindingIndex: number,
): void {
  const evidence = state.evidence?.binding(documentIndex, bindingIndex);
  const cache = state.bindingCache;
  if (cache === undefined) return analyzeBinding(loaded, snapshot, binding, state, evidence);
  const key = cache.key(loaded, documentIndex, bindingIndex, snapshot.artifactHash, binding);
  const entry = cache.get(key);
  if (entry !== undefined && state.budget.replay(entry.work.cost)) {
    applyBindingReplay(state, cache, key, entry, evidence);
    return;
  }
  const checkpoint = state.budget.checkpoint();
  const trace = new BindingTrace(state.submissions.length);
  state.collector.record((event) => trace.add(event));
  try { analyzeBinding(loaded, snapshot, binding, state, evidence, trace); }
  finally { state.collector.record(); }
  if (state.budget.exhausted) return;
  const result = trace.result(state.submissions.slice(checkpoint.submissions), evidence?.finished ?? false, state.budget.since(checkpoint));
  if (result !== undefined) cache.remember(key, { ...result, forms: snapshot.parsed.forms.length });
}

function applyBindingReplay(state: AnalysisState, cache: IncrementalBindings, key: string,
  entry: NonNullable<ReturnType<IncrementalBindings['get']>>, evidence?: BindingEvidence,
) {
  state.paths += entry.work.cost.paths;
  cache.reused++;
  replayBinding(entry.work, state.collector, state.submissions, evidence);
  cache.remember(key, entry);
}

async function replayDocument(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig, documentIndex: number,
  source: Awaited<ReturnType<typeof readConfiguredDocumentSnapshot>>, state: AnalysisState,
): Promise<boolean> {
  const cache = state.bindingCache;
  if (cache === undefined || document.bindings.length === 0) return false;
  const selected = [];
  let forms: number | undefined;
  const cost = { paths: 0, controls: 0, submissions: 0, bytes: 0 };
  for (const [index, binding] of document.bindings.entries()) {
    const key = cache.key(loaded, documentIndex, index, source.sha256, binding);
    const entry = cache.get(key);
    if (entry === undefined || forms !== undefined && forms !== entry.forms) return false;
    forms = entry.forms;
    cost.paths += entry.work.cost.paths;
    cost.controls += entry.work.cost.controls;
    cost.submissions += entry.work.cost.submissions;
    cost.bytes += entry.work.cost.bytes;
    selected.push({ key, entry, binding, index });
  }
  if (forms === undefined || !state.budget.replay(cost)) return false;
  if (document.captureEvidence !== undefined) await state.evidence!.verify(documentIndex, document, source);
  state.documents++;
  state.forms += forms;
  for (const { key, entry, binding, index } of selected) {
    state.collector.scope(binding.required, 'binding', targetPath(document.path, binding));
    state.bindings++;
    applyBindingReplay(state, cache, key, entry, state.evidence?.binding(documentIndex, index));
  }
  return true;
}

async function readSelectedHtml(loaded: LoadedDoctorConfig, document: DoctorDocumentConfig) {
  try { return await readConfiguredDocumentSnapshot(loaded, document); }
  catch (error) { return { error: error instanceof Error ? error.message : 'cannot read selected document' } as const; }
}

async function readStableDocument(
  loaded: LoadedDoctorConfig, document: DoctorDocumentConfig, source: Awaited<ReturnType<typeof readSelectedHtml>>,
  state: AnalysisState, documentIndex: number, cache?: DocumentParseCache,
): Promise<DocumentSnapshot | 'budget-exceeded' | 'replayed' | null> {
  const key = JSON.stringify([loaded.baseDir, document.path, document.documentUrl]);
  if ('error' in source) {
    cache?.remove(key);
    state.executionErrors.push(`${document.path}: ${source.error}`);
    return null;
  }
  const { html, size, sha256: artifactHash } = source;
  state.onInput?.(source.path, artifactHash, source.requestedPath);
  state.totalBytes += size;
  if (state.totalBytes > MAX_TOTAL_DOCUMENT_BYTES) {
    state.executionErrors.push(`selected documents exceed ${MAX_TOTAL_DOCUMENT_BYTES} bytes in total`);
    return 'budget-exceeded';
  }
  if (cache === undefined && await replayDocument(loaded, document, documentIndex, source, state)) return 'replayed';
  // A cache hit is the exact byte sequence already parsed and reread in an earlier run.
  // A second read is needed only when a new parse creates a window for the source to change.
  const cached = cache?.get(key, artifactHash);
  if (cached !== undefined) {
    if (document.captureEvidence !== undefined) await state.evidence!.verify(documentIndex, document, source);
    return { document, parsed: cached, artifactHash };
  }
  let parsed: ParsedDocument;
  let capture: ParsedCaptureHtml | undefined;
  recordVerificationParse();
  try {
    if (document.captureEvidence !== undefined) capture = parseCapturedHtml(html);
    parsed = parseHtmlDocument(capture ?? html, document.documentUrl, document.path);
  }
  catch (error) {
    state.executionErrors.push(`${document.path}: ${error instanceof Error ? error.message : 'cannot parse selected document'}`);
    return null;
  }
  let current: Awaited<ReturnType<typeof readConfiguredDocumentSnapshot>>;
  try { current = await readConfiguredDocumentSnapshot(loaded, document); }
  catch (error) {
    cache?.remove(key);
    state.executionErrors.push(`${document.path}: ${error instanceof Error ? error.message : 'cannot reread selected document'}`);
    return null;
  }
  state.onInput?.(current.path, current.sha256, current.requestedPath);
  if (artifactHash !== current.sha256 ||
      document.captureEvidence !== undefined && current.path !== source.path) {
    cache?.remove(key);
    recordChangedDocument(state.collector, document);
    return null;
  }
  cache?.remember(key, { hash: artifactHash, bytes: size, parsed });
  if (document.captureEvidence !== undefined) await state.evidence!.verify(documentIndex, document, source, capture);
  return { document, parsed, artifactHash };
}

function recordChangedDocument(collector: Collector, document: DoctorDocumentConfig): void {
  for (const binding of document.bindings) {
    collector.scope(binding.required, 'binding', targetPath(document.path, binding));
    collector.add(diagnosticUnknown('BC193', 'stale-source', `${document.path}/${binding.formId}/changed`, 'source-changed', 'document changed while it was being parsed; its facts were discarded', null));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'unknown', evidenceRef: null, note: 'source changed during analysis' });
  }
}

function resolveBinding(
  loaded: LoadedDoctorConfig, snapshot: DocumentSnapshot, binding: DoctorBindingConfig, collector: Collector,
): BoundForm | null {
  const { document, parsed } = snapshot;
  const candidates = parsed.formIds.get(binding.formId) ?? [];
  if (candidates.length === 0) {
    recordAbsentForm(collector, document.path, binding);
    return null;
  }
  if (candidates.length > 1 || parsed.duplicateIds.has(binding.formId)) {
    collector.add(diagnosticError('BC014', 'binding-duplicate', `${binding.actionId}/binding/form-duplicate`, 'form-duplicate',
      `declared form id ${noteForName(binding.formId)} is duplicated in the selected snapshot`, candidates[1]?.location ?? candidates[0]?.location ?? null));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'checked',
      evidenceRef: candidates[0]?.location ?? null, note: 'explicit binding is ambiguous because the form id is duplicated' });
    return null;
  }
  const form = candidates[0]!;
  return resolveActionBinding(loaded, snapshot, binding, collector, form);
}

function resolveActionBinding(loaded: LoadedDoctorConfig, snapshot: DocumentSnapshot, binding: DoctorBindingConfig, collector: Collector, form: FormFact): BoundForm | null {
  const { document } = snapshot;
  const { check, sourceIssue } = selectProjection(loaded, binding.formId, binding.actionId);
  if (!check) {
    collector.add(diagnosticError('BC014', 'binding-missing', `${binding.actionId}/binding/action-missing`, 'action-missing',
      `declared action id ${noteForName(binding.actionId)} has no form projection input`, form.location));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'checked',
      evidenceRef: form.location, note: 'explicit binding references an action without a selected projection' });
    return null;
  }
  if (sourceIssue) {
    collector.add(diagnosticUnknown('BC193', 'stale-projection', `${document.path}/${binding.formId}/projection`, 'stale-projection', `selected form projection cannot be verified against its authoritative source: ${sourceIssue}`, form.location));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'unknown', evidenceRef: form.location, note: 'source bytes, behavior digest, and exact projection must agree before connection checks' });
    return null;
  }
  collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'checked',
    evidenceRef: form.location, note: 'explicit form id and action id resolved to one form and one selected projection' });
  return { snapshot, binding, form, check };
}

function recordAbsentForm(collector: Collector, documentPath: string, binding: DoctorBindingConfig): void {
  if (!binding.required) {
    collector.cover({ target: targetPath(documentPath, binding), ruleGroup: 'binding', actualStatus: 'checked', evidenceRef: null,
      note: 'optional declared form is absent from this selected snapshot' });
    return;
  }
  collector.add(diagnosticError('BC014', 'binding-missing', `${binding.actionId}/binding/form-missing`, 'form-missing',
    `declared form id ${noteForName(binding.formId)} was not found in the selected snapshot`, null));
  collector.cover({ target: targetPath(documentPath, binding), ruleGroup: 'binding', actualStatus: 'checked', evidenceRef: null,
    note: 'explicit binding cannot be resolved to a form' });
}

function selectNativeActivations(form: FormFact, policy: DoctorBindingConfig['submitterPolicy']): (ControlFact | null)[] {
  const native = findSubmitters(form).filter((control) => !(control.tagName === 'input' && control.type === 'image'));
  const implicit = implicitActivations(form);
  if (policy === 'implicit-only') return implicit;
  return native.length > 0 ? native : implicit;
}

/** The first default submitter remains authoritative even when disabled or an image. */
function implicitActivations(form: FormFact): (ControlFact | null)[] {
  const defaultSubmitter = form.controls.find((control) =>
    (control.tagName === 'button' && control.type === 'submit') || (control.tagName === 'input' && ['submit', 'image'].includes(control.type)));
  if (defaultSubmitter) {
    if (defaultSubmitter.disabled || defaultSubmitter.type === 'image') return [];
    return [defaultSubmitter];
  }
  if (canImplicitlySubmit(form)) return [null];
  return [];
}

function analyzeBinding(
  loaded: LoadedDoctorConfig, snapshot: DocumentSnapshot, binding: DoctorBindingConfig, state: AnalysisState,
  evidence?: BindingEvidence, trace?: BindingTrace,
): void {
  const { collector } = state;
  const bound = resolveBinding(loaded, snapshot, binding, collector);
  if (bound === null) {
    if (evidence !== undefined && !snapshot.parsed.formIds.has(binding.formId)) evidence.finished = true;
    return;
  }
  const { form } = bound;
  const { document } = snapshot;
  const identity = doctorProjectionIdentity(bound.check);
  const boundActions = new Set([binding.actionId, ...binding.additionalActionIds ?? []]);
  if (identity !== undefined && (identity.formId !== binding.formId || identity.primaryActionId !== binding.actionId || identity.actionIds.length !== boundActions.size || identity.actionIds.some(id => !boundActions.has(id)))) {
    collector.add(diagnosticError('BC014', 'binding-missing', `${binding.actionId}/binding/form-contract`, 'form-contract-mismatch', 'binding must name the canonical form and its primary and alternate actions', form.location));
    return;
  }
  const actions = identity === undefined && binding.additionalActionIds === undefined ? undefined
    : new Map([[identity === undefined ? bound.check.action.path : bound.check.action.id, bound]]);
  const paths = new Set([bound.check.action.path]);
  if (actions !== undefined) {
    for (const actionId of binding.additionalActionIds ?? []) {
      const alternative = resolveActionBinding(loaded, snapshot, { ...binding, actionId }, collector, form);
      if (alternative === null) return;
      if (identity !== undefined && (doctorProjectionIdentity(alternative.check)?.formSha256 !== identity.formSha256)) {
        collector.add(diagnosticError('BC014', 'binding-missing', `${actionId}/binding/form-contract`, 'form-contract-mismatch', 'alternate action must belong to the same canonical form contract', form.location));
        return;
      }
      if (identity === undefined && paths.has(alternative.check.action.path)) {
        collector.add(diagnosticError('BC014', 'binding-duplicate', `${actionId}/binding/action-ambiguous`, 'ambiguous-action-path',
          'multiple declared actions have the same native path', form.location));
        return;
      }
      paths.add(alternative.check.action.path);
      actions.set(identity === undefined ? alternative.check.action.path : actionId, alternative);
    }
  }
  const submitters = selectNativeActivations(form, binding.submitterPolicy);
  if (submitters.length === 0) {
    if (evidence !== undefined) evidence.finished = true;
    collector.add(diagnosticUnknown('BC012', 'unsupported-activation', `${binding.actionId}/native/activation-missing`, 'no-native-activation',
      'form has no supported native submitter and no single-blocking-field implicit submission', form.location));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'target', actualStatus: 'unsupported',
      evidenceRef: form.location, note: 'no native activation could be enumerated' });
    return;
  }
  const reached = actions === undefined ? undefined : new Set<string>();
  const choices = submitters.length > 1 ? new FormControlChoices(form.controls) : undefined;
  const fixedSelector = identity !== undefined && form.controls.some(control =>
    !control.disabled && control.name === ACTION_FIELD && control.type !== 'submit' && control.tagName !== 'button');
  let unresolvedTarget = false;
  for (const submitter of submitters) {
    if (!state.budget.beginPath(form.controls.length)) {
      recordAnalysisLimit(state, bound);
      break;
    }
    const activation = submitter ? `submitter@${submitter.location.offset}` : 'implicit-without-button';
    collector.scope(binding.required, activation);
    state.paths += 1;
    const extracted = state.cache?.activation(form, submitter) ?? { resolved: resolveEffectiveTarget(form, submitter) };
    let selected = bound;
    if (actions !== undefined) {
      const target = extracted.resolved.target;
      const location = submitter?.location ?? form.location;
      if (target === null) {
        unresolvedTarget = true;
        recordUnsupportedTarget(collector, bound, location, extracted.resolved);
        continue;
      }
      const external = target.url.origin !== new URL(document.documentUrl).origin;
      if (external || !paths.has(target.url.pathname) || target.url.href !== target.url.origin + target.url.pathname) {
        collector.add(diagnosticError('BC011', 'method-path-mismatch',
          `${binding.actionId}/native/${external ? 'target-external' : 'target-undeclared'}`, external ? 'external-origin' : 'undeclared-action',
          external ? 'effective action resolves outside the document origin' : 'effective action is outside the fixed paths declared for this form', location));
        collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'target', actualStatus: 'checked', evidenceRef: location,
          note: 'unmatched native action recorded as a target defect' });
        continue;
      }
      const token = submitter?.name === ACTION_FIELD ? attribute(submitter.element, 'value') ?? '' : null;
      const candidate = identity === undefined ? actions.get(target.url.pathname)
        : selectFormAction(actions, identity.primaryActionId, token, target.url.pathname, action => action.check.action.path);
      if (candidate === undefined || fixedSelector || (identity !== undefined && identity.actionIds.length > 1 && submitter !== null && token === null)) {
        collector.add(diagnosticError('BC011', 'rich-wire-contract', `${binding.actionId}/rich/action-selector`, 'action-selector-mismatch',
          'native submitter does not identify a declared contract action on the effective path', location));
        continue;
      }
      selected = candidate;
      if (target.method === 'post') reached!.add(identity === undefined ? target.url.pathname : selected.check.action.id);
    }
    const observation = evidence === undefined ? undefined : new ActivationEvidence();
    if (observation !== undefined) collector.observe(observation);
    const submissionIndex = state.submissions.length;
    const complete = analyzeActivation(state, selected, submitter, activation, extracted, choices);
    if (observation !== undefined) collector.observe();
    if (!complete) {
      recordAnalysisLimit(state, bound);
      break;
    }
    if (observation !== undefined) {
      evidence!.add(selected.check.action.id, observation.complete(submissionIndex));
      trace?.action(selected.check.action.id, submissionIndex);
    }
  }
  if (evidence !== undefined) evidence.finished = !state.budget.exhausted && !unresolvedTarget;
  collector.scope(binding.required, 'binding');
  if (actions !== undefined && binding.submitterPolicy === 'enumerate-native' && !state.budget.exhausted) {
    for (const [key, selected] of actions) {
      if (reached!.has(key)) continue;
      collector.add(diagnosticError('BC014', 'binding-missing', `${selected.check.action.id}/native/activation-missing`, 'declared-action-unreachable',
        `no enumerated native POST reaches ${identity === undefined ? '' : JSON.stringify(selected.check.action.id) + ' at '}${JSON.stringify(selected.check.action.path)}`, form.location));
    }
  }
  collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'runtime-security', actualStatus: 'not-evaluated',
    evidenceRef: form.location, note: 'selected form projection does not establish CSRF, origin, session, authorization, or transaction behavior' });
  collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'bypass', actualStatus: 'not-evaluated', evidenceRef: null,
    note: 'application route graph and bypass scanning were not provided to the form-only Doctor' });
}

function recordAnalysisLimit(state: AnalysisState, bound: BoundForm): void {
  const { binding, snapshot: { document }, form } = bound;
  state.collector.scope(binding.required, 'binding');
  state.collector.add(diagnosticUnknown('BC012', 'analysis-budget', `${document.path}/${binding.formId}/analysis-budget`,
    'analysis-budget-exceeded', `analysis stopped at ${state.budget.reason}; remaining native paths were not evaluated`, form.location));
  state.collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'binding', actualStatus: 'not-evaluated',
    evidenceRef: form.location, note: 'analysis resource limit was reached; this boundary is incomplete' });
}

function analyzeActivation(state: AnalysisState, bound: BoundForm, submitter: ControlFact | null, activation: string,
  extracted: ExtractedActivation, choices?: FormControlChoices,
): boolean {
  const { collector, submissions } = state;
  const { snapshot: { document }, binding, form, check } = bound;
  if (check.format === RICH_FORM_CHECK_FORMAT) return analyzeRichActivation(state, bound, check, submitter, activation, extracted, choices);
  const location = submitter?.location ?? form.location;
  const { resolved } = extracted;
  const target = analyzeTarget(collector, bound, location, resolved);
  const { collection, entriesByName } = extracted.flat ??= flatEntries(form, submitter, resolved, choices);
  const fact = submissionFact(bound, submitter, activation, resolved, collection, entriesByName);
  if (!state.budget.acceptSubmission(fact)) return false;
  submissions.push(fact);
  if (target === null) return true;
  const reportTarget = targetPath(document.path, binding);
  checkFlatSupply(collector, check, form, collection, entriesByName, reportTarget, binding.actionId, location);
  if (document.sourceKind === 'redacted-snapshot') collector.cover({ target: reportTarget, ruleGroup: 'constraints',
    actualStatus: 'unknown', evidenceRef: form.location, note: 'captured values were redacted; value constraints are not evaluated' });
  else checkFlatConstraints(collector, check, entriesByName, reportTarget, binding, target.skipValidation);
  return true;
}

/** Rich transport keeps the legacy binding, activation, provenance and budget lifecycle. */
function analyzeRichActivation(state: AnalysisState, bound: BoundForm, check: RichFormCheck, submitter: ControlFact | null, activation: string,
  extracted: ExtractedActivation, choices?: FormControlChoices,
): boolean {
  const { collector } = state;
  const { snapshot: { document, parsed, artifactHash }, binding, form } = bound;
  const location = submitter?.location ?? form.location;
  let { resolved } = extracted;
  if (resolved.problem?.code === 'UNSUPPORTED_ENCODING' && resolved.target?.encoding === 'multipart/form-data' && check.action.encoding === 'multipart') {
    resolved = { target: resolved.target, problem: null };
  }
  const target = analyzeTarget(collector, bound, location, resolved);
  const expectedEncoding = check.action.encoding === 'multipart' ? 'multipart/form-data' : 'application/x-www-form-urlencoded';
  if (resolved.target !== null && resolved.target.encoding !== expectedEncoding) collector.add({
    ...diagnosticError('BC011', 'rich-wire-contract', `${check.action.id}/rich/encoding`, 'encoding-mismatch',
      `Native form encoding ${resolved.target.encoding} does not match ${expectedEncoding}.`, location),
    schemaPath: '/action/encoding', reason: 'Native transport encoding differs from the declared request boundary.',
    remediation: `Render enctype="${expectedEncoding}" for this form and its submitter overrides.`,
  });
  const redacted = document.sourceKind === 'redacted-snapshot';
  const skipValidation = resolved.target?.skipValidation ?? false;
  let collection: RichCollectionResult | undefined;
  let verifiedRowLayout = false;
  if (doctorProjectionIdentity(check) !== undefined) {
    try {
      const normalized = contractControlFacts(form, submitter, check);
      collection = collectRichFormControls(normalized.form, normalized.submitter, skipValidation, redacted);
      verifiedRowLayout = true;
    } catch {
      collector.add(diagnosticError('BC013', 'rich-wire-contract', `${check.action.id}/rich/keyed-rows`, 'keyed-row-layout-invalid', 'native row addresses and hidden order do not match the declared collection', form.location));
    }
  }
  collection ??= extracted[redacted ? 'redacted' : 'rich'] ??= collectRichFormControls(form, submitter, skipValidation, redacted, choices);
  const result = analyzeRichForm({ form, check, submitter, collection, skipValidation, constraintSeverity: binding.constraintMismatchSeverity, redactedValues: redacted, verifiedRowLayout });
  const fact: SubmissionFact = {
    artifact: { path: document.path, sha256: artifactHash, sourceKind: document.sourceKind },
    intendedAction: check.action, projectionSource: check.source, formId: binding.formId, formLocation: form.location,
    context: { documentUrl: document.documentUrl, baseUrl: parsed.baseUrl, executionAssumption: document.executionAssumption, hasScript: parsed.hasScript },
    activation, submitterLocation: submitter?.location ?? null,
    rawAction: attribute(form.element, 'action'), rawSubmitterAction: submitter ? attribute(submitter.element, 'formaction') : null,
    effectiveTarget: resolved.target ? { url: resolved.target.url.href, method: resolved.target.method, encoding: resolved.target.encoding, skipValidation: resolved.target.skipValidation } : null,
    fields: [...result.collection.fields].map(([name, field]) => ({ name, possibleCount: field.maximum,
      minimumCount: field.minimum, maximumCount: field.maximum, locations: field.locations,
    })),
  };
  if (!state.budget.acceptSubmission(fact)) return false;
  state.submissions.push(fact);
  if (target === null) return true;
  for (const finding of result.findings) collector.add(finding);
  for (const [ruleGroup, actualStatus] of [['supply', result.supplyStatus], ['cardinality', result.cardinalityStatus], ['constraints', result.constraintsStatus]] as const) {
    collector.cover({ target: targetPath(document.path, binding), ruleGroup, actualStatus, evidenceRef: form.location,
      note: ruleGroup === 'constraints' ? 'declared wire choices and bounded integer witnesses only; external refinements, transforms, output behavior and redacted values remain unknown' :
        'declared rich wire structure compared with native count intervals; future dynamic states are not enumerated',
    });
  }
  return true;
}

/** Evidence size limits must not discard target diagnostics that were already resolved. */
function analyzeTarget(collector: Collector, bound: BoundForm, location: SourceLocation, resolved: TargetResult): EffectiveTarget | null {
  const { snapshot: { document }, binding, check } = bound;
  if (resolved.target === null) {
    recordUnsupportedTarget(collector, bound, location, resolved);
    return null;
  }
  if (resolved.target.url.origin !== new URL(document.documentUrl).origin) {
    collector.add(diagnosticError('BC011', 'method-path-mismatch', `${binding.actionId}/native/target-external`, 'external-origin',
      'effective action resolves outside the document origin', location));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'target', actualStatus: 'checked', evidenceRef: location,
      note: 'external origin recorded as a target defect' });
  }
  compareTarget(collector, check, { url: resolved.target.url, method: resolved.target.method }, document.path, binding.formId, location);
  if (resolved.problem?.code === 'UNSUPPORTED_ENCODING' || resolved.problem?.code === 'UNSUPPORTED_METHOD') {
    collector.add(diagnosticUnknown('BC012', 'unsupported-transport', `${binding.actionId}/native/${resolved.problem.code}`, `unsupported-${resolved.problem.code.toLowerCase()}`, resolved.problem.message, location));
    collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'target', actualStatus: 'unsupported', evidenceRef: location, note: resolved.problem.message });
    return null;
  }
  return resolved.target;
}

/** New provenance records keep parsed controls and configured bindings unchanged. */
function submissionFact(
  bound: BoundForm, submitter: ControlFact | null, activation: string, resolved: TargetResult, collection: CollectionResult,
  entriesByName: ReadonlyMap<string, IndexedEntries>,
): SubmissionFact {
  const { snapshot: { document, parsed, artifactHash }, binding, form, check } = bound;
  return {
    artifact: { path: document.path, sha256: artifactHash, sourceKind: document.sourceKind },
    intendedAction: check.action, projectionSource: check.source, formId: binding.formId, formLocation: form.location,
    context: { documentUrl: document.documentUrl, baseUrl: parsed.baseUrl, executionAssumption: document.executionAssumption, hasScript: parsed.hasScript },
    activation, submitterLocation: submitter?.location ?? null,
    rawAction: attribute(form.element, 'action'), rawSubmitterAction: submitter ? attribute(submitter.element, 'formaction') : null,
    effectiveTarget: resolved.target ? { url: resolved.target.url.href, method: resolved.target.method, encoding: resolved.target.encoding, skipValidation: resolved.target.skipValidation } : null,
    fields: [...collection.possibleCounts].map(([name, possibleCount]) => ({ name, possibleCount, locations: entriesByName.get(name)!.locations })),
  };
}

function recordUnsupportedTarget(collector: Collector, bound: BoundForm, location: SourceLocation, resolved: TargetResult): void {
  const { snapshot: { document }, binding } = bound;
  const code = resolved.problem?.code ?? 'UNSUPPORTED_METHOD';
  collector.add(diagnosticUnknown('BC012', 'unsupported-transport', `${binding.actionId}/native/transport-${code}`, `unsupported-${code.toLowerCase()}`,
    resolved.problem?.message ?? 'native target cannot be analyzed by the form-only profile', location));
  collector.cover({ target: targetPath(document.path, binding), ruleGroup: 'target', actualStatus: 'unsupported', evidenceRef: location,
    note: `effective target could not be evaluated: ${code}` });
}

function completeReport(loaded: LoadedDoctorConfig, state: AnalysisState) {
  const { collector, submissions, executionErrors, documents, forms, bindings, paths } = state;
  for (const document of loaded.config.documents) for (const binding of document.bindings) {
    collector.scope(binding.required, 'binding', targetPath(document.path, binding));
    collector.completeBoundary();
  }
  const evidence = state.evidence?.complete(loaded.config.requiredActionEvidence);
  const incomplete = state.budget.exhausted || collector.isIncomplete() || !!evidence?.failures.length;
  const exitCode = executionErrors.length > 0 ? DOCTOR_EXIT.executionError
    : collector.hasError() ? DOCTOR_EXIT.defect : incomplete ? DOCTOR_EXIT.incomplete : DOCTOR_EXIT.success;
  const messages = [...executionErrors, ...evidence?.failures ?? []];
  const report: DoctorReport = {
    format: 'boundary-doctor-report/0.1-draft',
    status: executionErrors.length > 0 ? 'configuration-error' : 'executed',
    productRun: true,
    configPath: loaded.configPath,
    scope: { documents, forms, bindings, paths, applicationCompleteness: 'not-evaluated' },
    findings: collector.findings,
    coverage: collector.coverage,
    submissions,
    findingsTruncated: collector.truncated(),
    ...(state.budget.exhausted ? { analysisTruncated: true } : {}),
    exitCode,
    ...(messages.length > 0 ? { error: messages.join('\n') } : {}),
  };
  return { report, evidenceReport: evidence?.details === undefined ? undefined : evidenceProfile(report, evidence.details) };
}

export async function runDoctor(configPath: string, limits: Partial<AnalysisLimits> = {}): Promise<DoctorReport> {
  return (await inspectDoctor(configPath, limits)).report;
}

export async function runDoctorEvidence(configPath: string, limits: Partial<AnalysisLimits> = {}): Promise<DoctorEvidenceReport> {
  return inspectDoctorEvidence(configPath, limits);
}

type DoctorInputContext = {
  onInput?: InputDigestSink;
  rootBase?: string;
  inputRoot?: string;
  onVerifiedProjection?: (value: VerifiedProjection) => void;
  snapshots?: import('../contract/json-snapshot.ts').ContractSnapshotCache;
  bindings?: IncrementalBindings;
};

export async function inspectDoctorEvidence(
  configPath: string, limits: Partial<AnalysisLimits>, input?: DoctorInputContext,
): Promise<DoctorEvidenceReport> {
  let { report, evidenceReport } = await inspectDoctor(configPath, limits, undefined, true, input);
  if (input?.bindings !== undefined && input.bindings.reused > 0 &&
      (report.exitCode !== 0 || report.analysisTruncated || report.findingsTruncated ||
       evidenceReport?.states.some(({ capture }) => capture !== null && capture.status !== 'verified'))) {
    const { bindings, ...full } = input;
    bindings.clear();
    ({ report, evidenceReport } = await inspectDoctor(configPath, limits, undefined, true, full));
  }
  return evidenceReport ?? evidenceProfile(report);
}

export function createDoctorAnalysis(configPath: string, extended = false) {
  let cache = new DocumentParseCache();
  const analyze = async (limits: Partial<AnalysisLimits> = {}) => {
    const result = await inspectDoctor(configPath, limits, cache, extended);
    if (result.report.status === 'configuration-error') cache = new DocumentParseCache();
    return result;
  };
  return Object.assign(analyze, { reset() { cache = new DocumentParseCache(); } });
}

async function inspectDoctor(configPath: string, limits: Partial<AnalysisLimits>, cache?: DocumentParseCache, extended = false, input?: DoctorInputContext): Promise<{
  report: DoctorReport; evidenceReport?: DoctorEvidenceReport; loaded?: LoadedDoctorConfig;
}> {
  try {
    const selectedLimits: Partial<AnalysisLimits> = Object.fromEntries(Object.entries(limits));
    const loaded = await readDoctorConfig(configPath, cache?.projections, input?.onInput, input?.rootBase,
      input?.onVerifiedProjection, input?.snapshots, input?.inputRoot);
    return { ...await analyzeLoaded(loaded, selectedLimits, cache, extended, input?.onInput, input?.bindings ?? cache?.bindings), loaded };
  } catch (error) {
    return { report: configErrorReport(configPath, error instanceof Error ? error.message : 'unexpected Doctor failure') };
  }
}

export { configErrorReport };
