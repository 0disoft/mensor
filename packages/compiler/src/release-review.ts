import type { ContractResult } from "@0disoft/mensor-contract";
import type { DeploymentExplanation } from "./compatibility.js";
import { validateRevisions, type RolloutInputs } from "./deployment-revisions.js";
import { createContentDigest } from "./form-index.js";
import { readOptionalProjectFile, readProjectFile } from "./filesystem.js";
import { InputFailure } from "./paths.js";
import { compareValidatedRetention, invalidArtifact, type RetentionBundles, type RetentionReport } from "./retention.js";
import { planValidatedRollout } from "./rollout.js";
import { preparePlannedOrder, type RolloutVerification } from "./verify-order.js";

export interface ReleaseReviewInputs extends RetentionBundles {
  readonly order: string;
  readonly renames?: string;
}

interface ServerEvidence {
  readonly manifest: string;
  readonly index: string;
  readonly inclusion: string | null;
  readonly declaredFull: boolean;
}

export interface ReleaseReview {
  readonly schemaVersion: 1;
  readonly kind: "release-review";
  readonly status: "passed" | "failed" | "manual";
  readonly evidence: {
    readonly baseline: ServerEvidence;
    readonly current: ServerEvidence;
    readonly order: string;
    readonly renames: string | null;
    readonly retained: readonly {
      readonly manifest: string;
      readonly baselineRenames: string | null;
      readonly currentRenames: string | null;
    }[];
  };
  readonly order: RolloutVerification;
  readonly retention: RetentionReport;
}

// One review owns these bytes. A file reused in another role still has to fit that role's limit.
export class ReviewFiles {
  private readonly files = new Map<string, string | undefined>();

  async optional(root: string, file: string, limit: number) {
    const key = file.replaceAll("\\", "/");
    if (!this.files.has(key)) this.files.set(key, await readOptionalProjectFile(root, key, limit));
    return this.files.get(key);
  }

  async read(root: string, file: string, limit: number) {
    const key = file.replaceAll("\\", "/");
    if (!this.files.has(key)) this.files.set(key, await readProjectFile(root, key, limit));
    const text = this.files.get(key);
    if (text === undefined) throw new InputFailure("filesystem", "path.missing", "Required review file is missing.", key);
    if (Buffer.byteLength(text) > limit) {
      throw new InputFailure("filesystem", "file.size_limit_exceeded", "Review file exceeds the permitted size.", key);
    }
    return text;
  }

  digest(file?: string) {
    if (file === undefined) return null;
    const text = this.files.get(file.replaceAll("\\", "/"));
    if (text === undefined) throw new Error("Missing reviewed input.");
    return createContentDigest(text);
  }
}

const optionalDigest = (text?: string) => text === undefined ? null : createContentDigest(text);

export async function reviewRelease(options: ReleaseReviewInputs, inputs: RolloutInputs, orderText: string,
  files: ReviewFiles, read: (file: string, limit: number) => Promise<string>,
  notes?: DeploymentExplanation[]): Promise<ContractResult<ReleaseReview>> {
  const revisions = validateRevisions(inputs);
  if (!revisions.ok) return invalidArtifact("Server bundles", revisions.issues);
  const reasons: DeploymentExplanation[] = [];
  const plan = planValidatedRollout(inputs, revisions.value, reasons);
  if (!plan.ok) return invalidArtifact("Rollout", plan.issues);
  const verified = preparePlannedOrder(plan.value).verifier.verify(orderText);
  if (!verified.ok) return invalidArtifact("Selected order", verified.issues);
  const checked = await compareValidatedRetention(options, inputs, revisions.value, read);
  if (!checked.ok) return checked;

  const order = verified.value, retention = checked.value;
  const failed = order.status === "blocked" || order.status === "conflict" || retention.status === "incompatible";
  const passed = order.status === "verified" && retention.status === "compatible";
  const server = (side: "baseline" | "current", index: string, inclusion?: string) => ({
    manifest: order[side], index: createContentDigest(index), inclusion: optionalDigest(inclusion),
    declaredFull: options.fullServers?.includes(side) === true,
  });
  const retained = options.retained.map((item, i) => ({
    manifest: retention.retained[i]!.digest,
    baselineRenames: files.digest(item.baselineRenames), currentRenames: files.digest(item.currentRenames),
  }));
  for (const reason of reasons) notes?.push(reason);
  return { ok: true, value: {
    schemaVersion: 1, kind: "release-review", status: failed ? "failed" : passed ? "passed" : "manual",
    evidence: {
      baseline: server("baseline", inputs.baselineIndex, inputs.baselineInclusion),
      current: server("current", inputs.currentIndex, inputs.currentInclusion),
      order: createContentDigest(orderText), renames: optionalDigest(inputs.renames), retained,
    },
    order, retention,
  } };
}
