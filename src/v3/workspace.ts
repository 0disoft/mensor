import { hash, keys } from '../v2/graph.ts';
import { applyPatch } from '../v2/patch.ts';
import { workspaceProjects } from '../v2/workspace.ts';
import { missingBindings, type Scenario } from '../v2/scenario.ts';
import { InMemoryIdempotencyStore } from '../form/idempotency-memory.ts';
import { defineForm, type Definition, type Graph, type Plan } from './graph.ts';
import { verify, type Checkpoint } from './release.ts';
import { explainHtml } from './doctor.ts';
import { createRouter } from './runtime.ts';
import { browserTarget, MEDIA, readResult } from './browser.ts';
import { patchEnvelope, snapshot } from './protocol.ts';
import type { Issue } from '../v2/decode.ts';

type RequestCheck = { id: string; kind: 'request' } & Omit<Scenario, 'files' | 'previous'>;
type Fixture = RequestCheck | { id: string; kind: 'template'; action: string; html: string };
type Workspace = { format: string; projects: { id: string; definition: Definition; checks: Fixture[] }[] };

function text(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function validateRequest(f: RequestCheck, plan: Plan) {
  keys(f, ['id', 'kind', 'action', 'html', 'entries', 'expect', 'output', 'snapshot', 'changes', 'revision']);
  if (f.html !== undefined && typeof f.html !== 'boolean') throw new TypeError(f.id + ': expected boolean html');
  if (!f.expect) throw new TypeError(f.id + ': missing expect.status');
  keys(f.expect, ['status', 'kind', 'issues', 'executions']);
  if (![200, 303, 409, 422].includes(f.expect.status))
    throw new TypeError(f.id + ': unsupported expected status');
  if (f.expect.executions !== undefined && (!Number.isSafeInteger(f.expect.executions) || f.expect.executions < 0))
    throw new TypeError(f.id + ': expect.executions must be a nonnegative integer');
  if (f.expect.kind !== undefined && !['json', 'html', 'redirect', 'error'].includes(f.expect.kind))
    throw new TypeError(f.id + ': expect.kind must be json, html, redirect or error');
  if (f.expect.issues !== undefined && !Array.isArray(f.expect.issues))
    throw new TypeError(f.id + ': expected issues array');
  if (plan.action.patch) {
    if (f.entries !== undefined || !text(f.revision) || !text(f.snapshot?.revision) ||
        !Array.isArray(f.changes) || !f.changes.length)
      throw new TypeError(f.id + ': patch requires snapshot, revision and changes without entries');
    keys(f.snapshot, ['revision', 'entries']);
  } else if (f.snapshot !== undefined || f.changes !== undefined || f.revision !== undefined)
    throw new TypeError(f.id + ': patch inputs require a patch action');
  const entries = plan.action.patch ? f.snapshot?.entries : f.entries;
  if (!Array.isArray(entries)) throw new TypeError(f.id + ': expected entries array');
  for (const entry of entries) {
    keys(entry, ['key', 'value']);
    if (!text(entry.key) || entry.key.startsWith('_bc_') || typeof entry.value !== 'string')
      throw new TypeError(f.id + ': expected business text entries');
  }
  // A stale revision masks malformed operations in the router. Check that the
  // same fixture could apply to its stated snapshot before accepting a 409.
  if (f.expect.status === 409) {
    if (!f.snapshot || f.snapshot.revision === f.revision)
      throw new TypeError(f.id + ': expected a patch with a stale revision');
    applyPatch(plan, f.snapshot, f.snapshot.revision, f.changes!);
  }
}

async function request(graph: Graph, f: RequestCheck) {
  const plan = graph.plans[f.action]!;
  const origin = 'https://fixture.invalid';
  const body = new URLSearchParams({ _bc_csrf: 'fixture' });
  if (plan.action.requestKey) body.append('_bc_request', 'fixture-request-key');
  if (plan.action.patch) {
    body.append('_bc_revision', f.revision!);
    body.append('_bc_patch', JSON.stringify(patchEnvelope(plan, f.revision!, f.changes!)));
  } else {
    for (const entry of f.entries!) body.append(entry.key, entry.value);
  }
  let executions = 0;
  let errored = false;
  let issues: readonly Issue[] = [];
  // Scope both graph views to the selected action so unrelated hooks are never required.
  const plans = { [plan.id]: plan };
  const handle = createRouter({ ...graph, plans, wire: { ...graph.wire, plans } }, {
    allowedOrigins: [origin],
    authenticate: () => ({ id: 'fixture' }),
    csrfToken: () => 'fixture',
    authorize: () => true,
    receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'fixture' },
    snapshot: () => snapshot(plan, f.snapshot!.revision, f.snapshot!.entries),
    execute: () => {
      executions++;
      return f.output === undefined ? {} : f.output;
    },
    success: () => ({ location: '/success' }),
    invalid: errors => {
      issues = errors;
      return 'Invalid form';
    },
    onError: () => { errored = true; },
  });
  const response = await handle(new Request(origin + plan.url, {
    method: 'POST', body, headers: { origin, accept: f.html ? 'text/html' : MEDIA },
  }));
  const status = response.status;
  const media = response.headers.get('content-type')?.split(';')[0];
  const kind = status === 303 ? 'redirect' : media === MEDIA ? 'json' : media === 'text/html' ? 'html' : 'error';
  if (kind === 'json') {
    const result = await readResult(response, browserTarget(graph, f.action), origin);
    if (result.status === 'invalid') issues = result.issues;
  }
  const conflict = response.headers.get('TypeHTML-Conflict');
  const actual = { status, kind, issues, executions, ...(conflict && { conflict }) };
  const expected = f.expect;
  const success = expected.status === 200 || expected.status === 303;
  const matches = !errored && status === expected.status &&
    executions === (expected.executions ?? (success ? 1 : 0)) &&
    (expected.kind === undefined || expected.kind === kind) &&
    (expected.issues === undefined || await hash(issues) === await hash(expected.issues)) &&
    (status !== 422 || issues.length > 0) &&
    (status === 409 ? conflict === 'REVISION_CONFLICT'
      : f.html ? kind === (success ? 'redirect' : 'html') : kind === 'json');
  return { matches, actual };
}

