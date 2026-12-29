import { reviewRelease, ReviewFiles, type ReleaseReview, type ReleaseReviewInputs } from "./release-review.js";
import { verifyCandidates, type RolloutBatch } from "./verify-orders.js";
import { compareRetained, compareRetainedBundles, type RetentionBundles, type RetentionInputs, type RetentionReport } from "./retention.js";
import { verifyRolloutOrder } from "./verify-order.js";
import { planRollout, type RolloutInputs } from "./rollout.js";
import { compareDeployments, type CompatibilityReport, type DeploymentExplanation } from "./compatibility.js";
import { compareEvidence, type ImpactReport, type SymbolRef, type ContractResult, type EvidenceComparison } from "@0disoft/mensor-contract";
import { assertProjectRoot, readOptionalProjectFile, readProjectFile } from "./filesystem.js";
import { traceImpact } from "./impact.js";
import { InputFailure } from "./paths.js";
import type { CheckProjectFailure } from "./types.js";

interface Inputs {
  readonly root: string;
  readonly baseline: string;
  readonly current: string;
  readonly renames?: string;
}

interface RolloutFiles extends Inputs {
  readonly baselineIndex: string;
  readonly currentIndex: string;
}

export const deploymentBundleFiles = Object.freeze({
  manifest: "manifest.json", impact: "impact.json", inclusion: "inclusion.json",
});

export interface RolloutBundles {
  readonly root: string;
  readonly baselineBundle: string;
  readonly currentBundle: string;
  readonly renames?: string;
}

type RolloutSource = RolloutFiles | RolloutBundles;
type ArtifactReader = (file: string, limit: number, reserveBytes?: (size: number) => void) => Promise<string>;
const artifactLimit = 16 * 1024 * 1024;

export function planRolloutFiles(options: RolloutSource, notes?: DeploymentExplanation[]) {
  return readRollout(options, inputs => planRollout(inputs, notes));
}

export function verifyRolloutOrderFiles(options: RolloutSource & { readonly order: string }, notes?: DeploymentExplanation[]) {
  const { order } = options;
  return readRollout(options, async (inputs, read) => verifyRolloutOrder(inputs, await read(order, artifactLimit), notes));
}

export async function verifyRolloutOrdersFiles(options: RolloutSource & { readonly orders: readonly string[] }): Promise<
  { readonly ok: true; readonly report: RolloutBatch } | CheckProjectFailure
> {
  const orders = options.orders;
  if (!Array.isArray(orders) || orders.length < 1 || orders.length > 50 ||
      Array.from(orders).some(file => typeof file !== "string" || !file) || "order" in options) {
    return { ok: false, failure: { kind: "configuration", code: "orders.inputs_invalid",
      message: "Supply 1 to 50 non-empty candidate paths without a single order." } };
  }
  const candidates = [...orders];
  return readRollout(options, (inputs, read) => verifyCandidates(inputs, candidates, read));
}

function bundlePaths(directory: string) {
  const prefix = directory.replaceAll("\\", "/").replace(/\/$/u, "") + "/";
  return {
    manifest: prefix + deploymentBundleFiles.manifest,
    impact: prefix + deploymentBundleFiles.impact,
    inclusion: prefix + deploymentBundleFiles.inclusion,
  };
}

