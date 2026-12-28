import {
  actionRegistryKey, parseImpactIndex, parseRuntimeManifestV2,
  type ActionKey, type ContractResult, type EvidenceSnapshot, type RuntimeManifestV2,
} from "@0disoft/mensor-contract";
import { compareParsedDeployments, type CompatibilityReport, type DeploymentExplanation } from "./compatibility.js";
import { createContentDigest } from "./form-index.js";
import { traceParsedImpact } from "./impact.js";
import { compareText } from "./paths.js";
import { inclusionIssue } from "./partial-manifest.js";
import { orderedComponents } from "./rollout-graph.js";

export interface RolloutInputs {
  readonly baseline: string;
  readonly current: string;
  readonly baselineIndex: string;
  readonly currentIndex: string;
  readonly renames?: string;
  readonly baselineInclusion?: string;
  readonly currentInclusion?: string;
}

export interface RolloutUnit {
  readonly route: string;
  readonly change: "add" | "replace" | "remove";
  readonly before: readonly ActionKey[];
  readonly after: readonly ActionKey[];
}

export interface RolloutConstraint {
  readonly first: string;
  readonly then: string;
  readonly formId: string | null;
  readonly reasons: readonly string[];
}

export interface RolloutPlan {
  readonly schemaVersion: 1;
  readonly status: "planned" | "manual" | "blocked";
  readonly baseline: string;
  readonly current: string;
  readonly baselineIndex: string;
  readonly currentIndex: string;
  readonly units: readonly RolloutUnit[];
  readonly constraints: readonly RolloutConstraint[];
  readonly forward: readonly (readonly string[])[];
  readonly rollback: readonly (readonly string[])[];
  readonly reversible: boolean | null;
  readonly findings: readonly string[];
  readonly manualChecks: readonly string[];
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

function deployment(manifest: RuntimeManifestV2, snapshot: EvidenceSnapshot) {
  const { report } = snapshot;
  if (report.status !== "passed" || report.deployment !== "manifest" ||
      manifest.analysisId !== report.analysisId || manifest.producer.version !== report.producer.version) return;
  const actions = new Map(report.actions.map(a => [actionRegistryKey(a.key), a]));
  const targets = new Map(snapshot.targets.map(t => [actionRegistryKey(t.key), t]));
  const pages = new Map(manifest.pages.map(p => [p.path, createContentDigest(p.html)]));
  const routes = new Map<string, { digest: string; keys: ActionKey[] }>();
  for (const [path, digest] of pages) routes.set("GET " + path, { digest, keys: [] });
  for (const action of manifest.actions) {
    const evidence = actions.get(action.id);
    const target = targets.get(action.id);
    if (!evidence || evidence.state !== "verified" || evidence.path !== action.path || !target) return;
    routes.set("POST " + action.path, { digest: createContentDigest(JSON.stringify(action)), keys: [action.key] });
    if (target.page && target.documentPath) {
      if (pages.get(target.documentPath) !== evidence.form.contentDigest) return;
      routes.get("GET " + target.documentPath)!.keys.push(action.key);
    }
  }
  if ([...routes.values()].some(r => !r.keys.length)) return;
  return routes;
}

export function planRollout(inputs: RolloutInputs, notes?: DeploymentExplanation[]): ContractResult<RolloutPlan> {
  const result = analyzeRollout(inputs, notes);
  return result.ok ? { ok: true, value: result.value.plan } : result;
}

export function analyzeRollout(inputs: RolloutInputs, notes?: DeploymentExplanation[]): ContractResult<{
  plan: RolloutPlan; matrix: CompatibilityReport;
}> {
  const left = parseRuntimeManifestV2(inputs.baseline);
  if (!left.ok) return left;
  const right = parseRuntimeManifestV2(inputs.current);
  if (!right.ok) return right;
  const oldIndex = parseImpactIndex(inputs.baselineIndex);
  if (!oldIndex.ok) return oldIndex;
  const newIndex = parseImpactIndex(inputs.currentIndex);
  if (!newIndex.ok) return newIndex;
  const before = deployment(left.value, oldIndex.value.snapshot);
  const after = deployment(right.value, newIndex.value.snapshot);
  if (!before || !after) return invalid("Each manifest must match its passing impact index, routes and page evidence.");
  for (const [side, record, text, manifest, snapshot] of [
    ["Baseline", inputs.baselineInclusion, inputs.baseline, left.value, oldIndex.value.snapshot],
    ["Current", inputs.currentInclusion, inputs.current, right.value, newIndex.value.snapshot],
  ] as const) {
    if (record === undefined) continue;
    const issue = inclusionIssue(record, text, manifest, snapshot);
    if (issue) return invalid(side + " inclusion.json is invalid. " + issue);
  }
  const impact = traceParsedImpact(oldIndex.value, newIndex.value,
    inputs.renames === undefined ? {} : { renames: inputs.renames });
  if (!impact.ok) return impact;
  const matrix = compareParsedDeployments(
    { manifest: left.value, text: inputs.baseline },
    { manifest: right.value, text: inputs.current },
    inputs.renames, notes,
  );
  if (!matrix.ok) return matrix;

  const findings = new Set<string>();
  const changed = new Set<string>();
  const deployed = new Set([...left.value.actions, ...right.value.actions].map(a => a.id));
  for (const item of impact.value.affected) {
    for (const side of [item.before, item.after]) {
      if (!side || !deployed.has(actionRegistryKey(side.key))) continue;
      if (side.certainty === "unknown") {
        const finding = "unknown-impact " + actionRegistryKey(side.key);
        if (!findings.has(finding)) notes?.push({ kind: "impact", key: side.key });
        findings.add(finding);
      }
      if (side.certainty === "direct" || item.reasons.some(r => r.includes("handler"))) {
        changed.add(actionRegistryKey(side.key));
      }
    }
  }

  // The symbol graph cannot see an HTML-only or codec-only edit. Include
  // those direct deltas only on routes bound to the two checked inventories.
  const units: RolloutUnit[] = [];
  for (const route of [...new Set([...before.keys(), ...after.keys()])].sort(compareText)) {
    const old = before.get(route), next = after.get(route);
    if (old?.digest === next?.digest &&
        !(route.startsWith("POST ") && old?.keys.some(k => changed.has(actionRegistryKey(k))))) continue;
    units.push({ route, change: !old ? "add" : !next ? "remove" : "replace",
      before: old?.keys ?? [], after: next?.keys ?? [] });
  }
  const routes = new Set(units.map(u => u.route));
  const constraints: RolloutConstraint[] = [];
  let blocked = false;
  function requireOrder(first: string, then: string, formId: string | null, reasons: string[]) {
    const resolved = routes.has(first) && routes.has(then);
    notes?.push({ kind: "order", first, then, formId, resolved });
    if (!resolved) {
      findings.add("unresolved-dependency " + JSON.stringify([first, then]));
      return;
    }
    constraints.push({ first, then, formId, reasons });
  }
  for (const pair of matrix.value.pairs) {
    for (const form of pair.forms) {
      const location = JSON.stringify([pair.pageRevision, pair.serverRevision, form.page, form.formId, form.path]);
      if (form.status === "unknown" || form.issues.some(i => i.code.startsWith("unknown"))) {
        findings.add("unknown-submission " + location);
      }
      if (form.status !== "incompatible") continue;
      if (pair.pageRevision === pair.serverRevision) {
        blocked = true;
        findings.add("invalid-release " + location);
        continue;
      }
      const page = "GET " + form.page, post = "POST " + form.path;
      const oldPage = pair.pageRevision === "baseline";
      requireOrder(oldPage ? page : post, oldPage ? post : page, form.formId, form.issues.map(i => i.code));
    }
  }
  // Moving a key must not leave two live registrations for the same id.
  const priorPaths = new Map(left.value.actions.map(a => [a.id, a.path]));
  for (const action of right.value.actions) {
    const prior = priorPaths.get(action.id);
    if (prior && prior !== action.path) requireOrder("POST " + prior, "POST " + action.path, null, ["key-move"]);
  }
  const status = blocked ? "blocked" : findings.size ? "manual" : "planned";
  const forward = status === "planned" ? orderedComponents([...routes], constraints.map(e => [e.first, e.then])) : [];
  const plan: RolloutPlan = {
    schemaVersion: 1, status, baseline: matrix.value.baseline, current: matrix.value.current,
    baselineIndex: impact.value.baselineId, currentIndex: impact.value.currentId,
    units, constraints, forward, rollback: [...forward].reverse(), reversible: status === "planned" ? true : null,
    findings: [...findings].sort(compareText),
    manualChecks: ["page-retention", "atomic-route-switch", "guards", "external-state", "database", "sessions"],
  };
  return { ok: true, value: { plan, matrix: matrix.value } };
}
