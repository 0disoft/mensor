import {
  actionRegistryKey, parseActionRenames, parseRuntimeManifestV2,
  type ActionKey, type ContractResult, type RuntimeManifestV2,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { compareFields, pageSubmissions, type Submission, type SubmissionIssue } from "./submission-domain.js";

type Revision = "baseline" | "current";
type Verdict = "compatible" | "incompatible" | "unknown";

export interface FormCompatibility {
  readonly page: string | null;
  readonly formId: string | null;
  readonly path: string | null;
  readonly source: ActionKey | null;
  readonly target: ActionKey | null;
  readonly status: Verdict;
  readonly issues: readonly SubmissionIssue[];
}

export interface CompatibilityPair {
  readonly pageRevision: Revision;
  readonly serverRevision: Revision;
  readonly status: Verdict;
  readonly forms: readonly FormCompatibility[];
}

export interface CompatibilityReport {
  readonly schemaVersion: 1;
  readonly baseline: string;
  readonly current: string;
  readonly status: Verdict;
  readonly pairs: readonly CompatibilityPair[];
}

function verdict(rows: readonly { status: Verdict }[]): Verdict {
  if (rows.some(f => f.status === "incompatible")) return "incompatible";
  return !rows.length || rows.some(f => f.status === "unknown") ? "unknown" : "compatible";
}

// Internal preparation for callers that have already validated canonical bytes.
export function prepareRevision(manifest: RuntimeManifestV2, digest: string, inspect = pageSubmissions) {
  const routes = new Map(manifest.actions.map(a => [a.path, a]));
  const keys = new Set(manifest.actions.map(a => a.id));
  const forms: Submission[] = [];
  const unknown: FormCompatibility[] = [];
  for (const page of manifest.pages) {
    const found = inspect(page);
    if (!found) unknown.push({
      page: page.path, formId: null, path: null, source: null, target: null,
      status: "unknown", issues: [{ code: "unknown-form" }],
    });
    else for (const form of found) forms.push(form);
  }
  if (!forms.length && !unknown.length) unknown.push({
    page: null, formId: null, path: null, source: null, target: null,
    status: "unknown", issues: [{ code: "no-pages" }],
  });
  return { digest, routes, keys, forms, unknown };
}

export function compareDeployments(
  baseline: string, current: string, renames?: string,
): ContractResult<CompatibilityReport> {
  const before = parseRuntimeManifestV2(baseline);
  if (!before.ok) return before;
  const after = parseRuntimeManifestV2(current);
  if (!after.ok) return after;
  return compareParsedDeployments(
    { manifest: before.value, text: baseline }, { manifest: after.value, text: current }, renames,
  );
}

interface ParsedDeployment {
  readonly manifest: RuntimeManifestV2;
  readonly text: string;
}

export function compareParsedDeployments(
  baseline: ParsedDeployment, current: ParsedDeployment, renames?: string,
): ContractResult<CompatibilityReport> {
  // Only the submission model depends solely on page path and HTML.
  // Routes, action identities and server checks remain revision-specific.
  const pages = new Map<string, { html: string; forms: ReturnType<typeof pageSubmissions> }>();
  const inspect: typeof pageSubmissions = page => {
    const previous = pages.get(page.path);
    if (previous?.html === page.html) return previous.forms;
    const forms = pageSubmissions(page);
    pages.set(page.path, { html: page.html, forms });
    return forms;
  };
  return comparePrepared(
    prepareRevision(baseline.manifest, createContentDigest(baseline.text), inspect),
    prepareRevision(current.manifest, createContentDigest(current.text), inspect), renames,
  );
}

export function comparePrepared(
  baseline: ReturnType<typeof prepareRevision>, current: ReturnType<typeof prepareRevision>, renames?: string,
): ContractResult<CompatibilityReport> {
  const sides = { baseline, current };
  const moves = new Map<string, string>();
  if (renames !== undefined) {
    const parsed = parseActionRenames(renames);
    if (!parsed.ok) return parsed;
    for (const entry of parsed.value.renames) {
      const from = actionRegistryKey(entry.from);
      const to = actionRegistryKey(entry.to);
      if (!sides.baseline.keys.has(from) || sides.current.keys.has(from) ||
          !sides.current.keys.has(to) || sides.baseline.keys.has(to)) {
        return { ok: false, issues: [{ code: "schema.violation", message: "Expected one removed and one added key per rename." }] };
      }
      moves.set(from, to);
      moves.set(to, from);
    }
  }
  function pair(pageRevision: Revision, serverRevision: Revision): CompatibilityPair {
    const pages = sides[pageRevision];
    const server = sides[serverRevision];
    const forms: FormCompatibility[] = [...pages.unknown];
    for (const form of pages.forms) {
      const source = pages.routes.get(form.path);
      const target = server.routes.get(form.path);
      const expected = source && pageRevision !== serverRevision ? moves.get(source.id) ?? source.id : source?.id;
      let issues: SubmissionIssue[];
      if (!target) issues = [{ code: "missing-post" }];
      else if (!expected) issues = [{ code: "unknown-form" }];
      else if (target.id !== expected) issues = [{ code: "wrong-action" }];
      else issues = compareFields(form, target);
      const status = issues.some(i => !i.code.startsWith("unknown")) ? "incompatible"
        : issues.length ? "unknown" : "compatible";
      forms.push({ page: form.page, formId: form.formId, path: form.path,
        source: source?.key ?? null, target: target?.key ?? null, status, issues });
    }
    return { pageRevision, serverRevision, status: verdict(forms), forms };
  }
  const pairs = [pair("baseline", "baseline"), pair("baseline", "current"),
    pair("current", "baseline"), pair("current", "current")];
  return { ok: true, value: {
    schemaVersion: 1, baseline: baseline.digest, current: current.digest,
    status: verdict(pairs), pairs,
  } };
}
