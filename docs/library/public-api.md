# Public API

## 2.10 composition explanations

The compiler exports explainComposition(root, file) returning Promise<CompositionExplanationV1>. The contract package exposes that type and validateCompositionExplanationV1. Missing routes reference feature IDs in a separate table of all accompanying routes. Lists are deterministic. No output directory is accepted. See [usage](../releasing/2.10.0.md).

## 2.9 revision verification

The internal readRevision path checks component byte budgets before reading file contents. Public signatures, returned reports and static rules are unchanged. No cache is shared between calls or locations. See [2.9 behavior](../releasing/2.9.0.md).

## 2.8 combined analysis

The optional createProjectAnalyzer() factory returns an async function taking a project root. It uses the default project settings and returns all three ProjectAnalysis outputs. Reuse that function within a trusted process to keep one passed result and its source text in memory. Directory membership, file contents and identities are checked again before returning independent copies. A changed input triggers a full analysis. Discard the function to release the cache. Use analyzeProject for custom settings or a fresh analysis. This cache is independent of release verification and persisted checkpoints.

The compiler exports analyzeProject, ProjectAnalysis and AnalysisOutput. Supply ProjectOptions with an optional outputs array. Omission selects report (v4), snapshot (v2) and impact (v2). A literal selection narrows the returned keys. A dynamic array can return a partial result. Empty, duplicate and unknown selections reject. See [examples and consistency guarantees](../releasing/2.8.0.md).

## 2.7 SARIF output

The default @0disoft/mensor-cli export formatDiagnosticReportSarif now accepts a completed DiagnosticReportV4. An input failure envelope is not a diagnostic report. v4 artifact URIs encode each path segment, including related files. Retain the original JSON report for analysis identity and inspection coverage.

## 2.6 input diagnostics

The compiler exports describeInputFailure(error: unknown): string. Pass an exception from the same installed compiler to get human guidance. Unknown errors receive a fixed fallback. The original exception message remains available to existing consumers. Avoid logging raw exceptions or treating guidance text as a stable machine identifier.

## 2.5 producer compatibility

compareEvidence and traceImpact reject unsupported producer versions before private normalization. Existing public signatures, release IDs, schema versions and static rules remain unchanged. See [supported inputs](../releasing/2.5.0.md).

createReferenceRuntime validates and freezes its private v3 manifest copy. Invalid manifests and registry mismatches throw ReferenceRuntimeConfigurationError. Editing a prepared review summary, template or previous result cannot alter subsequent verification. Save an edited order separately and verify its serialized text against the original context.

## 2.4 mixed deployment recovery

The compiler exports checkRecovery(root, file) and RecoveryReport. The promise resolves to a static verdict or rejects invalid evidence. The contract package adds RecoveryV1, RouteProvider and validateRecoveryV1. No existing order or state shape changes. See the [recovery guide](../releasing/2.4.0.md).

## 2.3 packed review

packReview(root, file, output) publishes a fresh transport file and returns a digest and counts. preparePackedReview(root, file) exposes the same review operations as prepareReview. Both return promises. See the [packed review guide](../releasing/2.3.0.md).

## 2.2 release composition

The compiler adds composeRevisions(root, partsFile, output?) and CompositionReport. The contract package adds CompositionV1 and validateCompositionV1. A missing output argument requests inspection only. The 2.0 review API accepts the emitted directory and release ID. See the [composition guide](../releasing/2.2.0.md).

## 2.1 action history

The compiler exports analyzeHistory(root, file) and HistoryReport. The contract package adds RevisionRef, ActionLineageV1 and validateActionLineageV1. Existing v2 inputs and orders retain their wire formats. See the [history guide](../releasing/2.1.0.md).

## 2.0 contract

