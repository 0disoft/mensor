import { realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { comparisonProfiles } from './contract/comparison-profiles.ts';
import { readStrictJson } from './contract/strict-json.ts';
import { withinRoot } from './doctor/config.ts';
import { environmentFingerprint, supportsProjectCheckpoint } from './verify-checkpoint.ts';
import { parseVerifyConfig, parseVerifyWorkspaceConfig, verifyConfigVersion } from './verify-config.ts';
import type { VerifyWorkspaceIncrementalOptions } from './verify-workspace.ts';

interface WorkspaceContext {
  root: string;
  sharedInputs?: readonly string[];
  runtimeInputs?: readonly string[];
  options?: VerifyWorkspaceIncrementalOptions;
}

function incrementalPlan(version: number, workspace?: WorkspaceContext) {
  const reasons: string[] = [];
  if (!workspace) reasons.push('incremental verification requires a workspace');
  else {
    if (!workspace.options) reasons.push('provide --incremental and --environment together to enable reuse');
    if (!workspace.sharedInputs) reasons.push('sharedInputs is missing from the workspace');
    if (!workspace.runtimeInputs) reasons.push('runtimeInputs is missing from the project');
  }
  if (!supportsProjectCheckpoint(version)) reasons.push('verify/' + version + ' does not support checkpoints');
  return { eligible: reasons.length === 0, reasons };
}

async function projectPlan(file: string, workspace?: WorkspaceContext) {
  const scope = (path: string) => workspace ? withinRoot(workspace.root, path, 'the workspace project root') : path;
  const config = scope(await realpath(scope(resolve(file))));
  const value = await readStrictJson(config);
  const version = verifyConfigVersion(value);
  const selected = parseVerifyConfig(value, config, version);
  if (workspace) scope(await realpath(scope(selected.root)));
  const incremental = incrementalPlan(version, workspace);
  const steps = [
    ...selected.generation.map(({ key, contractPath, outDir, withFetch }) =>
      ({ kind: 'generation', key, source: contractPath, outDir, withFetch: withFetch ?? false })),
    ...selected.comparisons.map(({ key, before, after, actionId, profile, failOn }) => {
      const capabilities = comparisonProfiles[profile];
      return { kind: 'comparison', key, before, after, actionId, profile, failOn,
        format: capabilities.format, replay: capabilities.replay, countWitnesses: capabilities.counts,
        checkpointEligible: incremental.eligible && capabilities.cacheable,
        ...(capabilities.cacheable ? {} : { checkpointReason: profile + ' comparisons always run' }) };
    }),
    { kind: 'doctor', ...selected.doctor, links: selected.links ?? [], checkpointEligible: incremental.eligible },
    ...selected.fixtures.map((path, index) => ({ kind: 'submission', index, path })),
    ...selected.suites.map((suite, index) => ({ kind: 'submission-suite', index, ...suite })),
    ...(selected.browserEvidence ? [{ kind: 'browser-evidence', ...selected.browserEvidence,
      checkpointEligible: incremental.eligible && selected.browserEvidence.profile === 'v4' }] : []),
    ...selected.outputConsumers.map(spec => ({ kind: 'output-consumer', ...spec, checkpointEligible: incremental.eligible })),
  ];
  return { config, root: selected.root, version, incremental, runtimeInputs: workspace?.runtimeInputs, steps };
}

/** Read configuration only. Neither evidence nor checkpoint contents are inspected. */
export async function explainVerification(file: string, workspace: boolean, options?: VerifyWorkspaceIncrementalOptions) {
  const format = 'typehtml-verify-plan/1';
  try {
    if (!workspace) return { format, status: 'planned', exitCode: 0, projects: [await projectPlan(file)] } as const;
    if (options) environmentFingerprint(options.environment);
    const config = await realpath(resolve(file));
    const { projects, concurrency, sharedInputs } = parseVerifyWorkspaceConfig(await readStrictJson(config));
    const root = dirname(config);
    const plans = [];
    for (const project of projects) {
      try {
        const path = withinRoot(root, resolve(root, project.root), 'the workspace root');
        const appRoot = withinRoot(root, await realpath(path), 'the workspace root');
        const plan = await projectPlan(resolve(appRoot, project.config), {
          root: appRoot, sharedInputs, runtimeInputs: project.runtimeInputs, options,
        });
        plans.push({ id: project.id, ...plan });
      } catch (error) {
        plans.push({ id: project.id, error: error instanceof Error ? error.message : 'cannot plan project' });
      }
    }
    const failed = plans.some(plan => 'error' in plan);
    return { format, status: failed ? 'error' : 'planned', exitCode: failed ? 2 : 0,
      workspace: { config, concurrency, sharedInputs, checkpoint: options?.checkpoint }, projects: plans } as const;
  } catch (error) {
    return { format, status: 'error', exitCode: 2, error: error instanceof Error ? error.message : 'cannot plan verification' } as const;
  }
}

export function formatVerificationPlan(plan: Awaited<ReturnType<typeof explainVerification>>) {
  const lines = ['Verification plan (configuration only)'];
  if ('error' in plan) lines.push('Error: ' + plan.error);
  if (plan.workspace) lines.push('Workspace ' + JSON.stringify(plan.workspace));
  for (const project of plan.projects ?? []) {
    if ('error' in project) {
      lines.push(project.id + ' — error: ' + project.error);
      continue;
    }
    const name = 'id' in project ? project.id : project.config;
    lines.push(name + ' — verify/' + project.version + ' in ' + JSON.stringify(project.root));
    if (project.runtimeInputs) lines.push('  Runtime inputs ' + JSON.stringify(project.runtimeInputs));
    lines.push('  Incremental: ' + (project.incremental.eligible ? 'eligible' : project.incremental.reasons.join(', ')));
    for (const { kind, ...details } of project.steps) {
      lines.push('  ' + kind);
      for (const [key, value] of Object.entries(details)) {
        if (value !== undefined) lines.push('    ' + key + ' = ' + JSON.stringify(value));
      }
    }
  }
  return lines.join('\n') + '\n';
}
