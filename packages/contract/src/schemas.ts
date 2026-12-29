import batch from "../spec/recovery-batch-v1.schema.json" with { type: "json" };
import batchReport from "../spec/recovery-batch-report-v1.schema.json" with { type: "json" };
import comparison from "../spec/order-comparison-v1.schema.json" with { type: "json" };
import historyExplanation from "../spec/history-explanation-v1.schema.json" with { type: "json" };
import explanation from "../spec/composition-explanation-v1.schema.json" with { type: "json" };
import recovery from "../spec/recovery-v1.schema.json" with { type: "json" };
import composition from "../spec/composition-v1.schema.json" with { type: "json" };
import lineage from "../spec/action-lineage-v1.schema.json" with { type: "json" };
import RolloutOrderV2Schema from "../spec/rollout-order-v2.schema.json" with { type: "json" };
import ReviewContextV1Schema from "../spec/review-context-v1.schema.json" with { type: "json" };
import ReleaseV1Schema from "../spec/release-v1.schema.json" with { type: "json" };
import ImpactIndexV2Schema from "../spec/impact-index-v2.schema.json" with { type: "json" };
import EvidenceSnapshotV2Schema from "../spec/evidence-snapshot-v2.schema.json" with { type: "json" };
import CheckOutputV4Schema from "../spec/check-output-v4.schema.json" with { type: "json" };
import RuntimeManifestV3Schema from "../spec/runtime-manifest-v3.schema.json" with { type: "json" };
import FeatureContractV2Schema from "../spec/feature-contract-v2.schema.json" with { type: "json" };
import {
  Ajv2020,
  type ErrorObject,
  type ValidateFunction,
} from "ajv/dist/2020.js";

import impactIndexSchema from "../spec/impact-index-v1.schema.json" with { type: "json" };
import impactReportSchema from "../spec/impact-report-v1.schema.json" with { type: "json" };
import comparisonSchema from "../spec/evidence-comparison-v1.schema.json" with { type: "json" };
import snapshotSchema from "../spec/evidence-snapshot-v1.schema.json" with { type: "json" };
import renamesSchema from "../spec/action-renames-v1.schema.json" with { type: "json" };
import ProjectContractV2Schema from "../spec/project-contract-v2.schema.json" with { type: "json" };
import RouteIndexV2Schema from "../spec/route-index-v2.schema.json" with { type: "json" };
import RuntimeManifestV2Schema from "../spec/runtime-manifest-v2.schema.json" with { type: "json" };
import CheckOutputV3Schema from "../spec/check-output-v3.schema.json" with { type: "json" };
import diagnosticReportSchema from "../spec/diagnostic-report-v1.schema.json" with { type: "json" };
import checkOutputV2Schema from "../spec/check-output-v2.schema.json" with { type: "json" };
import featureContractSchema from "../spec/feature-contract-v1.schema.json" with { type: "json" };
import formIndexSchema from "../spec/form-index-v1.schema.json" with { type: "json" };
import projectContractSchema from "../spec/project-contract-v1.schema.json" with { type: "json" };
import routeIndexSchema from "../spec/route-index-v1.schema.json" with { type: "json" };
import runtimeManifestSchema from "../spec/runtime-manifest-v1.schema.json" with { type: "json" };

import { compareText } from "./compare.js";
import type {
  ContractIssue,
  CheckOutputV2,
  DiagnosticReport,
  FeatureContract,
  FormIndex,
  ProjectContract,
  RouteIndex,
  RuntimeManifest,
} from "./types.js";

const ajv = new Ajv2020({
  allErrors: true,
  coerceTypes: false,
  messages: true,
  removeAdditional: false,
  strict: true,
  useDefaults: false,
  validateFormats: false,
});

export const validateProjectContract = ajv.compile<ProjectContract>(
  projectContractSchema,
);

export const validateFeatureContract = ajv.compile<FeatureContract>(
  featureContractSchema,
);

export const validateFormIndex = ajv.compile<FormIndex>(formIndexSchema);

export const validateDiagnosticReport = ajv.compile<DiagnosticReport>(
  diagnosticReportSchema,
);

export const validateCheckOutputV2 = ajv.compile<CheckOutputV2>(
  checkOutputV2Schema,
);

export const validateRouteIndex = ajv.compile<RouteIndex>(routeIndexSchema);

