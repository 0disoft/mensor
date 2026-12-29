# @0disoft/mensor-contract

## 2.10 composition explanations

The contract exports CompositionExplanationV1, validateCompositionExplanationV1 and the composition-explanation-v1.schema.json schema. See the [2.10 guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.10.0.md).

## 2.4 mixed deployment recovery

RecoveryV1, RouteProvider and validateRecoveryV1 describe observed and target route ownership, active GET pages, declared atomic groups and recovery steps. See the [recovery guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.4.0.md).

## 2.3 packed review

Packed review uses the existing release, evidence, impact, runtime and order schemas. The compiler also checks expanded byte limits and original release bindings. See the [packed review guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.3.0.md).

## 2.2 release composition

CompositionV1 and validateCompositionV1 describe the pinned inventory and partial releases. The compiler verifies component bytes, shared registrations and coverage. See the [composition guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.2.0.md).

## 2.1 action history

ActionLineageV1 describes pinned releases and joins. validateActionLineageV1 checks the input shape. The compiler validates ancestry and component bytes. See the [history guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.1.0.md).

## 2.0 contract

Use parseFeatureContractV2, parseRuntimeManifestV3, parseCheckOutputV4, parseEvidenceSnapshotV2 and parseImpactIndexV2. Action persistentId survives label changes. See the [migration guide](https://github.com/0disoft/mensor/blob/main/docs/releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

Serializable contracts, schemas, and deterministic diagnostics for Mensor.

## Install

```text
pnpm add @0disoft/mensor-contract
```

Node.js 22 or newer is required.

## Parse Contracts And Reports

```js
import {
  parseCheckOutputV3,
  parseProjectContractV2,
  parseRouteIndexV2,
  parseRuntimeManifestV2,
  serializeRouteIndexV2,
  serializeRuntimeManifestV2,
} from "@0disoft/mensor-contract";
```

Parsers return explicit success or failure values. The package contains no
filesystem scanner or application runtime.

Published schemas are available through package export paths, including:

```js
const projectSchema = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/project-contract-v2.schema.json",
);
const checkOutputSchema = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/check-output-v3.schema.json",
);
const runtimeManifestSchema = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/runtime-manifest-v2.schema.json",
);
```

Use the v3 schema for current checks. The v2 reader and `schemas/check-output-v2.schema.json` remain available for archived checks.

## Documentation

- [Contract authoring](https://github.com/0disoft/mensor/blob/main/packages/contract/spec/README.md)
- [Public API and compatibility](https://github.com/0disoft/mensor/blob/main/docs/library/public-api.md)
- [Current contracts and migration](https://github.com/0disoft/mensor/blob/main/docs/releasing/1.0.0.md)
- [Archived RouteIndex v1](https://github.com/0disoft/mensor/blob/main/docs/architecture/route-index-v1.md)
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

## History explanations (2.11)

Use validateHistoryExplanationV1 and HistoryExplanationV1 to read history-explanation-v1.schema.json output. Only verified lineage analysis establishes evidence.

## Rollout order comparison (2.13)

Use OrderComparisonV1 and validateOrderComparisonV1 for order-comparison-v1.schema.json output.

## Recovery batches (2.14)

Use validateRecoveryBatchV1 for the shared input envelope, validateRecoveryV1 for reconstructed schedules and validateRecoveryBatchReportV1 for batch output.
