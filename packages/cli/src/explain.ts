import type { ReleaseReview, CompilerFailure, RetentionReport, RetentionComparison, CompatibilityReport, DeploymentExplanation, RolloutPlan, RolloutVerification } from "@0disoft/mensor-compiler/migration-v1";

type Reason = Extract<DeploymentExplanation, { kind: "submission" }>["code"];

const advice: Record<Reason, string> = {
  "dynamic-page": "Page structure or behavior may change at runtime. Test the rendered page in a browser.",
  "submitter-override": "A submit control overrides form settings. Test each submitter's destination, method and encoding.",
  "form-identity": "A form ID is absent or duplicated. Check unique IDs and external control associations.",
  "form-method": "The form does not declare POST. Check the request method in a browser.",
  "form-encoding": "The encoding is outside the URL-encoded model. Verify the request content type and decoder.",
  "form-action": "The target is not a canonical local path. Test the resolved submission URL.",
  "invalid-page": "The page could not be analyzed. Verify the emitted HTML and form targets.",
  "image-input": "An image button submits coordinates. Click it and verify the submitted field names.",
  "direction-field": "A dirname attribute can add a direction field. Test both text directions.",
  "skip-validation": "A submitter can bypass validation. Submit missing required fields with that button.",
  "select-options": "The available option values are uncertain. Test default, disabled and selectable options.",
  "named-submitter": "The activated button can add a field. Test each submitter and keyboard submission.",
  "file-input": "File input is outside the static model. Test submission with and without a file.",
  "open-input": "Input values are not bounded by the page. Submit empty, typical and boundary values to the server.",
  "line-break": "Line breaks may be normalized. Test the encoded field against the server decoder.",
  "unbound-action": "The page has no matching source action. Check the original POST registry.",
  "binding-shape": "The binding cannot be verified. Check field names, property paths and repeated decoders.",
  "unknown-form": "The form could not be verified. Test its rendered submission.",
  "unknown-values": "Values could not be verified. Test the decoded input.",
  "no-pages": "No inspectable forms are available. Check emitted page coverage.",
  "missing-post": "No POST route accepts this path. Verify the target server registry.",
  "wrong-action": "The route points to another action. Check action keys and approved renames.",
  required: "A required field can be absent. Test an omitted field against the target server.",
  unexpected: "The server rejects this field name. Check bindings and ignored fields.",
  multiplicity: "The number of values can violate the contract. Test minimum and maximum selections.",
  enum: "An offered option is rejected. Submit each supported option to the target server.",
  value: "A submitted value violates the codec or schema. Test decoding and schema boundaries.",
};

function submissionLine(note: RetentionComparison["notes"][number], hint: string): string {
  const where = [
    note.page === null ? "inventory" : "GET " + JSON.stringify(note.page),
    note.formId === null ? "" : "form " + JSON.stringify(note.formId),
    note.field === null ? "" : "field " + JSON.stringify(note.field),
    note.path === null ? "" : "POST " + JSON.stringify(note.path),
  ].filter(Boolean);
  return "  " + where.join(" / ") + " [" + note.code + "]" + (hint ? " " + hint : "");
}

export function formatRetention(report: RetentionReport, explain: boolean): string {
  const lines = ["Retained page compatibility " + report.status,
    "Baseline " + report.baseline, "Current " + report.current];
  for (const [i, entry] of report.retained.entries()) {
    lines.push("Retained " + (i + 1) + " " + entry.digest);
    for (const name of ["baseline","current"] as const) {
      const result = entry[name];
      lines.push("  " + name + " server " + result.status + " (raw " + result.comparison.status +
        ", scope " + result.scope + ")");
      for (const note of result.notes) {
        const uncertain = note.code === "missing-post" && result.scope === "unconfirmed";
        const hint = uncertain ? "POST absent from the supplied inventory. Confirm full server coverage."
          : explain ? advice[note.code] : "";
        lines.push("  " + submissionLine(note, hint));
      }
    }
  }
  lines.push("Check active releases, page lifetimes, guards, sessions and database compatibility manually.");
  return lines.join("\n") + "\n";
}

