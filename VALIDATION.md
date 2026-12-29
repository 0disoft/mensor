# Validation

## 2.10 composition explanations

The partial-manifest suite checks shared pages, alternative features, repeated providers, conflicting parents, missing page proof, tampering and canonical full build parity. Run node scripts/smoke-composition-explanation.mjs <2.9> <2.10> with trusted installations under Node 22 and 24. Repeat producer and recovery replays. See the [rebuild procedure](docs/releasing/2.10.0.md).

## 2.9 revision verification

packages/compiler/test/revision-read.test.mjs covers stable body reads, budget edges, same-size changes, mid-read replacement, unavailable metadata and duplicate locations. Run node scripts/run-revision-read-performance.mjs <2.4> <2.8> <2.9> on trusted installations with Node 22 and 24. See the [verification measurements](docs/releasing/2.9.0.md).

## 2.8 combined analysis

packages/compiler/test/analyze-project.test.mjs covers selection, single reads, exact serialized output, mutation isolation, late input edits, failed projects and lazy impact errors. Run node scripts/smoke-analysis.mjs <2.7> <2.8> against trusted package installations under Node 22 and 24. Repeat producer and mixed recovery replays. Run node scripts/run-analysis-performance.mjs <2.7> <2.8> separately from other workloads for the 1,000-action gate. See [2.8 validation](docs/releasing/2.8.0.md).

## 2.7 SARIF output

packages/cli/test/sarif-v4.test.mjs compares real v4 checks and SARIF including repeated rules, Korean paths, UTF-16 columns, multiple related locations, clean, unverified and pre-report failures. scripts/lib/persistent-consumer.mjs exercises the packaged CLI and SDK through the existing CI gate. Run node scripts/smoke-sarif.mjs <2.6> <2.7> with trusted installations on Node 22 and 24. Repeat producer and recovery replay checks with 2.7 as candidate. See the [CI guide](docs/releasing/2.7.0.md).

## 2.6 input diagnostics

packages/cli/test/input-diagnostic.test.mjs checks first failures, output channels, redaction, v4 parsing and default behavior. Run node scripts/smoke-input-diagnostics.mjs <2.5> <2.6> on trusted installation directories under Node 22 and 24. The comparison allows only the producer version to change in default JSON. Run the existing producer and recovery replay checks with 2.6 as candidate. Record the independent first-use trial separately as described in the [2.6 guide](docs/releasing/2.6.0.md).

## 2.5 producer compatibility

Run pnpm run typecheck and pnpm run check. The release-check command runs typecheck before the replay gate, including on a clean checkout. After installing all four candidate tarballs in a separate consumer directory, run node scripts/smoke-producer-replay.mjs <candidate> and node scripts/smoke-recovery.mjs <2.0> <2.3> <2.4> <candidate> under Node 22 and 24. The optional fourth installation must match the original order, packed review and mixed recovery outcomes. See the [replay protocol](docs/releasing/2.5.0.md).

The [2.4 release review](docs/releasing/2.4.0-review.md) records local scope and pending external gates. The package and registry smoke scripts share scripts/lib/persistent-consumer.mjs. Both check default 2.x workflows separately from migration-only commands.

## 2.4 mixed deployment recovery

The compiler rollout and release-review suites check a three-provider recovery with a fourth target, all interruption masks and remaining permutations, active tabs, partial ownership and atomic swaps. Run scripts/smoke-recovery.mjs with installed 2.0, 2.3 and 2.4 sets on Node 22 and 24. See the [recovery guide](docs/releasing/2.4.0.md).

## 2.3 packed review

The 36-case [performance trial](docs/performance/packed-review.md) compares a pinned 2.2 receiver against the packed path. Run scripts/smoke-packed-review.mjs with installed 2.0, 2.2 and 2.3 sets on Node 22 and 24. See the [packed review guide](docs/releasing/2.3.0.md).

## 2.2 release composition

packages/compiler/test/partial-manifest.test.mjs checks all 15 nonempty ordered subsets of three selections, shared GETs, missing routes, tampering, different parents, mixed inventories and full-build parity. Run scripts/smoke-composition.mjs with three trusted installed package sets on Node 22 and 24. See the [composition guide](docs/releasing/2.2.0.md).

## 2.1 action history

The persistent compiler suite covers label returns, replacement, broken ancestry, route and field changes and conflicting joins. Run scripts/smoke-action-history.mjs against the two installed package sets on Node 22 and 24. See the [history guide](docs/releasing/2.1.0.md).

## 2.0 contract

