import { compareText } from "./compare.js";
import { parseJsonc } from "./jsonc.js";
import { actionRegistryKey, checkOutputValue } from "./next.js";
import type { ActionKey, DiagnosticReportV3, RouteScope } from "./next.js";
import { validateEvidenceComparison, validateActionRenames, validateEvidenceSnapshot, schemaIssues } from "./schemas.js";
import type { BoundaryContract, ContractResult, FileRoleContract, OwnershipRuleContract } from "./types.js";
import { parseAndValidate } from "./validate.js";

export interface EvidenceTarget {
  readonly key: ActionKey;
  readonly handlerExport: string;
  readonly formId: string;
  readonly documentPath: string | null;
  readonly page: boolean;
}

export interface EvidenceSnapshot {
  readonly schemaVersion: 1;
  readonly report: DiagnosticReportV3;
  readonly targets: readonly EvidenceTarget[];
  readonly scope: {
    readonly routeSources: readonly RouteScope[];
    readonly formIndexEvidence: readonly string[];
    readonly boundaries: readonly BoundaryContract[];
    readonly ownershipRules: readonly OwnershipRuleContract[];
    readonly fileRoles: readonly FileRoleContract[];
  };
}

export interface ActionRenames {
  readonly schemaVersion: 1;
  readonly renames: readonly { readonly from: ActionKey; readonly to: ActionKey }[];
}

export interface EvidenceChange {
  readonly kind: "removed" | "added" | "renamed" | "target_changed" | "weakened"
    | "deployment_changed" | "scope_removed" | "scope_added" | "basis_changed";
  readonly key: ActionKey | null;
  readonly field: string;
  readonly before: string | null;
  readonly after: string | null;
}

export interface EvidenceComparison {
  readonly schemaVersion: 1;
  readonly coverage: "report" | "snapshot";
  readonly analyzerVersion: string;
  readonly baselineId: string;
  readonly currentId: string;
  readonly currentStatus: DiagnosticReportV3["status"];
  readonly status: "passed" | "regressed" | "unverified";
  readonly changes: readonly EvidenceChange[];
}

function verdict(current: EvidenceComparison["currentStatus"], changes: readonly EvidenceChange[]): EvidenceComparison["status"] {
  if (current === "unverified") return "unverified";
  if (current === "failed") return "regressed";
  return changes.some(c => !["added", "scope_added", "renamed"].includes(c.kind)) ? "regressed" : "passed";
}

