# @0disoft/mensor-compiler

## 2.10 composition explanations

Call `await explainComposition(root, "parts.json")` to inspect candidate features and their full route sets without publishing anything. See the [2.10 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.10.0.md).

## 2.9 revision verification

Keep release directories immutable while reading. A detected change rejects the read. The existing component budgets are applied before body allocation. See the [2.9 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.9.0.md).

## 2.8 combined analysis

Use `await analyzeProject({ root, outputs: ["report", "snapshot"] })` for a single analysis. Omit outputs to include the impact index as well. The promise rejects on detected input changes. See the [2.8 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.8.0.md).

## 2.6 input diagnostics

Call `describeInputFailure(error)` on a caught compiler error for safe first-failure guidance. See the [2.6 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.6.0.md).

## 2.4 mixed deployment recovery

Use await checkRecovery(root, "recovery.json") to test an observed route-by-route state against an explicit target and steps. See the [recovery guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.4.0.md).

## 2.3 packed review

Use packReview(root, contextFile, output) and preparePackedReview(root, packFile) to verify orders without access to the original directories. See the [packed review guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.3.0.md).

## 2.2 release composition

Use await composeRevisions(root, "parts.json", "combined") to export a proven union. Omit the output directory to inspect coverage. See the [composition guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.2.0.md).

## 2.1 action history

Use await analyzeHistory(root, "lineage.json") for moves, retirement, label reuse and candidate submission compatibility. See the [history guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.1.0.md).

## 2.0 contract

checkProject({root}) returns a v4 report. Use buildRevision({root, output:"old", parent:null}) and prepareReview(root,"review.json") for release work. See the [migration guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

Deterministic source contract checker for Mensor projects.

## Install

```text
pnpm add @0disoft/mensor-compiler
```

Node.js 22 or newer is required.

## Check A Project

```js
import { checkProject } from "@0disoft/mensor-compiler";

const result = await checkProject({ root: process.cwd() });

if (!result.ok) {
  process.exitCode = result.failure.kind === "configuration" ? 2 : 3;
  console.error(result.failure);
} else {
  const { report } = result;
  process.exitCode = report.status === "passed" ? 0 : report.status === "unverified" ? 2 : 1;
  console.log(JSON.stringify(report, null, 2));
}
```

## Compile A Runtime Manifest

```js
import { compileProject } from "@0disoft/mensor-compiler";

const result = await compileProject({ root: process.cwd() });
if (result.ok) {
  process.stdout.write(`${JSON.stringify(result.manifest, null, 2)}\n`);
}
```

Project v2 requires a deployment choice. Only manifest deployments can compile.
The compiler emits a manifest only after every configured diagnostic passes.
The artifact contains static GET page HTML, POST routes, handler ids, and form
decode contracts; it contains no source path, AST node, or executable handler.
In the current, unreleased checkout, the successful result's separate
`inputFiles` list identifies consumed inputs
as sorted root-relative paths. Do not overwrite one of these files when storing
`result.manifest`; the CLI enforces this boundary for `--out`.

Template producers may reuse the pure `extractStaticHtmlFormDocument(file,
html)` export to obtain the same serializable HTML facts as the built-in
provider. The helper does not read files or execute source; producers still
own source binding, digests, embedded-fragment range offsets, and FormIndex
serialization.

The default result contains DiagnosticReportV3. A CI consumer can pin it explicitly.

```js
const result = await checkProject({
  root: process.cwd(),
  reportVersion: 3,
});
```

Contract, filesystem, and unexpected compiler failures are returned as data.
The compiler reads supported project files but does not
execute project source or configuration, spawn framework tools, install
dependencies, or access the network.

## Documentation

- [Library API](https://github.com/0disoft/mensor/blob/main/docs/library/public-api.md)
- [System boundary](https://github.com/0disoft/mensor/blob/main/docs/architecture/00-system-boundary.md)
- [Archived Check Output v2](https://github.com/0disoft/mensor/blob/main/docs/architecture/check-output-v2.md)
- [Archived RuntimeManifest v1](https://github.com/0disoft/mensor/blob/main/docs/architecture/runtime-manifest-v1.md)

Mensor is licensed under Apache-2.0.

## Evidence comparison (1.1)

Use `mensor snapshot . --json` to record a reviewed baseline and a candidate.
Run `mensor compare . --baseline baseline.json --current current.json --json`
with matching analyzer versions. The compiler exposes `snapshotProject` and
`compareEvidenceFiles`. The contract package exposes `compareEvidence` on
JSON text, `parseEvidenceSnapshot`, `parseActionRenames`, `parseEvidenceComparison` and the schemas
`evidence-snapshot-v1.schema.json`, `action-renames-v1.schema.json` and
`evidence-comparison-v1.schema.json`.

## 1.2 impact review

Capture two revisions with `mensor impact-index . --json`. Use
`mensor impact . --baseline before.json --current after.json` to review
affected forms. The compiler exports indexProjectImpact, traceImpact and
traceImpactFiles. The contract exports parseImpactIndex and parseImpactReport
with impact-index-v1.schema.json and impact-report-v1.schema.json. A trace
is advisory and cannot replace the full check.

## Incremental checks

Reuse `createIncrementalChecker({ verify: true })` and call `await checker.check({ root })` to compare against a full check. Optional `cacheDirectory` enables persistence.
Use a trusted private directory outside the project. Discard the cache to start over.

## Local split checks

Use `await checkProjectSplit({ root }, 2)` for two concurrent feature jobs
sharing one snapshot. Four jobs are also supported. Inspect `result` for
the ordinary check verdict. A false `merged` means no split result was used.
Keep `checkProject` when concurrency does not reduce elapsed time.

## Partial manifests

Use `await compilePartialProject({ root }, ["tasks"])` to obtain the manifest and inclusion record.
The complete project must pass. Shared pages may require extra actions.
Use the exact matching handler registry and retain the action guard.

## Deployment compatibility

Pass two canonical manifest strings to `compareDeployments(baseline, current)`.
Inspect all four page/server combinations. Free input values can leave a result unknown.

## Rollout planning

Pass manifest and impact index strings to `planRollout({ baseline, current, baselineIndex, currentIndex })`.
Review grouped routes and reverse order manually before switching deployments.

## History explanations (2.11)

Call explainHistory(rootPath, file) on an action lineage to inspect gaps and merge coverage. Keep analyzeHistory for the authoritative report.

## Review pack publication (2.12)

packReview requires a readable, writable output directory supporting hard links. Only verified packs appear at a fresh destination. The v1 receiver contract is unchanged.

## Rollout order comparison (2.13)

Use prepared.compareFiles(files, reference) with a one-based reference for 2–50 orders. Both packed and loose reviews support it.

## Recovery batches (2.14)

Use checkRecoveryBatch(rootPath, file) with a recovery v1 observation containing candidates in place of steps. Results preserve candidate order and isolate invalid schedules.
