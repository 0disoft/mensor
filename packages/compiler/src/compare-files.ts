import { compareEvidence, type EvidenceComparison } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { InputFailure } from "./paths.js";
import type { CheckProjectFailure } from "./types.js";

export async function compareEvidenceFiles(options: {
  readonly root: string;
  readonly baseline: string;
  readonly current: string;
  readonly renames?: string;
}): Promise<{ readonly ok: true; readonly comparison: EvidenceComparison } | CheckProjectFailure> {
  try {
    const root = await assertProjectRoot(options.root);
    const read = (file: string, limit: number) => readProjectFile(root, file.replaceAll("\\", "/"), limit);
    const result = compareEvidence(
      await read(options.baseline, 16 * 1024 * 1024),
      await read(options.current, 16 * 1024 * 1024),
      options.renames === undefined ? undefined : await read(options.renames, 1024 * 1024),
    );
    if (!result.ok) return { ok: false, failure: {
      kind: "configuration", code: "comparison.incomparable",
      message: result.issues[0]?.message ?? "Evidence cannot be compared.", issues: result.issues,
    } };
    return { ok: true, comparison: result.value };
  } catch (error) {
    if (error instanceof InputFailure) return { ok: false, failure: {
      kind: error.kind, code: error.code, message: error.message,
      ...(error.file === undefined ? {} : { file: error.file }),
    } };
    return { ok: false, failure: { kind: "internal", code: "comparison.failed", message: "Comparison failed." } };
  }
}
