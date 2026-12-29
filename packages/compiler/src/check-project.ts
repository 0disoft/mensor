import { analysisError, DiagnosticError, type ContractStage } from "./input-diagnostic.js";
import { defaultProducerVersion } from "./producer-version.generated.js";
import * as path from "node:path";
import { performance } from "node:perf_hooks";

import {
  actionRegistryKey,
  type ActionEvidence,
  type ContentDigest,
  type EvidenceSnapshot,
  type ImpactIndex,
  parseFeatureContract, parseFeatureContractV2,
  parseFormIndex,
  parseProjectContractV2,
  parseProjectContract,
  parseRouteIndexV2,
  serializeRuntimeManifestV3, parseRuntimeManifestV2,
  serializeRuntimeManifestV2,
  type ContractIssue,
  type DiagnosticV3 as Diagnostic,
  type DiagnosticReportV3,
  type FeatureContract,
  type FormIndex,
  type FileRoleContract,
  type InspectionReport,
  type ProjectContractV2,
  type RuntimeManifestV2,
  type RuntimePage,
} from "@0disoft/mensor-contract";

import {
  assertProjectRoot,
  type AnalysisInputs,
  discoverProjectSnapshot,
  readProjectFile,
} from "./filesystem.js";
import {
  CompilerTiming,
  type CompilerPerformanceMetrics,
  type CompilerPhase,
} from "./compiler-timing.js";
import { selectManifest, type PartialCompileResult, type PartialInclusion } from "./partial-manifest.js";
import { planFeatures, runShards } from "./feature-shards.js";
import type { IncrementalPass } from "./incremental-state.js";
import { buildImpactIndex } from "./impact-index.js";
import { collectEvidence } from "./action-evidence.js";
import { checkFeatureForms } from "./form-rule.js";
import { FormIndexFailure, createContentDigest, verifyExternalFormIndex } from "./form-index.js";
import { checkFeatureHandlers } from "./handler-rule.js";
import { createStaticHtmlFormIndexProvider } from "./html-forms.js";
import { handlerFileRange } from "./locations.js";
import { checkImportBoundaries } from "./module-boundary-rule.js";
import { checkOwnershipRules, type FeatureOwnerFact } from "./ownership-rule.js";
import { verifyRouteIndex, type VerifiedRouteIndex } from "./route-index.js";
import { checkFeatureRoutes } from "./route-rule.js";
import {
  assertRelativePosixPath,
  compareText,
  InputFailure,
  joinProjectPath,
} from "./paths.js";
import { createSourceFactIndex } from "./source-fact-index.js";
import type {
  CheckProjectFailure,
  CheckProjectOptions,
  CheckProjectResult,
  CompileProjectOptions,
  CompileProjectSuccess,
  CompileProjectResult,
  CompilerFailure,
} from "./types.js";

const defaultConfigFile = "mensor.project.jsonc";
const defaultMaxFiles = 10_000;
const defaultMaxFileBytes = 1_048_576;
const defaultMaxTotalBytes = 67_108_864;
const defaultMaxDepth = 64;

interface ProjectAnalysisSuccess {
  readonly ok: true;
  readonly report: DiagnosticReportV3;
  readonly manifest?: RuntimeManifestV2;
  readonly snapshot: () => EvidenceSnapshot;
  readonly impact: (snapshot: EvidenceSnapshot) => Promise<ImpactIndex>;
  readonly inputFiles: () => readonly string[];
}

interface ParsedFeature {
  readonly feature: FeatureContract;
  readonly path: string;
  readonly text: string;
}

type ProjectAnalysisResult = ProjectAnalysisSuccess | (CheckProjectFailure & { stage?: ContractStage });
export async function checkProject(options: CheckProjectOptions): Promise<CheckProjectResult> {
  return publicCheckResult(await checkProjectInternal(options));
}

export async function snapshotProject(options: CheckProjectOptions): Promise<
  { readonly ok: true; readonly snapshot: EvidenceSnapshot } | CheckProjectFailure
> {
  const result = await checkProjectInternal(options);
  return result.ok ? { ok: true, snapshot: result.snapshot() } : result;
}

export async function indexProjectImpact(options: CheckProjectOptions): Promise<
  { readonly ok: true; readonly index: ImpactIndex } | CheckProjectFailure
> {
  const result = await checkProjectInternal(options);
  return result.ok ? impactFromAnalysis(result) : result;
}

async function impactFromAnalysis(analysis: ProjectAnalysisSuccess, snapshot?: EvidenceSnapshot): Promise<
  { readonly ok: true; readonly index: ImpactIndex } | CheckProjectFailure
> {
  try {
    return { ok: true, index: await analysis.impact(snapshot ?? analysis.snapshot()) };
  } catch (error) {
    if (error instanceof InputFailure) {
      return failure({ kind: error.kind, code: error.code, message: error.message,
        ...(error.file ? { file: error.file } : {}) });
    }
    return failure({ kind: "internal", code: "impact.failed", message: "Cannot construct an impact index." });
  }
}

