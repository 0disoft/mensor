export { describeInputFailure } from "./input-diagnostic.js";
import { randomUUID } from "node:crypto";
import { parseRuntimeManifestV2, parseFeatureContract, parseFeatureContractV2, actionRegistryKey,
  parseImpactIndexV2, compareEvidence as compareSnapshots, type EvidenceSnapshotV2, type ImpactIndexV2, parseEvidenceSnapshotV2 } from "@0disoft/mensor-contract";
import { persistentAnalysis } from "./check-project.js";
import type { CompileProjectOptions } from "./types.js";
import { comparisonIndex, projectIndex, requireValue, encode, object, list, name, strict } from "./revision.js";
import { traceParsedImpact } from "./impact.js";
import { ReusableInputs, AnalysisInputs, assertProjectRoot, readProjectFile } from "./filesystem.js";

export { buildRevision, rules, type BuildRevisionOptions } from "./revision.js";
export { prepareReview, type RolloutOrderV2 } from "./review-context.js";
export { inspectForm } from "./inspect-form.js";
export { extractStaticHtmlFormDocument } from "./html-forms.js";
export { extractRouteFacts, HonoRouteIndexError } from "./route-facts.js";
export type ProjectOptions = Omit<CompileProjectOptions, "producerVersion">;
export async function checkProject(options: ProjectOptions) { return (await persistentAnalysis(options)).report; }
export async function snapshotProject(options: ProjectOptions) { return (await persistentAnalysis(options)).evidence; }
export async function indexProjectImpact(options: ProjectOptions) {
  return (await persistentAnalysis(options)).index();
}

export interface ProjectAnalysis {
  readonly report: Awaited<ReturnType<typeof checkProject>>;
  readonly snapshot: EvidenceSnapshotV2;
  readonly impact: ImpactIndexV2;
}
export type AnalysisOutput = keyof ProjectAnalysis;
const allOutputs: readonly AnalysisOutput[] = ["report", "snapshot", "impact"];

export function analyzeProject(options: ProjectOptions & { outputs?: undefined }): Promise<ProjectAnalysis>;
export function analyzeProject<const T extends readonly AnalysisOutput[]>(
  options: ProjectOptions & { outputs: T },
): Promise<number extends T["length"] ? Partial<ProjectAnalysis> : Pick<ProjectAnalysis, T[number]>>;
export async function analyzeProject(
  { outputs = allOutputs, ...options }: ProjectOptions & { outputs?: readonly AnalysisOutput[] | undefined },
): Promise<Partial<ProjectAnalysis>> {
  if (!Array.isArray(outputs) || !outputs.length || new Set(outputs).size !== outputs.length ||
      !Array.from(outputs).every(name => allOutputs.includes(name))) {
    throw new Error("Select one or more distinct outputs: report, snapshot, impact.");
  }
  const selected = new Set(outputs);
  return projectOutputs(options, selected, new AnalysisInputs());
}

async function projectOutputs(options: ProjectOptions, selected: ReadonlySet<AnalysisOutput>, inputs: AnalysisInputs) {
  const analysis = await persistentAnalysis(options, inputs);
  const impact = selected.has("impact") ? await analysis.index() : undefined;
  // Clone separately because impact embeds snapshot, which embeds report.
  const result = {
    ...(selected.has("report") && { report: structuredClone(analysis.report) }),
    ...(selected.has("snapshot") && { snapshot: structuredClone(analysis.evidence) }),
    ...(impact && { impact: structuredClone(impact) }),
  };
  await inputs.verify();
  return result;
}

export function createProjectAnalyzer() {
  let last: { root: string; inputs: ReusableInputs; value: ProjectAnalysis } | undefined;
  return async (directory: string): Promise<ProjectAnalysis> => {
    const root = await assertProjectRoot(directory);
    const cached = last;
    if (cached?.root === root && await cached.inputs.matches(root).catch(() => false)) {
      return structuredClone(cached.value);
    }
    const inputs = new ReusableInputs();
    const { report, snapshot, impact } = await projectOutputs({ root }, new Set(allOutputs), inputs);
    if (!report || !snapshot || !impact) throw new Error("Missing project analysis output.");
    const value = { report, snapshot, impact };
    if (report.status === "passed") last = { root, inputs, value: structuredClone(value) };
    return value;
  };
}

