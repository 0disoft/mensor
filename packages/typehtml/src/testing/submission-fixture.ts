import { dirname, join } from 'node:path';
import { boundedHtml, collectRedactedHtml, writeCaptureBundle, SUBMISSION_FIXTURE_FILE, type CaptureWriteOptions,
  type RenderedSnapshotSelection, type SelectedRenderedCollection } from '../doctor/capture.ts';
import { CAPTURE_STATE_ID, redactionNames } from '../doctor/capture-redaction.ts';
import { attribute, canImplicitlySubmit, collectFormEntries, findSubmitters, parseHtmlDocument, resolveEffectiveTarget } from '../doctor/html.ts';
import { successLocation } from '../form/boundary.ts';
import { isActionIdentity, readFormActionIdentity, sameAction, type FormActionIdentity } from '../form/action-identity.ts';
import { ACTION_FIELD } from '../form/action-selector.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { createTemporaryUploadStore, type TemporaryUploadStore } from '../form/upload-storage.ts';
import { createFormRequest, type FormTestEntries, type FormTestHandler } from './request.ts';
import { MAX_SUBMISSION_SCENARIOS, SUBMISSION_FIXTURE_FORMAT, SUBMISSION_SUITE_FORMAT, SUBMISSION_SUITE_V3_FORMAT, type FormSubmissionReport,
  type FormSubmissionSuiteReport, type FormSubmissionSuiteReportV3, type SubmissionFailure, type SubmissionObservation,
  type SubmissionPhaseV3, type SubmissionSuiteScenario } from './submission-report.ts';
import { correctedSubmission, initialSubmission, invalidSubmission, submissionRejection, type SubmissionRejectionStatus } from './submission-steps.ts';

interface UploadCounts { opened: number; disposed: number; failed: number }
export interface FixtureUploadTracker {
  readonly store: TemporaryUploadStore;
  readonly snapshot: () => Readonly<UploadCounts>;
}

/** Wrap the same temporary upload store used by the handler under test. */
export function trackFixtureUploads(store: TemporaryUploadStore = createTemporaryUploadStore()): FixtureUploadTracker {
  const counts: UploadCounts = { opened: 0, disposed: 0, failed: 0 };
  const tracked: TemporaryUploadStore = {
    async open(metadata, signal) {
      const handle = await store.open(metadata, signal);
      counts.opened++;
      let disposal: Promise<void> | undefined;
      return {
        write: (bytes, active) => handle.write(bytes, active), finish: () => handle.finish(),
        dispose() {
          disposal ??= Promise.resolve().then(() => handle.dispose()).then(() => { counts.disposed++; }, (error: unknown) => {
            counts.failed++;
            throw error;
          });
          return disposal;
        },
      };
    },
  };
  return Object.freeze({ store: Object.freeze(tracked), snapshot: () => Object.freeze({ ...counts }) });
}

interface FixtureSubmission {
  readonly entries: FormTestEntries;
  readonly files?: readonly Readonly<{ field: string; contents: Blob; filename: string }>[];
}
type FixtureTarget = Readonly<{ id: string; path: string }>;
type FixtureState = Omit<RenderedSnapshotSelection, 'url'>;

export interface FormSubmissionFixtureOptions {
  readonly handler: FormTestHandler;
  readonly origin?: string;
  readonly headers?: HeadersInit;
  readonly formId: string;
  readonly action: FixtureTarget;
  /** Zero-based position among enabled native submit buttons for the form. */
  readonly submitter: number;
  readonly initial: FixtureState & Readonly<{ path: string }>;
  readonly invalid: FixtureState & FixtureSubmission;
  readonly corrected: FixtureSubmission & Readonly<{ location: string }>;
  readonly uploads?: FixtureUploadTracker;
  readonly redactFields?: readonly string[];
  readonly signal?: AbortSignal;
  /** Whole fixture budget, in milliseconds. */
  readonly timeoutMs?: number;
}

export interface FormSubmissionFixture {
  readonly report: FormSubmissionReport;
  readonly collection?: SelectedRenderedCollection;
}

