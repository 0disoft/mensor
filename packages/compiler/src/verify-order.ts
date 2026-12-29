import { parseJsonc, type ContractResult } from "@0disoft/mensor-contract";
import type { DeploymentExplanation } from "./compatibility.js";
import { planRollout, type RolloutConstraint, type RolloutInputs, type RolloutPlan } from "./rollout.js";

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

function parseOrder(text: string, plan: VerificationContext): ContractResult<RolloutOrder> {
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
  const { groups } = plan;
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

export interface PreparedRolloutVerification {
  readonly verify: (orderText: string) => ContractResult<RolloutVerification>;
}

type Checks = ReadonlyMap<string, readonly RolloutConstraint[]>;
interface VerificationContext extends Bindings {
  readonly status: RolloutPlan["status"];
  readonly groups: ReadonlyMap<string, readonly string[]>;
  readonly checks: Readonly<Record<Direction, Checks>>;
  readonly findings: readonly string[];
  readonly manualChecks: readonly string[];
}

// A planned rollout already has one constraint for each failing mixed
// submission, in matrix order, followed by key moves. Reverse every edge
// for rollback without retaining the forms or the compatibility matrix.
function indexChecks(plan: RolloutPlan, direction: Direction): Checks {
  const checks = new Map<string, RolloutConstraint[]>();
  if (plan.status !== "planned") return checks;
  for (const edge of plan.constraints) {
    const rule = direction === "forward" ? edge : { ...edge, first: edge.then, then: edge.first };
    const existing = checks.get(rule.then);
    if (existing) existing.push(rule);
    else checks.set(rule.then, [rule]);
  }
  return checks;
}

function firstConflict(order: RolloutOrder, checks: VerificationContext["checks"]): RolloutConflict | null {
  for (const direction of directions) {
    const switched = new Set<string>();
    for (const [i, group] of order[direction].entries()) {
      for (const route of group) switched.add(route);
      for (const route of group) {
        for (const rule of checks[direction].get(route) ?? []) {
          if (!switched.has(rule.first)) {
            return { direction, step: i + 1, ...rule, reasons: [...rule.reasons] };
          }
        }
      }
    }
  }
  return null;
}

function verifyCandidate(context: VerificationContext, text: string): ContractResult<RolloutVerification> {
  const order = parseOrder(text, context);
  if (!order.ok) return order;
  const { baseline, current, baselineIndex, currentIndex, status, findings, manualChecks } = context;
  const conflict = status === "planned" ? firstConflict(order.value, context.checks) : null;
  return { ok: true, value: {
    schemaVersion: 1, kind: "rollout-order-verification", baseline, current, baselineIndex, currentIndex,
    status: status === "planned" ? conflict ? "conflict" : "verified" : status,
    conflict, findings: [...findings], manualChecks: [...manualChecks],
  } };
}

function verifier(context: VerificationContext): PreparedRolloutVerification {
  return { verify: text => verifyCandidate(context, text) };
}

export function prepareRolloutVerification(
  inputs: RolloutInputs, notes?: DeploymentExplanation[],
): ContractResult<PreparedRolloutVerification> {
  const result = prepareOrderAnalysis(inputs, notes);
  return result.ok ? { ok: true, value: result.value.verifier } : result;
}

export function prepareOrderAnalysis(inputs: RolloutInputs, notes?: DeploymentExplanation[]) {
  const result = planRollout(inputs, notes);
  if (!result.ok) return result;
  return { ok: true as const, value: preparePlannedOrder(result.value) };
}

export function preparePlannedOrder(plan: RolloutPlan) {
  const { baseline, current, baselineIndex, currentIndex, status, findings, manualChecks } = plan;
  const prepared = verifier({
    baseline, current, baselineIndex, currentIndex, status, findings, manualChecks,
    groups: new Map(plan.forward.map(group => [JSON.stringify(group), group])),
    checks: { forward: indexChecks(plan, "forward"), rollback: indexChecks(plan, "rollback") },
  });
  return { common: { baseline, current, baselineIndex, currentIndex, findings, manualChecks }, verifier: prepared };
}

export function verifyRolloutOrder(inputs: RolloutInputs, text: string, notes?: DeploymentExplanation[]): ContractResult<RolloutVerification> {
  const prepared = prepareRolloutVerification(inputs, notes);
  return prepared.ok ? prepared.value.verify(text) : prepared;
}