export function draftIdentityMap(text: string, handlerKeys: readonly string[]) {
  const manifest = requireValue(parseRuntimeManifestV2(text), "1.23 manifest");
  if (manifest.producer.version !== "1.23.0" ||
      encode([...handlerKeys].sort()) !== encode(manifest.actions.map(a => a.handlerId).sort())) {
    throw new Error("Expected the pinned 1.23.0 manifest and its exact handler registry.");
  }
  return manifest.actions.map(a => ({ key: a.key, persistentId: "act_" + randomUUID().replaceAll("-", ""), owner: null }));
}

export function migrateFeature(text: string, reviewed: string) {
  const feature = requireValue(parseFeatureContract(text), "Legacy feature");
  const ids = new Map<string, string>();
  const used = new Set<string>();
  for (const item of list(strict(reviewed))) {
    const row = object(item, ["key","persistentId","owner"]);
    name(row["owner"]);
    const parts = list(row["key"]).map(name);
    const key = JSON.stringify(parts), id = name(row["persistentId"]);
    if (parts.length !== 2 || !/^act_[a-z0-9]{8,64}$/u.test(id) || ids.has(key) || used.has(id)) {
      throw new Error("Expected one reviewed persistent ID per action.");
    }
    used.add(id);
    ids.set(key, id);
  }
  const { $schema, ...rest } = feature;
  return requireValue(parseFeatureContractV2(encode({ ...rest, version: 2, actions: feature.actions.map(a =>
    ({ ...a, persistentId: ids.get(actionRegistryKey([feature.feature.id, a.id])) })) })), "Migrated feature");
}

export async function readArtifact(root: string, file: string) {
  return readProjectFile(await assertProjectRoot(root), file, 32 * 1024 * 1024);
}

function labels(snapshot: EvidenceSnapshotV2) {
  return new Map(snapshot.targets.map(t => [t.persistentId, t.key]));
}

export function traceImpact(baseline: string, current: string) {
  const left = requireValue(parseImpactIndexV2(baseline), "Baseline index");
  const right = requireValue(parseImpactIndexV2(current), "Current index");
  const before = labels(left.snapshot), after = labels(right.snapshot);
  const result = requireValue(traceParsedImpact(
    comparisonIndex(projectIndex(left), right.snapshot.report.producer.version), projectIndex(right), {}), "Impact");
  return { ...result, schemaVersion: 2 as const, affected: result.affected.map(item => {
    const persistentId = (item.before ?? item.after)?.key[1];
    if (!persistentId) throw new Error("Missing impact identity.");
    return { ...item, persistentId,
      before: item.before && { ...item.before, key: before.get(persistentId)! },
      after: item.after && { ...item.after, key: after.get(persistentId)! } };
  }) };
}

export function compareEvidence(baseline: string, current: string) {
  const left = requireValue(parseEvidenceSnapshotV2(baseline), "Baseline snapshot");
  const right = requireValue(parseEvidenceSnapshotV2(current), "Current snapshot");
  const before = labels(left), after = labels(right);
  const project = (snapshot: EvidenceSnapshotV2) =>
    encode(comparisonIndex(projectIndex({ schemaVersion: 2, snapshot, symbols: [] }), right.report.producer.version).snapshot);
  const result = requireValue(compareSnapshots(project(left), project(right)), "Comparison");
  const moves = [];
  for (const [persistentId, key] of before) {
    const next = after.get(persistentId);
    if (next && actionRegistryKey(next) !== actionRegistryKey(key)) moves.push({ persistentId, before: key, after: next });
  }
  return { ...result, schemaVersion: 2 as const, moves, changes: result.changes.map(item => {
    const persistentId = item.key?.[1] ?? null;
    const key = persistentId ? after.get(persistentId) ?? before.get(persistentId) ?? null : null;
    return { ...item, persistentId, key };
  }) };
}

export { analyzeHistory, explainHistory, type HistoryReport } from "./history.js";
export { composeRevisions, explainComposition, type CompositionReport } from "./composition.js";
export { packReview, preparePackedReview } from "./packed-review.js";
export { checkRecovery, checkRecoveryBatch, type RecoveryReport } from "./recovery.js";