export const validateRuntimeManifest = ajv.compile<RuntimeManifest>(
  runtimeManifestSchema,
);

export function schemaIssues(
  validator: ValidateFunction,
): readonly ContractIssue[] {
  return [...(validator.errors ?? [])]
    .sort(compareSchemaErrors)
    .map((error) => ({
      code: "schema.violation" as const,
      message: schemaErrorMessage(error),
      instancePath: error.instancePath,
      schemaPath: error.schemaPath,
      keyword: error.keyword,
    }));
}

function compareSchemaErrors(left: ErrorObject, right: ErrorObject): number {
  return (
    compareText(left.instancePath, right.instancePath) ||
    compareText(left.schemaPath, right.schemaPath) ||
    compareText(left.keyword, right.keyword) ||
    compareText(left.message ?? "", right.message ?? "")
  );
}

function schemaErrorMessage(error: ErrorObject): string {
  const location = error.instancePath === "" ? "/" : error.instancePath;
  return `${location} ${error.message ?? "does not satisfy the schema"}.`;
}

export const validateProjectContractV2 = ajv.compile<import("./next.js").ProjectContractV2>(ProjectContractV2Schema);

export const validateRouteIndexV2 = ajv.compile<import("./next.js").RouteIndexV2>(RouteIndexV2Schema);

export const validateRuntimeManifestV2 = ajv.compile<import("./next.js").RuntimeManifestV2>(RuntimeManifestV2Schema);

export const validateCheckOutputV3 = ajv.compile<import("./next.js").CheckOutputV3>(CheckOutputV3Schema);

export const validateEvidenceSnapshot = ajv.compile<import("./evidence.js").EvidenceSnapshot>(snapshotSchema);
export const validateActionRenames = ajv.compile<import("./evidence.js").ActionRenames>(renamesSchema);
export const validateEvidenceComparison = ajv.compile<import("./evidence.js").EvidenceComparison>(comparisonSchema);
export const validateImpactIndex = ajv.compile<import("./impact.js").ImpactIndex>(impactIndexSchema);
export const validateImpactReport = ajv.compile<import("./impact.js").ImpactReport>(impactReportSchema);

export const validateFeatureContractV2 = ajv.compile<import("./persistent.js").FeatureContractV2>(FeatureContractV2Schema);

export const validateRuntimeManifestV3 = ajv.compile<import("./persistent.js").RuntimeManifestV3>(RuntimeManifestV3Schema);

export const validateCheckOutputV4 = ajv.compile<import("./persistent.js").CheckOutputV4>(CheckOutputV4Schema);

export const validateEvidenceSnapshotV2 = ajv.compile<import("./persistent.js").EvidenceSnapshotV2>(EvidenceSnapshotV2Schema);

export const validateImpactIndexV2 = ajv.compile<import("./persistent.js").ImpactIndexV2>(ImpactIndexV2Schema);
export const validateReleaseV1 = ajv.compile(ReleaseV1Schema);
export const validateReviewContextV1 = ajv.compile(ReviewContextV1Schema);
export const validateRolloutOrderV2 = ajv.compile(RolloutOrderV2Schema);

export interface RevisionRef { readonly directory: string; readonly id: string }
export interface ActionLineageV1 {
  readonly schemaVersion: 1;
  readonly chain: readonly RevisionRef[];
  readonly merges: readonly { readonly at: string; readonly branch: readonly RevisionRef[] }[];
}
export const validateActionLineageV1 = ajv.compile<ActionLineageV1>(lineage);

export interface CompositionExplanationV1 {
  readonly schemaVersion: 1;
  readonly kind: "composition-explanation";
  readonly inventoryId: string;
  readonly status: "complete" | "manual" | "failed";
  readonly missing: readonly { readonly route: string; readonly candidates: readonly string[] }[];
  readonly features: readonly { readonly feature: string; readonly routes: readonly string[] }[];
}
export const validateCompositionExplanationV1 = ajv.compile<CompositionExplanationV1>(explanation);

export interface CompositionV1 {
  readonly schemaVersion: 1;
  readonly inventoryId: string;
  readonly parts: readonly RevisionRef[];
}
export const validateCompositionV1 = ajv.compile<CompositionV1>(composition);

export interface RouteProvider {
  readonly route: string;
  readonly provider: string;
  readonly action: string | null;
}

