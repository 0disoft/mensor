import { randomUUID } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { describeOutputChanges, type OutputChangeDetail } from '../contract/form-diff-output.ts';
import { withinRoot } from '../doctor/config.ts';
import { contractAction, type DefinedFormContract } from '../form/contract.ts';
import { validateStandard, type AnyStandardSchema, type InferStandardOutput } from '../form/standard-schema.ts';
import { OutputValidationError, validateOutputObject } from '../runtime/output.ts';
import { MAX_OUTPUT_CONSUMER_SAMPLES, OUTPUT_CONSUMER_EVIDENCE_FORMAT, outputConsumerComparisonId, outputConsumerPath,
  outputConsumerSampleId, outputConsumerSourcePaths, readOutputConsumerFile, type FormOutputConsumerEvidence,
  type FormOutputConsumerSampleStatus } from './output-consumer-evidence.ts';

export type { FormOutputConsumerSampleStatus } from './output-consumer-evidence.ts';

export interface FormOutputConsumerFixture<Schema extends AnyStandardSchema> {
  readonly baseline: DefinedFormContract;
  readonly candidate: DefinedFormContract;
  readonly actionId: string;
  readonly samples: readonly Readonly<{ id: string; output: unknown }>[];
  readonly consumer: Readonly<{
    schema: Schema;
    consume: (value: InferStandardOutput<Schema>) => void | Promise<void>;
  }>;
}

type PreparedSample = Readonly<{ id: string; status: 'candidate-invalid' | 'candidate-opaque' }> |
  Readonly<{ id: string; value: Readonly<Record<string, unknown>> }>;

export interface FormOutputConsumerReport {
  readonly formId: string;
  readonly actionId: string;
  readonly baselineContractSha256: string;
  readonly candidateContractSha256: string;
  readonly declaration: 'unchanged' | 'unknown';
  readonly outputChanges: readonly OutputChangeDetail[];
  readonly evidence: 'passed' | 'failed' | 'unknown';
  readonly samples: readonly Readonly<{ id: string; status: FormOutputConsumerSampleStatus }>[];
}

/** Check synthetic public values with the old consumer without upgrading a static comparison. */
export async function runFormOutputConsumerFixture<Schema extends AnyStandardSchema>({
  baseline, candidate, actionId, samples, consumer,
}: FormOutputConsumerFixture<Schema>): Promise<FormOutputConsumerReport> {
  const before = contractAction(baseline, actionId);
  const after = contractAction(candidate, actionId);
  if (before.formId !== after.formId) throw new TypeError('consumer fixtures require the same form ID');
  if (samples.length > MAX_OUTPUT_CONSUMER_SAMPLES) throw new RangeError('consumer fixtures support at most 128 samples');
  const ids = new Set<string>();
  const declared = after.declaration.output;
  const prepared = samples.map(({ id, output }): PreparedSample => {
    if (!outputConsumerSampleId.test(id) || ids.has(id)) throw new TypeError('invalid or duplicate consumer sample ID');
    ids.add(id);
    if (declared === 'opaque') return { id, status: 'candidate-opaque' };
    try {
      return { id, value: validateOutputObject(declared, output) };
    } catch (error) {
      if (!(error instanceof OutputValidationError)) throw error;
      return { id, status: 'candidate-invalid' };
    }
  });
  const { schema } = consumer;
  const consume = consumer.consume.bind(consumer);
  const observed: { id: string; status: FormOutputConsumerSampleStatus }[] = [];
  for (const sample of prepared) {
    const status = 'status' in sample ? sample.status : await checkConsumer(schema, consume, sample.value);
    observed.push({ id: sample.id, status });
  }
  const outputChanges = describeOutputChanges(before.declaration.output, declared);
  const evidence = observed.some(({ status }) => status.startsWith('consumer-')) ? 'failed' :
    observed.length > 0 && observed.every(({ status }) => status === 'passed') ? 'passed' : 'unknown';
  return {
    formId: after.formId, actionId, baselineContractSha256: before.contractSha256, candidateContractSha256: after.contractSha256,
    declaration: before.declaration.output === 'opaque' || declared === 'opaque' || outputChanges.length > 0 ? 'unknown' : 'unchanged',
    outputChanges, evidence, samples: observed,
  };
}

export interface FormOutputConsumerEvidenceOptions {
  readonly root: string;
  /** Project-relative output file. The parent directory must exist. */
  readonly path: string;
  readonly comparisonId: string;
  /** Project-relative files that define or affect the consumer and its samples. */
  readonly sources: readonly string[];
}

/** Run the host's fixture and atomically save redacted evidence for verify. */
export async function writeFormOutputConsumerEvidence<Schema extends AnyStandardSchema>(
  fixture: FormOutputConsumerFixture<Schema>, options: FormOutputConsumerEvidenceOptions,
): Promise<FormOutputConsumerEvidence> {
  const comparisonId = outputConsumerComparisonId(options.comparisonId, 'comparisonId');
  const files = outputConsumerSourcePaths(options.sources, 'sources');
  const root = await realpath(options.root);
  const output = resolve(root, outputConsumerPath(options.path, 'path'));
  const directory = withinRoot(root, await realpath(dirname(output)), 'the output consumer root');
  const destination = join(directory, basename(output));
  const sources: FormOutputConsumerEvidence['sources'][number][] = [];
  for (const path of files) {
    const input = await readOutputConsumerFile(root, path);
    if (relative(input.path, destination) === '' || relative(resolve(root, path), output) === '') {
      throw new TypeError('output consumer evidence must not overwrite a tracked source');
    }
    sources.push({ path, sha256: input.sha256 });
  }
  const { formId, actionId, baselineContractSha256, candidateContractSha256, samples } = await runFormOutputConsumerFixture(fixture);
  for (const { path, sha256 } of sources) {
    if ((await readOutputConsumerFile(root, path)).sha256 !== sha256) throw new Error('a tracked source changed during the output consumer fixture');
  }
  const evidence: FormOutputConsumerEvidence = {
    format: OUTPUT_CONSUMER_EVIDENCE_FORMAT, comparisonId, formId, actionId, baselineContractSha256, candidateContractSha256, sources, samples,
  };
  const temporary = join(directory, `.typehtml-consumer-${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx');
  try {
    try { await handle.writeFile(JSON.stringify(evidence) + '\n'); }
    finally { await handle.close(); }
    await rename(temporary, destination);
  } finally { await unlink(temporary).catch(() => undefined); }
  return evidence;
}

async function checkConsumer<Schema extends AnyStandardSchema>(schema: Schema,
  consume: (value: InferStandardOutput<Schema>) => void | Promise<void>, value: unknown,
): Promise<FormOutputConsumerSampleStatus> {
  let validated;
  try {
    validated = await validateStandard(schema, value);
  } catch {
    return 'consumer-validator-error';
  }
  if (validated.issues !== undefined) return 'consumer-rejected';
  try {
    await consume(validated.value);
    return 'passed';
  } catch {
    return 'consumer-execution-error';
  }
}