async function readRollout<T>(options: RolloutSource,
  evaluate: (inputs: RolloutInputs, read: ArtifactReader)
    => ContractResult<T> | Promise<ContractResult<T>>,
  snapshot?: ReviewFiles,
): Promise<{ readonly ok: true; readonly report: T } | CheckProjectFailure> {
  let files: RolloutFiles;
  let inclusion: { baseline: string; current: string } | undefined;
  if ("baselineBundle" in options || "currentBundle" in options) {
    if (!("baselineBundle" in options && "currentBundle" in options) ||
        [options.baselineBundle, options.currentBundle].some(dir => typeof dir !== "string" || !dir || dir.includes(":")) ||
        ["baseline","current","baselineIndex","currentIndex"].some(key => key in options)) {
      return { ok: false, failure: { kind: "configuration", code: "bundle.inputs_invalid",
        message: "Provide two project-relative bundle directories without individual artifact paths." } };
    }
    const left = bundlePaths(options.baselineBundle), right = bundlePaths(options.currentBundle);
    files = { ...options, baseline: left.manifest, current: right.manifest,
      baselineIndex: left.impact, currentIndex: right.impact };
    inclusion = { baseline: left.inclusion, current: right.inclusion };
  } else files = { ...options };
  const result = await readPair(files, async (baseline, current, renames, read, root) => {
    const baselineIndex = await read(files.baselineIndex, artifactLimit);
    const currentIndex = await read(files.currentIndex, artifactLimit);
    const optional = (file: string) => snapshot ? snapshot.optional(root, file, artifactLimit)
      : readOptionalProjectFile(root, file, artifactLimit);
    const baselineInclusion = inclusion && await optional(inclusion.baseline);
    const currentInclusion = inclusion && await optional(inclusion.current);
    return evaluate({
      baseline, current, baselineIndex, currentIndex,
      ...(baselineInclusion === undefined ? {} : { baselineInclusion }),
      ...(currentInclusion === undefined ? {} : { currentInclusion }),
      ...(renames === undefined ? {} : { renames }),
    }, read);
  }, snapshot);
  if (result.ok) return { ok: true, report: result.value };
  const { failure } = result;
  if (inclusion && failure.code === "path.missing" && failure.file) {
    const file = failure.file;
    if (file === files.baseline || file === files.current ||
        files.baseline.startsWith(file + "/") || files.current.startsWith(file + "/")) {
      return { ok: false, failure: { ...failure, code: "bundle.incomplete",
        message: "Incomplete bundle. Missing directory or completion marker " + JSON.stringify(file) + "." } };
    }
    if (file === files.baselineIndex || file === files.currentIndex) {
      return { ok: false, failure: { ...failure, code: "bundle.impact_missing",
        message: "Missing " + JSON.stringify(file) + ". Generate a deployment bundle with mensor bundle." } };
    }
  }
  return result;
}

function invalidHistory({ retained, fullServers = [] }: RetentionInputs | RetentionBundles) {
  const missing = (path: string) => typeof path !== "string" || !path;
  return !Array.isArray(retained) || retained.length < 1 || retained.length > 5 ||
      Array.from(retained).some(item => !item || typeof item !== "object" || missing(item.manifest) || "renames" in item ||
        (item.baselineRenames !== undefined && missing(item.baselineRenames)) ||
        (item.currentRenames !== undefined && missing(item.currentRenames))) ||
      !Array.isArray(fullServers) || new Set(fullServers).size !== fullServers.length ||
      Array.from(fullServers).some(name => name !== "baseline" && name !== "current");
}

export async function reviewReleaseFiles(options: ReleaseReviewInputs, notes?: DeploymentExplanation[]): Promise<
  { readonly ok: true; readonly report: ReleaseReview } | CheckProjectFailure
> {
  if (invalidHistory(options) || !options.baselineBundle || !options.currentBundle ||
      typeof options.order !== "string" || !options.order || "orders" in options ||
      (options.renames !== undefined && (typeof options.renames !== "string" || !options.renames))) {
    return { ok: false, failure: { kind: "configuration", code: "review.inputs_invalid",
      message: "Supply two server bundles, one order, 1 to 5 retained manifests and optional reviewed mappings." } };
  }
  const selected = { ...options, retained: options.retained.map(entry => ({ ...entry })),
    fullServers: [...(options.fullServers ?? [])] };
  const files = new ReviewFiles();
  return readRollout(selected, async (pair, read) => reviewRelease(selected, pair,
    await read(selected.order, artifactLimit), files, read, notes), files);
}

