import { actionRegistryKey, type ActionKey, type ContractResult } from "@0disoft/mensor-contract";
import { compareParsedDeployments, type DeploymentExplanation } from "./compatibility.js";
import { validateRevisions, type RolloutInputs, type ValidatedRevisions } from "./deployment-revisions.js";
import { traceParsedImpact } from "./impact.js";
import { compareText } from "./paths.js";
import { orderedComponents } from "./rollout-graph.js";

export type { RolloutInputs } from "./deployment-revisions.js";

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

export function planRollout(inputs: RolloutInputs, notes?: DeploymentExplanation[]): ContractResult<RolloutPlan> {
  const revisions = validateRevisions(inputs);
  if (!revisions.ok) return revisions;
  return planValidatedRollout(inputs, revisions.value, notes);
}

export function planValidatedRollout(inputs: RolloutInputs, revisions: ValidatedRevisions,
  notes?: DeploymentExplanation[], inspect?: typeof import("./submission-domain.js").pageSubmissions): ContractResult<RolloutPlan> {
  const { baseline, current, baselineIndex, currentIndex, before, after } = revisions;
  const impact = traceParsedImpact(baselineIndex, currentIndex,
    inputs.renames === undefined ? {} : { renames: inputs.renames });
  if (!impact.ok) return impact;
  const matrix = compareParsedDeployments(
    { manifest: baseline, text: inputs.baseline },
    { manifest: current, text: inputs.current },
    inputs.renames, notes, inspect,
  );
  if (!matrix.ok) return matrix;

  const findings = new Set<string>();
  const changed = new Set<string>();
  const deployed = new Set([...baseline.actions, ...current.actions].map(a => a.id));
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
  const priorPaths = new Map(baseline.actions.map(a => [a.id, a.path]));
  for (const action of current.actions) {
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
  return { ok: true, value: plan };
}