export interface MeasuredCheckProjectResult {
  readonly result: CheckProjectResult;
  readonly metrics: CompilerPerformanceMetrics;
}

export async function checkProjectWithMetrics(
  options: CheckProjectOptions, readConcurrency = 8,
): Promise<MeasuredCheckProjectResult> {
  const timing = new CompilerTiming();
  const startedAt = performance.now();
  const result = publicCheckResult(await checkProjectInternal(options, timing, readConcurrency));
  return { result, metrics: timing.snapshot(performance.now() - startedAt) };
}

export async function compileProject(options: CompileProjectOptions): Promise<CompileProjectResult> {
  return compilation(await checkProjectInternal(options));
}

export type DeploymentArtifactsResult =
  | Exclude<CompileProjectResult, CompileProjectSuccess>
  | (CompileProjectSuccess & { readonly index: ImpactIndex; readonly inclusion?: PartialInclusion });

export async function compileDeploymentArtifacts(
  options: CompileProjectOptions, features?: readonly string[],
): Promise<DeploymentArtifactsResult> {
  const requested = features === undefined ? undefined : features.slice();
  const analysis = await checkProjectInternal(options);
  if (!analysis.ok) return { ok: false, kind: "failure", failure: analysis.failure };
  const full = compilation(analysis);
  if (!full.ok) return full;

  // Selection only narrows publication. Impact traversal needs the full project.
  const snapshot = analysis.snapshot();
  const selected = requested === undefined ? full : selectManifest(full, snapshot, requested);
  if (!selected.ok) return selected;
  const impact = await impactFromAnalysis(analysis, snapshot);
  if (!impact.ok) return { ok: false, kind: "failure", failure: impact.failure };
  return { ...selected, index: impact.index, inputFiles: analysis.inputFiles() };
}

export interface PartialDeploymentSelection {
  readonly apps: readonly (CompileProjectOptions & { readonly alias: string })[];
  readonly alias: string;
}

export async function compilePartialProject(
  options: CompileProjectOptions | PartialDeploymentSelection, features: readonly string[],
): Promise<PartialCompileResult> {
  let project: CompileProjectOptions;
  if ("apps" in options) {
    const matches = options.apps.filter(app => app.alias === options.alias);
    if (!options.alias?.trim() || matches.length !== 1 || "root" in options) {
      return { ok: false, kind: "failure", failure: {
        kind: "configuration", code: "partial.app_invalid",
        message: "Select exactly one app by its unique deployment alias.",
      } };
    }
    project = matches[0]!;
  } else {
    project = options;
  }
  const requested = features.slice();
  const analysis = await checkProjectInternal(project);
  if (!analysis.ok) return { ok: false, kind: "failure", failure: analysis.failure };
  const full = compilation(analysis);
  if (!full.ok) return full;
  return selectManifest(full, analysis.snapshot(), requested);
}

function compilation(analysis: ProjectAnalysisResult): CompileProjectResult {
  if (!analysis.ok) return { ok: false, kind: "failure", failure: analysis.failure };
  const { report, manifest } = analysis;
  if (report.status !== "passed") return { ok: false, kind: "diagnostics", report };
  if (!manifest) return {
    ok: false, kind: "failure", failure: {
      kind: "configuration", code: "runtime_manifest.external",
      message: "External deployments are check-only. No runtime manifest can be emitted.",
    },
  };
  return { ok: true, report, manifest, inputFiles: analysis.inputFiles() };
}

export async function runIncrementalPass(options: CheckProjectOptions, pass: IncrementalPass): Promise<CheckProjectResult> {
  return publicCheckResult(await checkProjectInternal(options, undefined, 8, pass));
}

export async function checkProjectSplit(options: CheckProjectOptions, count: 2 | 4) {
  if (count !== 2 && count !== 4) throw new RangeError("Expected two or four jobs.");
  const split = { count, merged: false };
  const analysis = await checkProjectInternal(options, undefined, 8, undefined, split);
  return { result: publicCheckResult(analysis), merged: split.merged };
}

