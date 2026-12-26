import { createCompiler, hash, keys, type Definition } from './graph.ts';
import { verify, type Checkpoint } from './verify.ts';
import { inspectHtml, submittedControls } from './doctor.ts';
import { decode } from './decode.ts';
import { WireError, type FormEntry } from '../runtime/wire.ts';
import { validateOutputObject } from '../runtime/output.ts';

import { missingBindings, runScenario, type Scenario, type FixtureBindings } from './scenario.ts';
export type Fixture = { id: string; action: string } & (
  | ({ kind: 'request' } & Scenario)
  | { kind: 'template'; html: string }
  | { kind: 'scenario'; entries: FormEntry[]; issues: string[] }
  | { kind: 'output'; value: unknown }
  | { kind: 'evidence'; node: string; expected: unknown }
);
export interface Workspace {
  format: 'typehtml-verify/6';
  projects: readonly { id: string; definition: Definition; checks: readonly Fixture[] }[];
}
export function workspaceProjects<T extends { projects: readonly { id: string; definition: unknown; checks: readonly unknown[] }[]; format: string }>(
  workspace: T, format: string,
): T['projects'] {
  keys(workspace, ['format', 'projects']);
  if (workspace.format !== format || !Array.isArray(workspace.projects) || !workspace.projects.length)
    throw new TypeError('expected nonempty ' + format);
  const ids = new Set<string>();
  for (const project of workspace.projects) {
    keys(project, ['id', 'definition', 'checks']);
    if (!project.id || ids.has(project.id) || !Array.isArray(project.checks) || !project.checks.length)
      throw new TypeError('invalid workspace project');
    ids.add(project.id);
  }
  return workspace.projects;
}

export async function inspectWorkspace(
  workspace: Workspace,
  environment: string,
  previous: Readonly<Record<string, Checkpoint>> = {},
  bindings: FixtureBindings = {},
  options: import('./verify.ts').VerifyOptions = {},
) {
  const compile = createCompiler();
  const projects = [];
  const checkpoints: Record<string, Checkpoint> = Object.create(null);
  for (const project of workspaceProjects(workspace, 'typehtml-verify/6')) {
    const graph = await compile(project.definition);
    const fixtures = new Map(project.checks.map((f) => [f.id, f]));
    const diagnostics: Record<
      string,
      { action: string; expected?: number; actual?: number; reason?: string; missing: string[] }
    > = Object.create(null);
    const checks = await Promise.all(
      project.checks.map(async (f) => ({
        id: f.id,
        action: f.action,
        kind: f.kind === 'request' ? ('scenario' as const) : f.kind,
        source:
          f.kind === 'request' && missingBindings(graph, bindings, f.action).length
            ? ''
            : f.kind === 'request' && f.output === null
              ? await hash(['explicit-null-output/1', f])
              : await hash(f.kind === 'template' ? ['native-controls/9', f] : f),
        ...(f.kind === 'evidence' && { nodes: [f.node], local: true }),
      })),
    );
    const { checkpoint, ...result } = await verify(
      graph,
      checks,
      environment,
      async (check, projection) => {
        const fixture = fixtures.get(check.id)!;
        const plan = graph.plans[fixture.action]!;
        switch (fixture.kind) {
          case 'request': {
            const r = await runScenario(graph, fixture, bindings);
            if (r.status !== 'passed')
              diagnostics[check.id] = {
                action: fixture.action,
                ...(Number.isInteger(fixture.expect?.status) && { expected: fixture.expect.status }),
                actual: r.actual?.status,
                reason: r.status === 'error' ? 'runtime error' : r.reason,
                missing: missingBindings(graph, bindings, fixture.action),
              };
            return r.status;
          }
          case 'template': {
            const report = await inspectHtml(graph, fixture.html);
            return !report.problems.length && report.actions.includes(plan.digest) && report.actions.length === 1;
          }
          case 'scenario': {
            if (plan.multipart || plan.action.patch || plan.action.binding || plan.action.rules) return 'unsupported';
            const entries = fixture.entries;
            if (
              !Array.isArray(entries) ||
              entries.length > plan.limits.maxEntries ||
              entries.some((e) => !e || typeof e.key !== 'string' || typeof e.value !== 'string')
            )
              return false;
            let decoded: ReturnType<typeof decode>;
            try {
              decoded = decode(plan, entries);
            } catch (error) {
              if (!(error instanceof WireError)) throw error;
              diagnostics[check.id] = {
                action: fixture.action,
                actual: error.status,
                reason: error.code,
                missing: [],
              };
              return 'failed';
            }
            return (await hash(decoded.issues.map((i) => i.code))) === (await hash(fixture.issues));
          }
          case 'output': {
            if (plan.action.output === 'opaque') return 'unsupported';
            try {
              validateOutputObject(plan.action.output, fixture.value);
              return true;
            } catch {
              return false;
            }
          }
          case 'evidence':
            return (await hash(projection)) === (await hash([[fixture.node, fixture.expected]]));
          default:
            throw new TypeError('unknown check');
        }
      },
      previous[project.id],
      options,
    );
    checkpoints[project.id] = checkpoint;
    projects.push({ id: project.id, ...result, diagnostics, missingBindings: missingBindings(graph, bindings) });
  }
  return {
    projects,
    checkpoints,
    passed: projects.every((p) => !p.failed.length),
    coverage: 'offline declarations, native controls and isolated request fixtures',
  };
}

import type { Consumer } from './impact.ts';
import { parseHtmlDocument } from '../doctor/html.ts';
export function discoverConsumers(workspace: Workspace, formId: string): Consumer[] {
  const consumers: Consumer[] = [];
  for (const project of workspace.projects) {
    if (project.definition.id !== formId) continue;
    for (const check of project.checks) {
      const names = new Set<string>();
      const record = (key: string) => {
        if (key && !key.startsWith('_')) names.add(key.replace(/\{[^{}]+\}/g, '[]'));
      };
      switch (check.kind) {
        case 'template':
          for (const c of parseHtmlDocument(check.html, 'https://fixture.invalid').controls) {
            if (c.name) record(c.name);
            for (const entry of submittedControls([c], c)) record(entry.name);
          }
          break;
        case 'evidence':
          record(check.node);
          break;
        case 'scenario':
          for (const entry of check.entries) record(entry.key);
          break;
        case 'request':
          for (const e of check.entries ?? []) record(e.key);
          for (const f of check.files ?? []) record(f.field);
          for (const operation of check.changes ?? []) record(operation.name);
          if (project.definition.actions[check.action]?.patch)
            for (const entry of check.snapshot?.entries ?? []) record(entry.key);
          break;
      }
      consumers.push({
        id: project.id + '/' + check.id,
        kind: check.kind === 'request' ? 'scenario' : check.kind,
        action: check.action,
        ...(names.size && { nodes: [...names] }),
      });
    }
  }
  return consumers;
}