The compiler root provides checkProject, snapshotProject, indexProjectImpact, buildRevision and prepareReview. The reference runtime requires ID-keyed handlers and guards. For a 1.x comparison only, use the migration-v1 export of those packages. See the [migration guide](../releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

The compiler exports [reviewReleaseFiles](../releasing/1.23.0.md), ReleaseReviewInputs and ReleaseReview. Extend the RetentionBundles inputs with order and optional rollout renames. An optional second DeploymentExplanation[] receives the order notes on success. The promise returns { ok: true, report: ReleaseReview } or CheckProjectFailure. Check report.status even when ok is true.

The compiler also accepts [RetentionBundles](../releasing/1.22.0.md) in checkRetentionFiles. Provide root, baselineBundle, currentBundle, retained and optional fullServers. An inclusion record prevents a fullServers declaration for that side. Use either two directories or two manifest paths. The returned RetentionReport v1 and failure union are unchanged.

The compiler exports [verifyRolloutOrdersFiles](../releasing/1.20.0.md), RolloutBatch and RolloutCandidate. Supply the same inputs as planRolloutFiles plus orders, a readonly array of 1 to 50 project-relative paths. The promise resolves to { ok: true, report: RolloutBatch } or CheckProjectFailure. Inspect every candidate status even when ok is true.

The [1.19 CLI update](../releasing/1.19.0.md) leaves compiler exports and public result types unchanged. Usage errors remain in the CLI.

The compiler exports `checkRetentionFiles(options: RetentionInputs)` returning a promise of `{ ok: true, report: RetentionReport }` or CheckProjectFailure. Each RetainedManifest specifies manifest and optional baselineRenames and currentRenames paths. Optional fullServers lists complete inventories. Validation failures identify the server or one-based retained position and include the target for rename errors. Use issue codes for automation. See [RetentionComparison and scope semantics](../releasing/1.18.0.md).

The compiler exports `prepareRolloutVerification(inputs: RolloutInputs, notes?: DeploymentExplanation[]): ContractResult<PreparedRolloutVerification>`. Call `value.verify(orderText)` for a fresh `ContractResult<RolloutVerification>` per candidate. Notes accumulate once at preparation. See [scope, invalidation and examples](../releasing/1.17.0.md).

The compiler accepts `RolloutBundles` with root, baselineBundle, currentBundle and optional renames in planRolloutFiles and verifyRolloutOrderFiles. Verification also requires order. Use either the directory pair or the four explicit paths. The frozen deploymentBundleFiles constant defines the filenames. String-based RolloutInputs accepts optional baselineInclusion and currentInclusion JSON texts. See [bundle validation](../releasing/1.15.0.md).

The compiler exports `serializeRolloutOrder(plan: RolloutPlan): string | undefined`. Pass a fresh planned result to obtain an [editable v1 order](../releasing/1.14.0.md) ending in LF. Manual and blocked results return undefined.

The compiler exports verifyRolloutOrder(inputs, orderText, notes?) returning ContractResult<RolloutVerification> and async verifyRolloutOrderFiles(options, notes?) taking the same file options as planRolloutFiles plus order. Success returns a report, failure returns CheckProjectFailure. See [RolloutOrder and RolloutConflict](../releasing/1.13.0.md) for the v1 shapes.

The optional final `DeploymentExplanation[]` parameter on compareDeployments, compareDeploymentFiles, planRollout and planRolloutFiles collects [submission and ordering notes](../releasing/1.12.0.md) separately. The original result types are unchanged.

The compiler exports `compileDeploymentArtifacts(options, features?)` and `DeploymentArtifactsResult`. Success adds the full impact `index` and optional partial `inclusion` to a compilation. Omit features for full output. An explicit empty list is invalid. See [bundle](../releasing/1.10.0.md).

Use the compiler export `inspectForm({ root, source })` for [read-only static HTML inventory](../releasing/1.9.0.md). It returns a promise of `FormInspectionResult`, either `{ ok: true, report: FormInspection }` or CheckProjectFailure.

## 1.8 rollout plans

planRollout(inputs: RolloutInputs) accepts canonical baseline and current
manifest strings plus baselineIndex, currentIndex and optional renames JSON.
It returns ContractResult<RolloutPlan>. planRolloutFiles takes the same
names as relative paths and requires root. It resolves to { ok: true, report }
or CheckProjectFailure. Review [status and limitations](../releasing/1.8.0.md).

## 1.7 deployment compatibility

compareDeployments(baseline, current, renames?) takes JSON strings and
returns ContractResult<CompatibilityReport>. compareDeploymentFiles takes
root, baseline, current and optional renames in one options object. It resolves
to { ok: true, report } or CheckProjectFailure. Each CompatibilityPair
contains FormCompatibility records with SubmissionIssue codes. See
[deployment compatibility](../releasing/1.7.0.md).

## 1.6 partial manifests

compilePartialProject(options: CompileProjectOptions | PartialDeploymentSelection, features: readonly string[])
returns Promise<PartialCompileResult>. Successful results retain the full
report and inputFiles alongside the projected manifest and a PartialInclusion
record. Existing compile failures and diagnostics apply. For a trusted deployment list pass { apps, alias } with a unique alias on each project entry. Only the matching project is checked. The record lists
selected features, analysisId, manifestDigest and each action key, page,
formId and reason (selected or shared-page). See [example](../releasing/1.6.0.md).

## 1.4 split checks

checkProjectSplit(options: CheckProjectOptions, count: 2 | 4) resolves to
{ result: CheckProjectResult, merged: boolean }. Other counts reject with
RangeError. The flag records completion of the local merge. Inspect result
for the actual verdict, including subsequent global failures. See the
[adoption guide](../releasing/1.4.0.md).

## 1.3 incremental checks

createIncrementalChecker(options?: IncrementalOptions) returns an IncrementalChecker.
Its check(CheckProjectOptions) resolves to IncrementalResult with result
(CheckProjectResult) and stats (IncrementalStats). Reuse the instance for
memory hits or pass cacheDirectory for private disk storage. Set verify to
compare with checkProject. See [examples](../releasing/1.3.0.md).

## 1.2 impact review

[Impact review](../releasing/1.2.0.md) is an optional reverse traversal over
two independent symbol graphs. indexProjectImpact captures the graph from the
same inputs as the snapshot. traceImpact accepts JSON strings. traceImpactFiles
uses the bounded file reader. Old and new action keys are paired only after
separate traversal. Uncertain results cannot authorize skipping inspection.

## 1.1 evidence comparison

The optional [comparison step](../releasing/1.1.0.md) uses snapshotProject to capture the same parsed inputs as check. The compiler exposes compareEvidenceFiles for bounded file access. The contract package exposes compareEvidence, parseEvidenceSnapshot and parseActionRenames for in-memory consumers. Baselines and mappings are reviewed inputs. Existing check verdicts are independent of this step.

- Status: Active
- Owner: Maintainer

## Current Package Surface

The compiler's `@0disoft/mensor-compiler/hono-jsx` subpath exports
`extractHonoJsxFormDocument(sourcePath, source)`, a bounded source-only TSX
primitive returning one FormIndex document. It does not establish renderer
activation, read files or execute source. Use `mensor index-hono-jsx-forms`
for the CLI-owned configuration checks and atomic artifact workflow. The
root also exposes the 1.0 migration and extraction APIs. See
[the subset contract](../architecture/hono-jsx-form-index-v1.md).

`@0disoft/mensor-contract` is the publishable serializable contract package and
exports:

- `parseProjectContractV2`, `parseCheckOutputV3`, `actionRegistryKey`,
  `parseRouteIndexV2`, `serializeRouteIndexV2`, `parseRuntimeManifestV2` and
  `serializeRuntimeManifestV2` for 1.0, alongside legacy readers below
- `parseJsonc(text)` for strict JSONC parsing with duplicate-key detection;
- `parseProjectContract(text)`;
- `parseFeatureContract(text)`;
- `parseDiagnosticReport(text)`;
- `parseDiagnosticReportV2(text)` and `parseCheckOutputV2(text)`;
- `parseRouteIndex(text)` and `serializeRouteIndex(value)`;
- `parseFormIndex(text)` and `serializeFormIndex(value)`;
- `parseRuntimeManifest(text)` and `serializeRuntimeManifest(value)`;
- `isJsonValue(value)`; and
- serializable contract, diagnostic, issue, and result types.

`DiagnosticReport` remains the revision-1 compatibility name.
`DiagnosticReportV1`, `DiagnosticReportV2`, `CheckFailureEnvelopeV2`, and
`CheckOutputV2` remain available for archived artifacts. Current consumers use CheckOutputV3.

Each parser returns `ContractResult<T>`. Syntax, duplicate-key, and schema
failures are values with deterministic issues; they are not thrown exceptions.
The parser does not read files, execute configuration, mutate input, inject
schema defaults, or access the network.

## Current Compiler Surface

`@0disoft/mensor-compiler` exports:

```ts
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

export function checkProject(
  options: CheckProjectOptions,
): Promise<CheckProjectResult>;

export function compileProject(
  options: CompileProjectOptions,
): Promise<CompileProjectResult>;

export function extractStaticHtmlFormDocument(
  file: string,
  html: string,
): FormIndexDocument;
```

`CheckProjectResult` separates a completed check and its `DiagnosticReportV3` from
configuration, filesystem, and unexpected compiler failures. Project placement
violations are diagnostics in a successful compiler result; malformed contracts
and unreadable inputs are typed failures.

Report version 3 is the only supported selection. Check report.status for
passed, failed or unverified. Check and compile share the dispatch validation
step. Only a clean manifest deployment can emit RuntimeManifest v2.
The compiler exports planMigration for read-only v1 review and
extractRouteFacts plus HonoRouteIndexError for explicit route indexers.
See the [migration guide](../releasing/1.0.0.md).

In the current unreleased checkout, its successful result also contains
`inputFiles`: sorted, unique root-relative
paths of the project/feature contracts, configured indexes, and source contents
consumed by analysis or manifest creation. Hosts that materialize an artifact
must keep its destination distinct from these inputs. This additive library
result field is not included in RuntimeManifest v2 or CLI JSON reports and does
not add filesystem reads, writes, or absolute paths.

`extractStaticHtmlFormDocument` is the pure extraction boundary shared by the
built-in provider and explicit TypeScript template producer. It performs no
filesystem, module loading, network, or source execution. Callers remain
responsible for source binding, byte digests, and offsetting ranges when the
HTML fragment is embedded in another language.

## Current CLI Library Surface

`@0disoft/mensor-cli` exports `runCli`, `cliVersion`, and
`formatDiagnosticReportSarif(report)`. The formatter accepts DiagnosticReport
v1, v2, v3 or v4 and returns deterministic SARIF 2.1.0 Plus Errata 01
JSON. It performs no filesystem or environment access and adds no host path,
time, source snippet, or process metadata.

The compiler walks the configured source root in code-unit sorted order, skips
symlinks, enforces file-count and file-byte limits, and never imports inspected
source. It currently implements action-handler placement plus static HTML form
linking for required-field presence and rejection of named fields that are
neither bound nor explicitly ignored. It also compares static form method and
resolved action facts with the linked action route. Omitted and empty actions
resolve through the optional contract `documentPath`, which becomes required
for those forms, while non-empty literal actions remain backward compatible.
Action mismatch facts expose the source of the resolved path. The compiler
rejects checkbox or repeated select controls bound to the scalar text decoder.
Radio controls sharing one form and wire name are one scalar field, while inert
`template` content is not part of the static form index. Feature contract v1
also exposes integer, decimal, checkbox, enum, and repeated scalar decoders with
schema-to-decoder and control-shape validation.
It extracts explicit TypeScript/JavaScript exports, ignores lexically shadowed
CommonJS-like calls, resolves local import edges, and applies optional
project-owned direct or transitive role boundaries. Handler and boundary rules
share one lazy source-fact index so each source file is read and parsed at most
once per check. External package imports remain graph leaves.
Optional ownership rules also enforce suffix-based test and i18n slots without
inferring a feature owner from file content or naming conventions.

An optional project `formIndex` selects a canonical source-bound template fact
artifact. The compiler verifies every document and linked template before form
rules run. Omitting it retains the built-in static HTML provider.

External deployments must provide routeIndex and routeSources. The compiler
re-extracts the named registrations and direct import calls before comparing
them with feature handlers. The Node and Hono profiles are bounded. Missing
routes, mismatches and unverified calls have separate diagnostics.

## Export Policy

- Only paths declared in package `exports` are public.
- Internal parser, Ajv, schema compilation, and issue-normalization modules are
  not deep-import contracts.
- Public values crossing package boundaries are immutable and serializable.
- Raw JSONC trees, Ajv errors, TypeScript AST, and HTML parser trees are never
  public API.
- Database models and framework runtime objects are outside this product.

`internal/fixture-kit` is not a public API. Its repair evaluator is repository
test infrastructure and may change with the fixture corpus without a public
compatibility promise.

## Current Reference Runtime Surface

`@0disoft/mensor-reference-runtime` exports `createReferenceRuntime(options)`,
`ReferenceRuntimeConfigurationError`, and immutable TypeScript contracts for
the action guard, handler registry, request metadata, limits, validated handler
context, and HTML or redirect results.

The constructor validates and canonicalizes RuntimeManifest v2, requires exact
JSON tuple handler ids and an action guard for action-bearing manifests, and returns a
single `handle(request)` function. The package depends only on
`@0disoft/mensor-contract`; source scanning and compiler APIs are forbidden.

Guards and handlers receive the tuple actionKey and the serialized actionId.
Request bodies are URL-encoded and bounded. Unknown fields, duplicate scalar
fields, unsafe property names, decoder failures, and schema failures are
rejected before handler invocation. Host policy, authentication, CSRF tokens,
sessions, persistence, HTML escaping, and deployment are not public runtime
services.

## Current CLI Surface

`@0disoft/mensor-cli` exports `runCli(options)` for process-isolated testing and host
embedding, plus the `mensor` executable. The library function receives argv,
cwd, stdout, and stderr ports explicitly and returns an exit status without
mutating global process state. The executable is the only module that writes to
the real process streams and `process.exitCode`.

## Schema Ownership

The package-local `packages/contract/spec` directory is the schema source of
truth. TypeScript interfaces are derived public surfaces and must remain aligned
through fixture and negative validation tests. The build copies the exact schema
files into `dist/spec`; package exports expose only those copied artifacts. A
second hand-maintained schema copy is forbidden.

## Compatibility

The four public packages share one release version. The 1.x line keeps the
1.0 deployment, registry key and check contracts. Breaking public changes
require a major release, release notes and migration guidance. Older version
entries below describe historical behavior.

Serialized contracts carry their own schema version. Package version and
schema version do not advance together unless both implementation and wire
format change. A public diagnostic code cannot silently change meaning.

Version `0.0.50` includes optional `form.documentPath` authoring and the
required `actualActionSource` fact to `form.action_mismatch`. The latter is a
pre-release breaking diagnostic shape change; no preview compatibility promise
exists yet.

Version `0.0.51` requires action form template paths to end in `.html`, aligning
the authoring schema with the static-HTML-only compiler boundary.

Version `0.1.0` adds the optional project `routeIndex`, the public RouteIndex v1
schema/parser/serializer, source freshness verification, and the
`route.missing` diagnostic. It also finalizes the first publication identities
as `@0disoft/mensor-contract`, `@0disoft/mensor-compiler`, and
`@0disoft/mensor-cli`; the provisional private `@mensor/*` identities were
never published and have no compatibility promise.

Version `0.2.0` adds opt-in Check Output v2, its public schema and parsers,
typed compiler overloads, and CLI report revision selection. Revision 1 remains
the default wire and library contract.

## Deprecation

Before `1.0`, a published public API should be deprecated for at least one
minor release when a safe compatibility wrapper is practical. Diagnostic codes
are reserved after removal. Migration notes must state whether consumers need
source changes, config changes, snapshot updates, or only a package upgrade.

## Artifact Policy

Published packages contain compiled code, declarations, licenses, and directly
owned schemas or documentation only. Fixtures, benchmarks, private evaluation
data, source maps containing absolute local paths, and repository operations
documents are excluded unless a consumer contract explicitly requires them.

The aggregate validation packs all four publishable packages and forces the
local tarballs into an isolated consumer. Public third-party dependencies use
normal package-manager resolution. The consumer must execute the installed
`mensor` binary successfully for a valid fixture and return the documented
diagnostic exit status for an invalid fixture.

## History explanations (2.11)

The compiler exports explainHistory(rootPath: string, file: string) returning Promise<HistoryExplanationV1>. The contract exports HistoryExplanationV1 and validateHistoryExplanationV1. See [merge evidence](../releasing/2.11.0.md) for the read-only semantics and rollback.

## Review pack publication (2.12)

packReview keeps its arguments and result. Staged I/O and link errors reject the promise. A competing destination returns EEXIST. See [storage and cleanup](../releasing/2.12.0.md).

## Rollout order comparison (2.13)

prepareReview and preparePackedReview expose compareFiles(files: readonly string[], reference: number) returning Promise<OrderComparisonV1>. Reference numbers start at 1. The contract exports OrderComparisonV1 and validateOrderComparisonV1. See [examples](../releasing/2.13.0.md).

## Recovery batches (2.14)

checkRecoveryBatch(rootPath: string, file: string) returns Promise<RecoveryBatchReportV1>. The contract exports RecoveryBatchV1, RecoveryBatchReportV1 and their validate-prefixed validators. See [examples and error isolation](../releasing/2.14.0.md).

## Mensor 3.0 candidate

The [3.0 candidate](../releasing/3.0.0.md) reuses the four package names under major/ with separate 3.0.0 manifests. Install the matching archives together. The existing 2.x entry points retain their contracts.

The [3.1 compiler](../releasing/3.1.0.md) adds ownerMessage and selectRouting. buildRevision returns moves. reviewRelease reports transfers and routing.

[3.2](../releasing/3.2.0.md) adds an optional cross probe to collectObservation, rollout results and createRolloutRuntime via the reference runtime's /rollout export.

[3.3](../releasing/3.3.0.md) adds optional following patches to documents.draft, prepareQueueTransfer in /handoff and browser-only openQueueJournal in /queue under the reference runtime.

[3.4](../releasing/3.4.0.md) adds optional receipts settings and document lookup, pauseWriter and adoptWriter methods. Existing callers retain duplicate rejection.

[3.5](../releasing/3.5.0.md) adds optional action inheritance, revision.succession, reconcileBranches, createSuccessionRuntime, operationId, branchReceipts and sqliteClaims.

[3.6](../releasing/3.6.0.md) adds a registry argument to buildRevision, observeProviders, reviewDeployment, the providers CLI command and createProviderDeployment under the runtime /providers export.

[3.7](../releasing/3.7.0.md) adds compiler createProjectAnalyzer, AnalysisScope and AnalysisMode plus contract recompileManifest. The analyzer starts in shadow mode and supports analyze, review, reviewDeployment and clear.

[3.8](../releasing/3.8.0.md) adds sqliteHistory and Retention under @0disoft/mensor-reference-runtime/history. Its store opts into private DocumentState.journal capture. Only trusted server code may call preview, publish, restore, replay and undoDraft.

[3.9](../releasing/3.9.0.md) adds rehearseRecovery and RecoveryFixture at @0disoft/mensor-reference-runtime/rehearsal. The server-side API returns a shadow result with approved set to false. The queue entry point retains openQueueJournal and Checkpoint.

In [3.9](../releasing/3.9.0.md), prepareQueueTransfer holds invalid destination values, including the last batch. A restored checkpoint accepts a distinct transfer without regressing its confirmation point. Exit codes and persisted formats are unchanged.
