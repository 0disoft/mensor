import type {
  CheckFailureEnvelopeV2, ContentDigest, ContractResult, DiagnosticReportV2,
  IndexedRoute, ProjectContract, RouteIndex, RuntimeAction, RuntimeManifest, SourceRange,
} from "./types.js";
import { parseJsonc } from "./jsonc.js";
import { compareText } from "./compare.js";
import { compareRoutes, portableSourcePath, rangeIsOrdered, routeIndexSemanticIssues } from "./route-index.js";
import { canonicalRuntimeManifest, runtimeManifestSemanticIssues } from "./runtime-manifest.js";
import { parseAndValidate, reportSemanticIssues } from "./validate.js";
import {
  schemaIssues, validateCheckOutputV3, validateProjectContractV2, validateRouteIndexV2, validateRuntimeManifestV2,
} from "./schemas.js";

export type ActionKey = readonly [featureId: string, actionId: string];
export function actionRegistryKey(key: ActionKey): string {
  return JSON.stringify(key);
}

export interface RouteScope {
  readonly file: string;
  readonly kind: "hono" | "node";
  readonly receiver: string;
}

export type ProjectContractV2 = Omit<ProjectContract, "version" | "routeIndex"> & {
  readonly version: 2;
} & (
  | { readonly deployment: "manifest"; readonly emitPages?: boolean; readonly routeIndex?: never; readonly routeSources?: never }
  | { readonly deployment: "external"; readonly routeIndex: string; readonly routeSources: readonly RouteScope[] }
);

export interface LinkedRoute extends IndexedRoute {
  readonly receiver: string;
  readonly target: { readonly specifier: string; readonly name: string; readonly range: SourceRange } | null;
  readonly reason: string | null;
}

export interface RouteIndexV2 {
  readonly schemaVersion: 2;
  readonly producer: RouteIndex["producer"];
  readonly files: readonly (RouteScope & { readonly contentDigest: ContentDigest })[];
  readonly routes: readonly LinkedRoute[];
}

export interface RuntimeManifestV2 extends Omit<RuntimeManifest, "manifestVersion" | "actions"> {
  readonly manifestVersion: 2;
  readonly analysisId: ContentDigest;
  readonly actions: readonly (RuntimeAction & { readonly key: ActionKey })[];
}

export interface ActionEvidence {
  readonly key: ActionKey;
  readonly path: string;
  readonly form: IndexedRoute["source"];
  readonly handler: IndexedRoute["source"];
  readonly registration: IndexedRoute["source"] | null;
  readonly call: SourceRange | null;
  readonly state: "verified" | "mismatch" | "unverified";
  readonly reasons: readonly string[];
}

export interface TargetDiagnostic extends Omit<import("./types.js").RouteMissingDiagnostic, "facts" | "code"> {
  readonly code: "route.target_mismatch" | "route.target_unverified";
  readonly facts: { readonly actionId: string; readonly expected: string; readonly actual: string };
}
export type DiagnosticV3 = import("./types.js").Diagnostic | TargetDiagnostic;

export interface DiagnosticReportV3 extends Omit<DiagnosticReportV2, "schemaVersion" | "status" | "diagnostics"> {
  readonly diagnostics: readonly DiagnosticV3[];
  readonly schemaVersion: 3;
  readonly analysisId: ContentDigest;
  readonly deployment: ProjectContractV2["deployment"];
  readonly actions: readonly ActionEvidence[];
  readonly status: "passed" | "failed" | "unverified";
}

export type CheckOutputV3 = DiagnosticReportV3 | (Omit<CheckFailureEnvelopeV2, "schemaVersion"> & { readonly schemaVersion: 3 });

