# Changelog

## 3.19.0 · local candidate

[External expansion review](docs/releasing/3.19.0.md) adds `mensor expansion` for provider-signed run records. It checks independent consumer coverage and restoration evidence without granting deployment or write access.

The [candidate review](docs/releasing/3.19.0-review.md) covers migration input consistency, cache invalidation during active checks, incremental graph reuse and evidence renewal. The external expansion gate remains on hold.

## 3.18.0 · local candidate

[Recovery rehearsal traces](docs/releasing/3.18.0.md) record expected and observed states, affected forms, an input fingerprint and the first stop. The original rehearsal summary and approval rules remain unchanged.

## 3.17.0 · local candidate

[SQLite history reads](docs/releasing/3.17.0.md) support optional batches of up to 32 unique digests. Single reads remain the default because the 128-segment p95 improvement fell short of 20%.

## 3.16.0 · local candidate

[Offline edit status](docs/releasing/3.16.0.md) adds read-only journal.status() to show pending edits, the last confirmed commit and next actions after a lost reply or expired transfer.

## 3.15.0 · local candidate

[Bounded provider observations](docs/releasing/3.15.0.md) add a shared timeout and cancellation signal for ordered, read-only probes. Incomplete observations return diagnostics without a deployment proof.

## 3.14.0 · local candidate

[Form impact](docs/releasing/3.14.0.md) adds the read-only `mensor impact` command and compiler `buildImpact` API. Compare existing tabs, draft recovery and rollback by feature, group and action.

## 3.13.0 · local candidate

[Automatic static analysis](docs/releasing/3.13.0.md) selects a full pass when most actions are affected. The default remains shadow. Signed review checks still run on every request.

## 3.12.0 · local candidate

[TypeHTML migration preflight](docs/releasing/3.12.0.md) reports ownership gaps and unsupported actions and fields before creating a draft. Shared forms still require explicit review.

## 3.11.0 · local candidate

[CLI explanations](docs/releasing/3.11.0.md) identify input, contract, trust and observation issues without printing submitted values or local paths. Existing command output and exit codes remain unchanged.

## 3.10.0 · local candidate

[Version checks](docs/releasing/3.10.0.md) keep package versions, CLI output and review evidence aligned. The 3.9 review policy and TypeHTML 4.9.0 transport remain in use. Recollect signed observations for the new release ID.

## TypeHTML maintenance transfer

TypeHTML 4.9.0 and Mensor 3.9.0 are on npm. The [TypeHTML package](packages/typehtml)
keeps its name, MIT license and independent installation. See its
[changelog](packages/typehtml/CHANGELOG.md) and the [release review](docs/releasing/3.9.0-review.md).

## [2.14.0] - Local release candidate

The [release review](docs/releasing/2.14.0-review.md) restores single recovery error priority and improves opt-in guidance for invalid options, batch input limits and pack publication failures.

[Recovery batches](docs/releasing/2.14.0.md) add checkRecoveryBatch and recovery-batch. Up to ten candidate schedules share verified release indexes. Each has an isolated simulation and a result in input order.

## [2.13.0] - Local release candidate

[Order comparisons](docs/releasing/2.13.0.md) add rollout --compare-to N and prepared.compareFiles. The opt-in report separates group differences, first conflicts, unchecked steps and shared retention status.

## [2.12.0] - Local release candidate

[Pack publication](docs/releasing/2.12.0.md) verifies staged v1 bytes and publishes through an exclusive hard link. Failed writes leave the destination available for retry. Use a local filesystem supporting hard links.

## [2.11.0] - Local release candidate

[History explanations](docs/releasing/2.11.0.md) expose verified intervals, missing pins and per-branch checks through explainHistory and HistoryExplanationV1. Advisory conflicts stay outside the existing history verdict.

## [2.10.0] - Local release candidate

[Composition explanations](docs/releasing/2.10.0.md) list feature candidates and accompanying routes for verified partial release gaps. The existing compose report and release bytes are unchanged for the same inputs.