export interface RecoveryV1 {
  readonly schemaVersion: 1;
  readonly policy: "mensor-static-2.0.0";
  readonly scope: string;
  readonly revisions: readonly RevisionRef[];
  readonly start: readonly RouteProvider[];
  readonly target: readonly RouteProvider[];
  readonly absent: { readonly start: readonly string[]; readonly target: readonly string[] };
  readonly history: { readonly known: boolean; readonly reason: string; readonly active: readonly RouteProvider[] };
  readonly atomic: readonly (readonly string[])[];
  readonly steps: readonly (readonly string[])[];
}

export const validateRecoveryV1 = ajv.compile<RecoveryV1>(recovery);

interface HistoryChain {
  readonly segments: readonly (readonly string[])[];
  readonly partial: readonly string[];
  readonly breaks: readonly {
    readonly revision: string;
    readonly reason: "gap" | "missing" | "ledger-conflict" | "retired-id";
    readonly required: readonly string[];
  }[];
}

export interface HistoryExplanationV1 {
  readonly schemaVersion: 1;
  readonly kind: "history-explanation";
  readonly lineageId: string;
  readonly status: "passed" | "manual" | "failed";
  readonly main: HistoryChain;
  readonly branches: readonly {
    readonly fork: string;
    readonly tip: string;
    readonly at: string;
    readonly side: HistoryChain;
    readonly check: "checked" | "advisory" | "skipped";
    readonly mainBlockers: readonly string[];
    readonly conflicts: readonly ("branch-identity" | "branch-owner" | "retired-id")[];
  }[];
}

export const validateHistoryExplanationV1 = ajv.compile<HistoryExplanationV1>(historyExplanation);

type ReviewStatus = "passed" | "manual" | "failed";
type DirectionStatus = "verified" | "conflict" | "unchecked";
type BothDirections<T> = { readonly forward: T; readonly rollback: T };
type GroupDifference = { readonly step: number; readonly reference: readonly string[]; readonly candidate: readonly string[] };

export interface OrderComparisonV1 {
  readonly schemaVersion: 1;
  readonly kind: "order-comparison";
  readonly contextId: string;
  readonly reference: number;
  readonly retentionStatus: ReviewStatus;
  readonly results: readonly ({
    readonly number: number;
    readonly orderId: string | null;
    readonly status: "invalid" | "io-error" | "context-mismatch";
  } | {
    readonly number: number;
    readonly orderId: string;
    readonly status: ReviewStatus;
    readonly difference: BothDirections<GroupDifference | null> | null;
    readonly unchecked: BothDirections<{ readonly from: number; readonly to: number } | null>;
    readonly order: BothDirections<DirectionStatus> & {
      readonly status: "verified" | "conflict" | "manual" | "blocked";
      readonly conflict: {
        readonly direction: "forward" | "rollback";
        readonly step: number;
        readonly first: string;
        readonly then: string;
        readonly formId: string | null;
        readonly reasons: readonly string[];
      } | null;
    };
  })[];
}

export const validateOrderComparisonV1 = ajv.compile<OrderComparisonV1>(comparison);

export interface RecoveryFinding {
  reason: string;
  step: number;
  page?: RouteProvider;
  opened?: number | "history";
  formId?: string | null;
  field?: string | null;
  route?: string;
  provider?: string | null;
  expected?: string | null;
  actual?: string | null;
  group?: readonly string[];
}

export interface RecoveryReport {
  schemaVersion: 1;
  kind: "recovery-check";
  contextId: string;
  orderId: string;
  status: "passed" | "failed" | "manual";
  conflict: RecoveryFinding | null;
  findings: RecoveryFinding[];
  groups: string[][];
  checked: { step: number; activePages: number }[];
  unchecked: { from: number; through: number } | null;
  manualChecks: readonly string[];
}

export interface RecoveryBatchV1 extends Omit<RecoveryV1, "steps"> {
  readonly candidates: readonly unknown[];
}

export interface RecoveryBatchReportV1 {
  readonly schemaVersion: 1;
  readonly kind: "recovery-batch";
  readonly contextId: string;
  readonly results: readonly (RecoveryReport | {
    readonly status: "invalid";
    readonly reason: "invalid-steps" | "unexpected-route" | "missing-route";
  })[];
}

export const validateRecoveryBatchV1 = ajv.compile<RecoveryBatchV1>(batch);
export const validateRecoveryBatchReportV1 = ajv.compile<RecoveryBatchReportV1>(batchReport);