export function parseProjectContractV2(text: string): ContractResult<ProjectContractV2> {
  const result = parseAndValidate(text, validateProjectContractV2);
  if (!result.ok) return result;
  const scopes = result.value.routeSources ?? [];
  if (new Set(scopes.map(s => JSON.stringify([s.file, s.receiver]))).size !== scopes.length) {
    return invalid("Choose one router profile per source and receiver.");
  }
  return result;
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

export function parseCheckOutputV3(text: string): ContractResult<CheckOutputV3> {
  const parsed = parseJsonc(text);
  return parsed.ok ? checkOutputValue(parsed.value) : parsed;
}

export function checkOutputValue(report: unknown): ContractResult<CheckOutputV3> {
  if (!validateCheckOutputV3(report)) return { ok: false, issues: schemaIssues(validateCheckOutputV3) };
  if (report.status === "error") return { ok: true, value: report };
  const unknown = report.actions.some(a => a.state === "unverified");
  const errors = report.diagnostics.length;
  const codes = new Set(report.diagnostics.flatMap(d => "actionId" in d.facts
    ? [JSON.stringify([d.facts.actionId, d.code])] : []));
  const issues = reportSemanticIssues({
    ...report, status: report.diagnostics.length ? "failed" : "passed",
  });
  if (issues.length) return { ok: false, issues };
  if (report.actions.length === 0 ||
      (report.deployment === "external") !== (report.inspection.routes.state === "checked") ||
      report.status !== (unknown ? "unverified" : errors ? "failed" : "passed") ||
      new Set(report.actions.map(a => actionRegistryKey(a.key))).size !== report.actions.length ||
      report.actions.some(a => (a.state === "verified") !== (a.reasons.length === 0) ||
        a.reasons.some(reason => !codes.has(JSON.stringify([a.key[1], reason]))) ||
        !rangeIsOrdered(a.handler.range) || !rangeIsOrdered(a.form.range) ||
        (a.registration && !rangeIsOrdered(a.registration.range)) || (a.call && !rangeIsOrdered(a.call)) ||
        (a.state === "unverified") !== a.reasons.includes("route.target_unverified") ||
        (report.deployment === "manifest" && (a.registration !== null || a.call !== null)) ||
        (a.call !== null && a.registration === null) ||
        (report.deployment === "external" && a.state === "verified" && (!a.registration || !a.call)))) {
    return invalid("Inconsistent action evidence or verdict.");
  }
  return { ok: true, value: report };
}

export function canonical<T>(text: string, result: ContractResult<T>, serialize: (value: T) => string): ContractResult<T> {
  if (!result.ok) return result;
  try {
    if (serialize(result.value) === text) return result;
    return invalid("Expected canonical JSON.");
  } catch (error) {
    return invalid(error instanceof Error ? error.message : "Invalid artifact.");
  }
}

export function parseRuntimeManifestV2(text: string): ContractResult<RuntimeManifestV2> {
  return canonical(text, parseAndValidate(text, validateRuntimeManifestV2), serializeRuntimeManifestV2);
}

export function serializeRuntimeManifestV2(value: RuntimeManifestV2): string {
  if (!validateRuntimeManifestV2(value)) throw new TypeError("Invalid RuntimeManifest v2.");
  const base = { ...value, manifestVersion: 1 as const };
  const issues = runtimeManifestSemanticIssues(base);
  if (issues.length) throw new TypeError(issues[0]?.message);
  const keys = new Map(value.actions.map(a => [a.id, a.key]));
  if (value.actions.some(a => a.id !== actionRegistryKey(a.key) || a.handlerId !== a.id) ||
      value.pages.some(p => p.id !== JSON.stringify(["page", p.path]))) {
    throw new TypeError("Manifest keys must match the qualified action or page.");
  }
  const data = canonicalRuntimeManifest(base);
  return JSON.stringify({
    manifestVersion: 2, analysisId: value.analysisId, producer: data.producer, pages: data.pages,
    actions: data.actions.map(a => ({ key: keys.get(a.id), ...a })),
  }, null, 2) + "\n";
}

export function parseRouteIndexV2(text: string): ContractResult<RouteIndexV2> {
  return canonical(text, parseAndValidate(text, validateRouteIndexV2), serializeRouteIndexV2);
}

export function serializeRouteIndexV2(value: RouteIndexV2): string {
  if (!validateRouteIndexV2(value)) throw new TypeError("Invalid RouteIndex v2.");
  const issues = routeIndexSemanticIssues({ ...value, schemaVersion: 1 });
  if (issues.length) throw new TypeError(issues[0]?.message);
  const files = value.files.map(({ file, kind, receiver, contentDigest }) => ({ file, kind, receiver, contentDigest }))
    .sort((a,b) => compareText(a.file,b.file) || compareText(a.receiver,b.receiver) || compareText(a.kind,b.kind));
  const scopes = new Map(files.map(f => [JSON.stringify([f.file,f.receiver]), f.contentDigest]));
  if (scopes.size !== files.length || files.some(f => !portableSourcePath(f.file)) || value.routes.some(r =>
    (r.target && !rangeIsOrdered(r.target.range)) ||
    scopes.get(JSON.stringify([r.source.file,r.receiver])) !== r.source.contentDigest ||
    (r.target === null) !== (r.reason !== null))) throw new TypeError("Invalid route coverage or target.");
  const range = ({ start, end }: SourceRange) => ({
    start: { line: start.line, character: start.character }, end: { line: end.line, character: end.character },
  });
  const routes = [...value.routes].sort(compareRoutes).map(({ method, path, receiver, source, target, reason }) => ({
    method, path, receiver,
    source: { file: source.file, contentDigest: source.contentDigest, range: range(source.range) },
    target: target && { specifier: target.specifier, name: target.name, range: range(target.range) }, reason,
  }));
  return JSON.stringify({
    schemaVersion: 2, producer: { name: value.producer.name, version: value.producer.version }, files, routes,
  }, null, 2) + "\n";
}