## [2.9.0] - Local release candidate

[Revision verification](docs/releasing/2.9.0.md) reuses original component bytes within one read, checks file identities before returning, and enforces component budgets before reading bodies.

## [2.8.0] - Local release candidate

[Combined project analysis](docs/releasing/2.8.0.md) produces selected report, snapshot and impact outputs from one compiler pass. Detected input changes reject the entire request.

## [2.7.0] - Local release candidate

[Opt-in SARIF](docs/releasing/2.7.0.md) projects completed v4 checks into one SARIF 2.1.0 run, including related locations and project-relative encoded URIs.

## [2.6.0] - Local release candidate

[Opt-in input diagnostics](docs/releasing/2.6.0.md) identify common setup failures and the next corrective action. Default CLI errors and status codes are retained.

## [2.5.0] - Local release candidate

[Producer compatibility](docs/releasing/2.5.0.md) pins historical releases, checks candidate self-read and requires explicit approval for static comparisons. Compiler metadata and CLI help follow their package versions.

## [2.4.0] - Local release candidate

[Read-only recovery checks](docs/releasing/2.4.0.md) verify mixed route providers, active pages and explicit atomic transitions after an interrupted deployment.

## [2.3.0] - Local release candidate

[Packed review](docs/releasing/2.3.0.md) shares verified HTML and submission evidence across releases within one review.

## [2.2.0] - Local release candidate

[Compose pinned partial releases](docs/releasing/2.2.0.md) to verify coverage, report route conflicts and export a full release for review.

## [2.1.0] - Local release candidate

[Action history](docs/releasing/2.1.0.md) checks pinned ancestry, ownership changes, explicit branch joins and earlier submissions against one candidate.

## [2.0.0] - Local release candidate

[Persistent identities, release inventories and bound orders](docs/releasing/2.0.0.md) replace tuple registration and loose deployment inputs. External cutover remains on hold.

## [1.23.0] - Release candidate

[Review one order and retained submissions](docs/releasing/1.23.0.md) against the same validated server bundles with per-input digests and separate findings.

Large malformed proposals no longer interrupt subsequent batch rows.
Review diagnostics retain the failed input role, and batch-specific usage
exits apply only to rollout.

## [1.22.0] - Release candidate

[Check retained pages against two bundles](docs/releasing/1.22.0.md) with shared evidence validation and per-server scope checks. The [1.21 trial](docs/performance/retention.md) was held.

## [1.20.0] - Release candidate

[Verify several rollout orders](docs/releasing/1.20.0.md) in one CLI or compiler invocation with a shared plan and independent candidate results.

## [1.19.0] - Release candidate

[Deployment option recovery](docs/releasing/1.19.0.md) identifies incorrect retention inputs and omits unrecognized deployment flag names from parser errors.

## [1.18.0] - Release candidate

[Check submissions from retained pages](docs/releasing/1.18.0.md) against baseline and candidate servers. Scope uncertainty is reported separately from raw compatibility.

## [1.17.0] - Release candidate

[Prepare a verifier once](docs/releasing/1.17.0.md) and reuse it for independent order candidates. Existing CLI behavior and wire formats are unchanged.

## [1.16.0] - Release candidate

Emit [structured explanations](docs/releasing/1.16.0.md) alongside unchanged compatibility, rollout and order verification reports using --explain-json.

## [1.15.0] - Release candidate

Accept [two deployment bundles](docs/releasing/1.15.0.md) for rollout and verify partial inclusion records when present.

## [1.14.0] - Release candidate

Generate [editable rollout orders](docs/releasing/1.14.0.md) with --order-template or serializeRolloutOrder.

## [1.13.0] - Release candidate

Verify proposed rollout and rollback groups with [--verify-order](docs/releasing/1.13.0.md). Existing plans and manifests are unchanged.

## [1.12.0] - Release candidate

