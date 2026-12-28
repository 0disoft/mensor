import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { sourceSha256, type InputDigest, type InputDigestSink } from './contract/behavior.ts';
import { ContractSnapshotCache } from './contract/json-snapshot.ts';
import { inspectFormComparison, formDiffFailsGate } from './contract/form-diff.ts';
import { decodeStrictJson } from './contract/strict-json.ts';
import { inspectDoctorEvidence } from './doctor/analyze.ts';
import { withinRoot, type VerifiedProjection } from './doctor/config.ts';
import type { DoctorEvidenceReport, DoctorStateEvidence } from './doctor/types.ts';
import { generateFiles, type GenerationEvidence } from './generate.ts';
import { parseVerifyConfig, verifyConfigVersion, type VerifyConfigVersion } from './verify-config.ts';
import { actionKey, verifyLinks, type ComparedContract, type ContractLinkResult, type VerifyStepKey } from './verify-links.ts';
import { projectionKey } from './form/contract-projection.ts';
import { inspectSubmissionFixture, inspectSubmissionSuite } from './verify-submission.ts';
import { inspectBrowserEvidence } from './verify-browser.ts';
import { inspectOutputConsumer } from './verify-output-consumer.ts';
import { fingerprint, type ObservedVerifyInput, type VerificationCheckpoint } from './verify-checkpoint.ts';
import { readVerificationBytes, recordVerificationParse, recordVerificationRead, verificationPhase } from './verify-metrics.ts';

export type ExitCode = 0 | 1 | 2 | 3;
type StepResults = {
  generation: Awaited<ReturnType<typeof generateFiles>>;
  comparison: Awaited<ReturnType<typeof inspectFormComparison>>['report'];
  doctor: { report: DoctorEvidenceReport; selectedStates: { stateId: string; status: NonNullable<DoctorStateEvidence['capture']>['status'] | 'state-missing' }[] };
  submission: Awaited<ReturnType<typeof inspectSubmissionFixture>>['result'];
  'submission-suite': Awaited<ReturnType<typeof inspectSubmissionSuite>>['result'];
  'browser-evidence': Awaited<ReturnType<typeof inspectBrowserEvidence>>['result'];
  'output-consumer': Awaited<ReturnType<typeof inspectOutputConsumer>>['result'];
};
type StepKind = keyof StepResults;
type Outcome<K extends StepKind> = { exitCode: ExitCode; result: StepResults[K] } | { exitCode: 2; error: string };
type StepFor<K extends StepKind> = Outcome<K> & { kind: K; index?: number; id?: string; inputs: InputDigest[] };
export type VerifyStep = { [K in StepKind]: StepFor<K> }[StepKind];

export const verifyStatuses = { 0: 'passed', 1: 'failed', 2: 'error', 3: 'incomplete' } as const;

export function aggregateVerifyExit(codes: readonly ExitCode[]): ExitCode {
  return ([2, 1, 3] as const).find((code) => codes.includes(code)) ?? 0;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'verification failed';
}

function report(
  exitCode: ExitCode, config: { path: string; sha256?: string }, steps: VerifyStep[], error?: string, links?: ContractLinkResult[], version: VerifyConfigVersion = 1,
) {
  return {
    format: `typehtml-verify-report/${version}` as const,
    status: verifyStatuses[exitCode],
    exitCode, config, steps, ...(links === undefined ? {} : { links }), ...(error === undefined ? {} : { error }),
  };
}

export type VerifyReport = ReturnType<typeof report>;

export function verifyUsageError() {
  return report(2, { path: '<cli>' }, [], 'usage: typehtml verify --config <file>');
}