type Step = SubmissionObservation<SubmissionPhaseV3>;
type FixtureFailure = SubmissionFailure | 'wrong-action';
type InternalFixture = Omit<FormSubmissionFixture, 'report'> & { readonly report: Omit<FormSubmissionReport, 'failure' | 'steps'> &
  { readonly steps: readonly Step[]; readonly failure?: Readonly<{ phase: SubmissionPhaseV3; reason: FixtureFailure }> } };
type SubmittedForm = { multipart: boolean; csrfToken: string; requestKey?: string; submitterEntries: readonly (readonly [string, string])[] };
type NativeSelection = Pick<FormSubmissionFixtureOptions, 'formId' | 'action'> & {
  readonly submitter: number | 'primary' | 'secondary';
  readonly actionIdentity?: FormActionIdentity;
  readonly skipValidation?: boolean;
};
type ScenarioSteps = { readonly invalid: FormSubmissionFixtureOptions['invalid']; readonly corrected?: FormSubmissionFixtureOptions['corrected'] } |
  { readonly invalid?: never; readonly corrected: FormSubmissionFixtureOptions['corrected'] };
export interface FormSubmissionRejection extends FixtureSubmission {
  readonly expectedStatus: SubmissionRejectionStatus;
  /** Capture a rejection page only when it still contains the selected native form. */
  readonly capture?: FixtureState;
}
type RejectedScenario = { readonly rejected: FormSubmissionRejection; readonly invalid?: never; readonly corrected?: never };
type ExtendedScenarioSteps = (ScenarioSteps & { readonly rejected?: never }) | RejectedScenario;
type FixtureOptions = Omit<FormSubmissionFixtureOptions, 'invalid' | 'corrected' | 'submitter'> & ExtendedScenarioSteps & NativeSelection;
type ScenarioSelection = Omit<NativeSelection, 'submitter' | 'actionIdentity'> & {
  readonly id: string;
  readonly submitter: 'primary' | 'secondary';
  readonly initial: FormSubmissionFixtureOptions['initial'];
};
export type FormSubmissionScenario = ScenarioSelection & ScenarioSteps;
export type FormSubmissionScenarioV3 = ScenarioSelection & ExtendedScenarioSteps & {
  /** Select a canonical button by its rendered action token and check the 422/303 response identity. */
  readonly actionIdentity?: FormActionIdentity;
};
type SuiteContext = Pick<FormSubmissionFixtureOptions, 'handler' | 'origin' | 'headers' | 'uploads' | 'redactFields' | 'signal' | 'timeoutMs'>;
export interface FormSubmissionSuiteOptions extends SuiteContext {
  readonly scenarios: readonly FormSubmissionScenario[];
}
export interface FormSubmissionSuiteOptionsV3 extends SuiteContext {
  readonly format: typeof SUBMISSION_SUITE_V3_FORMAT;
  readonly scenarios: readonly FormSubmissionScenarioV3[];
}
export interface FormSubmissionSuite {
  readonly report: FormSubmissionSuiteReport;
  readonly collection?: SelectedRenderedCollection;
}
export interface FormSubmissionSuiteV3 {
  readonly report: FormSubmissionSuiteReportV3;
  readonly collection?: SelectedRenderedCollection;
}
const ownedFixtures = new WeakSet<FormSubmissionFixture>();
const ownedSuites = new WeakSet<object>();
const runningUploads = new WeakSet<FixtureUploadTracker>();
const MAX_HTML_BYTES = 2 * 1024 * 1024;

function captureSelection(state: FixtureState): FixtureState {
  return { id: state.id, bindings: state.bindings.map((binding) => ({ ...binding,
    additionalActionIds: binding.additionalActionIds === undefined ? undefined : [...binding.additionalActionIds],
  })) };
}

function submissionValues({ entries, files }: FixtureSubmission): FixtureSubmission {
  return { entries: [...entries].map(([name, value]) => [name, value]), files: files?.map((file) => ({ ...file })) };
}