export async function checkRetentionFiles(options: RetentionInputs | RetentionBundles): Promise<
  { readonly ok: true; readonly report: RetentionReport } | CheckProjectFailure
> {
  const { root, retained, fullServers = [] } = options;
  const bundles = "baselineBundle" in options || "currentBundle" in options;
  if ((!bundles && (!options.baseline || typeof options.baseline !== "string" || !options.current || typeof options.current !== "string")) ||
      invalidHistory(options) || "renames" in options) {
    return { ok: false, failure: { kind: "configuration", code: "retention.inputs_invalid",
      message: "Supply 1 to 5 retained manifests, pair-specific renames and distinct full server names." } };
  }
  const inputs = { root, retained: retained.map(item => ({ ...item })), fullServers: [...fullServers] };
  if (bundles) {
    if (!("baselineBundle" in options && "currentBundle" in options)) {
      return { ok: false, failure: { kind: "configuration", code: "bundle.inputs_invalid",
        message: "Provide both baselineBundle and currentBundle." } };
    }
    return readRollout(options, (pair, read) => compareRetainedBundles(inputs, pair, read));
  }
  const pair = { root, baseline: options.baseline, current: options.current };
  const result = await readPair(pair, (a, b, _, read) => compareRetained(inputs, a, b, read));
  return result.ok ? { ok: true, report: result.value } : result;
}

export async function compareDeploymentFiles(options: Inputs, notes?: DeploymentExplanation[]): Promise<
  { readonly ok: true; readonly report: CompatibilityReport } | CheckProjectFailure
> {
  const result = await readPair(options, (a, b, renames) => compareDeployments(a, b, renames, notes));
  return result.ok ? { ok: true, report: result.value } : result;
}

export async function compareEvidenceFiles(options: Inputs): Promise<
  { readonly ok: true; readonly comparison: EvidenceComparison } | CheckProjectFailure
> {
  const result = await readPair(options, compareEvidence);
  return result.ok ? { ok: true, comparison: result.value } : result;
}

export async function traceImpactFiles(options: Inputs & { readonly symbol?: SymbolRef }): Promise<
  { readonly ok: true; readonly report: ImpactReport } | CheckProjectFailure
> {
  const symbol = options.symbol && { ...options.symbol };
  const result = await readPair(options, (a, b, renames) => traceImpact(a, b, {
    ...(symbol ? { symbol } : {}),
    ...(renames === undefined ? {} : { renames }),
  }));
  return result.ok ? { ok: true, report: result.value } : result;
}

async function readPair<T>(options: Inputs,
  compare: (a: string, b: string, renames: string | undefined, read: ArtifactReader, root: string)
    => ContractResult<T> | Promise<ContractResult<T>>,
  snapshot?: ReviewFiles,
): Promise<{ readonly ok: true; readonly value: T } | CheckProjectFailure> {
  try {
    const { baseline, current, renames } = options;
    const root = await assertProjectRoot(options.root);
    const read: ArtifactReader = (file, limit, reserveBytes) => snapshot ? snapshot.read(root, file, limit)
      : readProjectFile(root, file.replaceAll("\\", "/"), limit, undefined, reserveBytes);
    const result = await compare(
      await read(baseline, artifactLimit),
      await read(current, artifactLimit),
      renames === undefined ? undefined : await read(renames, 1024 * 1024),
      read, root,
    );
    if (!result.ok) return { ok: false, failure: {
      kind: "configuration", code: "comparison.incomparable",
      message: result.issues[0]?.message ?? "Evidence cannot be compared.", issues: result.issues,
    } };
    return result;
  } catch (error) {
    if (error instanceof InputFailure) return { ok: false, failure: {
      kind: error.kind, code: error.code, message: error.message,
      ...(error.file === undefined ? {} : { file: error.file }),
    } };
    return { ok: false, failure: { kind: "internal", code: "comparison.failed", message: "Comparison failed." } };
  }
}
