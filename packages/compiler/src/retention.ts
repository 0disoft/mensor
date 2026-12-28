import { parseRuntimeManifestV2, type ContractResult } from "@0disoft/mensor-contract";
import {
  comparePair, prepareRevision, prepareServer, reviewedMoves, verdict,
  type CompatibilityPair, type DeploymentExplanation,
} from "./compatibility.js";
import { createContentDigest } from "./form-index.js";
import { InputFailure } from "./paths.js";

type Target = "baseline" | "current";
type Status = CompatibilityPair["status"];
type Reason = Pick<Extract<DeploymentExplanation, { kind: "submission" }>, "page" | "formId" | "path" | "field" | "code">;

export interface RetainedManifest {
  readonly manifest: string;
  readonly baselineRenames?: string;
  readonly currentRenames?: string;
}

export interface RetentionInputs {
  readonly root: string;
  readonly baseline: string;
  readonly current: string;
  readonly retained: readonly RetainedManifest[];
  readonly fullServers?: readonly Target[];
}

export interface RetentionComparison {
  readonly scope: "declared-full" | "unconfirmed";
  readonly comparison: Pick<CompatibilityPair, "status" | "forms">;
  readonly unconfirmedPaths: readonly string[];
  readonly status: Status;
  readonly notes: readonly Reason[];
}

export interface RetentionReport {
  readonly schemaVersion: 1;
  readonly kind: "retention-check";
  readonly baseline: string;
  readonly current: string;
  readonly status: Status;
  readonly retained: readonly {
    readonly digest: string;
    readonly baseline: RetentionComparison;
    readonly current: RetentionComparison;
  }[];
}

const MiB = 1024 * 1024;

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

function server(text: string): ContractResult<ReturnType<typeof prepareServer>> {
  const parsed = parseRuntimeManifestV2(text);
  if (!parsed.ok) return parsed;
  return { ok: true, value: prepareServer(parsed.value, createContentDigest(text)) };
}

function assess(
  pages: ReturnType<typeof prepareRevision>, target: ReturnType<typeof prepareServer>,
  full: boolean, renames?: string,
): ContractResult<RetentionComparison> {
  const moves = reviewedMoves(pages, target, renames);
  if (!moves.ok) return moves;
  // In this two-input comparison the retained artifact is always on the left.
  const details: DeploymentExplanation[] = [];
  const { status, forms } = comparePair(pages, target, moves.value, "baseline", "current", details);
  const unconfirmed = new Set<string>();
  const scoped = forms.map(form => {
    if (!full && form.path !== null && form.issues.some(issue => issue.code === "missing-post")) {
      unconfirmed.add(form.path);
      return { status: "unknown" as const };
    }
    return form;
  });
  const notes: Reason[] = [];
  for (const detail of details) {
    if (detail.kind !== "submission") continue;
    const { page, formId, path, field, code } = detail;
    notes.push({ page, formId, path, field, code });
  }
  return { ok: true, value: {
    scope: full ? "declared-full" : "unconfirmed", comparison: { status, forms },
    unconfirmedPaths: [...unconfirmed], status: verdict(scoped), notes,
  } };
}

export async function compareRetained(
  options: RetentionInputs, baseline: string, current: string,
  read: (file: string, limit: number) => Promise<string>,
): Promise<ContractResult<RetentionReport>> {
  const before = server(baseline);
  if (!before.ok) return before;
  const after = server(current);
  if (!after.ok) return after;
  const seen = new Set<string>();
  const retained: RetentionReport["retained"][number][] = [];
  let remaining = 32 * MiB;
  const readMoves = (file?: string) => file === undefined ? undefined : read(file, MiB);
  for (const [i, source] of options.retained.entries()) {
    const label = "Retained manifest " + (i + 1);
    let text: string;
    try {
      text = await read(source.manifest, Math.min(16 * MiB, remaining));
    } catch (error) {
      if (remaining < 16 * MiB && error instanceof InputFailure && error.code === "file.size_limit_exceeded") {
        return invalid(label + " would exceed the 32 MiB total limit for retained manifests.");
      }
      throw error;
    }
    remaining -= Buffer.byteLength(text);
    const digest = createContentDigest(text);
    if (seen.has(digest)) return invalid(label + " duplicates a previously supplied retained manifest.");
    seen.add(digest);
    const parsed = parseRuntimeManifestV2(text);
    if (!parsed.ok) return invalid(label + " is invalid. " + parsed.issues[0]?.message);
    const pages = prepareRevision(parsed.value, digest, undefined, true);
    const left = assess(pages, before.value, options.fullServers?.includes("baseline") === true,
      await readMoves(source.baselineRenames));
    if (!left.ok) return invalid(label + " to baseline. " + left.issues[0]?.message);
    const right = assess(pages, after.value, options.fullServers?.includes("current") === true,
      await readMoves(source.currentRenames));
    if (!right.ok) return invalid(label + " to current. " + right.issues[0]?.message);
    retained.push({ digest, baseline: left.value, current: right.value });
  }
  return { ok: true, value: {
    schemaVersion: 1, kind: "retention-check", baseline: before.value.digest, current: after.value.digest,
    status: verdict(retained.flatMap(entry => [entry.baseline, entry.current])), retained,
  } };
}