Explain uncertain submissions, mixed-version failures and rollout dependencies
with [--explain](docs/releasing/1.12.0.md). Existing verdicts and report formats are unchanged.

## [1.11.0] - Release candidate

Reuse validated manifest and impact inputs inside rollout planning. Public
comparison APIs, report formats and deployment order remain unchanged.
See the [1.11 rollout measurements](docs/releasing/1.11.0.md).

## [1.10.0] - Release candidate

Create matching deployment artifacts in one analysis with the compiler's
compileDeploymentArtifacts API or the [bundle command](docs/releasing/1.10.0.md).
Existing compile, impact-index and rollout commands remain available.

## [1.9.0] - Release candidate

Inspect a static HTML form before writing contracts. Human diagnostics now point
to the method and target declarations. See [form inspection](docs/releasing/1.9.0.md).

## [1.8.0] - Release candidate

Plan ordered route changes, simultaneous groups and reverse steps from
two manifests and their impact indexes. See [rollout plans](docs/releasing/1.8.0.md).

## [1.7.0] - Release candidate

Compare both generations of emitted HTML forms with both POST registries.
See [deployment compatibility](docs/releasing/1.7.0.md).

## [1.6.0] - Release candidate

Compile selected static features and the other verified actions needed
by their shared pages. See [partial manifests](docs/releasing/1.6.0.md).
The multi-application 1.5 milestone remains deferred.

## [1.4.0] - Release candidate

Verify exact feature and action coverage in concurrent local checks and
retain global validation. See [split checks](docs/releasing/1.4.0.md).

## [1.3.0] - Release candidate

Reuse verified actions in opt-in incremental checks. Private disk caching
and a full-check comparison mode are available in the compiler and CLI.
See [1.3](docs/releasing/1.3.0.md).

## [1.2.0] - Release candidate

Trace changed exports to forms across two revisions, including removed
connections and uncertain references. See [impact review](docs/releasing/1.2.0.md).

## [1.1.0] - Release candidate

Add read-only evidence snapshots and comparison, explicit rename approvals
and a separate pull-request gate. See [1.1](docs/releasing/1.1.0.md).

## [1.0.0] - Release candidate

Project v2, RouteIndex v2, RuntimeManifest v2 and Check Output v3 share qualified action keys. See [migration](docs/releasing/1.0.0.md).

All notable changes to Mensor are documented in this file.

## [0.10.2] - 2026-09-12

### Fixed

- Explain missing project contracts in human check and compile output, including
  custom config paths. Preserve JSON failures, filesystem classification and
  exit status 3 without creating files or suggesting unrelated input repairs.

## [0.10.1] - 2026-09-11

### Fixed

- Explain otherwise-valid enum decoders with unsupported properties in human
  CLI failures, including their JSON Pointer and allowed properties. Preserve
  JSON envelopes, compiler failures, error codes and exit codes.


## [0.10.0] - Unreleased

### Added

- Exercise the maintained guarded RSVP example with the isolated installed CLI,
  including source freshness and regenerated email-field drift.
- Add a runnable guarded HonoX RSVP checkout example with FormIndex generation,
  project checks, temporary mutation detection and protected HTTP semantics.
- Extract forms beside guarded runtime text lists using direct `Array.from`,
  local value snapshots and exact string checks. Reject unchecked values,
  property re-reads, custom map receivers and form-bearing list output.
- Verify bounded local read-only context helpers in Hono JSX route preludes.
  The original RSVP route passes activation but its dynamic list remains
  incomplete evidence; runtime type assertions do not prove text safety.
- Admit side-effect-free scalar `const` declarations before Hono JSX route
  returns while rejecting context aliases, helper calls and mutable preludes.
- Installed-package smoke covers the JSX public subpath, CLI indexing,
  explicit evidence freshness, semantic drift and the unchanged RSVP rejection.

