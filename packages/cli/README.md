# @0disoft/mensor-cli

## 2.7 SARIF output

Run `mensor check . --sarif` for a completed v4 report, or import `formatDiagnosticReportSarif` from this package. Keep the exit status when processing the output. See the [PR review guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.7.0.md).

## 2.6 input diagnostics

Try `mensor check . --diagnose` to locate the first setup error. Add --json for the same guidance in failure.message. See the [2.6 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.6.0.md).

## 2.4 mixed deployment recovery

Use `pnpm exec mensor recovery-check . --recovery recovery.json --json` to check a proposed recovery without changing routes. See the [recovery guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.4.0.md).

## 2.3 packed review

Create a portable input using `pnpm exec mensor pack-review . --context review.json --out review.pack`. Supply --pack to rollout, retention-check or release-review. See the [packed review guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.3.0.md).

## 2.2 release composition

Run `pnpm exec mensor compose . --parts parts.json --out combined --json` before reviewing a union of partial releases. See the [composition guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.2.0.md).

## 2.1 action history

Run `pnpm exec mensor history . --lineage lineage.json --json` with a pinned release chain and explicit joins. See the [history guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.1.0.md).

## 2.0 contract

Run `pnpm exec mensor check . --json` for v4, then `pnpm exec mensor bundle . --genesis --out old`. Use --context for all release decisions. See the [migration guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

Command-line interface for checking and compiling Mensor project contracts.

## Install

```text
pnpm add --save-dev @0disoft/mensor-cli
```

Node.js 22 or newer is required.

## Check A Project

Request the default Check Output v3 report.

```text
pnpm exec mensor check . --json
```

Explicitly select the same version for CI:

```text
pnpm exec mensor check . --json --report-version 3
```

Exit status `0` means every configured static contract check passed. It does
not prove runtime application behavior. External projects require a v2 RouteIndex and routeSources.
Use `mensor index-node-routes . --source src/router.mjs --receiver request`
for the bounded Node profile. An unreachable call or competing named import
in the POST callback cannot prove a single handler. Unverified targets exit 2.
Missing source files exit 3. Only manifest
projects can compile. Use `mensor migrate . --json` for a read-only v1 plan.

Mensor does not execute project source or configuration while checking it.

Emit SARIF 2.1.0 for code-scanning consumers:

```text
pnpm exec mensor check . --sarif
```

SARIF is available only for completed checks and cannot be combined with
`--json` or `--report-version`.

## Compile A Runtime Manifest

Compile only after all configured checks pass and atomically replace the
root-relative output file:

```text
pnpm exec mensor compile . --out .mensor/manifest.json
```

The default output is `.mensor/manifest.json`. Diagnostic, configuration, and
write failures do not replace an existing manifest. Add `--json` to emit the
same canonical manifest bytes to stdout after the file is written.

## Produce A Hono RouteIndex

Generate a canonical RouteIndex from explicitly selected Hono source files and
receiver identifiers:

```text
pnpm exec mensor index-hono-routes . --source src/routes.ts --receiver app
```

Repeat `--source` and `--receiver` when needed. The default output is
`mensor.route-index.json`; `--out` selects another root-relative path and
`--json` emits the same canonical bytes after the atomic write. Mensor parses
source without importing or executing it. Only direct or chained static
`receiver.get()` and `receiver.post()` calls are supported. Dynamic paths,
mounted routers, `on`, `all`, and optional chains fail closed rather than
producing an incomplete index.

## Produce A TypeScript FormIndex

Generate a canonical FormIndex from explicitly selected TypeScript or
JavaScript files and tagged-template identifiers:

```text
pnpm exec mensor index-ts-forms . --source src/views.ts --tag html
```

Repeat `--source` and `--tag` when needed. The default output is
`mensor.form-index.json`; `--out` selects another root-relative path and
`--json` emits the same canonical bytes after the atomic write. Mensor parses
without importing or executing source. Only exact identifier tags with
no-substitution templates yield static form facts. Interpolation is retained
as incomplete evidence, and a source with no selected template fails closed.

## Produce A Hono JSX FormIndex

```text
pnpm exec mensor index-hono-jsx-forms . --source app/routes/index.tsx --jsx-config tsconfig.json --build-config vite.config.ts --renderer app/routes/_renderer.tsx
```

This explicit producer supports a bounded static HonoX configuration and
transparent Hono renderer. It never executes source or configuration. The
artifact includes configuration digests. With `sourceRoot: "app"`, declare
`formIndexEvidence: ["tsconfig.json", "vite.config.ts"]` alongside `formIndex`
in the Mensor project contract. These explicit files are freshness evidence,
not additional application sources. Custom transforms and nested renderers fail closed.
See the [supported subset](https://github.com/0disoft/mensor/blob/main/docs/architecture/hono-jsx-form-index-v1.md).

## Documentation

- [Project and feature contract authoring](https://github.com/0disoft/mensor/blob/main/packages/contract/spec/README.md)
- [CLI command contract](https://github.com/0disoft/mensor/blob/main/docs/cli/command-contract.md)
- [Product boundary](https://github.com/0disoft/mensor#product-boundary)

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

Use `mensor check . --cache-dir <absolute-directory> --verify-cache` to compare with a full check.
Use a trusted private directory outside the project. Discard the cache to start over.

## Partial manifests

Use `mensor compile . --feature tasks --out .mensor/trial` with an unused directory.
The complete project must pass. Shared pages may require extra actions.
Use the exact matching handler registry and retain the action guard.

## Deployment compatibility

Run `mensor compatibility --baseline old.json --current new.json --json`.
Inspect all four page/server combinations. Free input values can leave a result unknown.

## Rollout planning

Run `mensor rollout --baseline old.json --current new.json --baseline-index old-index.json --current-index new-index.json --json`.
Review grouped routes and reverse order manually before switching deployments.

## Rollout order comparison (2.13)

Add --compare-to 2 to rollout with two --verify-order arguments to compare against the second order. Input order and exit precedence are preserved.

## Recovery batches (2.14)

Use mensor recovery-batch . --recovery batch.json --json for 1–10 schedules sharing one observed state and target.
