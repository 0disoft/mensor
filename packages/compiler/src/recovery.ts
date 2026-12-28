import {
  actionRegistryKey, validateRecoveryV1, type RecoveryV1, type RouteProvider,
} from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { compareText } from "./paths.js";
import { activeOwners, fingerprint, readRevision, strict, type Revision } from "./revision.js";
import { orderedComponents } from "./rollout-graph.js";
import { compareSubmission, pageSubmissions, type Submission } from "./submission-domain.js";
import type { PageCause } from "./partial-manifest.js";

type State = Map<string, RouteProvider | null>;
type Exposure = { page: RouteProvider; opened: number | "history"; form: Submission; expected: string | undefined };
interface Finding {
  reason: string;
  step: number;
  page?: RouteProvider;
  opened?: Exposure["opened"];
  formId?: string | null;
  field?: string | null;
  route?: string;
  provider?: string | null;
  expected?: string | null;
  actual?: string | null;
  group?: readonly string[];
}

export interface RecoveryReport {
  schemaVersion: 1;
  kind: "recovery-check";
  contextId: string;
  orderId: string;
  status: "passed" | "failed" | "manual";
  conflict: Finding | null;
  findings: Finding[];
  groups: string[][];
  checked: { step: number; activePages: number }[];
  unchecked: { from: number; through: number } | null;
  manualChecks: readonly string[];
}

function indexRelease(revision: Revision) {
  const { ledger, marker, manifest, full, id } = revision;
  const owners = activeOwners(ledger.at(-1)!);
  for (const action of manifest.actions) {
    if (owners.get(actionRegistryKey(action.key)) !== action.id) throw new Error("Inconsistent recovery provider.");
  }
  return { id, parent: marker.parent, inventory: marker.inventoryId, depth: ledger.length,
    ledger: fingerprint(ledger), prefix: fingerprint(ledger.slice(0,-1)),
    pages: new Map(manifest.pages.map(p => ["GET " + p.path, p])),
    actions: new Map(manifest.actions.map(a => ["POST " + a.path, a])),
    expected: new Map(full.actions.map(a => [a.path, a.id])),
    inventoryRoutes: [...full.pages.map(p => "GET " + p.path), ...full.actions.map(a => "POST " + a.path)] };
}
type Source = ReturnType<typeof indexRelease>;

function checkAncestry(sources: Map<string, Source>, findings: Finding[]) {
  // Several selections of one inventory can occupy the same generation.
  const generations = new Map<number, Source>();
  for (const item of sources.values()) {
    const peer = generations.get(item.depth);
    if (peer && (peer.inventory !== item.inventory || peer.ledger !== item.ledger)) {
      findings.push({ step: 0, reason: "unresolved-branch", provider: item.id });
    }
    generations.set(item.depth,item);
  }
  const first = Math.min(...generations.keys());
  for (const item of sources.values()) {
    if (item.depth === first) continue;
    const parent = item.parent && sources.get(item.parent);
    if (!parent) findings.push({ step: 0, reason: "missing-parent", provider: item.id });
    else if (item.prefix !== parent.ledger) throw new Error("Recovery ledger does not extend its pinned parent.");
  }
}

function recoveryGroups(changed: string[], atomic: RecoveryV1["atomic"], start: State, target: State) {
  const edges: [string,string][] = [];
  const vertices = new Set(changed);
  for (const group of atomic) {
    if (new Set(group).size !== group.length || group.some(route => !vertices.has(route))) {
      throw new Error("Atomic groups must name distinct changed routes.");
    }
    for (const route of group.slice(1)) edges.push([group[0]!,route],[route,group[0]!]);
  }
  // A swap of two registrations must not briefly register an ID twice.
  const prior = new Map<string,string>();
  for (const route of changed) {
    const id = start.get(route)?.action;
    if (id) prior.set(id,route);
  }
  for (const route of changed) {
    const id = target.get(route)?.action;
    const old = id && prior.get(id);
    if (old && old !== route) edges.push([old,route]);
  }
  return orderedComponents(changed,edges);
}