async function checkProjectInternal(
  options: CheckProjectOptions,
  timing?: CompilerTiming,
  readConcurrency = 8,
  pass?: IncrementalPass,
  split?: { count: 2 | 4; merged: boolean },
  identities?: Map<string, string>,
  tracking?: AnalysisInputs,
): Promise<ProjectAnalysisResult> {
  try {
    const reportVersion = options.reportVersion ?? 3;
    if (reportVersion !== 3) {
      return failure({
        kind: "configuration",
        code: "report.version_unsupported",
        message: "Use reportVersion 3. Earlier revisions are read-only.",
      });
    }
    const producerVersion = options.producerVersion ?? defaultProducerVersion;
    if (producerVersion.length === 0) {
      return failure({
        kind: "configuration",
        code: "producer.version_invalid",
        message: "producerVersion must not be empty.",
      });
    }
    const maxFiles = options.limits?.maxFiles ?? defaultMaxFiles;
    const maxFileBytes = options.limits?.maxFileBytes ?? defaultMaxFileBytes;
    const maxTotalBytes = options.limits?.maxTotalBytes ?? defaultMaxTotalBytes;
    const maxDepth = options.limits?.maxDepth ?? defaultMaxDepth;
    if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) {
      return failure({
        kind: "configuration",
        code: "limits.max_files_invalid",
        message: "limits.maxFiles must be a positive safe integer.",
      });
    }
    if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1) {
      return failure({
        kind: "configuration",
        code: "limits.max_file_bytes_invalid",
        message: "limits.maxFileBytes must be a positive safe integer.",
      });
    }
    if (!Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1) {
      return failure({
        kind: "configuration",
        code: "limits.max_total_bytes_invalid",
        message: "limits.maxTotalBytes must be a positive safe integer.",
      });
    }
    if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) {
      return failure({
        kind: "configuration",
        code: "limits.max_depth_invalid",
        message: "limits.maxDepth must be a non-negative safe integer.",
      });
    }
    const requestedConfig = options.configFile ?? defaultConfigFile;
    const root = await assertProjectRoot(options.root);
    const configFile = assertRelativePosixPath(requestedConfig, "configFile");
    const readExplicit = (file: string) => readProjectFile(root, file, maxFileBytes, undefined, undefined, tracking);
    const projectText = await readExplicit(configFile);
    const inputs = new Map([[configFile, createContentDigest(projectText)]]);
    const projectResult = parseProjectContractV2(projectText);
    if (!projectResult.ok) {
      if (parseProjectContract(projectText).ok) {
        throw new InputFailure("configuration", "project.migration_required",
          "Project v1 requires migration. Run mensor migrate . --json and review deployment.", configFile);
      }
      return contractFailure(configFile, projectResult.issues, identities ? "project" : undefined);
    }

    const project = projectResult.value;
    validateFileRoles(project.fileRoles);
    const snapshot = await measure(
      timing,
      "discovery",
      () => discoverProjectSnapshot(
        root,
        project.sourceRoot,
        maxFiles,
        maxTotalBytes,
        maxDepth,
        project.formIndexEvidence ?? [],
        pass !== undefined,
        tracking,
      ),
    );
    if (pass) await pass.prepare(JSON.stringify({
      root, configFile, config: inputs.get(configFile), compiler: defaultProducerVersion, producerVersion,
      maxFiles, maxFileBytes, maxTotalBytes, maxDepth, files: snapshot.files, evidence: snapshot.evidenceFiles,
    }), snapshot, maxFileBytes);
    const discoveredFiles = snapshot.files;
    const discovered = new Set(discoveredFiles);
    const diagnostics: Diagnostic[] = [];
    const actions: ActionEvidence[] = [];
    const featureOwners: FeatureOwnerFact[] = [];
    const sourceTextCache = new Map<string, Promise<string>>();
    const explicitInputs = new Set([configFile]);
    const readSource = (file: string): Promise<string> => {
      const existing = sourceTextCache.get(file);
      if (existing !== undefined) {
        return existing;
      }
      const cached = pass?.prefetched(file);
      const pending = cached === undefined ? snapshot.readFile(file, maxFileBytes) : Promise.resolve(cached);
      sourceTextCache.set(file, pending);
      return pending;
    };
    const sourceFacts = createSourceFactIndex(
      readSource,
      timing,
      readConcurrency,
      pass?.extract,
    );
    const formIndexProvider = createStaticHtmlFormIndexProvider({
      concurrency: split?.count ?? 1,
      producerVersion,
      readSource,
      ...(timing === undefined ? {} : { timing }),
    });
    let routeIndexPath: string | undefined;
    let routeIndex: VerifiedRouteIndex | undefined;
    if (project.routeIndex !== undefined) {
      routeIndexPath = assertRelativePosixPath(
        project.routeIndex,
        "routeIndex path",
      );
      explicitInputs.add(routeIndexPath);
      const routeIndexText = await readExplicit(routeIndexPath);
      inputs.set(routeIndexPath, createContentDigest(routeIndexText));
      const routeIndexResult = parseRouteIndexV2(routeIndexText);
      if (!routeIndexResult.ok) {
        return contractFailure(routeIndexPath, routeIndexResult.issues, identities ? "route-index" : undefined);
      }
      routeIndex = await verifyRouteIndex({
        routeIndex: routeIndexResult.value,
        scopes: project.routeSources,
        discovered,
        sourceFacts,
      });
    }

    const parsedFeatures: ParsedFeature[] = [];
    for (const featureContractPath of [...project.featureContracts].sort(compareText)) {
      const safeFeatureContractPath = assertRelativePosixPath(
        featureContractPath,
        "feature contract path",
      );
      if (!discovered.has(safeFeatureContractPath)) {
        throw new InputFailure(
          "configuration",
          "feature_contract.not_discovered",
          `Feature contract ${JSON.stringify(safeFeatureContractPath)} is not a discovered source file.`,
          safeFeatureContractPath,
        );
      }
      const featureText = await readSource(safeFeatureContractPath);
      const featureResult = identities ? parseFeatureContractV2(featureText) : parseFeatureContract(featureText);
      if (!featureResult.ok) {
        const hint = identities && parseFeatureContract(featureText).ok
          ? " Mensor 2.x requires FeatureContract v2. Assign reviewed persistentId values via migrateFeature or use migration-v1 for replay."
          : "";
        return contractFailure(safeFeatureContractPath, featureResult.issues,
          identities ? (hint ? "legacy-feature" : "feature") : undefined, hint);
      }
      const feature = featureResult.value;
      if (feature.version === 2) {
        for (const action of feature.actions) {
          const key = actionRegistryKey([feature.feature.id, action.id]);
          if (identities?.has(key)) throw new InputFailure("configuration", "identity.duplicate", "Duplicate action key.", safeFeatureContractPath);
          identities?.set(key, action.persistentId);
        }
      }
      parsedFeatures.push({
        feature: { ...feature, version: 1 },
        path: safeFeatureContractPath,
        text: featureText,
      });
    }
    validateProjectFeatures(parsedFeatures);
    if (project.deployment === "external") {
      const claims = new Map<string, string>();
      for (const { feature, path } of parsedFeatures) {
        for (const action of feature.actions) {
          const key = actionRegistryKey([feature.feature.id, action.id]);
          const prior = claims.get(action.route.path);
          if (prior) throw new InputFailure("configuration", "route.duplicate_action_route",
            "POST " + action.route.path + " is claimed by both " + prior + " and " + key + ".", path);
          claims.set(action.route.path, key);
        }
      }
    }
    const jobs = split && planFeatures(parsedFeatures.map(item => item.feature), split.count);
    featureOwners.push(...parsedFeatures.map((parsedFeature) => ({
      id: parsedFeature.feature.feature.id,
      root: path.posix.dirname(parsedFeature.path),
    })));
    const projectTemplatePaths = [...new Set(
      parsedFeatures.flatMap((parsedFeature) => featureTemplatePaths(
        parsedFeature.path,
        parsedFeature.feature,
        discovered,
        project.formIndex === undefined,
      )),
    )].sort(compareText);
    let formIndex: FormIndex;
    if (project.formIndex === undefined) {
      formIndex = pass ? await pass.staticForms(projectTemplatePaths, formIndexProvider.getIndex, readSource)
        : await formIndexProvider.getIndex(projectTemplatePaths);
    } else {
      const formIndexPath = assertRelativePosixPath(
        project.formIndex,
        "formIndex path",
      );
      explicitInputs.add(formIndexPath);
      const formIndexText = await readExplicit(formIndexPath);
      inputs.set(formIndexPath, createContentDigest(formIndexText));
      const formIndexResult = parseFormIndex(formIndexText);
      if (!formIndexResult.ok) {
        return contractFailure(formIndexPath, formIndexResult.issues, identities ? "form-index" : undefined);
      }
      for (const file of project.formIndexEvidence ?? []) {
        const document = formIndexResult.value.documents.find((entry) => entry.path === file);
        if (!document || document.forms.length !== 0 || document.inspection.state !== "complete") {
          throw new InputFailure("configuration", "form_index.evidence_invalid", "Explicit FormIndex evidence must have one complete, form-free index document.", file);
        }
      }
      formIndex = await verifyExternalFormIndex({
        value: formIndexResult.value,
        discovered: new Set([...discovered, ...snapshot.evidenceFiles]),
        readSource,
      });
      // Digest and range checks alone cannot prove that supplied HTML
      // facts describe the bytes we are about to publish.
      const claimed = formIndex.documents.filter(d =>
        d.sourceKind === "mensor/static-html" && d.inspection.state === "complete");
      if (claimed.length) {
        const actual = await formIndexProvider.getIndex(claimed.map(d => d.path));
        const byPath = new Map(actual.documents.map(d => [d.path, d]));
        for (const document of claimed) {
          if (JSON.stringify(byPath.get(document.path)) !== JSON.stringify(document)) {
            throw new InputFailure("configuration", "form_index.static_mismatch",
              "Static HTML facts differ from the source. Regenerate the FormIndex.", document.path);
          }
        }
      }
    }

    const documents = new Map(formIndex.documents.map(document => [document.path, document]));
    if (project.formIndex !== undefined) {
      const missingTemplate = projectTemplatePaths.find((template) =>
        !documents.has(template)
      );
      if (missingTemplate !== undefined) {
        throw new InputFailure(
          "configuration",
          "form_index.document_missing",
          `FormIndex has no document for ${JSON.stringify(missingTemplate)}.`,
          missingTemplate,
        );
      }
    }

    pass?.select(project, inputs);
    const checkFeature = async (parsedFeature: ParsedFeature) => {
      const reused = pass?.reusable(parsedFeature.path, parsedFeature.feature);
      const local: Diagnostic[] = [];
      local.push(
        ...measureSync(
          timing,
          "ruleEvaluation",
          () => checkFeaturePlacement(
            parsedFeature.path,
            parsedFeature.text,
            parsedFeature.feature,
            project.fileRoles,
            discovered,
          ),
        ),
      );
      local.push(
        ...(await measure(
          timing,
          "ruleEvaluation",
          () => checkFeatureHandlers({
            featureContractPath: parsedFeature.path,
            featureText: parsedFeature.text,
            feature: parsedFeature.feature,
            discovered,
            sourceFacts,
          }),
        )),
      );
      if (routeIndex !== undefined && routeIndexPath !== undefined) {
        local.push(
          ...measureSync(
            timing,
            "ruleEvaluation",
            () => checkFeatureRoutes({
              reused,
              featureContractPath: parsedFeature.path,
              featureText: parsedFeature.text,
              feature: parsedFeature.feature,
              projectContractPath: configFile,
              projectText,
              routeIndexPath,
              routeIndex,
            }),
          ),
        );
      }
      local.push(
        ...measureSync(
          timing,
          "ruleEvaluation",
          () => checkFeatureForms({
            reused,
            featureContractPath: parsedFeature.path,
            featureText: parsedFeature.text,
            feature: parsedFeature.feature,
            documents,
          }),
        ),
      );
      const evidence = await collectEvidence(parsedFeature.feature, parsedFeature.path, documents, routeIndex, discovered, sourceFacts, local, reused);
      return { actions: evidence, diagnostics: local };
    };

    const parts = jobs && await runShards(jobs,
      index => checkFeature(parsedFeatures[index]!));
    if (split) split.merged = parts !== undefined;
    for (const [index, feature] of parsedFeatures.entries()) {
      const outcome = parts ? parts[index]! : await checkFeature(feature);
      actions.push(...outcome.actions);
      diagnostics.push(...outcome.diagnostics);
    }

    diagnostics.push(
      ...(await measure(
        timing,
        "ruleEvaluation",
        () => checkImportBoundaries({
          projectContractPath: configFile,
          projectText,
          featureContractPaths: project.featureContracts,
          fileRoles: project.fileRoles,
          boundaries: project.boundaries ?? [],
          discoveredFiles,
          sourceFacts,
        }),
      )),
    );
    diagnostics.push(
      ...measureSync(
        timing,
        "ruleEvaluation",
        () => checkOwnershipRules({
          projectContractPath: configFile,
          projectText,
          features: featureOwners,
          rules: project.ownershipRules ?? [],
          discoveredFiles,
        }),
      ),
    );

    diagnostics.sort(compareDiagnostics);
    actions.sort((a,b) => compareText(actionRegistryKey(a.key), actionRegistryKey(b.key)));
    for (const [file, text] of sourceTextCache) inputs.set(file, pass ? pass.digest(file, await text) : createContentDigest(await text));
    const analysisId = createContentDigest(JSON.stringify({
      compilerVersion: defaultProducerVersion, producerVersion, files: [...discovered].sort(compareText),
      inputs: [...inputs].sort(([a],[b]) => compareText(a,b)), actions, diagnostics,
    }));
    const report: DiagnosticReportV3 = {
      schemaVersion: 3, producer: { name: "mensor", version: producerVersion },
      analysisId, deployment: project.deployment, actions,
      status: actions.some(a => a.state === "unverified") ? "unverified" : diagnostics.length ? "failed" : "passed",
      inspection: createInspection(project), diagnostics,
      summary: { errorCount: diagnostics.length, warningCount: 0 },
    };
    const manifest = project.deployment === "manifest" && report.status === "passed"
      ? await createRuntimeManifestV2(parsedFeatures, readSource, producerVersion, analysisId, project.emitPages !== false, documents)
      : undefined;
    if (pass) await pass.finish(report, [...sourceTextCache.keys()], inputs, formIndex, project.formIndex !== undefined, snapshot, maxFileBytes);
    return {
      ok: true, report, ...(manifest ? { manifest } : {}),
      // Capture the actual parsed inputs of this check. No second filesystem walk.
      impact: evidence => buildImpactIndex(evidence, discovered, readSource),
      snapshot: () => ({
        schemaVersion: 1, report,
        targets: parsedFeatures.flatMap(({ feature }) => feature.actions.map(action => ({
          key: [feature.feature.id, action.id] as const,
          handlerExport: action.handler.export, formId: action.form.id,
          documentPath: action.form.documentPath ?? null,
          page: project.deployment === "manifest" && project.emitPages !== false && action.form.documentPath !== undefined,
        }))).sort((a, b) => compareText(actionRegistryKey(a.key), actionRegistryKey(b.key))),
        scope: {
          routeSources: project.routeSources ?? [], formIndexEvidence: project.formIndexEvidence ?? [],
          fileRoles: project.fileRoles, boundaries: project.boundaries ?? [], ownershipRules: project.ownershipRules ?? [],
        },
      }),
      inputFiles: () => [...new Set([...explicitInputs, ...sourceTextCache.keys()])].sort(compareText),
    };
  } catch (error) {
    if (error instanceof InputFailure) {
      return failure({
        kind: error.kind,
        code: error.code,
        message: error.message,
        ...(error.file === undefined ? {} : { file: error.file }),
      });
    }
    if (error instanceof FormIndexFailure) {
      return failure({
        kind: "configuration",
        code: error.code,
        message: error.message,
      });
    }
    return failure({
      kind: "internal",
      code: "compiler.unexpected_failure",
      message: "The compiler failed unexpectedly.",
    });
  }
}

