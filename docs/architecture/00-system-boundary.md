# System Boundary

## 2.10 composition explanations

composeRevisions and explainComposition share inspectComposition, including per-location verification, inventory, parent and ledger checks. prepareActionSelection uses the same inclusion logic as a partial build. Per-request maps and parsed page facts are shared, while each candidate gets its own pending actions and coverage sets. The explanation never invokes publication or searches combinations.

## 2.9 revision verification

readRevision retains three original component strings until their canonical comparisons. The reader limits each open against the remaining verified component budget before allocating the body. It rechecks parents and file metadata at the end of that revision. When metadata cannot confirm a stable path, it compares the file again under a bound equal to the original byte count. The read state is local to one revision.

## 2.8 combined analysis

analyzeProject calls persistentAnalysis once. The per-call projection creates the evidence snapshot lazily. Impact indexing uses that same projection and source reader. Each selected object is cloned separately. AnalysisInputs records file identities at discovery and validated explicit reads, plus directory identities before enumeration. The final bounded metadata pass compares device, inode, size and nanosecond change and modification times. This provides change detection without a global cache or a filesystem lock. Use an immutable checkout if transactional snapshots are required.

## 2.7 SARIF output

The default CLI passes the completed v4 report to packages/cli/src/sarif.ts after a single checkProject call. Only diagnostic content and producer version enter the projection. No additional filesystem read or source analysis occurs. Pre-report errors stay outside SARIF. See [SARIF output](sarif-output-v1.md).

## 2.6 input diagnostics

The compiler carries contract stage and the first issue to the 2.x error boundary. input-diagnostic.ts formats fixed guidance with a restricted relative path and known field segments. Raw issue messages and source text are never interpolated into guidance. The CLI decides whether to select guidance or preserve the original message. Version 2.6.0 joins the approved producer list under the existing rules.

## 2.5 producer compatibility

scripts/generate-compiler-version.mjs derives the compiler producer constant from packages/compiler/package.json during build and typecheck. packages/compiler/src/static-policy.ts separately owns the approved versions for mensor-static-2.0.0 and the private comparison version. Both directory and packed readers check policy. Normalization affects only private comparator inputs. Stored producer metadata and release digests remain unchanged.

The runtime freezes the parsed v3 manifest before indexing routes. Prepared reviews isolate caller-visible plans and retention rows from the verifier. CI compares pinned 1.x evidence through migration-v1 and exercises default 2.x exports with installed packages.

## 2.4 mixed deployment recovery

Recovery reads pinned release inventories and the same provider rows as rollout. It validates ancestry and ownership, uses orderedComponents to preserve atomic changes, and rechecks active submissions against each changed POST. It reports the first conflict and unchecked interval without writing deployment state. See the [recovery guide](../releasing/2.4.0.md).

## 2.3 packed review

Within one packed review the compiler keys HTML analysis by path, digest and static policy. A server-specific comparison rechecks POST ownership before reusing field results. The pack is sensitive and must arrive from a trusted source. See the [packed review guide](../releasing/2.3.0.md).

## 2.2 release composition

The composition reader revalidates each marker and its selected routes. It compares the union with the original full inventory, verifies ownership and rejects mixed ledgers. Only a complete match can use the common full-release writer. Provider provenance stays in the report so the full build and composition have identical release IDs. See the [composition guide](../releasing/2.2.0.md).

## 2.1 action history

The optional history reader verifies parent links, cumulative ledger prefixes and pinned components. Side ancestry is supplied explicitly because releases have one parent. Existing submission comparison checks each historical page against the candidate separately. See the [history guide](../releasing/2.1.0.md).

## 2.0 contract

