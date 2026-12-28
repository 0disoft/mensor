import { verifyRolloutOrder } from "./verify-order.js";
import { planRollout, type RolloutInputs } from "./rollout.js";
import { compareDeployments, type CompatibilityReport, type DeploymentExplanation } from "./compatibility.js";
import { compareEvidence, type ImpactReport, type SymbolRef, type ContractResult, type EvidenceComparison } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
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

export function planRolloutFiles(options: RolloutFiles, notes?: DeploymentExplanation[]) {
  return readRollout(options, inputs => planRollout(inputs, notes));
}

export function verifyRolloutOrderFiles(options: RolloutFiles & { readonly order: string }, notes?: DeploymentExplanation[]) {
  return readRollout(options, async (inputs, read) => verifyRolloutOrder(inputs, await read(options.order, 16 * 1024 * 1024), notes));
}

async function readRollout<T>(options: RolloutFiles,
  evaluate: (inputs: RolloutInputs, read: (file: string, limit: number) => Promise<string>)
    => ContractResult<T> | Promise<ContractResult<T>>,
): Promise<{ readonly ok: true; readonly report: T } | CheckProjectFailure> {
  const result = await readPair(options, async (baseline, current, renames, read) => evaluate({
    baseline, current,
    baselineIndex: await read(options.baselineIndex, 16 * 1024 * 1024),
    currentIndex: await read(options.currentIndex, 16 * 1024 * 1024),
    ...(renames === undefined ? {} : { renames }),
  }, read));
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
  const result = await readPair(options, (a, b, renames) => traceImpact(a, b, {
    ...(options.symbol ? { symbol: options.symbol } : {}),
    ...(renames === undefined ? {} : { renames }),
  }));
  return result.ok ? { ok: true, report: result.value } : result;
}

async function readPair<T>(options: Inputs,
  compare: (a: string, b: string, renames: string | undefined, read: (file: string, limit: number) => Promise<string>)
    => ContractResult<T> | Promise<ContractResult<T>>,
): Promise<{ readonly ok: true; readonly value: T } | CheckProjectFailure> {
  try {
    const root = await assertProjectRoot(options.root);
    const read = (file: string, limit: number) => readProjectFile(root, file.replaceAll("\\", "/"), limit);
    const result = await compare(
      await read(options.baseline, 16 * 1024 * 1024),
      await read(options.current, 16 * 1024 * 1024),
      options.renames === undefined ? undefined : await read(options.renames, 1024 * 1024),
      read,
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
