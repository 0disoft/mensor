import type { FeatureContract, ContractResult } from "./types.js";
import { parseAndValidate, parseFeatureContract } from "./validate.js";
import { canonical, actionRegistryKey, parseCheckOutputV3, type CheckOutputV3,
  type RuntimeManifestV2, type DiagnosticReportV3 } from "./next.js";
import { canonicalRuntimeManifest, runtimeManifestSemanticIssues } from "./runtime-manifest.js";
import { checkSnapshotValue, type EvidenceSnapshot } from "./evidence.js";
import { checkImpactIndex, type ImpactIndex } from "./impact.js";
import { validateFeatureContractV2, validateRuntimeManifestV3, validateImpactIndexV2,
  validateEvidenceSnapshotV2, validateCheckOutputV4 } from "./schemas.js";

type Identified<T> = T & { readonly persistentId: string };
export type FeatureContractV2 = Omit<FeatureContract, "version" | "actions"> & {
  readonly version: 2;
  readonly actions: readonly Identified<FeatureContract["actions"][number]>[];
};
export type RuntimeManifestV3 = Omit<RuntimeManifestV2, "manifestVersion"> & { readonly manifestVersion: 3 };
export type DiagnosticReportV4 = Omit<DiagnosticReportV3, "schemaVersion" | "actions"> & {
  readonly schemaVersion: 4;
  readonly actions: readonly Identified<DiagnosticReportV3["actions"][number]>[];
};
export type CheckOutputV4 = DiagnosticReportV4 |
  (Omit<Exclude<CheckOutputV3, DiagnosticReportV3>, "schemaVersion"> & { readonly schemaVersion: 4 });
export type EvidenceSnapshotV2 = Omit<EvidenceSnapshot, "report" | "targets" | "schemaVersion"> & {
  readonly schemaVersion: 2;
  readonly report: DiagnosticReportV4;
  readonly inventoryDigest: string | null;
  readonly targets: readonly Identified<EvidenceSnapshot["targets"][number]>[];
};
export interface ImpactIndexV2 {
  readonly schemaVersion: 2;
  readonly snapshot: EvidenceSnapshotV2;
  readonly symbols: ImpactIndex["symbols"];
}

function invalid(): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message: "Duplicate or inconsistent persistent action identity." }] };
}

function unique(rows: readonly Identified<unknown>[]) {
  return new Set(rows.map(a => a.persistentId)).size === rows.length;
}

export function parseFeatureContractV2(text: string): ContractResult<FeatureContractV2> {
  const result = parseAndValidate(text, validateFeatureContractV2);
  if (!result.ok) return result;
  const { actions } = result.value;
  if (!unique(actions)) return invalid();
  const semantic = parseFeatureContract(JSON.stringify({ ...result.value, version: 1,
    actions: actions.map(({ persistentId, ...rest }) => rest) }));
  return semantic.ok ? result : semantic;
}

export function serializeRuntimeManifestV3(value: RuntimeManifestV3): string {
  if (!validateRuntimeManifestV3(value)) throw new TypeError("Invalid RuntimeManifest v3.");
  const base = { ...value, manifestVersion: 1 as const };
  const issues = runtimeManifestSemanticIssues(base);
  if (issues.length) throw new TypeError(issues[0]?.message);
  const keys = new Map(value.actions.map(a => [a.id, a.key]));
  if (keys.size !== value.actions.length || new Set([...keys.values()].map(actionRegistryKey)).size !== keys.size ||
      value.actions.some(a => a.handlerId !== a.id) ||
      value.pages.some(p => p.id !== JSON.stringify(["page", p.path]))) {
    throw new TypeError("Manifest requires unique persistent IDs, matching handlers and unique source keys.");
  }
  const data = canonicalRuntimeManifest(base);
  return JSON.stringify({ manifestVersion: 3, analysisId: value.analysisId, producer: data.producer,
    pages: data.pages, actions: data.actions.map(a => ({ key: keys.get(a.id), ...a })) }, null, 2) + "\n";
}

export function parseRuntimeManifestV3(text: string): ContractResult<RuntimeManifestV3> {
  return canonical(text, parseAndValidate(text, validateRuntimeManifestV3), serializeRuntimeManifestV3);
}

function projectReport(report: DiagnosticReportV4): DiagnosticReportV3 {
  return { ...report, schemaVersion: 3, actions: report.actions.map(({ persistentId, ...a }) => a) };
}

export function parseCheckOutputV4(text: string): ContractResult<CheckOutputV4> {
  const result = parseAndValidate(text, validateCheckOutputV4);
  if (!result.ok) return result;
  const report = result.value;
  if ("actions" in report && !unique(report.actions)) return invalid();
  const checked = parseCheckOutputV3(JSON.stringify("actions" in report ? projectReport(report) : { ...report, schemaVersion: 3 }));
  return checked.ok ? result : checked;
}

function projectSnapshot(snapshot: EvidenceSnapshotV2): EvidenceSnapshot {
  const { inventoryDigest, ...data } = snapshot;
  return { ...data, schemaVersion: 1, report: projectReport(snapshot.report),
    targets: snapshot.targets.map(({ persistentId, ...a }) => a) };
}

export function parseEvidenceSnapshotV2(text: string): ContractResult<EvidenceSnapshotV2> {
  const result = parseAndValidate(text, validateEvidenceSnapshotV2);
  if (!result.ok) return result;
  return checkIdentities(result.value);
}

function checkIdentities(value: EvidenceSnapshotV2): ContractResult<EvidenceSnapshotV2> {
  const { report, targets } = value;
  if ((report.status === "passed" && report.deployment === "manifest") !== (value.inventoryDigest !== null)) return invalid();
  const ids = new Map(report.actions.map(a => [a.persistentId, actionRegistryKey(a.key)]));
  if (!unique(report.actions) || !unique(targets) ||
      targets.some(t => ids.get(t.persistentId) !== actionRegistryKey(t.key))) return invalid();
  const checked = checkSnapshotValue(projectSnapshot(value));
  return checked.ok ? { ok: true, value } : checked;
}

export function parseImpactIndexV2(text: string): ContractResult<ImpactIndexV2> {
  const result = parseAndValidate(text, validateImpactIndexV2);
  if (!result.ok) return result;
  return checkIndex(result.value);
}

export function checkImpactIndexV2(value: unknown): ContractResult<ImpactIndexV2> {
  return validateImpactIndexV2(value) ? checkIndex(value) : invalid();
}

function checkIndex(value: ImpactIndexV2): ContractResult<ImpactIndexV2> {
  const snapshot = checkIdentities(value.snapshot);
  if (!snapshot.ok) return snapshot;
  const checked = checkImpactIndex({ ...value, schemaVersion: 1, snapshot: projectSnapshot(snapshot.value) });
  return checked.ok ? { ok: true, value } : checked;
}

export function isRuntimeManifestV3Shape(value: unknown): value is RuntimeManifestV3 {
  return validateRuntimeManifestV3(value);
}
