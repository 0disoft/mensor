# Documentation

## 2.10 composition explanations

Use [composition explanations](releasing/2.10.0.md) to identify single-feature candidates for missing routes.

## 2.9 revision verification

See [revision verification](releasing/2.9.0.md) for component budgets and changed-file handling.

## 2.8 combined analysis

See [combined analysis](releasing/2.8.0.md) for selecting several compiler outputs from one pass.

## 2.7 SARIF output

Use [SARIF for PR review](releasing/2.7.0.md) to project completed 2.x checks for your code-scanning consumer.

## 2.6 input diagnostics

See [first input failure guidance](releasing/2.6.0.md) for project setup, feature contracts and release pin errors.

## 2.5 producer compatibility

Start with the [2.5 producer compatibility guide](releasing/2.5.0.md) when evaluating a new package set.

## 2.4 mixed deployment recovery

Verify an explicit recovery sequence after an interrupted mixed deployment. See the [recovery guide](releasing/2.4.0.md).

## 2.3 packed review

Transport a review and retained evidence without copying repeated pages. See the [packed review guide](releasing/2.3.0.md).

## 2.2 release composition

Check whether pinned partial releases cover a whole project before using them as one review input. See the [composition guide](releasing/2.2.0.md).

## 2.1 action history

Start with action history for multi-generation moves and branch conflicts. See the [history guide](releasing/2.1.0.md).

Start with [2.0 identity, release and order migration](releasing/2.0.0.md). The older guides describe replay inputs.

See the [1.23 release review](releasing/1.23.0-review.md) for roadmap results and outstanding release conditions.

Use [release-review](releasing/1.23.0.md) to check one order and earlier page submissions together.

[Check retained pages against deployment bundles](releasing/1.22.0.md) with explicit per-server scope.

[Retained form performance trial](performance/retention.md) records why the 1.21 optimization was held.

[Compare rollout candidates](releasing/1.20.0.md) using a single invocation and one row per proposal.

[Correct deployment command arguments](releasing/1.19.0.md) using the first reported option and its example.

[Check retained page submissions](releasing/1.18.0.md) before switching or reverting servers. See the [1.18 release review](releasing/1.18.0-review.md) for local results and outstanding release conditions.

[Verify multiple orders from one analysis](releasing/1.17.0.md) with the compiler API.

[Read structured deployment explanations in CI](releasing/1.16.0.md) with --explain-json.

[Compare deployment bundles](releasing/1.15.0.md) using two project-relative directories.

[Generate an editable rollout order](releasing/1.14.0.md) from the baseline and candidate bundles.

[Verify a proposed rollout and rollback](releasing/1.13.0.md) with the same artifacts used for planning. See the [1.13 release review](releasing/1.13.0-review.md) for verified behavior and open release conditions.

See [1.12 submission explanations](releasing/1.12.0.md) for detailed compatibility and rollout guidance.

See the [1.11 rollout comparison update](releasing/1.11.0.md) for validation boundaries and measurements.

See [1.10 deployment bundles](releasing/1.10.0.md) for paired manifest and impact generation.

See the [1.9 inspection guide](releasing/1.9.0.md) for the contract-free first step.

- Status: Active

## Sources of Truth

See the [1.8 release review](releasing/1.8.0-review.md) for current acceptance evidence and outstanding gates.

