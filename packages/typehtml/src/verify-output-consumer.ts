import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fingerprint, type ObservedVerifyInput, type VerificationCheckpoint } from './verify-checkpoint.ts';
import type { InputDigestSink } from './contract/behavior.ts';
import { decodeStrictJson } from './contract/strict-json.ts';
import { sameAction, type FormActionIdentity } from './form/action-identity.ts';
import { MAX_OUTPUT_CONSUMER_EVIDENCE_BYTES, parseOutputConsumerEvidence, readOutputConsumerFile } from './testing/output-consumer-evidence.ts';
import { readVerificationBytes, recordVerificationParse } from './verify-metrics.ts';

export interface RequiredOutputConsumer {
  readonly comparison: string;
  readonly path: string;
  readonly samples: readonly string[];
  readonly sources: readonly string[];
}

export async function inspectOutputConsumer(root: string, required: RequiredOutputConsumer,
  actions: Readonly<{ baseline: FormActionIdentity; candidate: FormActionIdentity }> | undefined, onInput: InputDigestSink,
  checkpoint?: VerificationCheckpoint,
) {
  const incomplete = (reason: string, missing?: readonly string[]) =>
    ({ exitCode: 3, result: { status: 'incomplete', reason, ...(missing === undefined ? {} : { missing }) } } as const);
  if (actions === undefined) return incomplete('canonical-comparison-unavailable');
  const directory = await realpath(root);
  const files: ObservedVerifyInput[] = [];
  async function read(file: string, limit?: number) {
    try {
      const input = await readOutputConsumerFile(directory, file, readVerificationBytes, limit);
      onInput(input.path, input.sha256);
      if (checkpoint) files.push({ path: input.path, requestedPath: resolve(directory, file), sha256: input.sha256 });
      return input;
    } catch (error) {
      if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return;
      throw error;
    }
  }
  const evidence = await read(required.path, MAX_OUTPUT_CONSUMER_EVIDENCE_BYTES);
  if (evidence === undefined) return incomplete('evidence-missing');
  const evidencePath = evidence.path;
  const key = required.comparison;
  const digest = checkpoint ? fingerprint(['consumer/1', required, actions, evidence.sha256]) : '';
  const cached = checkpoint?.consumer(key, digest);
  async function validateSources(hashes: readonly string[]) {
    for (const [index, path] of required.sources.entries()) {
      const input = await read(path);
      if (!input) return incomplete('tracked-source-missing', [path]);
      if (input.sha256 !== hashes[index]) return incomplete('tracked-source-changed', [path]);
      if (input.path === evidencePath) return incomplete('tracked-sources-mismatch');
    }
  }
  if (cached && cached.sources.length === required.sources.length && required.samples.every(id => cached.samples.includes(id))) {
    const failure = await validateSources(cached.sources);
    if (failure) return failure;
    checkpoint?.recordConsumer(cached, files);
    return { exitCode: 0, result: { status: 'verified', samples: cached.samples.map(id => ({ id, status: 'passed' as const })) } } as const;
  }
  recordVerificationParse();
  const saved = parseOutputConsumerEvidence(decodeStrictJson(evidence.bytes, { maxBytes: MAX_OUTPUT_CONSUMER_EVIDENCE_BYTES }));
  if (saved.comparisonId !== required.comparison) return incomplete('comparison-id-mismatch');
  const { formId, actionId, baselineContractSha256, candidateContractSha256 } = saved;
  if (!sameAction(actions.baseline, { formId, actionId, contractSha256: baselineContractSha256 }) ||
      !sameAction(actions.candidate, { formId, actionId, contractSha256: candidateContractSha256 })) {
    return incomplete('action-contract-mismatch');
  }
  const sources = new Map(saved.sources.map(({ path, sha256 }) => [path, sha256]));
  if (sources.size !== required.sources.length || required.sources.some(path => !sources.has(path))) {
    return incomplete('tracked-sources-mismatch');
  }
  const hashes = required.sources.map(path => sources.get(path)!);
  const failure = await validateSources(hashes);
  if (failure) return failure;
  const samples = saved.samples.filter(({ status }) => status !== 'passed');
  if (samples.some(({ status }) => status.startsWith('consumer-'))) {
    return { exitCode: 1, result: { status: 'failed', reason: 'consumer-failed', samples } } as const;
  }
  const observed = new Set(saved.samples.map(({ id }) => id));
  const missing = required.samples.filter(id => !observed.has(id));
  if (missing.length > 0) return incomplete('required-samples-missing', missing);
  if (samples.length > 0) return { exitCode: 3, result: { status: 'incomplete', reason: 'samples-unverified', samples } } as const;
  checkpoint?.recordConsumer({ key, digest, sources: hashes, samples: [...observed] });
  return { exitCode: 0, result: { status: 'verified', samples: saved.samples } } as const;
}
