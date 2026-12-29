import type { InputIssue } from '../runtime/input.ts';
import { successLocation } from './location.ts';
import { createFormState, type FormRawValue, type FormState } from './state.ts';
import { SubmissionHttpError, SubmissionTransportError } from './submission-failure.ts';
import { isActionIdentity, sameAction, type FormActionIdentity } from './action-identity.ts';
import { splitRowAddress } from './row-address.ts';

export const STRUCTURED_SUBMISSION_MEDIA_TYPE = 'application/vnd.typehtml.submission+json';
const FORMAT = 'typehtml-submission-result/1';
export const CONTRACT_SUBMISSION_MEDIA_TYPE = 'application/vnd.typehtml.submission-v2+json';
const CONTRACT_FORMAT = 'typehtml-submission-result/2';

export interface StructuredSubmissionOptions {
  /** Exact native names whose validation issues may be linked to controls. */
  readonly fields?: readonly string[];
  /** Exact public input names whose submitted string values may be returned. */
  readonly values?: readonly string[];
  /** Optional public messages keyed by issue code. Validator messages stay on the HTML path. */
  readonly messages?: Readonly<Record<string, string>>;
}

export type StructuredSubmissionResult = (Readonly<{ status: 'success'; location: string }> |
  Readonly<{ status: 'invalid'; state: FormState }>) & Readonly<{ action?: FormActionIdentity }>;

function publicField(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && !name.startsWith('_') && name !== 'constructor' && name !== 'prototype';
}

function fieldNames(names: readonly string[] | undefined): ReadonlySet<string> {
  if (names === undefined) return new Set();
  if (!Array.isArray(names) || !names.every(publicField)) throw new TypeError('structured submission field names must be public');
  return new Set(names);
}

export function prepareStructuredSubmission(options: StructuredSubmissionOptions, action?: FormActionIdentity) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('invalid structured submission options');
  const fields = fieldNames(options.fields);
  const values = fieldNames(options.values);
  const messages = new Map(Object.entries(options.messages ?? {}));
  if ([...messages.values()].some((value) => typeof value !== 'string')) throw new TypeError('structured submission messages must be strings');
  const allowed = (allowlist: ReadonlySet<string>, name: string) => {
    if (allowlist.has(name)) return true;
    const row = action === undefined ? undefined : splitRowAddress(name);
    return row !== undefined && allowlist.has(`${row.collection}[].${row.member}`);
  };
  return function invalid(raw: Readonly<Record<string, FormRawValue>>, issues: readonly InputIssue[]) {
    const publicIssues: InputIssue[] = [];
    let omitted = issues.length === 0;
    for (const { field, code } of issues) {
      if (field !== null && !allowed(fields, field)) { omitted = true; continue; }
      publicIssues.push({ field, code, message: messages.get(code) ?? (field === null ? 'Check the submitted form.' : 'Check this field.') });
    }
    if (omitted) publicIssues.push({ field: null, code: 'INVALID_FORM', message: messages.get('INVALID_FORM') ?? 'Check the submitted form.' });
    const returned = action === undefined ? [...values].filter(name => Object.hasOwn(raw, name)) : Object.keys(raw).filter(name => allowed(values, name));
    return { format: action === undefined ? FORMAT : CONTRACT_FORMAT, ...(action === undefined ? {} : { action }), status: 'invalid', issues: publicIssues,
      values: Object.fromEntries(returned.map((name) => [name, raw[name]])) };
  };
}

export function structuredSuccess(location: string, action?: FormActionIdentity) {
  return { format: action === undefined ? FORMAT : CONTRACT_FORMAT, ...(action === undefined ? {} : { action }), status: 'success', location };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validIssue(issue: unknown): issue is InputIssue {
  return record(issue) && (issue.field === null || publicField(issue.field)) && typeof issue.code === 'string' && typeof issue.message === 'string';
}

export async function readStructuredSubmission(response: Response, origin: string,
  options: Readonly<{ failureDetails?: boolean; signal?: AbortSignal; action?: FormActionIdentity }> = {},
): Promise<StructuredSubmissionResult> {
  const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const expectedStatus = response.status === 200 || response.status === 422;
  const media = options.action === undefined ? STRUCTURED_SUBMISSION_MEDIA_TYPE : CONTRACT_SUBMISSION_MEDIA_TYPE;
  if (!expectedStatus || contentType !== media) {
    void response.body?.cancel().catch(() => undefined);
    if (!expectedStatus && options.failureDetails === true) throw new SubmissionHttpError(response.status, response.headers.get('Retry-After'));
    throw new TypeError(`unexpected structured submission response (HTTP ${response.status})`);
  }
  let data: unknown;
  if (options.failureDetails === true) {
    let body: string;
    try { body = await response.text(); }
    catch (cause) {
      options.signal?.throwIfAborted();
      throw new SubmissionTransportError(cause);
    }
    data = JSON.parse(body);
  } else data = await response.json();
  if (record(data) && data.format === (options.action === undefined ? FORMAT : CONTRACT_FORMAT)) {
    if (options.action !== undefined && (!isActionIdentity(data.action) || !sameAction(options.action, data.action))) throw new TypeError('structured submission action does not match the selected contract');
    const identity = options.action === undefined ? {} : { action: {
      formId: options.action.formId, actionId: options.action.actionId, contractSha256: options.action.contractSha256,
    } };
    if (response.status === 200 && data.status === 'success' && typeof data.location === 'string') {
      return { ...identity, status: 'success', location: successLocation({ location: data.location }, origin) };
    }
    if (response.status === 422 && data.status === 'invalid' && Array.isArray(data.issues) && data.issues.length > 0 && data.issues.every(validIssue) && record(data.values)) {
      const values: Record<string, FormRawValue> = Object.create(null);
      for (const [name, value] of Object.entries(data.values)) {
        if (!publicField(name) || !(typeof value === 'string' || Array.isArray(value) && value.every((item: unknown) => typeof item === 'string'))) {
          throw new TypeError('invalid structured submission value');
        }
        values[name] = value;
      }
      return { ...identity, status: 'invalid', state: createFormState(values, data.issues) };
    }
  }
  throw new TypeError('invalid structured submission result');
}