export function formatExplanations(notes: readonly DeploymentExplanation[]): string {
  if (!notes.length) return "No submission issues or ordering constraints found.\n";
  const lines: string[] = [];
  let lastPair = "";
  for (const note of notes) {
    if (note.kind === "order") {
      const form = note.formId === null ? "action move" : "form " + JSON.stringify(note.formId);
      lines.push((note.resolved ? "Constraint" : "Unresolved dependency") + " (" + form + "): " +
        JSON.stringify(note.first) + " before " + JSON.stringify(note.then) +
        (note.resolved ? ". Keep mutually dependent routes together." : ". Check both deployment scopes."));
    } else if (note.kind === "impact") {
      lines.push("Uncertain impact " + JSON.stringify(note.key) + ". Verify the handler and its dependencies.");
    } else {
      const pair = note.pageRevision + " page -> " + note.serverRevision + " server";
      if (pair !== lastPair) lines.push(pair);
      lastPair = pair;
      lines.push(submissionLine(note, advice[note.code]));
    }
  }
  return lines.join("\n") + "\n";
}

// Keep the wire fields independent of future compiler-only note properties.
function projectNote(note: DeploymentExplanation) {
  switch (note.kind) {
    case "submission":
      return {
        kind: note.kind, pageRevision: note.pageRevision, serverRevision: note.serverRevision,
        page: note.page, formId: note.formId, path: note.path, field: note.field, code: note.code,
      };
    case "order":
      return {
        kind: note.kind, direction: "forward" as const, first: note.first, then: note.then,
        formId: note.formId, resolved: note.resolved,
      };
    case "impact":
      return { kind: note.kind, code: "unknown-impact" as const, key: [note.key[0], note.key[1]] };
  }
}

export function formatExplanationJson(
  report: CompatibilityReport | RolloutPlan | RolloutVerification,
  notes: readonly DeploymentExplanation[],
): string {
  const command = "conflict" in report ? "verify-order" : "pairs" in report ? "compatibility" : "rollout";
  return JSON.stringify({
    schemaVersion: 1, kind: "deployment-explanation", command, report, notes: notes.map(projectNote),
  }, null, 2) + "\n";
}

export function explanationFailure(failure: CompilerFailure): CompilerFailure {
  if (!failure.issues?.length) return failure;
  const issues = failure.issues.map(issue => {
    if (issue.code === "jsonc.duplicate_key") return { ...issue, message: "Duplicate JSON key." };
    if (issue.instancePath !== undefined) {
      const { instancePath, ...details } = issue;
      return { ...details, message: "Check the input against the artifact schema (" + issue.keyword + ")." };
    }
    return issue;
  });
  return { ...failure, issues, message: issues[0]?.message ?? failure.message };
}

const confirmedReasons = new Set<Reason>(["missing-post", "wrong-action", "required", "unexpected", "multiplicity", "enum", "value"]);

export function formatReleaseReview(report: ReleaseReview, notes: readonly DeploymentExplanation[], json: boolean): string {
  if (json) return JSON.stringify({ ...report, notes: notes.map(projectNote) }, null, 2) + "\n";
  const { order, retention } = report;
  const lines = [report.status === "passed" ? "Static checks passed" :
    report.status === "failed" ? "Static checks failed" : "Manual review required",
    "Order " + order.status + " | Retained pages " + retention.status];
  const conflict = order.conflict;
  if (conflict) {
    lines.push(conflict.direction + " step " + conflict.step + " requires " +
      JSON.stringify(conflict.first) + " before " + JSON.stringify(conflict.then) +
      (conflict.formId === null ? "" : " for form " + JSON.stringify(conflict.formId)) +
      " [" + conflict.reasons.join(", ") + "]");
    if (conflict.direction === "forward") lines.push("Rollback not checked after forward conflict.");
  }
  const failures: string[] = [], uncertain: string[] = [];
  for (const [i, entry] of retention.retained.entries()) {
    for (const side of ["baseline","current"] as const) {
      const result = entry[side];
      const label = "Retained " + (i + 1) + " -> " + side + " server";
      for (const note of result.notes) {
        const missing = note.code === "missing-post" && result.scope === "unconfirmed";
        const unknown = missing || !confirmedReasons.has(note.code);
        const hint = missing ? "Confirm full POST coverage." : advice[note.code];
        (unknown ? uncertain : failures).push(label + submissionLine(note, hint));
      }
    }
  }
  if (failures.length) lines.push("Confirmed retained failures", failures.join("\n"));
  if (order.findings.length) {
    lines.push("Order findings", order.findings.join("\n"));
    if (notes.length) lines.push(formatExplanations(notes).trimEnd());
  }
  if (uncertain.length) lines.push("Uncertain retained submissions", uncertain.join("\n"));
  lines.push("Order file " + report.evidence.order, "Baseline " + retention.baseline, "Current " + retention.current);
  lines.push("Check page TTL, atomic switching, guards, sessions, external state and database compatibility manually.");
  return lines.join("\n") + "\n";
}