export function parseEvidenceComparison(text: string): ContractResult<EvidenceComparison> {
  const parsed = parseAndValidate(text, validateEvidenceComparison);
  if (!parsed.ok) return parsed;
  const { currentStatus, changes, status } = parsed.value;
  if (verdict(currentStatus, changes) !== status || changes.some(c => c.before === c.after)) {
    return invalid("Comparison status and changes disagree.");
  }
  return parsed;
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

function byKey<T extends { readonly key: ActionKey }>(entries: readonly T[]): Map<string,T> {
  return new Map(entries.map(entry => [actionRegistryKey(entry.key), entry]));
}

export function parseActionRenames(text: string): ContractResult<ActionRenames> {
  const parsed = parseAndValidate(text, validateActionRenames);
  if (!parsed.ok) return parsed;
  const keys = new Set<string>();
  for (const { from, to } of parsed.value.renames) {
    for (const key of [actionRegistryKey(from), actionRegistryKey(to)]) {
      if (keys.has(key)) return invalid("Rename entries must be disjoint, one-to-one moves.");
      keys.add(key);
    }
  }
  return parsed;
}

export function parseEvidenceSnapshot(text: string): ContractResult<EvidenceSnapshot> {
  const parsed = parseJsonc(text);
  return parsed.ok ? checkSnapshotValue(parsed.value) : parsed;
}

// Internal callers already parsed the JSON tree, but still need every
// snapshot schema check and cross-reference check in the public parser.
export function checkSnapshotValue(snapshot: unknown): ContractResult<EvidenceSnapshot> {
  if (!validateEvidenceSnapshot(snapshot)) return { ok: false, issues: schemaIssues(validateEvidenceSnapshot) };
  const { report, scope, targets } = snapshot;
  const checked = checkOutputValue(report);
  if (!checked.ok) return checked;
  const targetMap = byKey(targets);
  const files = new Set(scope.routeSources.map(s => s.file));
  if (targets.length !== report.actions.length || targetMap.size !== targets.length ||
      report.actions.some(a => !targetMap.has(actionRegistryKey(a.key)) || (a.registration && !files.has(a.registration.file))) ||
      (report.deployment === "external") !== (files.size > 0) ||
      targets.some(t => t.page && (!t.documentPath || report.deployment !== "manifest")) ||
      (scope.boundaries.length > 0) !== (report.inspection.moduleBoundaries.state === "checked") ||
      (scope.ownershipRules.length > 0) !== (report.inspection.ownership.state === "checked")) {
    return invalid("Snapshot targets and inspection scope must agree with the report.");
  }
  return { ok: true, value: snapshot };
}

interface Input {
  report: DiagnosticReportV3;
  snapshot?: EvidenceSnapshot;
}

function readInput(text: string): ContractResult<Input> {
  const parsed = parseJsonc(text);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  if (value && typeof value === "object" && "report" in value) {
    const snapshot = checkSnapshotValue(value);
    return snapshot.ok ? { ok: true, value: { report: snapshot.value.report, snapshot: snapshot.value } } : snapshot;
  }
  const report = checkOutputValue(value);
  if (!report.ok) return report;
  if (report.value.status === "error") return invalid("Comparison requires a completed check.");
  return { ok: true, value: { report: report.value } };
}

// Compare identities, not file hashes or line numbers. Reordering a set of
// roles, suffixes or source declarations must not trigger a scope deletion.
function scopeEntries(scope: EvidenceSnapshot["scope"]): Set<string> {
  const entries: unknown[][] = [
    ...scope.routeSources.map(s => ["routeSource", s.kind, s.file, s.receiver]),
    ...scope.formIndexEvidence.map(f => ["formIndexEvidence", f]),
    ...scope.fileRoles.map(r => ["fileRole", r.role, r.withinFeature]),
    ...scope.boundaries.map(b => ["boundary", b.id, b.mode, [...b.from].sort(), [...b.deny].sort()]),
    ...scope.ownershipRules.map(r => ["ownership", r.id, r.kind, r.withinFeature, [...r.suffixes].sort()]),
  ];
  return new Set(entries.map(entry => JSON.stringify(entry)));
}

/** Compare persisted inputs without reading or executing either application. */
export function compareEvidence(
  baselineText: string, currentText: string, renameText?: string,
): ContractResult<EvidenceComparison> {
  const left = readInput(baselineText);
  if (!left.ok) return left;
  const right = readInput(currentText);
  if (!right.ok) return right;
  const { report: baseline, snapshot: oldSnapshot } = left.value;
  const { report: current, snapshot: newSnapshot } = right.value;
  if (baseline.status !== "passed") return invalid("Baseline must be a passing check.");
  if (baseline.producer.version !== current.producer.version) {
    return invalid("Analyzer versions differ. Recheck both revisions with the same analyzer.");
  }
  if (Boolean(oldSnapshot) !== Boolean(newSnapshot)) return invalid("Cannot mix snapshots and raw reports.");
  const previous = byKey(baseline.actions);
  const next = byKey(current.actions);
  const oldTargets = byKey(oldSnapshot?.targets ?? []);
  const newTargets = byKey(newSnapshot?.targets ?? []);
  const moves = new Map<string,string>();
  const destinations = new Set<string>();
  if (renameText !== undefined) {
    const parsed = parseActionRenames(renameText);
    if (!parsed.ok) return parsed;
    for (const entry of parsed.value.renames) {
      const from = actionRegistryKey(entry.from);
      const to = actionRegistryKey(entry.to);
      if (!previous.has(from) || next.has(from) || !next.has(to) || previous.has(to)) {
        return invalid("Each approved rename must pair exactly one removed key with one new key.");
      }
      moves.set(from, to);
      destinations.add(to);
    }
  }
  const changes: EvidenceChange[] = [];
  function record(kind: EvidenceChange["kind"], key: ActionKey | null, field: string,
    before: string | null, after: string | null): void {
    if (before !== after) changes.push({ kind, key, field, before, after });
  }
  record("deployment_changed", null, "deployment", baseline.deployment, current.deployment);
  record("basis_changed", null, "forms", baseline.inspection.forms.basis, current.inspection.forms.basis);
  for (const domain of ["moduleBoundaries", "ownership", "routes"] as const) {
    const before = baseline.inspection[domain].state;
    const after = current.inspection[domain].state;
    record(after === "checked" ? "scope_added" : "scope_removed", null, domain, before, after);
  }
  if (oldSnapshot && newSnapshot) {
    const before = scopeEntries(oldSnapshot.scope);
    const after = scopeEntries(newSnapshot.scope);
    for (const item of [...before].sort()) if (!after.has(item)) record("scope_removed", null, "scope", item, null);
    for (const item of [...after].sort()) if (!before.has(item)) record("scope_added", null, "scope", null, item);
  }
  for (const id of [...previous.keys()].sort(compareText)) {
    const old = previous.get(id)!;
    const newId = moves.get(id) ?? id;
    const action = next.get(newId);
    if (!action) {
      record("removed", old.key, "key", id, null);
      continue;
    }
    const key = action.key;
    record("renamed", key, "key", id, newId);
    record("weakened", key, "state", old.state, action.state);
    if (action.reasons.includes("route.target_mismatch") && action.registration && action.call) {
      const call = action.call;
      const diagnostic = current.diagnostics.find(d => d.code === "route.target_mismatch" &&
        d.facts.actionId === key[1] && d.file === action.registration?.file &&
        d.range.start.line === call.start.line && d.range.start.character === call.start.character);
      if (diagnostic?.code === "route.target_mismatch") {
        record("target_changed", key, "call.target", diagnostic.facts.expected, diagnostic.facts.actual);
      }
    }
    record("target_changed", key, "path", old.path, action.path);
    record("target_changed", key, "handler.file", old.handler.file, action.handler.file);
    record("target_changed", key, "form.file", old.form.file, action.form.file);
    if (old.registration && action.registration) {
      record("target_changed", key, "registration.file", old.registration.file, action.registration.file);
    } else if (old.registration) {
      record("weakened", key, "registration", old.registration.file, null);
    }
    const a = oldTargets.get(id);
    const b = newTargets.get(newId);
    if (a && b) {
      for (const field of ["handlerExport", "formId", "documentPath"] as const) {
        record("target_changed", key, field, a[field], b[field]);
      }
      if (a.page !== b.page) {
        record(b.page ? "scope_added" : "scope_removed", key, "page", a.page ? a.documentPath : null, b.page ? b.documentPath : null);
      }
    }
  }
  for (const id of [...next.keys()].sort(compareText)) {
    if (!previous.has(id) && !destinations.has(id)) record("added", next.get(id)!.key, "key", null, id);
  }
  return { ok: true, value: {
    schemaVersion: 1, coverage: oldSnapshot ? "snapshot" : "report",
    analyzerVersion: current.producer.version, baselineId: baseline.analysisId, currentId: current.analysisId,
    currentStatus: current.status,
    status: verdict(current.status, changes),
    changes,
  } };
}