function checkpoints(value: unknown): asserts value is Record<string, Checkpoint> {
  keys(value);
  for (const prior of Object.values(value as Record<string, Checkpoint>)) {
    keys(prior, ['format', 'passed']);
    if (prior.format !== 'typehtml-verify-checkpoint/3') throw new TypeError('expected v3 checkpoint');
    keys(prior.passed);
    if (!Object.values(prior.passed).every(text)) throw new TypeError('invalid checkpoint key');
  }
}

export async function inspectWorkspace(input: unknown, environment: string, previous: unknown = {}, concurrency = 1) {
  if (!text(environment)) throw new TypeError('expected verification environment');
  checkpoints(previous);
  const projects = [];
  const next: Record<string, Checkpoint> = Object.create(null);
  for (const project of workspaceProjects(input as Workspace, 'typehtml-verify/7')) {
    if (!text(project.id)) throw new TypeError('expected project ID');
    const graph = await defineForm(project.definition);
    const fixtures = new Map<string, Fixture>();
    const diagnostics = new Map<string, unknown>();
    const checks = await Promise.all(project.checks.map(async (f, index) => {
      if (!f || !text(f.id)) throw new TypeError(project.id + '.checks[' + index + ']: expected check ID');
      const label = project.id + '/' + f.id;
      if (fixtures.has(f.id)) throw new TypeError(project.id + ': duplicate check ID ' + f.id);
      if (!text(f.action) || !graph.plans[f.action]) throw new TypeError(label + ': unknown or missing action');
      fixtures.set(f.id, f);
      if (f.kind === 'template') {
        keys(f, ['id', 'kind', 'action', 'html']);
        if (!text(f.html)) throw new TypeError(f.id + ': missing HTML');
      } else if (f.kind === 'request') validateRequest(f, graph.plans[f.action]!);
      else throw new TypeError(label + ': expected template or request check');
      return { id: f.id, action: f.action, kind: f.kind === 'template' ? 'template' as const : 'scenario' as const,
        source: await hash(['v3-isolated/1', f]) };
    }));
    const { checkpoint, ...result } = await verify(graph, checks, environment, async check => {
      const f = fixtures.get(check.id)!;
      const plan = graph.plans[f.action]!;
      if (f.kind === 'template') {
        const report = await explainHtml(graph, f.html);
        if (!report.problems.length && report.actions.length === 1 && report.actions[0] === plan.digest) return true;
        diagnostics.set(f.id, { reason: 'expected one matching action and no HTML problems', issues: report.diagnostics });
        return false;
      }
      const missing = missingBindings(graph.wire, {}, f.action);
      if (missing.length || plan.multipart || plan.action.from) {
        diagnostics.set(f.id, { reason: 'requires host bindings, files or step state', missing });
        return 'unsupported';
      }
      try {
        const { matches, actual } = await request(graph, f);
        if (!matches) diagnostics.set(f.id, { action: f.action, expected: f.expect, actual });
        return matches;
      } catch (error) {
        diagnostics.set(f.id, { reason: error instanceof Error ? error.message : 'request fixture error' });
        return 'error';
      }
    }, previous[project.id], { concurrency });
    next[project.id] = checkpoint;
    projects.push({ id: project.id, ...result,
      diagnostics: Object.fromEntries(result.failed.map(id => [id, diagnostics.get(id)])),
    });
  }
  return { projects, checkpoints: next, passed: projects.every(p => !p.failed.length),
    coverage: 'offline HTML and isolated v3 requests only' };
}