- Optional `formIndexEvidence` explicitly snapshots form-free configuration
  evidence outside `sourceRoot`, without widening application source discovery.

- Hono JSX activation failures identify unsupported settings and include AST
  locations when available; static Rollup output filename settings are supported.
- Supported intrinsic heading tags are no longer mistaken for custom components.

- Explicit `index-hono-jsx-forms` CLI with bounded HonoX source, JSX/build
  configuration and transparent renderer validation.
- Source-bound activation documents preserve configuration freshness using
  the existing FormIndex v1 schema.
- Compiler `hono-jsx` subpath exposes the pure TSX syntax primitive.

### Changed

- Shared template reads preserve UTF-8 BOM bytes, handle short reads and
  reject changed file identity and nonportable paths.
- This candidate includes the unreleased 0.9.1 changes below. Upgrade all
  four public packages together; no database or schema migration is required.

## [0.9.1] - Superseded Candidate

### Fixed

- Reject root-relative redirects containing backslashes or control characters
  and verify their resolved origin before returning a Location header.
- Update the workspace fast-uri override to ^4.1.4 and Hono to ^4.13.7.
- Update pnpm to 12.3.4, Node development types to ^26.5.0, and checkout/setup-node
  to v7. Node 24 is the primary CI runtime; Node 22 compatibility remains covered.

### Performance

- Allocate source-read buffers from the observed file size plus one sentinel
  byte, preserving byte limits and detecting growth, truncation, and identity drift.
- Reuse one clean, type-checked build throughout the aggregate validation gate.
  Standalone validation commands still build their own prerequisites.
- Prefetch module-boundary source reads in bounded batches of eight while
  preserving ordered diagnostics and file mutation checks.

## [0.9.0] - 2026-08-30

### Added

- Maintained canonical RSVP project and feature contract examples, documented
  common malformed contract shapes, and pinned the published onboarding
  evaluator to all four exact 0.9.0 packages and twelve independent model
  trials.
- `mensor check --sarif` emits deterministic SARIF 2.1.0 Plus Errata 01 for
  completed checks with stable rules, one-based source regions, related
  locations, facts, and repair metadata.
- `formatDiagnosticReportSarif` is exported by `@0disoft/mensor-cli` for
  consumers that already hold a validated Mensor diagnostic report.

### Compatibility

- SARIF is opt-in and cannot be combined with `--json` or `--report-version`.
  Existing human and canonical Mensor JSON outputs are unchanged.
- Pre-report configuration and filesystem failures keep the existing stderr
  failure behavior rather than fabricating a SARIF analysis result.

## [0.8.0] - 2026-08-30

### Added

- `mensor index-ts-forms` for producing canonical FormIndex v1 artifacts from
  explicitly selected TypeScript or JavaScript tagged HTML templates.
- Public compiler extraction helper used by the bounded producer and package
  consumer coverage for generated FormIndex ingestion.

### Security

- The producer reads bounded UTF-8 regular files without symbolic-link
  components, verifies source identity around the read, and never imports or
  executes application source.
- Interpolated templates remain explicit incomplete evidence. Invalid syntax,
  unsafe paths, missing tags, and empty per-source extraction fail before
  atomic output replacement.

### Compatibility

- `check`, `compile`, the static HTML provider, and Hono indexing retain their
  existing behavior. Upgrade all four public packages together.

## [0.7.0] - 2026-08-30

### Added

- Public FormIndex v1 schema, types, canonical parser, serializer, and package
  schema export.
- Optional project `formIndex` ingestion with discovered-source, SHA-256,
  UTF-8, source-range, and linked-document verification.

### Compatibility

- Existing projects without `formIndex` retain the built-in static HTML path.
- Non-HTML `form.template` paths are accepted only when a project FormIndex is
  configured and source-bound.
- Upgrade all four public packages together as a fixed version set.

## [0.6.0] - 2026-08-30

### Added

