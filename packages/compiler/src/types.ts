import type {
  CheckFailure,
  DiagnosticReportV3,
  RuntimeManifestV2,
} from "@0disoft/mensor-contract";

export interface CheckProjectBaseOptions {
  readonly root: string;
  readonly configFile?: string;
  readonly producerVersion?: string;
  readonly limits?: {
    readonly maxFiles?: number;
    readonly maxFileBytes?: number;
    readonly maxTotalBytes?: number;
    readonly maxDepth?: number;
  };
}

export interface CheckProjectOptions extends CheckProjectBaseOptions {
  readonly reportVersion?: 3;
}

export interface CheckProjectSuccess {
  readonly ok: true;
  readonly report: DiagnosticReportV3;
}

export interface CompilerFailure extends CheckFailure {}

export interface CheckProjectFailure {
  readonly ok: false;
  readonly failure: CompilerFailure;
}

export type CheckProjectResult = CheckProjectSuccess | CheckProjectFailure;

export interface CompileProjectOptions extends CheckProjectBaseOptions {}

export interface CompileProjectSuccess {
  readonly ok: true;
  readonly report: DiagnosticReportV3;
  readonly manifest: RuntimeManifestV2;
  readonly inputFiles: readonly string[];
}

export interface CompileProjectDiagnostics {
  readonly ok: false;
  readonly kind: "diagnostics";
  readonly report: DiagnosticReportV3;
}

export interface CompileProjectFailure {
  readonly ok: false;
  readonly kind: "failure";
  readonly failure: CompilerFailure;
}

export type CompileProjectResult =
  | CompileProjectSuccess
  | CompileProjectDiagnostics
  | CompileProjectFailure;