- Product identity and outcomes: `docs/product/00-product-brief.md`
- MVP requirements and acceptance criteria: `docs/product/02-spec.md`
- Component and trust boundaries: `docs/architecture/00-system-boundary.md`
- Current runtime and dispatch: [1.x contract guide](releasing/1.0.0.md)
- Archived runtime manifest artifact: `docs/architecture/runtime-manifest-v1.md`
- Archived reference runtime consumer: `docs/architecture/reference-runtime-v1.md`
- Non-negotiable engineering rules: `docs/engineering/00-project-invariants.md`
- Operational and release expectations: `docs/ops/00-operational-contract.md`
- Package ownership and dependency direction: `docs/monorepo/workspace-boundaries.md`
- Accepted architecture decisions: `docs/adr/`
- CLI behavior: `docs/cli/command-contract.md`
- Library exports and compatibility: `docs/library/public-api.md`
- Machine-readable contract schemas: `packages/contract/spec/README.md`
- Canonical form-backed authoring example: `authoring/canonical-rsvp-contracts.md`
- Executable behavior examples: `fixtures/README.md`
- Validation names and reporting: `VALIDATION.md`
- Contribution and DCO policy: `../CONTRIBUTING.md` and `../DCO.txt`
- Vulnerability reporting policy: `../SECURITY.md`
- Repository and package license: `../LICENSE`
- Release history: `../CHANGELOG.md`
- npm release procedure: `releasing/runbook.md`
- First public preview migration note: `releasing/0.1.0.md`
- Check Output v2 migration note: `releasing/0.2.0.md`
- Package guide patch migration note: `releasing/0.2.1.md`
- Form codec expansion migration note: `releasing/0.3.0.md`
- Reference runtime migration note: `releasing/0.4.0.md`
- Compile command migration note: `releasing/0.5.0.md`
- Archived Hono RouteIndex producer: `architecture/hono-route-index-producer-v1.md`
- Hono producer migration note: `releasing/0.6.0.md`
- FormIndex v1 migration note: `releasing/0.7.0.md`
- TypeScript tagged-template producer: `architecture/typescript-template-form-index-producer-v1.md`
- TypeScript producer migration note: `releasing/0.8.0.md`
- SARIF output contract: `architecture/sarif-output-v1.md`
- SARIF migration note: `releasing/0.9.0.md`
- Current 0.9.0 implementation audit:
  `product/0.9.0-implementation-audit.md`
- Atomic manifest materialization decision:
  `adr/0037-cli-owns-atomic-manifest-materialization.md`

## Research Notes

- HonoX compatibility boundary: `docs/engineering/honox-compatibility-spike.md`
- Prepared HonoX trial: [versioned brief](../internal/agent-runner/briefs/honox-rsvp-v1.md)
  and [semantic oracle](../internal/agent-runner/oracles/honox-rsvp-v1.test.mjs);
  [local framework execution](../internal/agent-runner/trials/honox-rsvp-v1/README.md)
  is complete; bounded JSX extraction and explicit CLI indexing are implemented.
- Hono JSX implementation contract: `architecture/hono-jsx-form-index-v1.md`
- Local compiler performance baseline: `docs/engineering/compiler-performance-baseline.md`
- Hono adoption cost report: `docs/product/hono-adoption-cost.md`
- Current multi-project adoption cost report:
  `docs/product/multi-project-adoption-cost.md`
- SonicJS external adoption study: `docs/product/sonicjs-adoption-study.md`
- External static HTML candidate search: `docs/product/external-static-html-candidate-search.md`
- Agent-authored dogfood protocol: `docs/product/agent-authored-dogfood-protocol.md`
- First Codex subagent run report: `docs/product/agent-authored-dogfood-run-2026-07-18.md`
- Response-artifact subagent run report: `docs/product/agent-authored-response-run-2026-07-18.md`
- First agent-authored brief: `../internal/agent-runner/briefs/guestbook-v1.md`
- Evaluator-owned guestbook brief: `../internal/agent-runner/briefs/guestbook-v2.md`
- Historical guestbook semantic oracle: `../internal/agent-runner/oracles/guestbook-v2.test.mjs`
- Current guestbook semantic oracle: `../internal/agent-runner/oracles/guestbook-v3.test.mjs`
- Historical RSVP brief: `../internal/agent-runner/briefs/rsvp-v1.md`
- Current RSVP brief: `../internal/agent-runner/briefs/rsvp-v2.md`
- Current RSVP semantic oracle: `../internal/agent-runner/oracles/rsvp-v2.test.mjs`
- First Codex subagent cohort: `../internal/agent-runner/cohorts/codex-subagents-v1.json`
- Current Codex subagent cohort: `../internal/agent-runner/cohorts/codex-subagents-v2.json`
- Response-only subagent cohort: `../internal/agent-runner/cohorts/codex-subagents-response-v1.json`
- Corrected response replay cohort: `../internal/agent-runner/cohorts/codex-subagents-response-v1-oracle-v3-replay.json`
- Repeated RSVP response cohort:
  `../internal/agent-runner/cohorts/codex-subagents-rsvp-response-v1.json`
