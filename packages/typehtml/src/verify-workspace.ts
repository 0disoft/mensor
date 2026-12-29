import { realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { sourceSha256 } from './contract/behavior.ts';
import { decodeStrictJson } from './contract/strict-json.ts';
import { readVerificationBytes, recordVerificationParse, verificationPhase } from './verify-metrics.ts';
import { withinRoot } from './doctor/config.ts';
import { parseVerifyWorkspaceConfig } from './verify-config.ts';
import { aggregateVerifyExit, type ExitCode, verifyProject, verifyStatuses } from './verify.ts';
import {
  environmentFingerprint, fingerprintRuntimeInputs, readCheckpoint, VerificationCheckpoint, writeCheckpoint,
  type ProjectCheckpoint,
} from './verify-checkpoint.ts';

type ProjectResult = { id: string; root: string } & (
  { exitCode: ExitCode; report: Awaited<ReturnType<typeof verifyProject>> } | { exitCode: 2; error: string }
);
type ConfigInput = { path: string; sha256?: string };
interface IncrementalProject {
  readonly id: string;
  readonly mode: 'full' | 'partial';
  readonly fallback?: string;
  readonly doctorBindingsReused?: number;
  readonly reused: { readonly doctor: boolean; readonly comparisons: readonly string[]; readonly scenarios: readonly string[]; readonly outputConsumers?: readonly string[] };
}
interface IncrementalReport {
  readonly checkpoint: 'written' | 'unchanged' | 'unavailable';
  readonly fallback?: string;
  readonly projects: readonly IncrementalProject[];
}
export interface VerifyWorkspaceIncrementalOptions { readonly checkpoint: string; readonly environment: string }

function report(exitCode: ExitCode, config: ConfigInput, projects: ProjectResult[], error?: string, incremental?: IncrementalReport) {
  return { format: 'typehtml-verify-workspace-report/1' as const, status: verifyStatuses[exitCode], exitCode, config, projects,
    ...(error === undefined ? {} : { error }), ...(incremental === undefined ? {} : { incremental }) };
}

export type VerifyWorkspaceReport = ReturnType<typeof report>;

export function verifyWorkspaceUsageError() {
  return report(2, { path: '<cli>' }, [], 'usage: typehtml verify --workspace <file>');
}

function selection(id: string, state?: VerificationCheckpoint, fallback?: string): IncrementalProject {
  const reused = state === undefined ? { doctor: false, comparisons: [], scenarios: [] }
    : { ...state.reused, ...(state.reusedConsumers.length ? { outputConsumers: state.reusedConsumers } : {}) };
  const reason = fallback ?? state?.fallback;
  const doctorBindingsReused = state?.doctorBindingsReused ?? 0;
  return { id, mode: reused.doctor || doctorBindingsReused > 0 || reused.comparisons.length > 0 || reused.scenarios.length > 0 || reused.outputConsumers?.length ? 'partial' : 'full',
    ...(reason === undefined ? {} : { fallback: reason }),
    ...(doctorBindingsReused === 0 ? {} : { doctorBindingsReused }), reused };
}

async function workspaceConfigUnchanged(path: string, expected: { path: string; sha256: string }) {
  try {
    return await realpath(resolve(path)) === expected.path &&
      sourceSha256(await readVerificationBytes(expected.path)) === expected.sha256;
  } catch { return false; }
}

export async function verifyWorkspace(configPath: string, options?: VerifyWorkspaceIncrementalOptions): Promise<VerifyWorkspaceReport> {
  const config: ConfigInput = { path: resolve(configPath) };
  try {
    config.path = await realpath(config.path);
    const bytes = await readVerificationBytes(config.path);
    config.sha256 = sourceSha256(bytes);
    recordVerificationParse();
    const { projects, concurrency, sharedInputs } = parseVerifyWorkspaceConfig(decodeStrictJson(bytes));
    const workspaceRoot = dirname(config.path);
    const environment = options === undefined ? undefined : environmentFingerprint(options.environment);
    const saved = options === undefined ? undefined : await verificationPhase('checkpoint', () => readCheckpoint(options.checkpoint));
    const shared = options === undefined ? undefined : await verificationPhase('runtime', () => fingerprintRuntimeInputs(workspaceRoot, sharedInputs));
    const fallback = options === undefined ? undefined
      : shared === undefined ? 'shared-inputs-unavailable'
      : saved?.state === 'unavailable' ? 'checkpoint-unavailable'
      : saved?.value === undefined ? 'checkpoint-missing'
      : saved.value.environment !== environment ? 'environment-changed'
      : saved.value.workspace !== config.sha256 ? 'workspace-config-changed'
      : saved.value.shared !== shared ? 'shared-inputs-changed' : undefined;
    const previous = fallback === undefined ? saved?.value?.projects : undefined;
    const recording = options !== undefined && shared !== undefined && saved?.state !== 'unavailable';
    const next: Record<string, ProjectCheckpoint> = Object.create(null);
    const selections: IncrementalProject[] = [];
    const results: ProjectResult[] = new Array(projects.length);
    let pending = 0;
    async function worker() {
      while (pending < projects.length) {
        const index = pending++;
        const project = projects[index]!;
        let root = resolve(workspaceRoot, project.root);
        try {
          const contained = withinRoot(workspaceRoot, root, 'the workspace root');
          root = withinRoot(workspaceRoot, await realpath(contained), 'the workspace root');
          const runtime = recording ? await verificationPhase('runtime', () => fingerprintRuntimeInputs(root, project.runtimeInputs)) : undefined;
          const checkpoint = runtime === undefined ? undefined : new VerificationCheckpoint(root, runtime, previous?.[project.id]);
          const projectConfig = resolve(root, project.config);
          let result = await verifyProject(projectConfig, root, checkpoint);
          if (checkpoint !== undefined && await verificationPhase('recheck', () => fingerprintRuntimeInputs(root, project.runtimeInputs)) !== runtime) {
            checkpoint.invalidate('runtime-inputs-changed-during-verification');
            result = await verifyProject(projectConfig, root);
          }
          if (options !== undefined) {
            selections[index] = selection(project.id, checkpoint, checkpoint === undefined ? fallback ?? 'runtime-inputs-unavailable' : undefined);
            const snapshot = checkpoint?.snapshot();
            if (result.exitCode === 0 && snapshot !== undefined) next[project.id] = snapshot;
          }
          results[index] = { id: project.id, root, exitCode: result.exitCode, report: result };
        } catch (error) {
          results[index] = { id: project.id, root, exitCode: 2, error: error instanceof Error ? error.message : 'project verification failed' };
          if (options !== undefined) selections[index] = selection(project.id, undefined, 'project-unavailable');
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, projects.length) }, worker));
    const exitCode = aggregateVerifyExit(results.map(({ exitCode }) => exitCode));
    if (options === undefined) return report(exitCode, config, results);
    if (recording && !await verificationPhase('recheck', async () =>
      await workspaceConfigUnchanged(configPath, { path: config.path, sha256: config.sha256! }) &&
      await fingerprintRuntimeInputs(workspaceRoot, sharedInputs) === shared)) {
      const full = await verifyWorkspace(configPath);
      return { ...full, incremental: { checkpoint: 'unchanged', fallback: 'workspace-inputs-changed-during-verification',
        projects: full.projects.map(({ id }) => selection(id)) } };
    }
    let checkpoint: IncrementalReport['checkpoint'] = recording ? 'unchanged' : 'unavailable';
    if (exitCode === 0 && recording && Object.keys(next).length > 0 && saved !== undefined && environment !== undefined && shared !== undefined) {
      const workspace = config.sha256;
      checkpoint = await verificationPhase('checkpoint', () => writeCheckpoint(saved, { workspace, environment, shared, projects: next }));
    }
    return report(exitCode, config, results, undefined, { checkpoint, ...(fallback === undefined ? {} : { fallback }), projects: selections });
  } catch (error) {
    return report(2, config, [], error instanceof Error ? error.message : 'workspace verification failed');
  }
}
