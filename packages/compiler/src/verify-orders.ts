import type { ContractResult } from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { InputFailure } from "./paths.js";
import type { RolloutInputs } from "./rollout.js";
import { prepareOrderAnalysis, type RolloutVerification } from "./verify-order.js";

export type RolloutCandidate = { readonly number: number } & (
  | (Pick<RolloutVerification, "status" | "conflict"> & { readonly digest: string })
  | { readonly digest: string | null; readonly status: "invalid" | "io-error"; readonly code: string }
);

export interface RolloutBatch extends Omit<RolloutVerification, "kind" | "status" | "conflict"> {
  readonly kind: "rollout-order-batch";
  readonly candidates: readonly RolloutCandidate[];
}

export async function verifyCandidates(
  inputs: RolloutInputs, orders: readonly string[],
  read: (file: string, limit: number, reserveBytes: (size: number) => void) => Promise<string>,
): Promise<ContractResult<RolloutBatch>> {
  const analysis = prepareOrderAnalysis(inputs);
  if (!analysis.ok) return analysis;
  const { common, verifier } = analysis.value;
  const candidates: RolloutCandidate[] = [];
  const fileLimit = 16 * 1024 * 1024;
  let remaining = 2 * fileLimit;
  for (const [index, file] of orders.entries()) {
    const number = index + 1;
    if (!remaining) {
      candidates.push({ number, digest: null, status: "io-error", code: "orders.total_limit_exceeded" });
      continue;
    }
    let text: string;
    try {
      // Invalid UTF-8 and failed reads must also count against the batch budget.
      text = await read(file, Math.min(fileLimit, remaining), size => { remaining -= size; });
    } catch (error) {
      if (!(error instanceof InputFailure)) throw error;
      const total = error.code === "file.size_limit_exceeded" && remaining < fileLimit;
      if (total) remaining = 0;
      candidates.push({ number, digest: null, status: error.kind === "configuration" || error.code === "file.encoding_invalid" ? "invalid" : "io-error",
        code: total ? "orders.total_limit_exceeded" : error.code });
      continue;
    }
    const digest = createContentDigest(text);
    const result = verifier.verify(text);
    if (result.ok) {
      const { status, conflict } = result.value;
      candidates.push({ number, digest, status, conflict });
    } else {
      candidates.push({ number, digest, status: "invalid", code: result.issues[0]?.code ?? "schema.violation" });
    }
  }
  return { ok: true, value: { schemaVersion: 1, kind: "rollout-order-batch", ...common, candidates } };
}