function publicCheckResult(result: ProjectAnalysisResult): CheckProjectResult {
  return result.ok
    ? { ok: true, report: result.report }
    : result;
}

async function createRuntimeManifestV2(
  features: readonly ParsedFeature[],
  readSource: (file: string) => Promise<string>,
  producerVersion: string,
  analysisId: ContentDigest,
  emitPages: boolean,
  documents: ReadonlyMap<string, FormIndex["documents"][number]>,
): Promise<RuntimeManifestV2> {
  const pagesByRoute = new Map<string, RuntimePage>();
  const actionRoutes = new Set<string>();
  const actions: RuntimeManifestV2["actions"][number][] = [];

  for (const parsed of features) {
    const featureRoot = path.posix.dirname(parsed.path);
    for (const action of [...parsed.feature.actions].sort((left, right) =>
      compareText(left.id, right.id)
    )) {
      const key = [parsed.feature.feature.id, action.id] as const;
      const id = actionRegistryKey(key);
      const routeKey = `${action.route.method}\u0000${action.route.path}`;
      if (actionRoutes.has(routeKey)) {
        throw new InputFailure(
          "configuration",
          "runtime_manifest.duplicate_action_route",
          `Runtime action route ${action.route.method} ${JSON.stringify(action.route.path)} is declared more than once.`,
          parsed.path,
        );
      }
      actionRoutes.add(routeKey);
      actions.push({
        id, key,
        method: "POST",
        path: action.route.path,
        handlerId: id,
        input: action.input,
      });

      if (emitPages && action.form.documentPath !== undefined) {
        const template = joinProjectPath(featureRoot, action.form.template);
        if (!template.endsWith(".html") || documents.get(template)?.sourceKind !== "mensor/static-html") {
          throw new InputFailure("configuration", "runtime_manifest.non_static_page",
            "A runtime page must use a static HTML template.", template);
        }
        const html = await readSource(template);
        const page: RuntimePage = {
          id: JSON.stringify(["page", action.form.documentPath]),
          method: "GET",
          path: action.form.documentPath,
          html,
        };
        const existing = pagesByRoute.get(page.path);
        if (existing !== undefined && existing.html !== page.html) {
          throw new InputFailure(
            "configuration",
            "runtime_manifest.page_conflict",
            `GET page ${JSON.stringify(page.path)} is backed by different templates.`,
            parsed.path,
          );
        }
        if (existing === undefined) {
          pagesByRoute.set(page.path, page);
        }
      }
    }
  }

  const candidate: RuntimeManifestV2 = {
    manifestVersion: 2, analysisId,
    producer: { name: "mensor", version: producerVersion },
    pages: [...pagesByRoute.values()],
    actions,
  };
  const serialized = serializeRuntimeManifestV2(candidate);
  const parsed = parseRuntimeManifestV2(serialized);
  if (!parsed.ok) {
    throw new Error("Serialized RuntimeManifestV2 did not parse.");
  }
  return parsed.value;
}

