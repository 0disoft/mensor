import type { FormCheck } from '../contract/types.ts';
import type { RichFormCheck } from '../form/wire-manifest.ts';

export type DoctorProjection = FormCheck | RichFormCheck;

export type DiagnosticOutcome = 'defect' | 'no-finding' | 'inconclusive' | 'not-applicable';
export type AnalysisStatus = 'checked' | 'unknown' | 'unsupported' | 'not-evaluated';
export type Certainty = 'confirmed' | 'conditional' | 'none';
export type Severity = 'error' | 'warning' | 'info';

export interface SourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

export interface Diagnostic {
  readonly ruleId: string;
  readonly engineOrigin: 'boundary';
  readonly originalRuleId: string;
  readonly causeKey: string;
  readonly stage: 'static-form' | 'configuration';
  readonly outcome: DiagnosticOutcome;
  readonly analysisStatus: AnalysisStatus;
  readonly certainty: Certainty;
  readonly severity: Severity;
  readonly evidenceRef: SourceLocation | null;
  readonly comparativeValue: 'not-evaluated';
  readonly ruleStatus: 'checked' | 'unknown' | 'unsupported' | 'not-evaluated';
  readonly scope: {
    readonly kind: 'selected-snapshot';
    readonly applicationCompleteness: 'not-evaluated';
    readonly target?: string;
    readonly activation?: string;
  };
  readonly note: string;
  readonly subcode?: string;
  readonly schemaPath?: string;
  readonly reason?: string;
  readonly remediation?: string;
  readonly witness?: {
    readonly rawValue: string;
    readonly codecValue: string | number;
    readonly codec: 'decimal-integer';
    readonly schemaPointer: string;
    readonly source: DoctorProjection['source'];
    readonly synthetic: true;
    readonly nativeValidation: 'enabled-for-selected-activation';
    readonly hypotheticalServerMinimum?: number;
    readonly hypotheticalServerMaximum?: number;
    readonly unchangedHtmlMaximum?: number;
  };
}

export interface CoverageRow {
  readonly target: string;
  readonly ruleGroup: 'binding' | 'target' | 'supply' | 'cardinality' | 'constraints' | 'runtime-security' | 'bypass';
  readonly actualStatus: AnalysisStatus;
  readonly evidenceRef: SourceLocation | null;
  readonly note: string;
  readonly activation?: string;
  readonly requiredBoundary?: boolean;
}

export interface SubmissionFact {
  readonly artifact: { readonly path: string; readonly sha256: string; readonly sourceKind: string };
  readonly intendedAction: DoctorProjection['action'];
  readonly projectionSource: DoctorProjection['source'];
  readonly formId: string;
  readonly formLocation: SourceLocation;
  readonly context: { readonly documentUrl: string; readonly baseUrl: string; readonly executionAssumption: string; readonly hasScript: boolean };
  readonly activation: string;
  readonly submitterLocation: SourceLocation | null;
  readonly rawAction: string | null;
  readonly rawSubmitterAction: string | null;
  readonly effectiveTarget: { readonly url: string; readonly method: string; readonly encoding: string; readonly skipValidation: boolean } | null;
  readonly fields: readonly { readonly name: string; readonly possibleCount: number | null;
    readonly minimumCount?: number; readonly maximumCount?: number | null;
    readonly locations: readonly SourceLocation[] }[];
}

export interface DoctorReport {
  readonly format: 'boundary-doctor-report/0.1-draft';
  readonly status: 'executed' | 'configuration-error';
  readonly productRun: boolean;
  readonly configPath: string;
  readonly scope: {
    readonly documents: number;
    readonly forms: number;
    readonly bindings: number;
    readonly paths: number;
    readonly applicationCompleteness: 'not-evaluated';
  };
  readonly findings: readonly Diagnostic[];
  readonly coverage: readonly CoverageRow[];
  readonly submissions: readonly SubmissionFact[];
  readonly findingsTruncated: boolean;
  /** Present when resource limits stopped analysis; an incomplete run cannot exit successfully. */
  readonly analysisTruncated?: boolean;
  readonly exitCode: 0 | 1 | 2 | 3;
  readonly error?: string;
}

export interface DoctorCaptureEvidenceConfig {
  readonly metadata: string;
  readonly stateId: string;
  readonly expectedStatus: number;
  readonly redactFields?: readonly string[];
  readonly required: boolean;
}

export interface DoctorActionEvidenceKey {
  readonly stateId: string;
  readonly formId: string;
  readonly actionId: string;
}

