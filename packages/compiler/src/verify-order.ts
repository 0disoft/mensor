import { parseJsonc, type ContractResult } from "@0disoft/mensor-contract";
import type { CompatibilityReport, DeploymentExplanation } from "./compatibility.js";
import { analyzeRollout, type RolloutConstraint, type RolloutInputs, type RolloutPlan } from "./rollout.js";

const bindings = ["baseline", "current", "baselineIndex", "currentIndex"] as const;
const directions = ["forward", "rollback"] as const;
const orderFields = ["schemaVersion", ...bindings, ...directions] as const;
type Direction = typeof directions[number];
type Bindings = Pick<RolloutPlan, typeof bindings[number]>;

export interface RolloutOrder extends Bindings {
  readonly schemaVersion: 1;
  readonly forward: RolloutPlan["forward"];
  readonly rollback: RolloutPlan["rollback"];
}

export interface RolloutConflict extends RolloutConstraint {
  readonly direction: Direction;
  readonly step: number;
}

export interface RolloutVerification extends Bindings {
  readonly schemaVersion: 1;
  readonly kind: "rollout-order-verification";
  readonly status: "verified" | "conflict" | "manual" | "blocked";
  readonly conflict: RolloutConflict | null;
  readonly findings: readonly string[];
  readonly manualChecks: readonly string[];
}

export function serializeRolloutOrder(plan: RolloutPlan): string | undefined {
  if (plan.status !== "planned") return undefined;
  return JSON.stringify(plan, [...orderFields], 2) + "\n";
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

function parseOrder(text: string, plan: RolloutPlan): ContractResult<RolloutOrder> {
  const parsed = parseJsonc(text);
  if (!parsed.ok) return { ok: false, issues: parsed.issues.map(issue => ({
    ...issue, message: "Invalid rollout order JSON. " + issue.message,
  })) };
  try {
    JSON.parse(text);
  } catch {
    return invalid("Supply a strict JSON order without comments.");
  }
  const value = parsed.value;
  if (!value || typeof value !== "object" || !("schemaVersion" in value) || value["schemaVersion"] !== 1) {
    return invalid("Expected a rollout order object with schemaVersion 1.");
  }
  for (const field of orderFields) {
    if (!Object.hasOwn(value, field)) return invalid("Rollout order is missing " + field + ".");
  }
  if (Object.keys(value).length !== orderFields.length) {
    return invalid("Supply only " + orderFields.join(", ") + ". Save the proposed order separately from the full plan.");
  }
  for (const key of bindings) {
    if (value[key] !== plan[key]) return invalid("Order " + key + " does not match the recomputed plan.");
  }
  const document = value;
  const groups = new Map(plan.forward.map(group => [JSON.stringify(group), group]));
  function permutation(direction: Direction): ContractResult<RolloutPlan["forward"]> {
    const candidate = document[direction];
    if (!Array.isArray(candidate)) return invalid("Expected an array for " + direction + ".");
    if (plan.status !== "planned" && candidate.length) {
      return invalid("The recomputed plan is " + plan.status + ". Resolve its findings before proposing steps.");
    }
    const remaining = new Map(groups);
    const ordered = [];
    for (const [i, item] of candidate.entries()) {
      const key = JSON.stringify(item);
      const group = remaining.get(key);
      if (!group) {
        const step = direction + " step " + (i + 1);
        if (groups.has(key)) return invalid(step + " repeats a group. Schedule each group exactly once.");
        return invalid(step + " does not match a planned group. Copy the whole group in its original member order.");
      }
      remaining.delete(key);
      ordered.push(group);
    }
    if (remaining.size) return invalid(direction + " is missing " + remaining.size + " rollout group(s).");
    return { ok: true, value: ordered };
  }
  const forward = permutation("forward");
  if (!forward.ok) return forward;
  const rollback = permutation("rollback");
  if (!rollback.ok) return rollback;
  const { baseline, current, baselineIndex, currentIndex } = plan;
  return { ok: true, value: { schemaVersion: 1, baseline, current, baselineIndex, currentIndex,
    forward: forward.value, rollback: rollback.value } };
}

function firstConflict(order: RolloutOrder, plan: RolloutPlan, matrix: CompatibilityReport): RolloutConflict | null {
  for (const direction of directions) {
    const forward = direction === "forward";
    const switched = new Set<string>();
    const revision = (route: string) => switched.has(route) === forward ? "current" : "baseline";
    const checks = new Map<string, (() => RolloutConstraint | undefined)[]>();
    function onSwitch(route: string, check: () => RolloutConstraint | undefined) {
      const list = checks.get(route) ?? [];
      list.push(check);
      checks.set(route, list);
    }
    // A passing endpoint can enter an incompatible pair only when one side
    // switches to the destination revision. Index that transition once.
    for (const pair of matrix.pairs) {
      for (const form of pair.forms) {
        if (form.status === "compatible") continue;
        const page = "GET " + form.page, post = "POST " + form.path;
        const pageMoves = pair.pageRevision === (forward ? "current" : "baseline");
        const first = pageMoves ? post : page, then = pageMoves ? page : post;
        onSwitch(then, () => revision(page) === pair.pageRevision && revision(post) === pair.serverRevision
          ? { first, then, formId: form.formId, reasons: form.issues.map(issue => issue.code) } : undefined);
      }
    }
    for (const edge of plan.constraints) {
      const first = forward ? edge.first : edge.then, then = forward ? edge.then : edge.first;
      onSwitch(then, () => switched.has(first) ? undefined : { ...edge, first, then });
    }
    for (const [i, group] of order[direction].entries()) {
      for (const route of group) switched.add(route);
      for (const route of group) {
        for (const check of checks.get(route) ?? []) {
          const conflict = check();
          if (conflict) return { direction, step: i + 1, ...conflict };
        }
      }
    }
  }
  return null;
}

export function verifyRolloutOrder(inputs: RolloutInputs, text: string, notes?: DeploymentExplanation[]): ContractResult<RolloutVerification> {
  const analysis = analyzeRollout(inputs, notes);
  if (!analysis.ok) return analysis;
  const { plan, matrix } = analysis.value;
  const order = parseOrder(text, plan);
  if (!order.ok) return order;
  const { baseline, current, baselineIndex, currentIndex, findings, manualChecks } = plan;
  const conflict = plan.status === "planned" ? firstConflict(order.value, plan, matrix) : null;
  return { ok: true, value: {
    schemaVersion: 1, kind: "rollout-order-verification", baseline, current, baselineIndex, currentIndex,
    status: plan.status === "planned" ? conflict ? "conflict" : "verified" : plan.status,
    conflict, findings, manualChecks,
  } };
}