function validateProjectFeatures(features: readonly ParsedFeature[]): void {
  const featureIds = new Map<string, string>();
  const featureRoots = new Map<string, string>();
  for (const parsedFeature of features) {
    const featureId = parsedFeature.feature.feature.id;
    const existingIdPath = featureIds.get(featureId);
    if (existingIdPath !== undefined) {
      throw new InputFailure(
        "configuration",
        "feature_contract.duplicate_feature_id",
        `Feature id ${JSON.stringify(featureId)} is declared by both ${JSON.stringify(existingIdPath)} and ${JSON.stringify(parsedFeature.path)}.`,
        parsedFeature.path,
      );
    }
    featureIds.set(featureId, parsedFeature.path);

    const featureRoot = path.posix.dirname(parsedFeature.path);
    const existingRootPath = featureRoots.get(featureRoot);
    if (existingRootPath !== undefined) {
      throw new InputFailure(
        "configuration",
        "feature_contract.duplicate_root",
        `Feature root ${JSON.stringify(featureRoot)} contains both ${JSON.stringify(existingRootPath)} and ${JSON.stringify(parsedFeature.path)}.`,
        parsedFeature.path,
      );
    }
    featureRoots.set(featureRoot, parsedFeature.path);
  }
}

function featureTemplatePaths(
  featureContractPath: string,
  feature: FeatureContract,
  discovered: ReadonlySet<string>,
  requireStaticHtml: boolean,
): readonly string[] {
  const featureRoot = path.posix.dirname(featureContractPath);
  const templates = new Set<string>();
  for (const action of feature.actions) {
    const templateFile = assertRelativePosixPath(
      action.form.template,
      "form template",
    );
    const projectTemplate = joinProjectPath(featureRoot, templateFile);
    if (requireStaticHtml && !projectTemplate.endsWith(".html")) {
      throw new InputFailure(
        "configuration",
        "form.template_kind_unsupported",
        `Form template ${JSON.stringify(projectTemplate)} must be static HTML unless project.formIndex is configured.`,
        projectTemplate,
      );
    }
    if (!discovered.has(projectTemplate)) {
      throw new InputFailure(
        "configuration",
        "form.template_not_discovered",
        `Form template ${JSON.stringify(projectTemplate)} is not a discovered source file.`,
        projectTemplate,
      );
    }
    templates.add(projectTemplate);
  }
  return [...templates].sort(compareText);
}