- `mensor index-hono-routes` for producing canonical, source-bound RouteIndex
  v1 artifacts from explicit Hono source files and receiver identifiers.
- Static direct and chained `get` and `post` extraction with package-consumer
  coverage and no application-source execution.

### Security

- Source paths are root-relative, size-bounded, UTF-8, regular files with no
  symbolic-link components. Source identity is checked around the read.
- Dynamic paths, mounted or composed routers, `on`, `all`, optional chains,
  syntax errors, invalid paths, and empty extraction fail before output
  replacement.

### Compatibility

- Existing `check` and `compile` behavior is unchanged.
- Upgrade all four public packages together as a fixed version set.

## [0.5.0] - 2026-08-30

### Added

- `mensor compile` with a root-relative `--out` option and canonical JSON
  stdout mode for RuntimeManifest v1.
- Atomic manifest replacement after a clean compiler result, with package and
  registry consumer smoke coverage.

### Security

- Absolute, root-escaping, directory, and symbolic-link output targets fail
  closed. Diagnostic and write failures preserve existing manifest bytes.

### Compatibility

- Existing `mensor check` output and exit status behavior is unchanged.
- Upgrade all four public packages together as a fixed version set.

## [0.4.0] - 2026-08-30

### Added

- Public `@0disoft/mensor-reference-runtime` package for exact static GET page
  serving and bounded URL-encoded POST action dispatch from RuntimeManifest v1.
- Host-supplied action guard and exact handler registry boundaries.
- Runtime decoding and schema validation for text, integer, decimal, checkbox,
  enum, and repeated scalar form contracts.

### Security

- Action bodies, fields, and values have explicit limits; unknown fields,
  duplicate scalar values, unsafe property names, unsafe redirects, and
  response-controlled transport headers fail closed.
- Authentication, CSRF, sessions, cookies, persistence, and deployment remain
  host responsibilities and no handler or guard error text reaches clients.

### Compatibility

- Existing compiler and CLI behavior is unchanged.
- Upgrade the contract, compiler, CLI, and reference-runtime packages together
  as a fixed version set.

## [0.3.0] - 2026-08-16

### Added

- Serializable integer, decimal, checkbox, enum, and repeated-value schema and
  form decoder contracts.
- Compiler control-shape validation for checkbox and repeated-value decoders.
- Canonical RuntimeManifest v1 contracts and `compileProject`, including static
  GET pages and POST action handler identifiers.

### Compatibility

- Existing text contracts and canonical text-codec diagnostics remain
  byte-compatible.
- Feature contract v1 accepts the new additive schema and decoder variants.
- Upgrade the contract, compiler, and CLI packages together as a fixed version
  set.

## [0.2.1] - 2026-08-01

### Added

- Package-specific npm README guides for the contract, compiler, and CLI
  packages.

### Changed

- Package smoke verification now checks that each installed tarball contains
  the expected package-specific README.
- Release readiness now rejects stale public README status, installation, and
  migration-note versions.

### Fixed

- Agent command input now settles early child-process closure and `EPIPE`
  without crashing the parent process or leaving the adapter pending.
- Contract and schema issue ordering now uses locale-independent binary string
  comparison, preserving canonical output across host locales.
- TypeScript handler export extraction now resolves local re-exports against
  runtime bindings and distinguishes runtime namespaces from type-only forms.
- TypeScript, HTML, and JSON contract visitors now use iterative traversal so
  deeply nested bounded inputs do not exhaust the JavaScript call stack.
- Relative JavaScript import resolution now follows NodeNext extension-family
  substitution, including declaration files and isolated MJS/CJS families.
- Project files are now read through one bounded handle with before/after
  identity checks, post-read path verification, and growth-safe byte limits.
- Source discovery now pins file identities in a project snapshot so later
  reads avoid repeated parent-path scans and reject post-discovery replacement.
- Feature contracts are now parsed before one project-wide FormIndex build,
  and identical document sets reuse the same verified index promise.
