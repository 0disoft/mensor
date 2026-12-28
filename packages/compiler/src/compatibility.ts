import {
  actionRegistryKey, parseActionRenames, parseRuntimeManifestV2,
  type ActionKey, type ContractResult, type RuntimeManifestV2,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { compareFields, pageSubmissions, type ControlCause, type Submission, type SubmissionIssue } from "./submission-domain.js";
import type { PageCause } from "./partial-manifest.js";

type Revision = "baseline" | "current";
type Verdict = "compatible" | "incompatible" | "unknown";

export type DeploymentExplanation =
  | { readonly kind: "submission"; readonly pageRevision: Revision; readonly serverRevision: Revision;
      readonly page: string | null; readonly formId: string | null; readonly path: string | null;
      readonly field: string | null;
      readonly code: SubmissionIssue["code"] | PageCause["code"] | ControlCause["code"] |
        "open-input" | "line-break" | "unbound-action" | "binding-shape" }
  | { readonly kind: "order"; readonly first: string; readonly then: string;
      readonly formId: string | null; readonly resolved: boolean }
  | { readonly kind: "impact"; readonly key: ActionKey };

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
export function prepareRevision(manifest: RuntimeManifestV2, digest: string, inspect = pageSubmissions, explain = false) {
  const routes = new Map(manifest.actions.map(a => [a.path, a]));
  const keys = new Set(manifest.actions.map(a => a.id));
  const forms: Submission[] = [];
  const unknown: FormCompatibility[] = [];
  const failures = explain ? new Map<string, PageCause>() : undefined;
  for (const page of manifest.pages) {
    const causes: PageCause[] | undefined = explain ? [] : undefined;
    const found = inspect(page, causes);
    if (causes?.[0]) failures?.set(page.path, causes[0]);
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
  return { digest, routes, keys, forms, unknown, failures };
}

export function compareDeployments(
  baseline: string, current: string, renames?: string, notes?: DeploymentExplanation[],
): ContractResult<CompatibilityReport> {
  const before = parseRuntimeManifestV2(baseline);
  if (!before.ok) return before;
  const after = parseRuntimeManifestV2(current);
  if (!after.ok) return after;
  return compareParsedDeployments(
    { manifest: before.value, text: baseline }, { manifest: after.value, text: current }, renames, notes,
  );
}

interface ParsedDeployment {
  readonly manifest: RuntimeManifestV2;
  readonly text: string;
}

export function compareParsedDeployments(
  baseline: ParsedDeployment, current: ParsedDeployment, renames?: string, notes?: DeploymentExplanation[],
): ContractResult<CompatibilityReport> {
  // Only the submission model depends solely on page path and HTML.
  // Routes, action identities and server checks remain revision-specific.
  const pages = new Map<string, { html: string; forms: ReturnType<typeof pageSubmissions>; cause: PageCause | undefined }>();
  const inspect: typeof pageSubmissions = (page, causes) => {
    const previous = pages.get(page.path);
    if (previous?.html === page.html) {
      if (previous.cause) causes?.push(previous.cause);
      return previous.forms;
    }
    const forms = pageSubmissions(page, causes);
    pages.set(page.path, { html: page.html, forms, cause: causes?.[0] });
    return forms;
  };
  return comparePrepared(
    prepareRevision(baseline.manifest, createContentDigest(baseline.text), inspect, notes !== undefined),
    prepareRevision(current.manifest, createContentDigest(current.text), inspect, notes !== undefined), renames, notes,
  );
}

export function comparePrepared(
  baseline: ReturnType<typeof prepareRevision>, current: ReturnType<typeof prepareRevision>, renames?: string, notes?: DeploymentExplanation[],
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
    if (notes) for (const row of pages.unknown) {
      const cause = row.page === null ? undefined : pages.failures?.get(row.page);
      notes.push({ kind: "submission", pageRevision, serverRevision, page: row.page, path: null,
        formId: cause?.formId ?? null, field: cause?.field ?? null,
        code: cause?.code ?? (row.page === null ? "no-pages" : "unknown-form") });
    }
    for (const form of pages.forms) {
      const source = pages.routes.get(form.path);
      const target = server.routes.get(form.path);
      const expected = source && pageRevision !== serverRevision ? moves.get(source.id) ?? source.id : source?.id;
      let issues: SubmissionIssue[];
      if (!target) issues = [{ code: "missing-post" }];
      else if (!expected) issues = [{ code: "unknown-form" }];
      else if (target.id !== expected) issues = [{ code: "wrong-action" }];
      else issues = compareFields(form, target);
      if (notes && issues.length) {
        const location = { kind: "submission" as const, pageRevision, serverRevision,
          page: form.page, formId: form.formId, path: form.path };
        for (const issue of issues) {
          if (issue.code === "unknown-form" && expected && form.causes?.length) {
            for (const cause of form.causes) notes.push({ ...location, ...cause });
            continue;
          }
          const field = issue.field ?? null;
          let code: Extract<DeploymentExplanation, { kind: "submission" }>["code"] = issue.code;
          if (issue.code === "unknown-values" && field !== null) {
            code = form.fields.get(field)?.open ? "open-input" : "line-break";
          } else if (issue.code === "unknown-form") {
            code = expected ? "binding-shape" : "unbound-action";
          }
          notes.push({ ...location, field, code });
        }
      }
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