function measure<T>(
  timing: CompilerTiming | undefined,
  phase: CompilerPhase,
  operation: () => Promise<T>,
): Promise<T> {
  return timing === undefined ? operation() : timing.measure(phase, operation);
}

function measureSync<T>(
  timing: CompilerTiming | undefined,
  phase: CompilerPhase,
  operation: () => T,
): T {
  return timing === undefined ? operation() : timing.measureSync(phase, operation);
}

function checkFeaturePlacement(
  featureContractPath: string,
  featureText: string,
  feature: FeatureContract,
  fileRoles: readonly FileRoleContract[],
  discovered: ReadonlySet<string>,
): readonly Diagnostic[] {
  const featureRoot = path.posix.dirname(featureContractPath);
  const diagnostics: Diagnostic[] = [];

  feature.actions.forEach((action, actionIndex) => {
    const handlerFile = assertRelativePosixPath(action.handler.file, "handler file");
    const projectFile = joinProjectPath(featureRoot, handlerFile);
    if (!discovered.has(projectFile)) {
      throw new InputFailure(
        "configuration",
        "handler.not_discovered",
        `Handler file ${JSON.stringify(projectFile)} is not a discovered source file.`,
        projectFile,
      );
    }
    const expectedSlot = fileRoles.find((entry) => entry.role === action.handler.role);
    if (expectedSlot === undefined) {
      throw new InputFailure(
        "configuration",
        "handler.role_unknown",
        `Handler role ${JSON.stringify(action.handler.role)} has no fileRoles declaration.`,
        featureContractPath,
      );
    }
    const actualRole = classifyRole(handlerFile, fileRoles) ?? "unclassified";
    if (actualRole === action.handler.role) {
      return;
    }

    diagnostics.push({
      code: "file.role_mismatch",
      severity: "error",
      category: "project-structure",
      message: `Action handler ${JSON.stringify(action.id)} must have role ${JSON.stringify(action.handler.role)}, but ${JSON.stringify(handlerFile)} is classified as ${JSON.stringify(actualRole)}.`,
      file: projectFile,
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 0 },
      },
      facts: {
        actionId: action.id,
        actualRole,
        expectedRole: action.handler.role,
        expectedWithinFeature: expectedSlot.withinFeature,
        featureId: feature.feature.id,
        handlerFile,
      },
      related: [
        {
          role: "handler-declaration",
          message: "This action contract declares the handler path and expected role.",
          file: featureContractPath,
          range: handlerFileRange(featureText, actionIndex),
        },
      ],
      repair: {
        strategy: "move-handler-to-role",
        hint: `Move the handler into feature directory ${JSON.stringify(expectedSlot.withinFeature)}.`,
        mustPreserve: [
          `action ${action.id}`,
          `handler export ${action.handler.export}`,
          `expected role ${action.handler.role}`,
        ],
        mustNot: [
          `reclassify ${actualRole} files as ${action.handler.role}`,
          "remove the handler declaration",
        ],
      },
    });
  });

  return diagnostics;
}

