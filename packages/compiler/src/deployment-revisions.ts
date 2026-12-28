import {
  actionRegistryKey, parseImpactIndex, parseRuntimeManifestV2,
  type ActionKey, type ContractIssue, type ContractResult, type EvidenceSnapshot, type RuntimeManifestV2,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { inclusionIssue } from "./partial-manifest.js";

export interface RolloutInputs {
  readonly baseline: string;
  readonly current: string;
  readonly baselineIndex: string;
  readonly currentIndex: string;
  readonly renames?: string;
  readonly baselineInclusion?: string;
  readonly currentInclusion?: string;
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

export function deployment(manifest: RuntimeManifestV2, snapshot: EvidenceSnapshot) {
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

export function validateRevisions(inputs: RolloutInputs,
  onInvalid?: (role: string, issues: readonly ContractIssue[]) => ContractResult<never>) {
  const left = parseRuntimeManifestV2(inputs.baseline);
  if (!left.ok) return onInvalid?.("Baseline server manifest", left.issues) ?? left;
  const right = parseRuntimeManifestV2(inputs.current);
  if (!right.ok) return onInvalid?.("Current server manifest", right.issues) ?? right;
  const oldIndex = parseImpactIndex(inputs.baselineIndex);
  if (!oldIndex.ok) return onInvalid?.("Baseline impact index", oldIndex.issues) ?? oldIndex;
  const newIndex = parseImpactIndex(inputs.currentIndex);
  if (!newIndex.ok) return onInvalid?.("Current impact index", newIndex.issues) ?? newIndex;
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
  if (left.value.producer.version !== right.value.producer.version) {
    return invalid("Analyzer versions differ. Recheck both revisions with the same analyzer.");
  }
  return { ok: true as const, value: {
    baseline: left.value, current: right.value, baselineIndex: oldIndex.value, currentIndex: newIndex.value,
    before, after,
  } };
}

export type ValidatedRevisions = Extract<ReturnType<typeof validateRevisions>, { ok: true }>["value"];