/** Orchestrate the existing read-only checks and report the exact file digests each used. */
export async function verifyProject(configPath: string, appRoot?: string, checkpoint?: VerificationCheckpoint): Promise<VerifyReport> {
  const config: { path: string; sha256?: string } = { path: resolve(configPath) };
  const steps: VerifyStep[] = [];
  let version: VerifyConfigVersion = 1;
  let links: ContractLinkResult[] | undefined;
  const inputs = new Map<string, string>();
  const changed = new Set<string>();
  async function scopedPath(path: string) {
    if (appRoot === undefined) return path;
    const contained = withinRoot(appRoot, path, 'the workspace project root');
    return withinRoot(appRoot, await realpath(contained), 'the workspace project root');
  }
  const observeInput: InputDigestSink = (path, sha256) => {
    const previous = inputs.get(path);
    if (previous !== undefined && previous !== sha256) changed.add(path);
    inputs.set(path, sha256);
  };
  async function step<K extends StepKind>(kind: K, run: (record: InputDigestSink) => Promise<Outcome<K>>, key?: VerifyStepKey): Promise<StepFor<K>> {
    const seen = new Map<string, InputDigest>();
    let outcome: Outcome<K>;
    try {
      outcome = await verificationPhase(kind, () => run((path, sha256) => {
        observeInput(path, sha256);
        seen.set(JSON.stringify([path, sha256]), { path, sha256 });
      }));
    } catch (error) { outcome = { exitCode: 2, error: message(error) }; }
    const evidence = [...seen.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.sha256.localeCompare(b.sha256));
    const identity = typeof key === 'string' ? { id: key } : key === undefined ? {} : { index: key };
    return { kind, ...identity, ...outcome, inputs: evidence };
  }
  try {
    config.path = appRoot === undefined ? await realpath(config.path) : await scopedPath(config.path);
    const bytes = await readVerificationBytes(config.path);
    config.sha256 = sourceSha256(bytes);
    observeInput(config.path, config.sha256);
    recordVerificationParse();
    const value = decodeStrictJson(bytes);
    version = verifyConfigVersion(value);
    if (version >= 2) links = [];
    const selected = parseVerifyConfig(value, config.path, version);
    if (appRoot !== undefined) await scopedPath(selected.root);
    const incremental = checkpoint?.start(config.path, config.sha256, version) ? checkpoint : undefined;
    const snapshots = new ContractSnapshotCache(recordVerificationRead, recordVerificationParse);
    const generations = new Map<VerifyStepKey, GenerationEvidence>();
    const comparisons = new Map<VerifyStepKey, ComparedContract>();
    const consumerComparisons = new Map<string, NonNullable<Parameters<typeof inspectOutputConsumer>[2]>>();
    for (const { key, ...spec } of selected.generation) {
      steps.push(await step('generation', async (input) => {
        const result = await generateFiles({ ...spec, check: true }, input, selected.links === undefined ? undefined : (value) => generations.set(key, value), snapshots, appRoot);
        return { exitCode: result.status === 'current' ? 0 : 1, result };
      }, key));
    }
    for (const { key, before, after, failOn, profile, actionId } of selected.comparisons) {
      steps.push(await step('comparison', async (input) => {
        const paths = appRoot === undefined ? [before, after] as const : await Promise.all([scopedPath(before), scopedPath(after)] as const);
        const { report: result, after: current, actions } = await inspectFormComparison(...paths, input, profile, snapshots, actionId,
          incremental === undefined ? undefined : (dependencies, compute) => incremental.comparison(String(key), fingerprint(dependencies), compute));
        if (selected.links !== undefined) comparisons.set(key, current);
        if (version === 5 && typeof key === 'string' && actions !== undefined) consumerComparisons.set(key, actions);
        return { exitCode: formDiffFailsGate(result, failOn) ? 1 : 0, result };
      }, key));
    }
    let captures = new Map<string | null, DoctorStateEvidence['capture']>();
    const capturePaths = new Map<string, string>();
    const artifactPaths = new Map<string, string>();
    steps.push(await step('doctor', async (onInput) => {
      const projections = new Map<string, VerifiedProjection>();
      const addProjection = (value: VerifiedProjection) => projections.set(projectionKey(value.formId, value.actionId), value);
      const saved = await incremental?.reuseDoctor(inputs);
      let result: DoctorEvidenceReport;
      if (saved !== undefined) {
        for (const { path, sha256 } of saved.files) onInput(path, sha256);
        for (const projection of saved.projections) addProjection(projection);
        result = saved.report;
      } else {
        const files = new Map<string, ObservedVerifyInput>();
        const bindings = incremental?.doctorBindings();
        result = await inspectDoctorEvidence(selected.doctor.config, {}, {
          onInput(path, sha256, requestedPath = path) {
            onInput(path, sha256);
            if (incremental !== undefined) files.set(requestedPath, { path, sha256, requestedPath });
          },
          rootBase: selected.root, inputRoot: appRoot, snapshots, bindings,
          onVerifiedProjection: selected.links === undefined ? undefined : addProjection,
        });
        if (bindings !== undefined) incremental?.recordDoctor(result, [...projections.values()], [...files.values()], bindings);
      }
      captures = new Map(result.states.map(({ stateId, capture }) => [stateId, capture]));
      if (selected.browserEvidence !== undefined) {
        const documentPaths = new Map(result.submissions.map(({ artifact, context }) => [artifact.path, new URL(context.documentUrl).pathname]));
        for (const { stateId, path } of result.states) {
          const pathname = documentPaths.get(path);
          if (stateId === null) continue;
          if (pathname !== undefined) capturePaths.set(stateId, pathname);
          if (selected.browserEvidence.details) artifactPaths.set(stateId, path);
        }
      }
      const selectedStates: StepResults['doctor']['selectedStates'] = selected.doctor.states.map((stateId) => {
        const evidence = captures.get(stateId);
        return { stateId, status: evidence?.status ?? 'state-missing' };
      });
      const exitCode = result.exitCode !== 0 ? result.exitCode : selectedStates.every(({ status }) => status === 'verified') ? 0 : 3;
      if (selected.links !== undefined) links = verifyLinks(selected.links, selected.doctor.states, result, generations, comparisons, projections, version >= 4);
      return { exitCode, result: { report: result, selectedStates } };
    }));
    if (selected.fixtures.length > 0 || selected.suites.length > 0 || selected.browserEvidence !== undefined) {
      const actions = new Map(links?.map((link) => [actionKey(link), link]));
      for (const [index, path] of selected.fixtures.entries()) {
        steps.push(await step('submission', (input) => inspectSubmissionFixture(selected.root, path, captures, actions, input), index));
      }
      for (const [index, { path, required }] of selected.suites.entries()) {
        steps.push(await step('submission-suite', (input) => inspectSubmissionSuite(selected.root, path, required, captures, actions, input, version >= 3), index));
      }
      if (selected.browserEvidence !== undefined) {
        const evidence = selected.browserEvidence;
        steps.push(await step('browser-evidence', (input) => inspectBrowserEvidence(selected.root, evidence, captures, capturePaths, actions, input, incremental, artifactPaths)));
      }
    }
    for (const spec of selected.outputConsumers) {
      const consumer = await step('output-consumer', input =>
        inspectOutputConsumer(selected.root, spec, consumerComparisons.get(spec.comparison), input, incremental), spec.comparison);
      if (incremental && !incremental.fallback && ('error' in consumer ||
          (consumer.result.status === 'incomplete' && ['evidence-missing', 'tracked-source-missing', 'canonical-comparison-unavailable'].includes(consumer.result.reason)))) {
        incremental.invalidate('consumer-input-unavailable');
        return verifyProject(configPath, appRoot);
      }
      steps.push(consumer);
    }
    if (incremental !== undefined) {
      let unchanged = false;
      try {
        unchanged = await verificationPhase('recheck', async () => await realpath(resolve(configPath)) === config.path &&
          sourceSha256(await readVerificationBytes(config.path)) === config.sha256 && await incremental.recheck());
      } catch { /* Re-read through the full verifier. */ }
      if (!unchanged) {
        incremental.invalidate('evidence-changed-during-verification');
        return verifyProject(configPath, appRoot);
      }
    }
    if (changed.size > 0) return report(2, config, steps, `Inputs changed during verification: ${JSON.stringify([...changed].sort())}`, links, version);
    const linkExit = links?.some(({ status }) => status === 'conflict') ? 2 : links?.some(({ status }) => status === 'incomplete') ? 3 : 0;
    const exitCode = aggregateVerifyExit([linkExit, ...steps.map((step) => step.exitCode)]);
    return report(exitCode, config, steps, undefined, links, version);
  } catch (error) { return report(2, config, steps, message(error), links, version); }
}