Run pnpm run typecheck and pnpm run check. packages/compiler/test/persistent.test.mjs covers the v2 public workflow, real Request/Response handling, tamper rejection and all 48 two-feature orders. Retain the 4,096-graph oracle and previous regression suite. Hosted CI, real installations, operator rollback and independent onboarding remain release gates. See the [migration guide](docs/releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

The [1.23 final review](docs/releasing/1.23.0-review.md) records local verification. Regression tests include wide JSON containers, batch continuation, command-specific usage exits and redacted input roles.

The [1.23 release review](docs/releasing/1.23.0.md) suite in packages/compiler/test/release-review.test.mjs covers old tabs, both conflict directions, deterministic reports, scope uncertainty, manual and blocked plans, isolated mappings, malformed inputs and per-call file reuse. Run both examples against the three revisions in the guide.

The [1.22 retention bundle checks](docs/releasing/1.22.0.md) in packages/compiler/test/partial-manifest.test.mjs and compatibility.test.mjs cover file and bundle parity, shared pages, per-server renames, swapped indexes, invalid inclusion, missing files, scope conflicts and mixed source rejection. The rollout suite preserves parser precedence and order verification.

The [retention performance gate](docs/performance/retention.md) compares full report digests, total median, small-case p95 and peak memory in separate processes. Run scripts/run-retention-performance.mjs for local measurements. scripts/test/retention-performance.test.mjs checks the thresholds without timing assertions.

The [1.20 batch checks](docs/releasing/1.20.0.md) in packages/compiler/test/rollout.test.mjs and partial-manifest.test.mjs compare 48 forward and rollback permutations with single verification. They exercise malformed and missing inputs, byte limits, mixed exits, bundle parity and the 50-file boundary. Measure 300 actions and 10 candidates with the cli mode of scripts/run-rollout-verification-performance.mjs.

The [1.19 CLI checks](docs/releasing/1.19.0.md) in packages/compiler/test/compatibility.test.mjs and rollout.test.mjs cover 0, 1, 5 and 6 retained inputs, conflicting modes, first-error precedence, safe examples, error streams and JSON v3 compatibility.

The [1.18 retained-page tests](docs/releasing/1.18.0.md) in the compiler compatibility and partial-manifest suites cover two-release drift, rollback-only failures, uncertainty, pair-specific key moves, scope, duplicate artifacts and UTF-8 limits. Compare each raw direction with the corresponding compatibility pair. Malformed artifacts must omit duplicate key text and schema instance paths from retention and --explain-json diagnostics. See the [installed consumer results](docs/releasing/1.18.0-review.md).

The [1.17 prepared verification checks](docs/releasing/1.17.0.md) in packages/compiler/test/rollout.test.mjs compare 48 permutations, malformed proposals followed by valid ones, first errors, note collection and isolation of returned data. Use scripts/run-rollout-verification-performance.mjs for separate process measurements.

The [1.16 explanation checks](docs/releasing/1.16.0.md) in the compiler compatibility, rollout and partial-manifest suites cover stable report and exit parity, field projection, input errors, mixed revisions, bundle equivalence and rollback direction.

The [1.15 bundle checks](docs/releasing/1.15.0.md) in packages/compiler/test/partial-manifest.test.mjs and packages/cli/test/manifest-output.test.mjs compare both input modes and cover shared pages, mismatched inclusion and indexes, interrupted writes, mixed options and path restrictions.

The [1.14 template checks](docs/releasing/1.14.0.md) in packages/compiler/test/rollout.test.mjs cover full, partial, atomic and empty order round trips, stale inputs, blocked and manual outputs, and incompatible flags.

The [1.13 order checks](docs/releasing/1.13.0.md) in packages/compiler/test/rollout.test.mjs exercise independent groups, atomic moves, stale bindings, incomplete schedules, no-op plans, manual and blocked results and first conflicts in both directions. Two independent narrowing contracts exercise all 24 permutations per direction against the values accepted at each step.

The inspection suite verifies external URL redaction in human and JSON output even after HTML character references decode to whitespace.

The [1.12 explanation tests](docs/releasing/1.12.0.md) cover cached pages, mixed releases, overrides, value omission, human guidance and stable JSON in the compiler compatibility and rollout suites.

The [1.11 rollout protocol](docs/releasing/1.11.0.md) records local timing and equivalence checks. Rollout and compatibility tests cover parsing order, analyzer versions, renames and digest preservation.

The [1.10 bundle checks](docs/releasing/1.10.0.md) cover full and partial byte equivalence, failed publication, competing writers and rollout consumption.

The 1.9 [form inspection checks](docs/releasing/1.9.0.md) run with CLI tests against static HTML and the public compiler entry point.

## Evidence archive trial · held

Run pnpm performance:archive for the [20-revision comparison](docs/performance/evidence-archive.md). The normal test suite checks restoration, corruption, scope isolation and replay. The 1.9 archive is not enabled.

## 1.8 rollout plans

Run the check suite for exhaustive four-vertex state enumeration, forward
and reverse plans, handler-only changes, partial coverage, edition mismatch
and reference-runtime mixed deployment tests. See [acceptance](docs/releasing/1.8.0.md).

## 1.7 deployment compatibility

The check suite compares the four deployment pairs against reference-runtime
Request and Response outcomes, tests partial releases and checks installed CLI
handling of unbounded values. See [compatibility](docs/releasing/1.7.0.md).

## 1.6 partial manifests

The check suite verifies shared POST coverage, guard and registry rejection,
original HTML, rollback, byte savings, output isolation and installed package
behavior. See [partial manifest acceptance](docs/releasing/1.6.0.md).

## 1.4 split checks

The check suite compares two and four local jobs against a single check,
including clean actions, collisions, missing handlers and global diagnostics.
Run pnpm performance:split separately to time all three widths. Stop rollout
on drift or no wall-clock gain. See [protocol](docs/releasing/1.4.0.md).

## 1.3 incremental checks

Run pnpm performance:incremental for 30 paired trials per shape. Require
identical canonical results, at least 30% lower warm median and at most
10% higher cold median for both storage modes on every shape. See the
[measurement protocol](docs/performance/incremental.md).

## 1.2 impact review

The CLI tests include a seven-mutation impact oracle. The isolated consumer
checks the installed impact commands and both public schemas. Migration checks
pair the three reviewed graph indexes with their evidence snapshots. Run
`node scripts/review-impact.mjs` after building to inspect the optional PR summary.
See [impact acceptance](docs/releasing/1.2.0.md).

## 1.1 comparison

The test suite covers evidence comparison, rename approval and unchanged check output. Package smoke invokes snapshot and compare from a local installation. On pull requests and pushes to `main`, the CI job `evidence-comparison` requires `tiny-tasks`, `hono-static-tasks` and `node-static-rsvp` to pass comparison against `scripts/evidence-baselines`. Only pull requests run the optional impact summary. See [comparison acceptance](docs/releasing/1.1.0.md).

## 1.x contract baseline

[The 1.0 contract and migration guide](docs/releasing/1.0.0.md) supersedes the 0.x defaults below. Use project v2 with explicit deployment, route and runtime artifacts v2, and check output v3. Feature and form schemas remain v1. Archived v1 report fixtures exercise the unchanged diagnostic subset.

- Status: Active

## Validation Source of Truth

This document owns stable validation names for this scaffold.

## Standard Validation Names

- format
- lint
- typecheck
- test
- contract
- migration-check
- smoke
- package-smoke
- registry-smoke
- release-check
- benchmark
- performance
- adoption
- docker-integration
- docs
- check

## Required Final Report

Final responses must list executed validations, passed validations, skipped validations, skip reasons, and remaining risk.

## Runner Policy

Task runner files are optional. Runner `none` means no executable task runner is generated.
If a runner is generated, runner command names must match this document.
Unconfigured runner commands must fail, not pass with a fake success.

The root `package.json` currently configures every standard validation name.
`pnpm run check` is the aggregate local gate. Individual names remain runnable
for narrower evidence.

`check:text` names the text-hygiene implementation behind the stable `format`
slot. `check:structure` names the workspace-contract implementation behind the
stable `lint` slot. Neither is a semantic TypeScript linter. Adding one requires
an explicit dependency and rule-policy decision rather than silently changing
what the stable scaffold names mean.

`package-smoke` builds and packs the contract, compiler, CLI, and reference
runtime packages,
forces those local tarballs into an isolated consumer while allowing normal
resolution of public third-party dependencies, and verifies the installed CLI
against both a valid and an invalid fixture plus one canonical compile
artifact, one Hono-generated RouteIndex, and one generated and consumed
TypeScript tagged-template FormIndex. It also checks the installed public
SARIF formatter and CLI output. Build output is cleaned first and
must exactly match the current source graph before packaging.

The current local package gate also checks the compiler's successful
`inputFiles` metadata and refuses compile outputs matching the project contract,
feature contract, handler or template. The installed Hono route and TypeScript
form indexers similarly reject outputs matching their explicit source. Each
refusal must exit 2 and preserve the original input bytes. The source suite also
covers a configured RouteIndex and repeated writes to the normal manifest path.
This does not attest to concurrent hostile filesystem changes or every platform.

Reference-runtime source and installed-consumer checks submit oversized Web
Request streams whose cancellation stays unresolved or rejects. They require
413 without waiting for source cleanup, a released reader lock, one cancellation
request and no guard/handler calls. No network transport timeout or framework
cleanup behavior is inferred from these in-process Web API checks.

The same isolated consumer checks an invalid enum decoder through the installed
CLI: human stderr must contain the decoder path and allowed properties, while
JSON revision 3 preserves the configuration failure without hints. Both
modes must exit 2, and producer metadata must match the installed CLI version.

Missing-project-contract controls exercise the default filename, an explicit
config filename and a missing parent directory through the installed CLI.
Human check and compile output must name the selected config and recovery
options, JSON v3 must retain the same filesystem failure and exit status 3,
and the empty target project must remain empty after execution.

The installed-consumer gate also imports the compiler's `hono-jsx` subpath,
copies the maintained guarded RSVP source and contracts without checkout runners,
and verifies its index, passing report, stale-source rejection and regenerated
email-field drift using only the installed CLI. It also
generates and consumes a JSX FormIndex using explicit root-level evidence,
rejects stale configuration and detects form-field drift after regeneration.
An unchanged copy of the real RSVP trial passes bounded read-only helper
activation but must retain incomplete dynamic-list evidence and no extracted
forms rather than being reported as a fully supported application.

`registry-smoke` is a networked post-publication check. It installs the exact
current workspace version of all four public packages from the official npm
registry into a temporary consumer with lifecycle scripts disabled, verifies
the public contract import and packaged licenses, and runs the installed CLI
against valid and invalid fixtures plus compile, Hono RouteIndex, and
TypeScript FormIndex artifacts and SARIF output. It also imports the public
`hono-jsx` compiler subpath and checks minimal JSX and maintained guarded RSVP
sources with only the registry-installed CLI: canonical index output, passing
reports, stale configuration and source rejection, and regenerated field drift.
Checkout application runners and local package tarballs are not used. It is not part of
aggregate `check` and
must run only through the configured `mensor_registry_smoke` intent after
explicit network approval.

`release-check` validates the fixed workspace version, public package
identities and publication metadata, changelog and migration-note coverage,
and the least-privilege release workflow contract. It performs no network or
registry operation. `release:pack` is a release operation rather than a
validation name; it writes content-addressed tarball metadata under
`dist/release/` and is not part of the aggregate local gate.

`migration-check` validates schema identifiers and fixture parsers across
revisions. The compiler transition tests exercise the read-only migration
plan, qualified dispatch, preserved legacy diagnostics, coverage and rollback
boundaries. Check the guarded RSVP example separately.

`benchmark` emits the deterministic mutation-detection report. It does not run
an agent and must not be reported as repair-rate evidence.

`performance` creates bounded temporary projects with 1,000, 5,000, and 10,000
source files. Each case runs in two isolated Node processes and reports elapsed
time, peak RSS, template document and byte counts, and exclusive durations for
discovery, source reads, TypeScript extraction, HTML reads, HTML extraction,
FormIndex validation, semantic rules, and other compiler work. The first and
immediate repeat runs do not flush the host OS filesystem cache, so the output
is a local engineering baseline rather than a portable cold/warm performance
claim or a pass/fail budget.

The aggregate `check` command runs `performance:smoke`, which uses the same
measurement path with only 1,000 source files. Full scale measurement remains an
explicit `performance` command so ordinary validation does not absorb volatile
10,000-file timing cost.

`adoption` measures project-level fixed contract cost, feature-level marginal
contract cost, and application line counts across the runnable Hono task and
dependency-free Node RSVP fixtures. It checks one form-field drift and one
application-route drift per target, proving stale-index rejection before
regenerating each RouteIndex and expecting `route.missing`. It reports local
diagnostic latency samples. It is a maintained two-fixture probe, not a
framework support matrix, false-positive rate, adapter-quality claim, or
external-user study.

`docker-integration` builds the private runner, explicitly preloads one
digest-pinned public probe image when absent, and exercises success, timeout,
output-limit, and nonzero-exit paths against a real Docker daemon. It requires
an approved absolute Docker CLI path, uses an empty temporary Docker config,
and fails if any Mensor-owned container exists before or remains after the run.
This is daemon integration evidence, not independent attestation or an LLM
repair-rate measurement.

## Hygiene Validation

The `Guarded RSVP` GitHub workflow runs the maintained example gate for changes
to its sources, compiler packages, protected oracle, scripts or dependency
metadata. It uses locked installs and a read-only token on Ubuntu/Node 24; it
does not publish packages. Local verification is not a claim that a remote run
has completed.

The maintained `examples/honox-guarded-rsvp` checkout example has a separate
bounded `mensor_guarded_rsvp_check` gate: generate and consume FormIndex, reject
stale source and renderer evidence, detect a regenerated field mutation, build
the real HonoX server, and run the protected HTTP oracle. It requires its own
installed private dependencies and built workspace packages. It is not part of
aggregate `check`. Its real loopback tests verify submission, port collisions,
invalid ports and port release, then terminate their child processes. It does
not claim a static HonoX RouteIndex. The separate 120-second browser session
also terminates and reaps its child server. The example README documents
manual installation and serving.

Repository hygiene file changes must check line-ending churn, binary diff pollution,
tracked secret files, ignored build/cache artifacts, and generated-output drift.

## Scope

general validation routes must stay stack-neutral unless a runner file explicitly defines a command.

## Repository Shape

monorepo, cli-tool, library validation must stay repository-shape focused and must not imply generated application source code.

## History explanations (2.11)

Run node scripts/smoke-history-explanation.mjs <installed-2.10> <installed-2.11> on Node 22 and 24. Compare history reports for identical pins and verify installed explanation output. Persistent tests cover gaps, scope, ledger mismatches and retired identities.

## Review pack publication (2.12)

Check concurrent publication, partial writes, substituted temporary files, invalid ancestry and retry in persistent.test.mjs. Reproduce the [36-condition pack matrix](docs/performance/packed-review-2.12.md) before adopting streaming.

## Rollout order comparison (2.13)

Check the 48 directional permutations, 50-file limit, stale contexts, invalid references, I/O failures, unchecked ranges and retention failures in persistent.test.mjs. Exercise the installed schema and compare both packed and loose results.

## Recovery batches (2.14)

Exercise the eight interrupted states, sixteen permutations, repeated schedules and invalid cases in rollout.test.mjs and recovery-batch.test.mjs. Run node scripts/measure-recovery-batch.mjs V24 V213 V214 with trusted installed directories. Compare full reports before accepting a median reduction of at least 40% against ten sequential 2.14 calls. The script rotates four modes for four warmups and twenty timed rounds.

## 2.14 release review

Use the [final review](docs/releasing/2.14.0-review.md) alongside the version guides. Replay scripts/smoke-recovery.mjs twice with the 2.0, 2.3 and 2.4 installations, selecting 2.13 and then 2.14 as the fourth installation. Both must match historical decisions. The 2.14 consumer must also match the batch CLI, SDK and schema checks. Keep the single-check error priority and the opt-in diagnostic tests in the release suite.

## Mensor 3.0 candidate

After packing TypeHTML, run `npm run pack:major` and `npm run test:major`. For the Chrome check, set MENSOR_PLAYWRIGHT as described in the [candidate guide](docs/releasing/3.0.0.md). Record browser results separately.

For [3.1 moves](docs/releasing/3.1.0.md), verify owner signatures, revoked routing and both HTTP endpoints in the installed package suite.

For [3.2](docs/releasing/3.2.0.md), test both submission directions, stopped issuance, CSRF rotation and retained Chrome tabs. Use mensor rollout for the dual-routing gate.

For [3.3](docs/releasing/3.3.0.md), run the Chrome IndexedDB scenario with two tabs, lost acknowledgement, restart, verified partial progress and restoration.

For [3.4](docs/releasing/3.4.0.md), verify all four SQLite child-process exit points, writer rotation, revoked access and browser receipt lookup.

For [3.5](docs/releasing/3.5.0.md), run the split and join tests with complete branch histories and the two-tab Chrome rollback check.

For [3.6](docs/releasing/3.6.0.md), compare full and partial authorization. Test reversed order, provider drift, missing routes, writer boundaries and failed recovery.

For [3.7](docs/releasing/3.7.0.md), run npm run bench:major after packing. Keep full verification enabled when parity, p95 or RSS targets fail.

For [3.8](docs/releasing/3.8.0.md), run npm run pack:major, npm run test:major and npm run bench:history on Node 24. Require at least 25% savings on both serialized history and live SQLite pages, with every replay and undo check passing.

For [3.9](docs/releasing/3.9.0.md), pack and run test:major with the Chrome checks on Node 22 and 24. Record local shadow results separately from the two independent consumer trials. A replay never authorizes deployment.

Repeat the [3.9 final checks](docs/releasing/3.9.0-review.md) after changing the writer, queue or release policy. Verify a new transfer after restoration and reject an invalid final edit before any send.
