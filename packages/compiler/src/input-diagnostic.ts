import type { ContractIssue } from "@0disoft/mensor-contract";
import type { CompilerFailure } from "./types.js";
import { InputFailure } from "./paths.js";

export type ContractStage = "project" | "feature" | "legacy-feature" | "route-index" | "form-index";

export class DiagnosticError extends Error {
  readonly #guidance: string;

  constructor(message: string, guidance: string, options?: ErrorOptions) {
    super(message, options);
    this.#guidance = guidance;
  }

  get guidance(): string {
    return this.#guidance;
  }
}

export function safeLocation(file?: string): string {
  if (!file || file.length > 240 || file.split("/").some(part =>
    !/^[\p{L}\p{N}_. -]+$/u.test(part) || !part.trim() || part === "." || part === "..")) return "";
  return " " + file;
}

// Schema locations may contain arbitrary property names. Keep only known segments.
const fields = new Set((
  "version deployment sourceRoot featureContracts fileRoles boundaries routeSources routeIndex formIndex " +
  "feature actions id persistentId route method path form template documentPath handler file export role " +
  "input schema formCodec encoding bindings ignoredFields unknownFields name decode kind properties required " +
  "withinFeature from deny mode routes documents forms"
).split(" "));

function field(issue: ContractIssue): string {
  const parts: string[] = [];
  for (const part of (issue.instancePath ?? "").split("/").slice(1)) {
    if (!fields.has(part) && !/^\d{1,6}$/u.test(part)) break;
    parts.push(part);
    if (part === "properties" || parts.length >= 10) break;
  }
  if (issue.keyword === "required") {
    const missing = /must have required property '([A-Za-z]+)'\.$/u.exec(issue.message)?.[1];
    if (missing && fields.has(missing)) parts.push(missing);
  }
  return parts.length ? "/" + parts.join("/") : "/";
}

export function analysisError(failure: CompilerFailure, stage?: ContractStage): DiagnosticError {
  const message = failure.code + ": " + failure.message;
  const at = safeLocation(failure.file);
  const issue = failure.issues?.[0];
  const error = (detail: string) => new DiagnosticError(message, detail);
  if (failure.code === "project.migration_required") {
    return error("[project.version]" + at + " /version — Run mensor migration-v1 migrate . --json and review deployment before using Project v2.");
  }
  if (stage === "legacy-feature") {
    return error("[feature.version]" + at + " /version — Use migrateFeature with reviewed persistentId values for FeatureContract v2. Use migration-v1 only for replay.");
  }
  if (stage && issue) {
    if (issue.code !== "schema.violation") {
      const offset = issue.offset === undefined ? "" : " at offset " + issue.offset;
      return error("[" + stage + "." + issue.code + "]" + at + offset +
        (issue.code === "jsonc.duplicate_key" ? " — Remove the duplicate key." : " — Correct the JSONC syntax and check again."));
    }
    const pointer = field(issue);
    const fix = pointer === "/deployment" ? "Choose manifest or external deployment."
      : pointer.endsWith("/persistentId") ? "Use a unique reviewed ID matching act_[a-z0-9]{8,64}."
      : stage === "feature" && !issue.instancePath && !issue.keyword ? "Check for duplicate persistentId values across actions."
      : issue.keyword === "required" ? "Add the missing field required by the contract."
      : "Check the field type and allowed values against the " + stage + " contract.";
    return error("[" + stage + ".schema]" + at + " " + pointer + " — " + fix);
  }
  return error(fileGuidance(failure));
}

function fileGuidance(failure: Pick<CompilerFailure, "code" | "file" | "kind">): string {
  const at = safeLocation(failure.file);
  switch (failure.code) {
    case "analysis.changed":
      return "[analysis.changed] Retry after edits finish. No combined outputs were returned.";
    case "path.missing":
      if (!failure.file) return "[root.missing] Check the selected project directory.";
      return "[file.missing]" + at + " — Check the project root and restore the referenced file or correct its path.";
    case "feature_contract.not_discovered":
      return "[feature.missing]" + at + " — Check /featureContracts and ensure the file is under sourceRoot.";
    case "form.template_not_discovered":
      return "[template.missing]" + at + " — Restore the HTML template or correct form.template relative to the feature.";
    case "handler.not_discovered":
      return "[handler.missing]" + at + " — Restore the handler or correct handler.file relative to the feature.";
    case "handler.role_unknown":
      return "[handler.role]" + at + " — Match handler.role to a project fileRoles entry.";
    case "form_index.source_not_discovered":
    case "route_index.source_not_discovered":
      return "[index.missing]" + at + " — Restore the source file and regenerate the index.";
    case "path.invalid":
      return "[path.invalid] — Use a project-relative path with forward slashes and no parent segments.";
    case "file.size_limit_exceeded":
      return "[file.size]" + at + " — Reduce the input size or split the batch within the command's byte limits.";
    case "file.encoding_invalid":
      return "[file.encoding]" + at + " — Save the file as valid UTF-8.";
    default:
      return failure.kind === "filesystem"
        ? "[file.read]" + at + " — Check the directory, file permissions and symlinks."
        : "[analysis.input]" + at + " — Check project configuration and referenced source files.";
  }
}

export function describeInputFailure(error: unknown): string {
  if (error instanceof DiagnosticError) return error.guidance;
  if (error instanceof InputFailure) return fileGuidance(error);
  return "[input.invalid] Check command options and input artifacts. Run mensor --help.";
}