function selectedForm(html: string, url: string, { formId, submitter, action, skipValidation, actionIdentity }: NativeSelection): SubmittedForm | undefined {
  const document = parseHtmlDocument(html, url);
  const matches = document.formIds.get(formId);
  if (matches?.length !== 1 || document.duplicateIds.has(formId)) return;
  const form = matches[0]!;
  const primary = resolveEffectiveTarget(form, null).target;
  if (primary === null) return;
  const href = new URL(action.path, url).href;
  const buttons = findSubmitters(form);
  const candidates = typeof submitter === 'number' ? buttons.slice(submitter, submitter + 1) :
    actionIdentity === undefined && submitter === 'primary' && canImplicitlySubmit(form) ? [null] : buttons;
  const matchesTarget = candidates.flatMap((button) => {
    const { target } = resolveEffectiveTarget(form, button);
    if (target === null || target.method !== 'post' || target.url.href !== href) return [];
    if (actionIdentity !== undefined) {
      if (button === null || button.name !== ACTION_FIELD || attribute(button.element, 'value') !== actionIdentity.actionId) return [];
    } else if (submitter === 'primary' ? target.hasSubmitterOverride || primary.url.href !== href :
      !target.hasSubmitterOverride || primary.url.href === href) return [];
    return [{ button, target }];
  });
  if (matchesTarget.length !== 1) return;
  const { button, target } = matchesTarget[0]!;
  if (button?.type === 'image' || !['application/x-www-form-urlencoded', 'multipart/form-data'].includes(target.encoding) ||
      skipValidation !== undefined && target.skipValidation !== skipValidation) return;
  const { entries } = collectFormEntries(form, button);
  if (actionIdentity !== undefined) {
    const selectors = entries.filter(({ name }) => name === ACTION_FIELD);
    if (selectors.length !== 1 || selectors[0]!.via !== 'submitter' || selectors[0]!.value !== actionIdentity.actionId) return;
  }
  const hidden = (name: string) => entries.filter((entry) => entry.name === name && entry.control.type === 'hidden');
  const csrf = hidden('_bc_csrf');
  const request = hidden('_bc_request');
  if (csrf.length !== 1 || request.length > 1) return;
  return {
    multipart: target.encoding === 'multipart/form-data', csrfToken: csrf[0]!.value, requestKey: request[0]?.value,
    submitterEntries: entries.filter((entry) => entry.via === 'submitter').map(({ name, value }) => [name, value]),
  };
}

function submit(action: FixtureTarget, origin: string, step: FixtureSubmission, form: SubmittedForm, headers: Headers, signal: AbortSignal) {
  const entries = [...step.entries, ...form.submitterEntries];
  const common = { origin, headers, signal, csrfToken: form.csrfToken, requestKey: form.requestKey };
  if (!form.multipart) {
    if ((step.files?.length ?? 0) > 0) return;
    return createFormRequest(action, { ...common, entries });
  }
  const multipart = new FormData();
  for (const [name, value] of entries) multipart.append(name, value);
  for (const { field, contents, filename } of step.files ?? []) multipart.append(field, contents, filename);
  return createFormRequest(action, { ...common, multipart });
}

/** Execute two native submissions against an app-owned handler and save the selected redacted states. */
export async function runFormSubmissionFixture(options: FormSubmissionFixtureOptions): Promise<FormSubmissionFixture> {
  if (typeof options.submitter !== 'number') throw new TypeError('fixture submitter must index a native button');
  // Indexed selection reports wrong-secondary-action, the legacy reason.
  const fixture = await runFixture(options, false) as FormSubmissionFixture;
  ownedFixtures.add(fixture);
  return fixture;
}

