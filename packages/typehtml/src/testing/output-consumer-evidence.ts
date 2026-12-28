import { readBoundedJsonBytes, type JsonValue } from '../contract/strict-json.ts';
import { lstat, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sourceSha256 } from '../contract/behavior.ts';
import { withinRoot } from '../doctor/config.ts';
import { CAPTURE_STATE_ID } from '../doctor/capture-redaction.ts';
import { isActionIdentity } from '../form/action-identity.ts';

export const OUTPUT_CONSUMER_EVIDENCE_FORMAT = 'typehtml-output-consumer/1';
export const MAX_OUTPUT_CONSUMER_EVIDENCE_BYTES = 128 * 1024;
export const MAX_OUTPUT_CONSUMER_SAMPLES = 128;
const sampleStatuses = ['passed', 'candidate-invalid', 'candidate-opaque', 'consumer-rejected',
  'consumer-validator-error', 'consumer-execution-error'] as const;
export type FormOutputConsumerSampleStatus = typeof sampleStatuses[number];
export const outputConsumerSampleId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const sha256 = /^[a-f0-9]{64}$/;
type Sample = Readonly<{ id: string; status: FormOutputConsumerSampleStatus }>;

export interface FormOutputConsumerEvidence {
  readonly format: typeof OUTPUT_CONSUMER_EVIDENCE_FORMAT;
  readonly comparisonId: string;
  readonly formId: string;
  readonly actionId: string;
  readonly baselineContractSha256: string;
  readonly candidateContractSha256: string;
  readonly sources: readonly Readonly<{ path: string; sha256: string }>[];
  readonly samples: readonly Sample[];
}

export function outputConsumerComparisonId(value: unknown, location: string): string {
  if (typeof value !== 'string' || !CAPTURE_STATE_ID.test(value)) throw new TypeError(location + ' must be a comparison step ID');
  return value;
}

export function outputConsumerPath(value: unknown, location: string): string {
  if (typeof value !== 'string' || value.length > 512 || /[\\:\x00-\x1f\x7f]/u.test(value) ||
      value.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) {
    throw new TypeError(location + ' must be a normalized relative path with forward slashes');
  }
  return value;
}

export function outputConsumerSourcePaths(value: unknown, location: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) throw new TypeError(location + ' must contain 1 to 64 paths');
  const paths = value.map(path => outputConsumerPath(path, location));
  if (new Set(paths).size !== paths.length) throw new TypeError(location + ' must contain unique paths');
  return paths;
}

export async function readOutputConsumerFile(root: string, file: string,
  read = readBoundedJsonBytes, limit?: number,
) {
  const path = withinRoot(root, await realpath(withinRoot(root, resolve(root, file), 'the output consumer root')), 'the output consumer root');
  const info = await lstat(path);
  if (!info.isFile()) throw new TypeError('output consumer inputs must be regular files');
  const bytes = await read(path, limit, info.size);
  return { path, bytes, sha256: sourceSha256(bytes) };
}

function evidenceObject(value: JsonValue | undefined, keys: readonly string[]) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) {
    throw new TypeError('invalid output consumer evidence');
  }
  return value;
}

export function parseOutputConsumerEvidence(value: JsonValue): FormOutputConsumerEvidence {
  const record = evidenceObject(value, ['format', 'comparisonId', 'formId', 'actionId',
    'baselineContractSha256', 'candidateContractSha256', 'sources', 'samples']);
  const { comparisonId, formId, actionId, baselineContractSha256, candidateContractSha256 } = record;
  const baseline = { formId, actionId, contractSha256: baselineContractSha256 };
  const candidate = { formId, actionId, contractSha256: candidateContractSha256 };
  if (record.format !== OUTPUT_CONSUMER_EVIDENCE_FORMAT || !isActionIdentity(baseline) || !isActionIdentity(candidate) ||
      !Array.isArray(record.sources) || !Array.isArray(record.samples) || record.samples.length > MAX_OUTPUT_CONSUMER_SAMPLES) {
    throw new TypeError('invalid output consumer evidence');
  }
  const sources = record.sources.map(value => evidenceObject(value, ['path', 'sha256']));
  const paths = outputConsumerSourcePaths(sources.map(({ path }) => path), 'output consumer evidence sources');
  const ids = new Set<string>();
  const samples = record.samples.map(value => {
    const { id, status } = evidenceObject(value, ['id', 'status']);
    const known = sampleStatuses.find(sampleStatus => status === sampleStatus);
    if (typeof id !== 'string' || !outputConsumerSampleId.test(id) || ids.has(id) || known === undefined) {
      throw new TypeError('invalid or duplicate output consumer evidence sample');
    }
    ids.add(id);
    return { id, status: known };
  });
  return {
    format: OUTPUT_CONSUMER_EVIDENCE_FORMAT, comparisonId: outputConsumerComparisonId(comparisonId, 'output consumer evidence comparisonId'),
    formId: baseline.formId, actionId: baseline.actionId, baselineContractSha256: baseline.contractSha256,
    candidateContractSha256: candidate.contractSha256,
    sources: sources.map((source, index) => {
      const hash = source.sha256;
      if (typeof hash !== 'string' || !sha256.test(hash)) throw new TypeError('invalid output consumer source digest');
      return { path: paths[index]!, sha256: hash };
    }),
    samples,
  };
}
