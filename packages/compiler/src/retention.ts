import { validateRevisions, type RolloutInputs, type ValidatedRevisions } from "./deployment-revisions.js";
import { parseRuntimeManifestV2, type RuntimeManifestV2, type ContractIssue, type ContractResult } from "@0disoft/mensor-contract";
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

interface RetentionOptions {
  readonly root: string;
  readonly retained: readonly RetainedManifest[];
  readonly fullServers?: readonly Target[];
}

export interface RetentionInputs extends RetentionOptions {
  readonly baseline: string;
  readonly current: string;
}

export interface RetentionBundles extends RetentionOptions {
  readonly baselineBundle: string;
  readonly currentBundle: string;
  readonly baseline?: never;
  readonly current?: never;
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

export function invalidArtifact(label: string, issues: readonly ContractIssue[]): ContractResult<never> {
  return { ok: false, issues: issues.map(issue => {
    // Parser keys and schema instance paths may be supplied by the artifact.
    const { code, offset, length, keyword, schemaPath } = issue;
    const reason = code === "jsonc.duplicate_key" ? "Duplicate JSON key."
      : keyword ? "Schema check failed (" + keyword + ")." : issue.message;
    return {
      code, message: label + ". " + reason,
      ...(offset === undefined ? {} : { offset }),
      ...(length === undefined ? {} : { length }),
      ...(keyword === undefined ? {} : { keyword }),
      ...(schemaPath === undefined ? {} : { schemaPath }),
    };
  }) };
}

function server(text: string, label: string): ContractResult<ReturnType<typeof prepareServer>> {
  const parsed = parseRuntimeManifestV2(text);
  if (!parsed.ok) return invalidArtifact(label, parsed.issues);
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
  options: RetentionOptions, baseline: string, current: string,
  read: (file: string, limit: number) => Promise<string>,
): Promise<ContractResult<RetentionReport>> {
  const before = server(baseline, "Baseline server manifest");
  if (!before.ok) return before;
  const after = server(current, "Current server manifest");
  if (!after.ok) return after;
  return compareServers(options, before.value, after.value, read);
}

export async function compareRetainedBundles(
  options: RetentionOptions, inputs: RolloutInputs, read: (file: string, limit: number) => Promise<string>,
): Promise<ContractResult<RetentionReport>> {
  const revisions = validateRevisions(inputs, invalidArtifact);
  if (!revisions.ok) return revisions;
  return compareValidatedRetention(options, inputs, revisions.value, read);
}

export async function compareValidatedRetention(
  options: RetentionOptions, inputs: RolloutInputs, revisions: ValidatedRevisions,
  read: (file: string, limit: number) => Promise<string>,
): Promise<ContractResult<RetentionReport>> {
  const { baseline, current } = revisions;
  for (const side of options.fullServers ?? []) {
    const record = side === "baseline" ? inputs.baselineInclusion : inputs.currentInclusion;
    if (record !== undefined) {
      return invalid("Cannot declare " + side + " complete. Its inclusion.json records a partial selection. " +
        "Omit --full-server " + side + " or supply a complete bundle.");
    }
  }
  return compareServers(options, prepareServer(baseline, createContentDigest(inputs.baseline)),
    prepareServer(current, createContentDigest(inputs.current)), read);
}

export async function compareServers(
  options: RetentionOptions, before: ReturnType<typeof prepareServer>, after: ReturnType<typeof prepareServer>,
  read: (file: string, limit: number) => Promise<string>,
  prepared?: { manifests: Map<string, RuntimeManifestV2>; inspect: typeof import("./submission-domain.js").pageSubmissions },
): Promise<ContractResult<RetentionReport>> {
  const seen = new Map<string, number>();
  const retained: RetentionReport["retained"][number][] = [];
  let remaining = 32 * MiB;
  async function readLabeled(label: string, file: string, limit: number) {
    try {
      return await read(file, limit);
    } catch (error) {
      if (!(error instanceof InputFailure)) throw error;
      throw new InputFailure(error.kind, error.code, label + ". " + error.message, error.file);
    }
  }
  for (const [i, source] of options.retained.entries()) {
    const label = "Retained manifest " + (i + 1);
    let text: string;
    try {
      text = await readLabeled(label, source.manifest, Math.min(16 * MiB, remaining));
    } catch (error) {
      if (remaining < 16 * MiB && error instanceof InputFailure && error.code === "file.size_limit_exceeded") {
        return invalid(label + " would exceed the 32 MiB total limit for retained manifests.");
      }
      throw error;
    }
    remaining -= Buffer.byteLength(text);
    const digest = createContentDigest(text);
    const previous = seen.get(digest);
    if (previous !== undefined) return invalid(label + " duplicates retained manifest " + previous + ".");
    seen.set(digest, i + 1);
    const existing = prepared?.manifests.get(source.manifest);
    const parsed = existing ? { ok: true as const, value: existing } : parseRuntimeManifestV2(text);
    if (!parsed.ok) return invalidArtifact(label, parsed.issues);
    const pages = prepareRevision(parsed.value, digest, prepared?.inspect, true);
    const check = async (name: Target, target: ReturnType<typeof prepareServer>, file?: string) => {
      const pair = label + " to " + name;
      const moves = file === undefined ? undefined : await readLabeled(pair + " renames", file, MiB);
      const result = assess(pages, target, options.fullServers?.includes(name) === true, moves);
      return result.ok ? result : invalidArtifact(pair, result.issues);
    };
    const left = await check("baseline", before, source.baselineRenames);
    if (!left.ok) return left;
    const right = await check("current", after, source.currentRenames);
    if (!right.ok) return right;
    retained.push({ digest, baseline: left.value, current: right.value });
  }
  return { ok: true, value: {
    schemaVersion: 1, kind: "retention-check", baseline: before.digest, current: after.digest,
    status: verdict(retained.flatMap(entry => [entry.baseline, entry.current])), retained,
  } };
}