function validateFileRoles(fileRoles: readonly FileRoleContract[]): void {
  for (let index = 0; index < fileRoles.length; index += 1) {
    const current = fileRoles[index];
    if (current === undefined) {
      continue;
    }
    assertRelativePosixPath(current.withinFeature, "fileRoles.withinFeature");
    for (let compareIndex = index + 1; compareIndex < fileRoles.length; compareIndex += 1) {
      const other = fileRoles[compareIndex];
      if (other === undefined) {
        continue;
      }
      if (current.role === other.role) {
        throw new InputFailure(
          "configuration",
          "file_roles.duplicate_role",
          `File role ${JSON.stringify(current.role)} is declared more than once.`,
        );
      }
      if (directoriesOverlap(current.withinFeature, other.withinFeature)) {
        throw new InputFailure(
          "configuration",
          "file_roles.overlap",
          `Feature directories ${JSON.stringify(current.withinFeature)} and ${JSON.stringify(other.withinFeature)} overlap.`,
        );
      }
    }
  }
}

function directoriesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

function classifyRole(
  relativeFeatureFile: string,
  fileRoles: readonly FileRoleContract[],
): string | undefined {
  return fileRoles.find((entry) =>
    relativeFeatureFile.startsWith(`${entry.withinFeature}/`),
  )?.role;
}