The compiler validates immutable release components and joins evidence by persistent ID before graph analysis. The private pair-based graph engine receives a fixed namespace and a persistent ID. Runtime dispatch uses the ID directly. The review file and release roots must be trusted. The compiler does not discover live providers. See the [migration guide](../releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

The [release review](../releasing/1.23.0.md) reads a bounded set of artifacts once per normalized path within a single call. The order planner and retained-page checks consume the same validated revisions. The compiler combines verdicts and evidence. The CLI projects explanations. No input cache survives the review.

[Retention bundle inputs](../releasing/1.22.0.md) share bounded bundle reads and deployment-revisions.ts validation with rollout. Retention reuses the parsed server manifests directly, skips impact tracing and rollout graph construction, and checks scope declarations before reading historical manifests.

[Batch verification](../releasing/1.20.0.md) shares one rollout analysis per call. The bounded project reader reserves candidate bytes before reading. The compiler keeps ordered results and common evidence. The CLI chooses output format and exit priority.

The [deployment CLI](../releasing/1.19.0.md) separates output conflicts and command routing in deployment-options.ts from retention input checks in retention.ts. Only strict parsing can dispatch a command. After an unknown option, the CLI may read positionals again solely to choose a safe error message.

[Retention analysis](../releasing/1.18.0.md) prepares the two server registries once and processes historical manifests sequentially. It reuses the directional compatibility comparison and applies scope interpretation only to the new report.

[Prepared order verification](../releasing/1.17.0.md) indexes the planner’s mixed submission constraints and action moves in both directions. The caller owns the verifier lifetime. Per-candidate state remains local to each call. The contract package validates nested snapshots and reports directly on the parsed tree. Its public parsers still accept text and enforce the same schema and semantic checks.

The CLI projects compiler notes into a [versioned CI document](../releasing/1.16.0.md) with an explicit field list. The compiler remains responsible for the report, ordering and verdicts.

[Bundle comparison](../releasing/1.15.0.md) shares filenames with the writer and partial selection logic with compilation. The compiler reads bounded files under the project root and validates supplied inclusion against each revision separately.

[Order templates](../releasing/1.14.0.md) reuse the compiler order parser field list and the rollout planner. The CLI sends the result to stdout. The caller owns persistence.

[Order verification](../releasing/1.13.0.md) reuses one compiler analysis and its compatibility matrix. It simulates only whole groups in memory and has no deployment authority.

[Explanation notes](../releasing/1.12.0.md) are collected during existing page and deployment comparisons. The compiler emits identifiers and reason codes separately from reports. The CLI supplies human instructions.

[Rollout input reuse](../releasing/1.11.0.md) is local to one validated comparison. The manifest and index parsers remain mandatory at public entry points.

[Bundle generation](../releasing/1.10.0.md) keeps analysis and selection in the compiler. The CLI reserves a fresh directory and publishes the manifest last.

[Form inspection](../releasing/1.9.0.md) reads one static document through the compiler filesystem boundary. Only the CLI formats human output.

## 1.8 rollout plans

The planner joins passing impact indexes to their emitted manifests before
deriving route constraints. It computes strongly connected components and
orders their condensation graph. It never contacts a server or changes
project files. Page lifetime and external state remain manual checks.
See [the rollout model](../releasing/1.8.0.md).

## 1.7 deployment compatibility

The compiler reads two canonical RuntimeManifest v2 documents and optional
approved ActionRenames. The embedded HTML and action registry define the scope
of each deployment. No caller code, handlers, guards or external decoders
execute. CLI comparison reuses the bounded artifact reader and writes no
files. See [limits](../releasing/1.7.0.md).

## 1.6 partial manifests

The compiler derives full and selected artifacts from the same analysis and
source-bound target list. Static page inspection checks even unlinked forms.
The CLI reserves a new directory and publishes inclusion.json before manifest.json.
The reference runtime consumes only the standard v2 manifest with its exact
registry and guard. See [limits](../releasing/1.6.0.md).

## 1.4 split checks

A single compiler invocation owns the snapshot, verified indexes and source
facts. Feature jobs share those reads and produce local evidence. Assignment
identity is scoped to one plan in memory. No files, network workers or caller
supplied receipts enter the merge. The coordinator preserves feature order
and runs global module, ownership and manifest rules on the full project.
See [split checks](../releasing/1.4.0.md).

## 1.3 incremental checks

IncrementalPass tracks consumed content digests and widens reverse traversal
to entire local modules. Extra dependency reads stay outside report identity.
Only the opt-in checker can persist private analysis facts outside the root.
The cache is disposable, trusted local state. It is never a runtime input
or a portable comparison baseline. See [storage](../releasing/1.3.0.md).

## 1.2 impact review

[Impact review](../releasing/1.2.0.md) is an optional reverse traversal over
two independent symbol graphs. indexProjectImpact captures the graph from the
same inputs as the snapshot. traceImpact accepts JSON strings. traceImpactFiles
uses the bounded file reader. Old and new action keys are paired only after
separate traversal. Uncertain results cannot authorize skipping inspection.

## 1.1 evidence comparison

The optional [comparison step](../releasing/1.1.0.md) uses snapshotProject to capture the same parsed inputs as check. The compiler exposes compareEvidenceFiles for bounded file access. The contract package exposes compareEvidence, parseEvidenceSnapshot and parseActionRenames for in-memory consumers. Baselines and mappings are reviewed inputs. Existing check verdicts are independent of this step.

## 1.x contract baseline

The compiler re-extracts complete static HTML claims from indexed source,
checks the entire POST inventory and validates one router profile per file
and receiver. Changes to these checks invalidate the private disk cache.
Verification discards a divergent record before returning the full result.

[The 1.0 contract and migration guide](../releasing/1.0.0.md) supersedes the 0.x defaults below. Use project v2 with explicit deployment, route and runtime artifacts v2, and check output v3. Feature and form schemas remain v1. Archived v1 report fixtures exercise the unchanged diagnostic subset.

- Status: Active

## Owned Components

Mensor owns six implementation boundaries for the current diagnostic,
runtime-consumer, and
evaluation preview:

- contract: serializable authoring contracts, normalized IR, diagnostics, and
  validators;
- compiler: discovery, source parsing, normalized facts, semantic linking, and
  pure rules;
- CLI: arguments, config selection, output routing, and exit status; and
- reference runtime: bounded RuntimeManifest dispatch, form decoding, schema
  validation, and host-injected action guard and handler ports; and
- fixture kit: deterministic fixtures, snapshots, security probes, and repair
  evaluation support that is never published as a runtime dependency; and
- agent runner: private bounded process, owned Docker CLI sandbox adapter, and
  injected-port execution-evidence workflows for repair and agent-authored
  build trials, including canonical runner, provider, model, reasoning, and
  cohort attribution.

It consumes the local filesystem and parser libraries. It does not own the
application framework, HTTP server, database, authentication, deployment, or
coding agent.

## Compiler Flow

```text
JSONC contract       TypeScript/JavaScript       static HTML       RouteIndex
      |                        |                      |                  |
      |                        |            built-in HTML provider
      |                        |                      |
      |                        |                 FormIndex
      |                        |                      |
      +------------------------+----------------------+------------------+
                               |
                    deterministic discovery
                               |
                       normalized source facts
                               |
                         semantic project
                               |
                         pure rule execution
                               |
                  Check Output v3
                               |
                    clean manifest projects
                               |
                     RuntimeManifest v2
```

Parsing libraries may produce ASTs, but parser-specific objects stop at the
extraction boundary. Rules receive only Mensor-owned serializable facts.
Module facts are extracted at most once per source and only when a handler or configured
boundary reaches it. File roles are classified before parsing. Direct
boundaries load only their from-role roots; transitive boundaries use one
deterministic multi-source traversal and retain parent pointers until a
canonical shortest witness chain is needed. Shared reachable modules and their
non-literal dynamic imports are therefore analyzed once per boundary. Facts
distinguish runtime and type exports, literal ESM and CommonJS edges, and
computed runtime targets. Feature ownership and role classification share
longest-root-first resolution so the same file cannot acquire different owners
in separate rules.

## Dependency Direction

```text
@0disoft/mensor-cli -> @0disoft/mensor-compiler -> @0disoft/mensor-contract
internal/agent-runner -> internal/fixture-kit ------^          ^
@0disoft/mensor-reference-runtime ------------------------------+
```

The contract package parses and validates data without filesystem access. The compiler does
not depend on the CLI. Published packages never depend on fixture, runner, or
benchmark code.

## Trust Boundary

The inspected repository is untrusted input. The compiler must not execute its
source or config, invoke package loaders, follow symlinks outside the root,
access the network, or include source literals in canonical diagnostics.

Inspected project inputs are root-relative. The optional trusted cache lives
outside the project. Absolute input paths, `..` escapes, and
symlink escapes fail closed. Source discovery has explicit file-count,
per-file byte, aggregate byte, and directory-depth limits. Parser nesting
limits remain parser-owned and must be explicit before support for more complex
authoring formats is claimed.

## Adapter Boundary

The MVP has no generic plugin interface. ADR-0030 makes the versioned,
serializable `FormIndex` the template-fact boundary. The current static HTML
extractor is its first built-in provider. Compiler rules never receive parser
nodes or framework objects.

This boundary does not authorize external execution. A future extractor may
produce an index outside the compiler, but CLI ingestion, process launching,
package loading, and freshness validation require separate decisions. Arbitrary
lifecycle hooks remain prohibited.

RouteIndex v2 replaces the v1 presence check for external deployments.
The compiler re-extracts typed route facts from declared source/receiver pairs,
including zero registrations. Route syntax is parsed separately from module
facts. No producer is executed. The action evidence links form, route, call
and handler ranges. Its ordered snapshot identity also binds the manifest.

## Runtime Boundary

RuntimeManifest v2 is an optional compiled artifact emitted only after a clean
diagnostic report. It contains static GET page HTML, POST action routes, handler
ids, and serializable input contracts. Source paths, parser objects, module
exports, and executable handlers do not cross this boundary.

The bounded reference runtime consumes the manifest through an exact injected
handler registry and mandatory action guard. It serves static GET pages and
decodes validated URL-encoded POST input, but it is not a production framework.
The compiler and reference runtime do not own authentication, CSRF policy,
sessions, persistence, or deployment.

## Failure Model

- Project violations return a typed diagnostic report.
- Invalid configuration returns a configuration failure suitable for JSON or
  human output.
- Filesystem and internal failures remain distinct from contract violations.
- Unsupported dynamic behavior produces an explicit diagnostic instead of a
  false claim that the project is valid.

## History explanations (2.11)

explainHistory shares the history reader, transition boundaries and merge comparator. Prefix-only conflicts stay isolated from authoritative findings and historical form replay.

## Review pack publication (2.12)

packReview stages a sibling on a trusted hard-link-capable filesystem. The v1 reader validates stored bytes before exclusive publication. Cleanup checks the staged file identity.

## Rollout order comparison (2.13)

Loose and packed reviews reuse one prepared verifier and the same bounded order reader. Comparison projects verified permutations onto the selected reference without rerunning planning or inferring outcomes beyond a conflict.

## Recovery batches (2.14)

checkRecoveryBatch shares bounded revision reads, provider indexes, validated states and atomic groups. Each RecoveryV1 simulation starts with an independent current map, registrations, exposed pages and findings. Shared observation failures reject the batch.

## Mensor 3.0 candidate

The [3.0 candidate](../releasing/3.0.0.md) runs in an isolated consumer with its own document namespace. The operator controls the exclusive write pause. Only the trusted deployment environment supplies the verification key.

The [3.1 ownership registry](../releasing/3.1.0.md) belongs to trusted deployment configuration. Recheck revocations at activation.

The [3.2 rollout runtime](../releasing/3.2.0.md) controls one process. Operators coordinate cohorts, replicas, evidence refresh and the retention deadline.

The [3.3 journal](../releasing/3.3.0.md) serializes queue claims in one IndexedDB partition. The host fences old senders and supplies authoritative document and actor information.

The [3.4 receipt protocol](../releasing/3.4.0.md) relies on a shared atomic document store. Host operators fence older writers and reconcile pending work before rotation.

[3.5](../releasing/3.5.0.md) requires a trusted inventory of each predecessor and a shared atomic claim across active and rollback routes. The host supplies the original operation identity.

[3.6](../releasing/3.6.0.md) binds role ownership, permissions and recovery digests to the release. The host provides live inspection and atomic replacement of each group.

[3.7](../releasing/3.7.0.md) keeps static analysis and template proof reuse in process. A trusted host declares custom field reads. Every deployment still verifies signatures, ownership, registrations and recovery evidence.

[3.8](../releasing/3.8.0.md) keeps private patches and compressed receipts in the runtime SQLite database. The operator supplies the complete generation, provider and reconnect inventory. Compiler evidence receives no document journal.

[3.9](../releasing/3.9.0.md) reuses the signed release and partial deployment checks, browser queue transitions, writer fences and SQLite history in an isolated runtime. No production provider adapter, business handler or database is accepted by the rehearsal.

The [3.9 review](../releasing/3.9.0-review.md) requires continuity of writer storage for the same action across generations. A pending commit prevents direct legacy rollback. History reads for recovery validate the patch-to-receipt binding.