- Repeated RSVP response run:
  `product/agent-authored-rsvp-response-run-2026-07-18.md`
- Published-package onboarding run:
  `product/agent-authored-published-onboarding-run-2026-07-21.md`
- Hermes desktop onboarding run:
  `product/agent-authored-hermes-onboarding-run-2026-07-22.md`
- 0.1.0 release-candidate audit:
  `product/0.1.0-release-candidate-audit.md`
- 0.2.0 release audit: `product/0.2.0-release-audit.md`
- Response artifact transport: `../internal/agent-runner/briefs/response-artifact-v1.md`
- Response artifact schema: `../internal/agent-runner/spec/agent-authored-project-artifact-v1.schema.json`
- Exploratory subagent observation schema: `../internal/agent-runner/spec/agent-authored-build-exploratory-observation-v4.schema.json`
- Response-artifact observations: `../internal/agent-runner/observations/codex-subagents-response-v1-oracle-v3-replay/`
- FormIndex v0 design: `docs/architecture/form-index-v0.md`
- FormIndex v1 public contract: `docs/architecture/form-index-v1.md`
- Current application and runtime contracts: `docs/releasing/1.0.0.md`
- Archived RouteIndex v1 contract: `docs/architecture/route-index-v1.md`
- Historical Check Output v2 inspection design:
  `docs/architecture/check-output-v2.md`
- FormIndex boundary decision: `docs/adr/0030-form-index-is-the-template-fact-boundary.md`
- Public FormIndex input decision: `docs/adr/0039-form-index-v1-is-a-public-source-bound-input.md`
- TypeScript template producer decision:
  `docs/adr/0040-cli-hosts-explicit-typescript-template-form-producer.md`
- SARIF projection decision:
  `docs/adr/0041-sarif-is-an-opt-in-diagnostic-projection.md`
- Evaluator-owned semantic oracle decision: `docs/adr/0031-semantic-oracles-are-evaluator-owned.md`
- Model response materialization decision: `docs/adr/0032-agent-projects-cross-the-model-boundary-as-data.md`
- Source-bound route artifact decision:
  `docs/adr/0033-route-index-is-source-bound-artifact.md`
- Check Output v2 inspection decision:
  `docs/adr/0034-check-output-v2-declares-inspection-coverage.md`
- RuntimeManifest clean-check decision:
  `docs/adr/0035-runtime-manifest-is-a-clean-check-artifact.md`
- Bounded reference runtime decision:
  `docs/adr/0036-reference-runtime-is-a-bounded-manifest-consumer.md`
- Hono producer decision: `docs/adr/0038-cli-hosts-one-explicit-hono-route-producer.md`

Summary pages may link to these contracts but must not redefine them. When two
documents disagree, update the owning source first and then synchronize its
summaries.

## History explanations (2.11)

[2.11 history explanations](releasing/2.11.0.md) cover missing release evidence and merge checks.

## Review pack publication (2.12)

[2.12 pack publication](releasing/2.12.0.md) covers storage requirements, concurrent writers and retries.

## Rollout order comparison (2.13)

[2.13 rollout comparisons](releasing/2.13.0.md) explain order differences and shared retention decisions.

## Recovery batches (2.14)

[2.14 recovery batches](releasing/2.14.0.md) verify alternative steps against one observed state.

See the [2.14 release review](releasing/2.14.0-review.md) for verification results and outstanding release conditions.