function simulate(data: RecoveryV1, sources: Map<string, Source>, findings: Finding[]): RecoveryReport {
  checkAncestry(sources,findings);
  if (!data.history.known) findings.push({ step: 0, reason: "unknown-history" });
  const universe = new Set<string>();
  for (const source of sources.values()) for (const route of source.inventoryRoutes) universe.add(route);
  function validate(row: RouteProvider) {
    const source = sources.get(row.provider);
    if (!source) throw new Error("Provider must refer to a pinned release.");
    if (row.route.startsWith("GET ") ? row.action !== null || !source.pages.has(row.route) :
        !row.action || source.actions.get(row.route)?.id !== row.action) {
      throw new Error("Route or persistent action is not offered by its selected provider.");
    }
    return source;
  }
  function state(which: "start" | "target") {
    const rows: State = new Map();
    for (const row of data[which]) {
      validate(row);
      if (rows.has(row.route)) throw new Error("A route cannot have two providers in one state.");
      rows.set(row.route,row);
    }
    for (const route of data.absent[which]) {
      if (!universe.has(route) || rows.has(route)) throw new Error("Invalid or contradictory absent route.");
      rows.set(route,null);
    }
    for (const route of universe) {
      if (!rows.has(route)) findings.push({step:0,reason:"unknown-" + which,route});
    }
    return rows;
  }
  const start = state("start"), target = state("target");
  const changed = [...universe].filter(route => start.get(route)?.provider !== target.get(route)?.provider).sort(compareText);
  const positions = new Map<string,number>();
  for (const [i,group] of data.steps.entries()) for (const route of group) {
    if (!universe.has(route) || positions.has(route) ||
        (start.has(route) && target.has(route) && start.get(route)?.provider === target.get(route)?.provider)) {
      throw new Error("Schedule only changed routes, each exactly once.");
    }
    positions.set(route,i+1);
  }
  if (changed.some(r => !positions.has(r) && start.has(r) && target.has(r))) {
    throw new Error("Every changed route must appear in the proposed recovery steps.");
  }
  const groups = recoveryGroups(changed,data.atomic,start,target);
  const split = new Map<number,string[]>();
  for (const group of groups) {
    const steps = new Set(group.map(r => positions.get(r)));
    if (steps.size > 1 && !steps.has(undefined)) split.set(Math.min(...group.map(r => positions.get(r)!)),group);
  }
  const { steps, ...context } = data;
  const checked: RecoveryReport["checked"] = [];
  function finish(conflict: Finding | null): RecoveryReport {
    const from = checked.length;
    return { schemaVersion:1, kind:"recovery-check", contextId:fingerprint(context), orderId:fingerprint(steps),
      status:conflict ? "failed" : findings.length ? "manual" : "passed", conflict, findings, groups, checked,
      unchecked:from <= steps.length ? {from,through:steps.length} : null,
      manualChecks:["traffic","atomic-route-switch","guards","external-state","database","sessions"] };
  }

  const current = new Map(start);
  const active = new Set<string>();
  const byPost = new Map<string,Exposure[]>();
  function expose(row: RouteProvider, opened: Exposure["opened"], pending: Set<Exposure>) {
    const source = validate(row);
    const page = source.pages.get(row.route);
    if (!page) throw new Error("Retained history must refer to GET pages.");
    const key = JSON.stringify([row.provider,row.route]);
    if (active.has(key)) return;
    active.add(key);
    const causes: PageCause[] = [];
    const forms = pageSubmissions(page,causes);
    if (!forms) findings.push({step:opened === "history" ? 0 : opened, page:row,opened,
      reason:causes[0]?.code ?? "unknown-form",formId:causes[0]?.formId ?? null});
    for (const form of forms ?? []) {
      const exposure = {page:row, opened, form, expected:source.expected.get(form.path)};
      const route = "POST " + form.path;
      if (!byPost.has(route)) byPost.set(route,[]);
      byPost.get(route)!.push(exposure);
      pending.add(exposure);
    }
  }
  const registered = new Map<string,string>();
  for (let step=0;step<=steps.length;step++) {
    const broken = split.get(step);
    if (broken) return finish({reason:"split-atomic-group",step,group:broken});
    const routes = step === 0 ? [...current.keys()] : steps[step-1]!;
    const pending = new Set<Exposure>();
    if (step === 0) {
      for (const row of data.history.active) expose(row,"history",pending);
    } else {
      // Apply a group simultaneously, before examining any newly visible page.
      for (const route of routes) {
        const old = current.get(route);
        if (old?.action) registered.delete(old.action);
        if (target.has(route)) current.set(route,target.get(route)!);
        else current.delete(route);
      }
    }
    for (const route of routes) {
      const row = current.get(route);
      if (row?.action) {
        const other = registered.get(row.action);
        if (other) return finish({reason:"duplicate-action",step,route,provider:row.provider,actual:row.action,group:[other,route]});
        registered.set(row.action,route);
      }
      if (row && route.startsWith("GET ")) expose(row,step,pending);
      if (step > 0 && route.startsWith("POST ")) for (const item of byPost.get(route) ?? []) pending.add(item);
    }
    // A previous verdict is unchanged unless its POST moved or the page is new.
    checked.push({step,activePages:active.size});
    for (const {page,opened,form,expected} of pending) {
      const route = "POST " + form.path;
      const owner = current.get(route);
      const action = owner ? sources.get(owner.provider)!.actions.get(route) : undefined;
      const issues = owner === undefined ? [{code:"unknown-post" as const,field:undefined}] :
        compareSubmission(form,expected,action);
      for (const issue of issues) {
        const finding = {step,page,opened,formId:form.formId,route,provider:owner?.provider ?? null,
          expected:expected ?? null,actual:action?.id ?? null,reason:issue.code,field:issue.field ?? null};
        if (!issue.code.startsWith("unknown")) return finish(finding);
        findings.push(finding);
      }
    }
  }
  if (!byPost.size) findings.push({step:0,reason:active.size ? "no-submissions" : "no-pages"});
  return finish(null);
}

export async function checkRecovery(rootPath: string, file: string): Promise<RecoveryReport> {
  const root = await assertProjectRoot(rootPath);
  const data = strict(await readProjectFile(root,file,4 * 1024 * 1024));
  if (!validateRecoveryV1(data)) throw new Error("Expected recovery v1 with pinned providers, history and recovery steps.");
  const sources = new Map<string, Source>();
  let remaining = 128 * 1024 * 1024;
  for (const ref of data.revisions) {
    if (sources.has(ref.id)) throw new Error("Duplicate recovery revision.");
    const revision = await readRevision(root,ref.directory,ref.id);
    for (const text of Object.values(revision.files)) remaining -= Buffer.byteLength(text);
    if (remaining < 0) throw new Error("Recovery evidence exceeds 128 MiB.");
    sources.set(ref.id,indexRelease(revision));
  }
  return simulate(data,sources,[]);
}