export interface DoctorStateEvidence {
  readonly documentIndex: number;
  readonly path: string;
  readonly stateId: string | null;
  readonly capture: {
    readonly status: 'verified' | 'missing' | 'mismatch' | 'unavailable';
    readonly expectedStatus: number;
    readonly recordedStatus?: number;
    readonly sha256?: string;
    readonly redactedFields?: readonly string[];
    readonly reason?: string;
    readonly required: boolean;
  } | null;
}

export interface DoctorActionActivation {
  /** Index into this report's submissions array. */
  readonly submissionIndex: number;
  /** Indices into the retained findings for this activation. */
  readonly findingIndices: readonly number[];
  readonly ruleGroups: Readonly<Record<'target' | 'supply' | 'cardinality' | 'constraints', AnalysisStatus>>;
  readonly status: 'verified' | 'defect' | 'incomplete';
}

export interface DoctorActionEvidence {
  readonly documentIndex: number;
  readonly bindingIndex: number;
  readonly stateId: string | null;
  readonly formId: string;
  readonly actionId: string;
  readonly status: 'verified' | 'defect' | 'incomplete' | 'missing';
  readonly activations: readonly DoctorActionActivation[];
}

export interface DoctorActionRequirement extends DoctorActionEvidenceKey {
  readonly status: 'verified' | 'state-missing' | 'capture-unverified' | 'action-missing' | 'action-unverified';
}

export interface DoctorEvidenceReport extends Omit<DoctorReport, 'format'> {
  readonly format: 'boundary-doctor-report/0.2-draft';
  readonly states: readonly DoctorStateEvidence[];
  readonly actionCoverage: readonly DoctorActionEvidence[];
  readonly actionRequirements: readonly DoctorActionRequirement[];
}

export interface DoctorBindingConfig {
  readonly formId: string;
  readonly actionId: string;
  /** Fixed alternative native targets for this same form. */
  readonly additionalActionIds?: readonly string[];
  readonly required: boolean;
  readonly submitterPolicy: 'enumerate-native' | 'implicit-only';
  readonly constraintMismatchSeverity: Severity;
}

export interface DoctorDocumentConfig {
  readonly path: string;
  readonly documentUrl: string;
  readonly sourceKind: string;
  readonly executionAssumption: string;
  readonly bindings: readonly DoctorBindingConfig[];
  readonly captureEvidence?: DoctorCaptureEvidenceConfig;
}

export interface DoctorInputConfig {
  readonly kind: 'form-projection';
  readonly path: string;
}

export interface DoctorConfig {
  readonly format: 'boundary-doctor/0.5-draft';
  readonly root: string;
  readonly rootRelativeTo?: 'config';
  readonly inputs: readonly DoctorInputConfig[];
  readonly documents: readonly DoctorDocumentConfig[];
  readonly releaseRequiresCompleteDeclaredBoundary: boolean;
  readonly releaseRequiredRuleGroups: readonly CoverageRow['ruleGroup'][];
  readonly requiredActionEvidence?: readonly DoctorActionEvidenceKey[];
}

export interface LoadedDoctorConfig {
  readonly config: DoctorConfig;
  readonly configPath: string;
  readonly baseDir: string;
  readonly formChecks: ReadonlyMap<string, DoctorProjection>;
  readonly sourceIssues: ReadonlyMap<string, string>;
}

export function diagnosticError(
  ruleId: string,
  originalRuleId: string,
  causeKey: string,
  code: string,
  note: string,
  location: SourceLocation | null,
  severity: Severity = 'error',
): Diagnostic {
  return {
    ruleId,
    engineOrigin: 'boundary',
    originalRuleId,
    causeKey,
    stage: 'static-form',
    outcome: 'defect',
    analysisStatus: 'checked',
    certainty: 'confirmed',
    severity,
    evidenceRef: location,
    comparativeValue: 'not-evaluated',
    ruleStatus: 'checked',
    scope: { kind: 'selected-snapshot', applicationCompleteness: 'not-evaluated' },
    note,
    subcode: code,
  };
}

export function diagnosticUnknown(
  ruleId: string,
  originalRuleId: string,
  causeKey: string,
  code: string,
  note: string,
  location: SourceLocation | null,
): Diagnostic {
  return {
    ruleId,
    engineOrigin: 'boundary',
    originalRuleId,
    causeKey,
    stage: 'static-form',
    outcome: 'inconclusive',
    analysisStatus: 'unknown',
    certainty: 'none',
    severity: 'info',
    evidenceRef: location,
    comparativeValue: 'not-evaluated',
    ruleStatus: 'unknown',
    scope: { kind: 'selected-snapshot', applicationCompleteness: 'not-evaluated' },
    note,
    subcode: code,
  };
}