- RouteIndex verification now reads, hashes, and line-indexes each source file
  once and reuses verified route keys across feature checks.
- Import boundaries now classify roles before parsing, load only relevant
  source facts, and use one parent-linked transitive traversal per boundary.
- Agent and Docker subprocess termination now has a bounded kill-grace period,
  forced Promise settlement, and an absolute Windows taskkill path.
- Docker sandbox failures now retain redacted primary and cleanup stage codes
  together while preserving cleanup-authoritative canonical outcomes.
- Evaluation workspace leases now reject ancestor/descendant overlap, and
  snapshots bind bounded hashes to one verified file handle and path identity.
- Static HTML form extraction now follows tree-order form ownership, normalizes
  invalid control types, and indexes form controls and name groups linearly.
- Contract source locations now reuse bounded parsed locators and binary-search
  line tables that handle CR, LF, and CRLF consistently.
- Feature contract parsing now rejects duplicate action ids, undeclared
  required properties, inverted string length bounds, and unbound schema
  properties before compiler rules run.
- Project validation now rejects duplicate feature ids and multiple feature
  contracts in one root before ownership and boundary rules run.

### Compatibility

- No public API shape, schema revision, diagnostic, or manifest changes.
- Invalid feature contracts that previously reached compiler rules may now fail
  earlier with semantic `schema.violation` issues.
- Upgrade the contract, compiler, and CLI packages together as a fixed version
  set.

## [0.2.0] - 2026-07-22

### Added

- Opt-in Check Output v2 with a required machine-readable `inspection` object
  for file placement, forms, handlers, module boundaries, ownership, routes,
  and deliberately excluded runtime semantics.
- Public `DiagnosticReportV1`, `DiagnosticReportV2`, `CheckOutputV2`,
  `parseDiagnosticReportV2`, and `parseCheckOutputV2` contract surfaces.
- Typed compiler `reportVersion: 2` overloads and CLI
  `--report-version <1|2>` selection for JSON output.

### Compatibility

- `mensor check --json` and compiler calls that omit `reportVersion` retain
  revision-1 output and return types.
- Revision 2 is additive and opt-in. It uses revision-2 success, diagnostic,
  and pre-report error envelopes without changing exit statuses.
- Invalid, stale, or incomplete evidence still fails before an `inspection`
  object can be emitted.

## [0.1.0] - 2026-07-19

### Added

- Deterministic contract checking for static HTML forms and TypeScript or
  JavaScript handler, ownership, placement, and import boundaries.
- Canonical JSON diagnostics with stable codes, source locations, facts,
  related locations, and repair constraints.
- Public RouteIndex v1 schema and parser for source-bound static GET and POST
  route facts.
- Isolated package-consumer, application-semantic, mutation, adoption, and
  compiler-performance validation.
- Public Apache-2.0 packages under the `@0disoft/mensor-*` scope and a
  diagnostic-first `mensor check` CLI.

### Security

- The compiler does not execute project source or configuration and does not
  access the network.
- Canonical reports exclude absolute paths, source snippets, timestamps,
  environment values, and random identifiers.
- Post-bootstrap releases use an npm stage-only trusted publisher without a
  long-lived npm token.
- The private Docker evaluation runner rejects workspace paths containing the
  `--mount` option delimiter, classifies lifecycle failures by typed stage, and
  invalidates trial evidence when container cleanup fails.

### Changed

- TypeScript syntax diagnostics now isolate the pinned parser fast path behind
  an official Compiler API fallback for compatible TS6 runtime changes.
- Release packing accepts the documented pnpm argument separator as forwarded
  by pnpm 11.
- The one-time local npm bootstrap explicitly disables cloud-only provenance;
  later trusted-publisher releases generate provenance through GitHub OIDC.

### Compatibility

- This is the first public preview. Public diagnostic and schema compatibility
  begins with this release; no compatibility is claimed for earlier private
  workspace package names or unpublished artifacts.