async function runFixture(options: FixtureOptions, allowRejection: boolean): Promise<InternalFixture> {
  const { handler, formId, submitter, uploads, skipValidation, actionIdentity } = options;
  const action = Object.freeze({ id: options.action.id, path: options.action.path });
  validateFormAddress(action);
  const selection = { formId, action, submitter, skipValidation, actionIdentity };
  const initial = { ...captureSelection(options.initial), path: options.initial.path };
  const invalid = options.invalid === undefined ? undefined : { ...captureSelection(options.invalid), ...submissionValues(options.invalid) };
  const corrected = options.corrected === undefined ? undefined : { ...submissionValues(options.corrected), location: options.corrected.location };
  const rejected = allowRejection ? options.rejected : undefined;
  const rejection = rejected === undefined ? undefined : submissionRejection(rejected.expectedStatus);
  if (rejected !== undefined && (rejection === undefined || invalid !== undefined || corrected !== undefined)) {
    throw new TypeError('fixture rejection must declare HTTP 403 or 409 as its only POST expectation');
  }
  if (typeof submitter === 'number' ? invalid === undefined || corrected === undefined : invalid === undefined && corrected === undefined && rejected === undefined) {
    throw new TypeError('fixture must declare a POST expectation');
  }
  const rejectedCapture = rejected?.capture;
  for (const state of [initial, invalid, rejectedCapture]) {
    if (state === undefined) continue;
    if (!CAPTURE_STATE_ID.test(state.id) || !state.bindings.some((binding) => binding.formId === formId &&
      (submitter === 'primary' ? binding.actionId === action.id : binding.actionId !== action.id && binding.additionalActionIds?.includes(action.id)))) {
      throw new TypeError(submitter === 'primary' ? 'fixture capture must bind the form and its primary action' : 'fixture capture must bind the form and its secondary action');
    }
  }
  if (initial.id.toLowerCase() === (invalid ?? rejectedCapture)?.id.toLowerCase()) throw new TypeError('fixture capture IDs must be distinct');
  if (typeof submitter === 'number' && (!Number.isSafeInteger(submitter) || submitter < 0)) throw new TypeError('fixture submitter must index a native button');
  for (const step of [invalid, corrected, rejected]) {
    if (step === undefined) continue;
    if ((step.files?.length ?? 0) > 0 && uploads === undefined) throw new TypeError('fixture files require a tracked upload store');
    if (step.files?.some(({ filename }) => filename === '')) throw new TypeError('fixture files require nonempty filenames');
    for (const [name] of step.entries) {
      if (name === '_bc_csrf' || name === '_bc_request' || actionIdentity !== undefined && name === ACTION_FIELD) {
        throw new TypeError('fixture protocol values come from rendered controls');
      }
    }
  }
  const fields = redactionNames(options.redactFields ?? []).filter((name) => name !== '_bc_csrf' && name !== '_bc_request');
  const headers = new Headers(options.headers);
  headers.set('accept', 'text/html');
  const controller = new AbortController();
  const signal = options.signal === undefined ? controller.signal : AbortSignal.any([options.signal, controller.signal]);
  const initialRequest = createFormRequest(initial, { method: 'GET', origin: options.origin, headers, signal });
  const origin = new URL(initialRequest.url).origin;
  const expectedLocation = corrected === undefined ? undefined : successLocation({ location: corrected.location }, origin);
  const timeout = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2_147_483_647) throw new RangeError('invalid fixture time limit');
  if (uploads !== undefined && runningUploads.has(uploads)) throw new TypeError('fixture upload tracker already in use');
  if (uploads !== undefined) runningUploads.add(uploads);
  const steps: Step[] = [];
  let phase: SubmissionPhaseV3 = initialSubmission.phase;
  function finish(failure?: FixtureFailure, collection?: SelectedRenderedCollection): InternalFixture {
    const report: InternalFixture['report'] = Object.freeze({
      format: SUBMISSION_FIXTURE_FORMAT, status: failure === undefined ? 'passed' : 'failed', formId, action,
      steps: Object.freeze(steps.map((step) => Object.freeze({ ...step }))),
      ...(failure === undefined ? {} : { failure: Object.freeze({ phase, reason: failure }) }),
    });
    return Object.freeze({ report, ...(collection === undefined ? {} : { collection }) });
  }

  async function send(request: Request, expectedStatus: number, expectedFiles?: number, allowUnopened = false) {
    const before = uploads?.snapshot();
    let response: Response | undefined;
    try { response = await handler(request); }
    catch { /* Handler failures are recorded without exposing raw exception messages. */ }
    if (signal.aborted) {
      void response?.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
    }
    const after = uploads?.snapshot();
    const observed = expectedFiles === undefined || before === undefined || after === undefined ? undefined : after.opened - before.opened;
    steps.push({ phase, ...(response === undefined ? {} : { httpStatus: response.status }), ...(observed === undefined ? {} : { uploads: observed }) });
    let error: FixtureFailure | undefined;
    if (observed !== undefined && (after!.failed !== before!.failed || after!.disposed - before!.disposed !== observed)) error = 'upload-cleanup-failed';
    else if (response === undefined) error = 'handler-error';
    else if (response.redirected || response.status !== expectedStatus) error = 'unexpected-status';
    else if (observed !== undefined && observed !== expectedFiles &&
        !(allowUnopened && expectedFiles !== undefined && Number.isSafeInteger(observed) && observed >= 0 && observed < expectedFiles)) {
      error = 'upload-not-observed';
    } else if (actionIdentity !== undefined && (expectedStatus === invalidSubmission.status || expectedStatus === correctedSubmission.status)) {
      try {
        if (!sameAction(actionIdentity, readFormActionIdentity(response.headers))) error = 'wrong-action';
      } catch {
        error = 'wrong-action';
      }
    }
    if (error !== undefined) {
      void response?.body?.cancel().catch(() => undefined);
      return { error };
    }
    return { response: response! };
  }

  async function capture(response: Response, expected: number) {
    try { return { html: await boundedHtml(response, MAX_HTML_BYTES, signal, () => signal.throwIfAborted(), expected) }; }
    catch { return { error: 'capture-invalid' as const }; }
  }

  async function run() {
    const first = await send(initialRequest, initialSubmission.status);
    if (first.error !== undefined) return finish(first.error);
    const entry = await capture(first.response!, initialSubmission.status);
    if (entry.error !== undefined) return finish(entry.error);
    phase = rejection?.phase ?? (invalid === undefined ? correctedSubmission.phase : invalidSubmission.phase);
    const initialForm = selectedForm(entry.html!, initialRequest.url, selection);
    const wrongTarget = typeof submitter === 'number' ? 'wrong-secondary-action' : 'wrong-action';
    if (initialForm === undefined) return finish(wrongTarget);
    const pages: (FixtureState & { url: string; expectedStatus: number; html: string })[] = [
      { id: initial.id, url: initialRequest.url, expectedStatus: initialSubmission.status, bindings: initial.bindings, html: entry.html! },
    ];
    let nextForm = initialForm;
    if (rejected !== undefined && rejection !== undefined) {
      const request = submit(action, origin, rejected, initialForm, headers, signal);
      if (request === undefined) return finish(wrongTarget);
      const result = await send(request, rejection.status, rejected.files?.length ?? 0, true);
      if (result.error !== undefined) return finish(result.error);
      if (rejectedCapture === undefined) {
        void result.response!.body?.cancel().catch(() => undefined);
      } else {
        const page = await capture(result.response!, rejection.status);
        if (page.error !== undefined) return finish(page.error);
        const shown = selectedForm(page.html!, request.url, selection);
        if (shown === undefined || shown.multipart !== initialForm.multipart) return finish(wrongTarget);
        pages.push({ ...rejectedCapture, url: request.url, expectedStatus: rejection.status, html: page.html! });
      }
    }
    if (invalid !== undefined) {
      const request = submit(action, origin, invalid, initialForm, headers, signal);
      if (request === undefined) return finish(wrongTarget);
      const rejected = await send(request, invalidSubmission.status, invalid.files?.length ?? 0);
      if (rejected.error !== undefined) return finish(rejected.error);
      const page = await capture(rejected.response!, invalidSubmission.status);
      if (page.error !== undefined) return finish(page.error);
      if (corrected !== undefined) phase = correctedSubmission.phase;
      const retryForm = selectedForm(page.html!, request.url, selection);
      if ((corrected !== undefined || typeof submitter !== 'number') &&
          (retryForm === undefined || retryForm.multipart !== initialForm.multipart)) return finish(wrongTarget);
      nextForm = retryForm ?? initialForm;
      pages.push({ id: invalid.id, url: request.url, expectedStatus: invalidSubmission.status, bindings: invalid.bindings, html: page.html! });
    }
    if (corrected !== undefined) {
      const request = submit(action, origin, corrected, nextForm, headers, signal);
      if (request === undefined) return finish(wrongTarget);
      const accepted = await send(request, correctedSubmission.status, corrected.files?.length ?? 0);
      if (accepted.error !== undefined) return finish(accepted.error);
      void accepted.response!.body?.cancel().catch(() => undefined);
      if (accepted.response!.headers.get('location') !== expectedLocation) return finish('redirect-mismatch');
    }
    const byId = new Map(pages.map((page) => [page.id, page]));
    const collection = await collectRedactedHtml({ signal, allowedOrigins: [origin], redactFields: fields,
      selections: pages.map(({ html: _html, ...page }) => page),
      render: ({ id }) => {
        const page = byId.get(id)!;
        return new Response(page.html, { status: page.expectedStatus, headers: { 'content-type': 'text/html; charset=utf-8' } });
      },
    }, undefined, rejection === undefined ? undefined : (status) => status === rejection.status);
    for (const [index, snapshot] of collection.snapshots.entries()) steps[index] = { ...steps[index]!, stateId: snapshot.id, sha256: snapshot.sha256 };
    return finish(undefined, collection);
  }

  const timer = setTimeout(() => controller.abort(new DOMException('form submission fixture timed out', 'TimeoutError')), timeout);
  let abort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
  });
  const work = Promise.resolve().then(() => { signal.throwIfAborted(); return run(); });
  const releaseUploads = () => { if (uploads !== undefined) runningUploads.delete(uploads); };
  void work.then(releaseUploads, releaseUploads);
  try { return await Promise.race([work, stopped]); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort!); }
}