function createInspection(project: ProjectContractV2): InspectionReport {
  return {
    filePlacement: {
      state: "checked",
      basis: "file-roles",
    },
    forms: {
      state: "checked",
      basis: project.formIndex === undefined
        ? "static-html-form-index"
        : "form-index",
    },
    handlers: {
      state: "checked",
      basis: "static-module-facts",
    },
    moduleBoundaries: {
      state: (project.boundaries?.length ?? 0) > 0
        ? "checked"
        : "not-configured",
      basis: "module-graph",
    },
    ownership: {
      state: (project.ownershipRules?.length ?? 0) > 0
        ? "checked"
        : "not-configured",
      basis: "ownership-rules",
    },
    routes: {
      state: project.routeIndex === undefined ? "not-configured" : "checked",
      basis: "route-index",
    },
    runtimeSemantics: {
      state: "out-of-scope",
      basis: "none",
    },
  };
}

function compareDiagnostics(left: Diagnostic, right: Diagnostic): number {
  return (
    compareText(left.file, right.file) ||
    left.range.start.line - right.range.start.line ||
    left.range.start.character - right.range.start.character ||
    compareText(left.code, right.code)
  );
}

function contractFailure(
  file: string,
  issues: readonly ContractIssue[],
  stage?: ContractStage,
  hint = "",
): CheckProjectFailure & { stage?: ContractStage } {
  const result = failure({
    kind: "configuration",
    code: "contract.invalid",
    message: `Contract file ${JSON.stringify(file)} is invalid.` + hint,
    file,
    issues,
  });
  return stage ? { ...result, stage } : result;
}

function failure(failureValue: CompilerFailure): CheckProjectFailure {
  return { ok: false, failure: failureValue };
}

export async function persistentAnalysis(options: CompileProjectOptions, tracking?: AnalysisInputs) {
  const ids = new Map<string, string>();
  const analysis = await checkProjectInternal({ ...options, producerVersion: defaultProducerVersion }, undefined, 8, undefined, undefined, ids, tracking);
  if (!analysis.ok) throw analysisError(analysis.failure, analysis.stage);
  if (new Set(ids.values()).size !== ids.size) throw new DiagnosticError("Duplicate persistent ID across features.",
    "[feature.identity] /actions — Check persistentId uniqueness across features.");
  function identify<T extends { key: readonly [string, string] }>(row: T) {
    const persistentId = ids.get(actionRegistryKey(row.key));
    if (!persistentId) throw new Error("Missing action identity.");
    return { ...row, persistentId };
  }
  const report = { ...analysis.report, schemaVersion: 4 as const, actions: analysis.report.actions.map(identify) };
  const manifest = analysis.manifest && { ...analysis.manifest, manifestVersion: 3 as const,
    actions: analysis.manifest.actions.map(a => {
      const id = identify(a).persistentId;
      return { ...a, id, handlerId: id };
    }) };
  const projectEvidence = () => {
    const snapshot = analysis.snapshot();
    const inventoryDigest = manifest ? createContentDigest(serializeRuntimeManifestV3(manifest)) : null;
    const evidence = { ...snapshot, schemaVersion: 2 as const, report, targets: snapshot.targets.map(identify), inventoryDigest };
    return { snapshot, evidence };
  };
  let projected: ReturnType<typeof projectEvidence> | undefined;
  const projection = () => projected ??= projectEvidence();
  const index = async () => {
    const { snapshot, evidence } = projection();
    const impact = await impactFromAnalysis(analysis, snapshot);
    if (!impact.ok) throw new Error(impact.failure.message);
    return { ...impact.index, schemaVersion: 2 as const, snapshot: evidence };
  };
  return { report, get evidence() { return projection().evidence; }, index, async artifacts() {
    if (!manifest) throw new DiagnosticError("Release requires a passing manifest deployment.",
      "[release.build] Run check and resolve errors. Verify /deployment is manifest before building a release.");
    return { manifest, index: await index() };
  } };
}