/** Atomically write the report beside its redacted HTML and Doctor configuration. */
export async function writeFormSubmissionFixture(fixture: FormSubmissionFixture, options: Omit<CaptureWriteOptions, 'verifyEvidence'>) {
  if (!ownedFixtures.has(fixture) || fixture.report.status !== 'passed' || fixture.collection === undefined) throw new TypeError('only a passed submission fixture can be written with capture evidence');
  const result = await writeCaptureBundle(fixture.collection, { ...options, verifyEvidence: true },
    { file: SUBMISSION_FIXTURE_FILE, json: JSON.stringify(fixture.report, null, 2) });
  return Object.freeze({ ...result, reportPath: join(dirname(result.configPath), SUBMISSION_FIXTURE_FILE) });
}

/** Run named cases serially against the supplied handler, starting each with a fresh GET. */
export function runFormSubmissionSuite(options: FormSubmissionSuiteOptionsV3): Promise<FormSubmissionSuiteV3>;
export function runFormSubmissionSuite(options: FormSubmissionSuiteOptions): Promise<FormSubmissionSuite>;
export async function runFormSubmissionSuite(options: FormSubmissionSuiteOptions | FormSubmissionSuiteOptionsV3) {
  const extended = 'format' in options && options.format === SUBMISSION_SUITE_V3_FORMAT;
  const { scenarios, handler, origin, uploads, signal, timeoutMs } = options;
  const headers = new Headers(options.headers);
  const fields = redactionNames(options.redactFields);
  const redactFields = fields.slice(2);
  if (scenarios.length < 1 || scenarios.length > MAX_SUBMISSION_SCENARIOS) throw new RangeError('invalid submission scenario count');
  const ids = new Set<string>();
  const captures = new Set<string>();
  const unique = (id: string, used: Set<string>) => {
    if (typeof id !== 'string' || !CAPTURE_STATE_ID.test(id) || used.has(id.toLowerCase())) throw new TypeError('submission suite IDs must be valid and unique');
    used.add(id.toLowerCase());
  };
  const plans = scenarios.map((scenario): readonly [string, FixtureOptions] => {
    const { id, formId, action, submitter, skipValidation, initial, invalid, corrected } = scenario;
    const rejected = 'rejected' in scenario ? scenario.rejected : undefined;
    unique(id, ids);
    unique(initial.id, captures);
    if (invalid !== undefined) unique(invalid.id, captures);
    if (submitter !== 'primary' && submitter !== 'secondary') throw new TypeError('invalid submission scenario target');
    if (skipValidation !== undefined && typeof skipValidation !== 'boolean') throw new TypeError('invalid scenario browser validation expectation');
    const actionIdentity = 'actionIdentity' in scenario ? scenario.actionIdentity : undefined;
    if (actionIdentity !== undefined && (!extended || !isActionIdentity(actionIdentity) ||
        actionIdentity.formId !== formId || actionIdentity.actionId !== action.id)) {
      throw new TypeError('canonical action identity must match the suite /3 scenario');
    }
    const common = { formId, action: { id: action.id, path: action.path }, submitter, skipValidation,
      actionIdentity: actionIdentity === undefined ? undefined : { ...actionIdentity },
      initial: { ...captureSelection(initial), path: initial.path }, handler, origin, headers, uploads, redactFields, signal, timeoutMs };
    if (rejected !== undefined) {
      if (!extended || submissionRejection(rejected.expectedStatus) === undefined || invalid !== undefined || corrected !== undefined) {
        throw new TypeError('scenario rejection requires suite /3 and HTTP 403 or 409 as its only POST expectation');
      }
      const capture = rejected.capture === undefined ? undefined : captureSelection(rejected.capture);
      if (capture !== undefined) unique(capture.id, captures);
      return [id, { ...common, rejected: { ...submissionValues(rejected), expectedStatus: rejected.expectedStatus, capture } }];
    }
    const redirect = corrected === undefined ? undefined : { ...submissionValues(corrected), location: corrected.location };
    if (invalid !== undefined) return [id, { ...common, invalid: { ...captureSelection(invalid), ...submissionValues(invalid) }, corrected: redirect }];
    if (redirect === undefined) throw new TypeError('scenario must declare a POST expectation');
    return [id, { ...common, corrected: redirect }];
  });
  const observations: SubmissionSuiteScenario<SubmissionPhaseV3>[] = [];
  const snapshots: SelectedRenderedCollection['snapshots'][number][] = [];
  let bytes = 0;
  for (const [id, plan] of plans) {
    const { report, collection } = await runFixture(plan, extended);
    const { format: _format, ...observation } = report;
    observations.push(Object.freeze({ id, ...observation,
      ...(report.status === 'passed' && uploads !== undefined ? { uploadCleanup: 'verified' as const } : {}) }));
    if (collection !== undefined) {
      for (const snapshot of collection.snapshots) {
        bytes += Buffer.byteLength(snapshot.html);
        if (bytes > 100 * 1024 * 1024) throw new RangeError('submission suite capture exceeds total byte limit');
        snapshots.push(snapshot);
      }
    }
  }
  const status = observations.every((scenario) => scenario.status === 'passed') ? 'passed' : 'failed';
  const report = Object.freeze({ format: extended ? SUBMISSION_SUITE_V3_FORMAT : SUBMISSION_SUITE_FORMAT,
    status, scenarios: Object.freeze(observations) });
  const collection = status === 'passed' ? Object.freeze({ format: 'typehtml-rendered-snapshots/2' as const,
    applicationCompleteness: 'not-evaluated' as const, redactedFields: fields, snapshots: Object.freeze(snapshots) }) : undefined;
  const suite = Object.freeze({ report, ...(collection === undefined ? {} : { collection }) });
  ownedSuites.add(suite);
  return suite;
}

/** Atomically write a passed suite and all its redacted capture states. */
export async function writeFormSubmissionSuite(suite: FormSubmissionSuite | FormSubmissionSuiteV3, options: Omit<CaptureWriteOptions, 'verifyEvidence'>) {
  if (!ownedSuites.has(suite) || suite.report.status !== 'passed' || suite.collection === undefined) throw new TypeError('only a passed submission suite can be written with capture evidence');
  const result = await writeCaptureBundle(suite.collection, { ...options, verifyEvidence: true },
    { file: SUBMISSION_FIXTURE_FILE, json: JSON.stringify(suite.report, null, 2) });
  return Object.freeze({ ...result, reportPath: join(dirname(result.configPath), SUBMISSION_FIXTURE_FILE) });
}
