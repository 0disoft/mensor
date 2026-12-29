# Product Specification

## 2.10 composition explanations

A reviewer can see which individual features cover a missing route and which other GET and POST routes each feature brings. Suggestions are advisory. A conflict blocks suggestions. Only actual verified parts can satisfy coverage.

## 2.9 revision verification

Each supplied release location must pass its own component verification. Stable reads reuse the original inventory, impact index and ledger. An observed file change blocks acceptance. Identical release IDs never authorize a different location.

## 2.8 combined analysis

A CI job requesting several artifacts can use analyzeProject to share one analysis. Each selected output is independent of caller edits to the others. A detected input change rejects the call. A failed check remains failed and cannot authorize publication.

## 2.7 SARIF output

Teams can review completed 2.x checks through an existing SARIF consumer. One result per diagnostic points to the primary file and ordered related locations. Unverified checks still block approval. Mensor does not upload results or change repository permissions.

## 2.6 input diagnostics

When an input blocks a 2.x check or build, --diagnose identifies the first actionable problem. It can distinguish a missing file, JSONC error, contract field, migration requirement or pinned release mismatch. A successful diagnosis does not override the verdict. See the [2.6 guide](../releasing/2.6.0.md).

## 2.5 producer compatibility

A package upgrade must prove that the candidate can read its own revisions and reviewed historical releases. Static comparisons require both producer versions to be explicitly approved, including same-version inputs. No new deployment rules or output schema are introduced.

A user may edit a proposed rollout without changing the constraints used to judge it. Each review result preserves its own retained evidence. Legacy fixtures require explicit replay.

## 2.4 mixed deployment recovery

Recovery checks a proposed route sequence from observed mixed providers to an explicit target. Previously open and newly exposed pages remain active. Unknown ownership prevents approval. The checker never executes deployment or validates database or session recovery. See the [recovery guide](../releasing/2.4.0.md).

## 2.3 packed review

A portable review must preserve the original ordered evidence and verdicts. Repeated page content can travel once. A missing reference or mismatched release cannot authorize deployment. See the [packed review guide](../releasing/2.3.0.md).

## 2.2 release composition

Full coverage requires all selected providers together to match every method, path and registration in one pinned inventory and one identity history. Shared GET pages and identical POST actions count once. A coverage result does not replace release review. See the [composition guide](../releasing/2.2.0.md).

## 2.1 action history

History distinguishes a move from a new owner of a reused label. A missing intermediate release breaks continuity. Retired IDs cannot reappear. A stable ID does not establish compatibility with prior submissions. See the [history guide](../releasing/2.1.0.md).

## 2.0 contract

A release must identify each action independently of its label and prove coverage against its source inventory. Only a context-bound order and known retained history can authorize a static pass. Reusing a retired identity is an input error. See the [migration guide](../releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

A [release review](../releasing/1.23.0.md) checks one proposed order and one to five earlier page sets against the same two server bundles. Confirmed failures take precedence over uncertainty. Static success does not authorize deployment.

[Retention checks from bundles](../releasing/1.22.0.md) verify the supplied server artifacts and any selection evidence. Operators still name earlier manifests explicitly. Partial selections cannot establish full server inventories.

[Rollout batches](../releasing/1.20.0.md) compare up to 50 proposals for a fixed release pair. Each proposal has an independent verdict. Common evidence failures stop verification before reviewing proposals.

[Deployment argument recovery](../releasing/1.19.0.md) identifies the first invalid retention option with a correction example in human output. Automation can continue using error codes.

[Retained page checks](../releasing/1.18.0.md) assess earlier static pages against both server inventories independently. Operators supply the retained revisions and confirm full coverage when known. Cache expiry and rollout approval remain separate decisions.

Teams comparing several schedules for one pair of releases can [reuse the same analysis](../releasing/1.17.0.md). Each proposal is judged independently.

PR automation can consume [structured deployment explanations](../releasing/1.16.0.md) and distinguish forward constraints from the direction of a verification conflict.

Teams can [plan and verify from two bundles](../releasing/1.15.0.md). Missing inclusion evidence leaves selection scope unknown. Invalid inclusion evidence prevents planning.

Teams can [generate a rollout order](../releasing/1.14.0.md) directly from four checked inputs. Only planned revisions issue a template.

Teams can [verify planned route group permutations](../releasing/1.13.0.md) before rollout and rollback. Manual and blocked plans remain ineligible.

[Submission explanations](../releasing/1.12.0.md) identify uncertain evidence, affected form fields and checks for the reviewer. They cannot turn a manual decision into approval.

[Deployment bundles](../releasing/1.10.0.md) join one passing manifest analysis to its full impact index, including when only selected features ship.

[Static form inspection](../releasing/1.9.0.md) lists existing HTML evidence before contract authoring without generating files or assigning handlers.

## 1.8 rollout plans

[Rollout planning](../releasing/1.8.0.md) orders deployed GET and POST
changes by failed mixed submissions and registration uniqueness. Only
mutually dependent changes must switch together. Hold unknown cases for
manual review. The plan is advisory and never executes a deployment.

## 1.7 deployment compatibility

[Deployment compatibility](../releasing/1.7.0.md) compares actual emitted
forms against both revisions of the POST registry. Report missing routes,
action identity mismatches, required and unexpected fields, multiplicity
and rejected values. Unbounded values cannot establish compatibility.

## 1.6 partial manifests

[Partial compilation](../releasing/1.6.0.md) checks one entire manifest app
before projecting selected features. Every form on every emitted page must
map to a verified POST. Include shared actions and keep HTML intact.
Reject unverifiable links. The multi-app preflight remains deferred.

## 1.4 split checks

[Split checks](../releasing/1.4.0.md) require exact coverage of all planned
features and actions, including passing actions. Missing, foreign or duplicate
results cannot produce a merged verdict. The ordinary check remains the
reference for canonical results and global diagnostics.

## 1.3 incremental checks

[Incremental checks](../releasing/1.3.0.md) must preserve all check verdicts,
diagnostics, analysis identities and exit codes. Only passed analyses can
seed reuse. Discovery includes empty files. Global collisions are checked
on every invocation. Uncertain reuse falls back to full analysis.

## 1.2 impact review

[Impact review](../releasing/1.2.0.md) is an optional reverse traversal over
two independent symbol graphs. indexProjectImpact captures the graph from the
same inputs as the snapshot. traceImpact accepts JSON strings. traceImpactFiles
uses the bounded file reader. Old and new action keys are paired only after
separate traversal. Uncertain results cannot authorize skipping inspection.

## 1.1 evidence comparison

The optional [comparison step](../releasing/1.1.0.md) uses snapshotProject to capture the same parsed inputs as check. The compiler exposes compareEvidenceFiles for bounded file access. The contract package exposes compareEvidence, parseEvidenceSnapshot and parseActionRenames for in-memory consumers. Baselines and mappings are reviewed inputs. Existing check verdicts are independent of this step.

## 1.x contract baseline

One POST path can belong to only one action in either deployment. The
external router profile requires one direct named import call on the POST
path. A competing import or a call after an unconditional return or throw
cannot verify a target. Static HTML evidence from an index must match facts
extracted from the source.

[The 1.0 contract and migration guide](../releasing/1.0.0.md) supersedes the 0.x defaults below. Use project v2 with explicit deployment, route and runtime artifacts v2, and check output v3. Feature and form schemas remain v1. Archived v1 report fixtures exercise the unchanged diagnostic subset.

- Status: Active
- Owner: Maintainer

## Product Contract

Mensor checks declared project contracts against facts extracted from a local
source tree. Contract failures are normal results, not internal exceptions.
The tool is deterministic, offline, and safe to run against an untrusted pull
request within the documented resource limits.

## MVP Input Boundary

- TypeScript and JavaScript source
- Static `.html` files
- One root-relative `mensor.project.jsonc` contract
- Static GET page and POST action declarations
- `application/x-www-form-urlencoded` form semantics
- A Mensor-owned, serializable schema subset
- File-level feature ownership and architectural roles

The compiler must not import source modules, execute configuration, spawn a
framework CLI, install packages, or access the network.

Without an external `formIndex`, an action form template must end in `.html`.
Other source kinds require a canonical source-bound FormIndex and are never
implicitly parsed as HTML. The explicit tagged-template producer supplies one
bounded non-HTML input path. A separate explicit Hono JSX producer supports
the static subset in `docs/architecture/hono-jsx-form-index-v1.md`; neither
producer enables automatic JSX extraction by the compiler.

## Contract Authoring Rule

Source facts that can be extracted reliably must not be repeated in the project
contract. HTML owns form method, action, controls, and source positions.
TypeScript owns imports and exported symbols. The project contract owns facts
that source alone cannot prove, including feature identity, architectural role,
form-to-action linkage, field decoding, and enforced boundaries.

The current machine-readable contract is defined by
`packages/contract/spec/project-contract-v2.schema.json`,
`packages/contract/spec/feature-contract-v1.schema.json`, and
`packages/contract/spec/check-output-v3.schema.json`. The valid and invalid reference inputs
live under `fixtures/`.

## First Vertical Slice

The first implementation proves the project-structure pipeline before template
parsing is introduced:

```text
project contract
  -> deterministic discovery
  -> feature contract
  -> action handler linkage
  -> file-role classification
  -> file.role_mismatch diagnostic
  -> deterministic diagnostic report
```

The project contract declares non-overlapping feature-relative directories for
architectural roles. An action handler declares its source file, export name,
and expected role. The compiler reports a placement error when the discovered
file belongs to another role or no role. It parses the handler source without
executing it and reports a missing explicit named export. Wildcard re-exports
fail closed because their target cannot be proven without module resolution.

The second vertical slice connects one static HTML form to one action contract.
It extracts form identity, method, action, source range, and named field
candidates, then detects:

- a required action field has no matching form control;
- a named form control is neither bound nor explicitly ignored;
- form method does not match the linked action method; and
- form action does not match the linked action path; and
- checkbox or repeated select semantics are connected to the scalar text
  decoder.

Repeated radio controls with one form and wire name are one mutually exclusive
scalar field, not duplicate scalar values. Inert form or control markup inside
`template` content is excluded from the static document facts. Supporting
client-side cloning of that content requires a separate explicit contract.

Additional decoder families remain separate slices and are supported only when
their serializable schema and form semantics are defined.

For form comparison, the compiler normalizes an HTML form method to ASCII uppercase
and treats an omitted method as `GET`. A non-empty action must be a static,
root-relative path without a query or fragment. An omitted or empty action is a
`current-document` fact, not an empty route. Its action form contract must
declare the static root-relative `documentPath` that owns the template; semantic
linking resolves that path before comparing it with the POST action route.
Mismatch facts distinguish `literal` from `current-document` action sources.
URL resolution beyond the current document, route parameters, named submitters,
and per-button method or action overrides are unsupported and must produce an
explicit diagnostic when encountered.
Named file inputs are also explicit unsupported controls because multipart
transport is outside the MVP.

## MVP Rule Families

The normalized TypeScript fact pipeline enforces configured direct and
transitive import boundaries. A browser role can forbid transitively reachable
server roles, while a route role can forbid only direct imports of database or
internal roles. Type-only imports remain architectural edges. Non-literal
dynamic imports reached by a boundary fail explicitly. No-substitution template
literals are static import targets. Calls to a lexically bound local `require`
or `require.resolve` are not CommonJS module edges.

Project-owned ownership rules match explicit suffixes and require test or
translation files to live under a declared slot inside their feature. Matching
files outside every feature are reported as unowned rather than assigned by a
filename guess.

Import and ownership policies are configurable project contracts, not universal
opinions baked into the compiler.

## Form Codec

HTML form input is a string multimap, not typed JSON. The contract must state
how a raw field becomes an action value. The first schema revision supports a
flat object containing string, integer, number, boolean, enum, and scalar-array
properties. Its form codec provides text, strict base-10 integer, finite
decimal, checkbox, enum, and repeated scalar decoders.

The codec distinguishes a missing field from an empty string, rejects duplicate
scalar values unless a repeat decoder owns them, and rejects unknown fields
unless they are explicitly listed as host-consumed fields such as a CSRF token.
Checkbox decoders declare accepted true values and the value produced when the
wire field is missing. Bracketed names are exact wire names; nested object paths
require an explicit binding.

Files, arbitrary transforms, recursive schemas, unions, regular-expression
refinements, and multipart bodies are outside the MVP.

## Diagnostic Contract

Each diagnostic contains:

- stable semantic `code`, `severity`, and `category`;
- project-relative POSIX `file` and a 0-based UTF-16 `range`;
- a human-readable `message`;
- code-specific serializable `facts`;
- zero or more `related` source locations; and
- a `repair` object with a strategy, hint, and constraints that must be
  preserved.

Diagnostic codes use brand-neutral semantic names such as
`form.field_missing`. Numeric or brand-prefixed codes are deferred until real
fixtures prove that they add value. A published code is never reused for a
different meaning.

## Deterministic Output

For identical source bytes, contract bytes, and tool version, JSON output must
be byte-identical. Canonical output uses relative `/` paths, LF newlines, stable
object and list ordering, two-space indentation, and one final newline.

Canonical output excludes absolute paths, timestamps, durations, random IDs,
hostnames, usernames, environment values, progress messages, and source
snippets. Debug information belongs on an explicitly non-canonical stderr path.

## MVP Acceptance

1. A valid placement fixture returns no error diagnostic.
2. A misplaced handler emits exactly the expected `file.role_mismatch` diagnostic.
3. Running a fixture from different absolute roots produces identical JSON.
4. Directory entries are sorted before recursive discovery.
5. A source module with an import-time sentinel is never executed.
6. Discovery fails closed at its configured file-count limit.
7. Contract and template reads fail closed at the configured byte limit.
8. A missing required form field emits the exact canonical
   `form.field_missing` diagnostic from different absolute roots.
9. An unknown named form field emits one exact canonical
   `form.field_unexpected` diagnostic per wire field name, even when multiple
   controls share that name.
10. A repair benchmark requires both a passing check and an unchanged semantic
   application test; protected contracts retain their baseline digests, so
   contract weakening is a failed repair.
11. Form method and action mismatches emit separate exact diagnostics at the
    corresponding HTML attributes with the declared route as a related location.
12. A checkbox or `select[multiple]` bound to the scalar text decoder emits
    `form.control_codec_mismatch` at the incompatible control.
13. `mensor check --json` writes one JSON document and one LF to stdout and
    maps clean, diagnostic, configuration, and internal outcomes to exit codes
    `0`, `1`, `2`, and `3` without stdout contamination.
14. `mensor compile` emits RuntimeManifest v2 only after a clean check and
    atomically replaces one root-relative output. Diagnostic, configuration,
    and filesystem failures preserve existing output.
15. Named file inputs, named submitters, and submitter route overrides emit
    `form.control_unsupported` instead of disappearing from analysis.
16. A declared handler export missing from its source emits
    `handler.export_missing` without importing or executing that module.
17. Direct and transitive import boundaries emit exact
    `module.boundary_violation` diagnostics with a deterministic import chain.
    Direct checks parse only from-role roots. A transitive check traverses the
    reachable union once and reports the lexicographically first shortest
    witness when multiple roots reach the same forbidden edge.
18. A boundary-reachable non-literal dynamic import emits one
    `module.dynamic_import_unsupported` per boundary and source range instead
    of reducing graph coverage or repeating the same diagnostic for every root.
19. Test and i18n suffix rules emit `file.ownership_mismatch` for both a wrong
    feature slot and a file outside every declared feature.
20. An agent repair command receives the validated failing diagnostic report,
    including facts and repair constraints, through bounded stdin. Report/code
    drift, passing reports, malformed reports, and oversized input fail before
    command execution.
21. Authoritative command-trial evidence derives the adapter, execution
    descriptor, report, and fingerprint from one command configuration. Invalid
    execution configuration fails before mutation.
22. Handler exports must exist in the runtime value namespace; type-only and
    ambient declarations do not satisfy executable handler contracts.
23. Active boundaries analyze literal ESM and CommonJS module edges, reject
    computed runtime targets, and classify nested files against their longest
    declared feature root.
24. Static form facts implement disabled-fieldset submission semantics and
    reject repeated successful controls for scalar text bindings.
25. Feature and diagnostic-report parsers reject cross-field contradictions in
    action identity, schema required/property membership, string length bounds,
    binding ownership and coverage, summary counts, status, and source ranges.
    Project validation rejects duplicate feature ids and multiple feature
    contracts in one root while preserving longest-root nested ownership.
26. Mutating evaluation APIs reject concurrent use of the same, ancestor, or
    descendant workspace, attribute agent changes before semantic evaluation,
    and revalidate the post-oracle final state.
27. Repeated command-agent evaluation validates its complete case plan before
    creating mutable state, uses one fresh workspace per attempt, disposes that
    workspace on every outcome, and merges only matching execution cohorts.
28. Evaluation snapshots use same-handle streaming hashes, before/after and
    path identity checks, and explicit file, byte, aggregate-byte, and depth
    limits; observed drift or an exceeded limit fails closed.
29. Execution fingerprints commit to the validated executable, arguments,
    environment, and process limits without serializing their raw values.
30. Package validation starts from clean build output and rejects generated
    files that do not map to the current source and schema graph.
31. Controlled evaluation baselines are pinned by canonical workspace digest;
    symlinks, special files, source drift, copy drift, and foreign cleanup paths
    fail closed.
32. A runnable server-rendered dogfood application independently passes the
    compiler, GET/POST semantic tests, malformed-form rejection, and HTML
    escaping, and contributes a dedicated mutation baseline.
33. Local command evidence derives a canonical claim assessment that blocks
    public repair-rate eligibility until filesystem, process, network, and
    credential enforcement are independently attested.
34. The private container adapter starts from a canonical networkless Docker plan
    with immutable images, non-root execution, one workspace mount, read-only
    root, dropped capabilities, and bounded CPU, memory, PID, I/O, and time.
35. The private agent runner can bind one Docker sandbox plan to a canonical
    runtime attestation only when normalized engine, image, mount, security,
    credential, temporary-filesystem, and resource observations match that
    plan. This structure alone is not trusted execution evidence.
36. Docker sandbox orchestration uses one fixed validate, create, inspect,
    attest, start, and cleanup workflow. It starts only after inspection passes,
    attempts bounded cleanup after every successful create, and does not treat
    static or fake-port evidence alone as executed sandbox evidence.
37. Docker execution ports can be checked with one immutable probe across
    success, timeout, output-limit, and nonzero-exit cases. The canonical report
    records digests and derived outcomes without claiming independent Docker
    daemon verification.
38. Execution descriptor v2 binds the Docker plan, runtime attestation, and port
    conformance report into one fingerprinted cohort while explicitly retaining
    a port-conformance-only evidence level and no public repair-rate eligibility.
39. Portable Docker plan commitments retain immutable execution and isolation
    facts while replacing the absolute host executable path and raw agent
    arguments with separate SHA-256 commitments. Any path or argument drift
    changes the plan digest without copying those values into evidence.
40. Trial evidence v2 embeds one descriptor, publish-safe plan commitment,
    runtime attestation, port-conformance report, and canonical trial report.
    Parsing rejects fingerprint, attested-limit, base-plan, case-plan, adapter,
    collector, or cohort drift without claiming the report was atomically
    produced by that sandbox.
41. The authoritative sandbox trial runner validates static inputs before
    mutation, owns sandbox execution through final-state report and evidence
    construction, and returns either canonical evidence or a redacted staged
    failure. Cleanup and binding failures cannot produce partial evidence, and
    evidence success remains distinct from repair success.
42. Sandbox evidence assessment validates every v2 artifact binding while
    refusing to infer atomic-constructor provenance from portable JSON. It
    keeps public repair-rate eligibility false until constructor provenance,
    credential scope, Docker daemon fidelity, and runtime observations are
    independently attested.
43. The private Docker CLI execution port creates containers with no implicit
    image pull, explicit isolation limits, and unpredictable ownership labels;
    validates normalized daemon inspection before start; rechecks ownership
    before deletion; and uses a bounded, abortable, explicit-environment process
    boundary. Fake-port and subprocess tests do not count as real-daemon
    evidence.
44. A dedicated Docker integration gate explicitly preloads one digest-pinned
    public probe image, executes success, timeout, output-limit, and nonzero-exit
    paths against a real daemon, and independently requires zero Mensor-owned
    containers before and after every case. Passing this gate proves only the
    tested daemon path, not independent provenance or an LLM repair rate.
45. The first agent-authored build harness validates pinned brief and document
    inputs before creating a fresh workspace, protects supplied input, allows
    generation only under the project boundary, runs independent semantic and
    Mensor checks, records each port's stated isolation without upgrading it,
    and disposes the workspace on success and failure.
46. Every agent-authored result records a canonical runner, provider, exact
    model, reasoning effort, and cohort identity. The first Codex subagent
    cohort pins GLM 5.2, Kimi K2.7, MiniMax M3, and DeepSeek V4 Flash; an
    unavailable model is recorded without substitution and every model result
    remains separate.
47. A host-native subagent result that lacks enforced workspace and repository
    isolation can be retained only as an `exploratory-only` observation. Its
    schema fixes all isolation claims to not enforced and retains only baseline
    commit, model identity, brief digest, generated paths, semantic outcome,
    and Mensor diagnostic codes.
48. Agent-authored tests cannot certify agent-authored behavior. The current
    guestbook trial copies a versioned semantic oracle into protected input,
    records its digest, and runs it against the required `src/app.mjs`
    Request/Response interface after generation.
49. A model-generated project may cross the provider boundary as a bounded
    response artifact. The evaluator validates the complete JSON file map and
    materializes it into a real empty project root; model-authored filesystem
    operations are not the trusted write boundary.
50. Exploratory response observations bind the application brief, semantic
    oracle, and output transport digests. They record artifact acceptance as a
    separate final-state gate and fix tool control to `not-enforced` when the
    host exposes tools despite a prompt-only prohibition.
51. Replayable response observations bind the exact model response bytes. A
    semantic-oracle revision is a behavior migration: old green results must be
    replayed or downgraded, not silently carried forward under the new oracle.
52. The local adoption pilot separates project-level fixed contract cost from
    feature-level marginal contract cost across the maintained Hono task and
    dependency-free Node RSVP applications. Both valid projects remain green,
    both static field mutations produce the expected diagnostics, and both
    application-only route mutations were initially undetected. This repeated
    blind spot opened the design gate for a serialized `RouteIndex`; it did not
    authorize framework execution, a generic plugin API, or a framework-specific
    extractor.
53. External projects require `routeIndex` and `routeSources`. Their RouteIndex v2
    contains static GET/POST paths, source files, SHA-256 digests, and UTF-16
    ranges. The compiler validates freshness before semantic rules. Stale input
    fails with a `route_index.*` configuration failure, while a fresh index
    missing an action's exact route emits `route.missing`. The compiler never
    executes or discovers an index producer.
54. The explicit `mensor index-hono-routes` command produces RouteIndex v2
    from caller-selected source files and receiver identifiers without changing
    the compiler boundary. It accepts only direct or chained static Hono `get`
    and `post` calls. Dynamic paths, mounted/composed routers, `on`, `all`,
    optional chains and invalid source fail before atomic replacement. Files
    with no registrations still appear in the coverage list. Neither `check`
    nor `compile` launches the producer.
55. The explicit `mensor index-ts-forms` command may produce FormIndex v1 from
    caller-selected TypeScript or JavaScript files and identifier tags. It
    indexes no-substitution templates through the same pure HTML extractor as
    the built-in provider. Interpolation records incomplete evidence; syntax
    errors, unsafe source, missing selected templates, and invalid tags fail
    before atomic output replacement. The command never executes source and is
    never discovered or launched by `check` or `compile`.
56. `mensor check --sarif` may project a completed diagnostic report into one
    deterministic SARIF 2.1.0 run. Rules are sorted by diagnostic code; result
    locations remain project-relative and become one-based. Facts and repair
    metadata are preserved without absolute roots, timestamps, source snippets,
    or process facts. SARIF is opt-in and does not replace Mensor JSON.

57. The explicit `mensor index-hono-jsx-forms` command may produce FormIndex v1
    from selected TSX routes and static HonoX activation inputs. The renderer,
    TypeScript JSX configuration and Vite configuration are source-bound index
    documents, so consumer discovery and digest checks also cover them. An
    optional `formIndexEvidence` list admits at most 16 explicit form-free
    evidence files outside `sourceRoot` without expanding application discovery.
    These files share existing snapshot, path and resource limits. Invalid
    activation fails before atomic output; unsupported forms remain incomplete.
    The command never executes the application or configuration and does not
    attest the eventual build process, deployment or outer middleware.

## Accepted Report Evolution

ADR-0034 accepts an opt-in Check Output v2 design that declares Mensor's static
inspection domains without changing DiagnosticReport v1. Revision 2 uses a
required `inspection` object with closed `checked`, `not-configured`, and
`out-of-scope` states. It distinguishes missing optional RouteIndex, boundary,
and ownership evidence from runtime semantics that Mensor never executes.

The 1.x compiler requires Check Output v3. A passed check covers all declared
actions in its deployment mode. External delivery requires explicit v2 route
coverage and direct-target evidence. Manifest delivery checks generated
dispatch and page conflicts before success. A missing target proof yields
unverified and exit 2. Keep runtime application tests independent.

## Next Product Validation Gate

The last documented preview was `0.10.2`. Its four published packages were contract,
compiler, CLI, and reference runtime. Release closure, exact release commit,
same-SHA hosted checks, and publication evidence are recorded in
`docs/releasing/0.10.2.md`. The manually dispatched release workflow directly
publishes all four packages through OIDC with provenance after its CI gate;
it receives no registry secret. This supersedes the historical stage-only
publication procedure. The product name, Apache-2.0 license, DCO policy,
`@0disoft/mensor-*` package identities, and repository security policy remain
unchanged.

The public registry-consumer smoke now covers the JSX compiler subpath and
explicit JSX FormIndex CLI in addition to the earlier consumers. Minimal JSX
and maintained guarded RSVP inputs pass; stale evidence is rejected and
regenerated field drift is diagnosed. This is installed-package engineering
evidence, not a fresh agent onboarding result or general HonoX compatibility.
Runtime application tests remain a separate required gate even when Mensor
passes. The fresh 0.10.0 published-package coding-agent trial is now closed after
one explicitly guided enum-contract correction passed both the revised semantic
oracle and the installed Mensor check. Its original authoring failure, oracle
false rejection, unchanged-artifact replay and corrected-artifact verdict are
separately recorded in [the closure report](published-onboarding-v3-correction.md).
This is one exploratory continuation, not a new independent sample or a general
compatibility claim. Further work should address observed setup or diagnostic
friction rather than automatically extending this cohort or supported syntax.

The repeated evaluator-owned `rsvp-v2` response run and the `0.1.0`
release-candidate audit remain completed historical evidence, recorded in
`docs/product/0.1.0-release-candidate-audit.md`. The later Hermes onboarding exposed omitted and
hand-maintained RouteIndexes, opening the narrow explicit Hono producer in
ADR-0038. This does not open Node request inference or a generic adapter
lifecycle. External maintainer recruitment and another agent attestation layer
remain out of scope.
Future coding-agent trials must continue to use fresh briefs and evaluator-owned
semantic oracles without access to existing fixtures.

The first post-publication onboarding cohort used one fresh response-only slot
for GLM 5.2, Kimi K2.7, and DeepSeek V4 Flash. One Kimi artifact declared and
installed the exact public CLI package and passed Mensor with zero diagnostics,
but it failed the protected application semantic oracle. GLM and DeepSeek
produced no final artifact under the bounded run. This supports the existing
separation between application tests and Mensor; it does not authorize broader
compatibility or model-quality claims.

A later uncontrolled Hermes desktop run produced three writable repositories.
One was checker-clean with 17 self-authored tests, one failed both its real test
entrypoint and RouteIndex configuration, and one was checker-clean while its
self-authored test accepted a content type forbidden by the brief. Two projects
omitted RouteIndex and therefore received no application-route verification.
The run supports clearer path, coverage, and canonicalization documentation; it
does not support a model ranking, success rate, or sandbox claim.

`docs/product/agent-authored-dogfood-protocol.md` owns the input, output,
evaluation, privacy, security, and stop rules. These trials measure whether an
agent can learn and apply Mensor from its documented contract. They do not
claim external adoption, human authoring ergonomics, market demand, or general
framework compatibility.

The maintained local vertical slice uses the versioned `guestbook-v2` brief,
an injected fake agent, a protected process-only Node semantic-oracle port, and
the real Mensor compiler port. It proves harness control flow and oracle
separation, not model quality, provider compatibility, network isolation, or
sandbox enforcement. The current provider-backed cohort is versioned as
`codex-subagents-v2`; version 1 is retained as historical protocol evidence. A
host-native subagent run remains exploratory until workspace and repository
visibility are enforced rather than requested only through prompt text.

The bounded candidate search recorded in
`docs/product/external-static-html-candidate-search.md` found no application
that met the current native static HTML and TypeScript server-handler boundary.
External recruitment is not planned. Do not substitute frontend-only forms,
usage demos, dynamic framework templates, multipart forms, or client-mediated
JSON requests as product adoption evidence. ADR-0030 selects a serialized
`FormIndex` as the template-fact boundary. The byte-preserving internal
refactor is complete: the built-in static HTML provider
serializes, validates, source-binds, and hands index facts to semantic rules
without changing the maintained diagnostic reports. ADR-0040 adds one explicit
TypeScript tagged-template producer; this does not claim general dynamic
template or framework compatibility.

FormIndex v1 is now a public contract-package surface and optional source-bound
project input. The compiler verifies discovered paths, digests, UTF-8 source,
ranges, and linked documents before semantic rules run. The built-in static
HTML provider remains the default when `formIndex` is omitted. Producer
execution by the compiler, discovery, and generic plugins remain unavailable.

ADR-0033 owns the public RouteIndex boundary. RouteIndex and FormIndex both have
public schemas, parsers, serializers, and project-contract inputs. They accept
data, not executable adapter authority. ADR-0038 adds one explicitly invoked
CLI Hono producer outside the compiler. Node request extraction, producer
discovery, and generic adapters remain unimplemented product claims.

`docs/product/multi-project-adoption-cost.md` owns the current authoring-cost
and route-drift evidence. The project-contract fixed cost is measured separately
from each feature contract. Two valid maintained projects have zero observed
diagnostics, but that count is not a false-positive rate or external adoption
claim.

The [representative performance probe](../performance/representative.md) now
adds forms-heavy, module-graph, and mixed synthetic application shapes.
These are local engineering baselines, not agent-authored adoption evidence or
cross-platform performance budgets. Performance
reports must distinguish first and repeated process runs, file and byte counts,
parse time, and peak RSS. The mutation benchmark remains a detection benchmark
and cannot stand in for throughput evidence.

## Deferred Decisions

- Agent repair-rate claims and new evidence infrastructure: the private
  provider-neutral protocol records final
  state, protected-contract integrity, semantic tests, and changed-file
  evidence with fake adapters. Claims remain deferred until real providers run
  repeated controlled trials with an explicit trajectory policy. Do not add
  another attestation or eligibility layer before the first agent-authored
  build trial.

- Reference runtime: RuntimeManifest v2 and its bounded Request/Response
  consumer are implemented. Authentication, CSRF policy, sessions,
  persistence, and deployment remain host-owned.
- Dynamic template adapters: the public FormIndex ingestion boundary is
  implemented. One explicit syntax-bounded TypeScript tagged-template producer
  and one explicit bounded Hono JSX producer are implemented; framework
  transforms, interpolation evaluation, producer
  discovery, and generic adapter lifecycles remain deferred.
- IDE, watch mode, caching, and cloud services: post-MVP integrations. SARIF
  output is implemented as a bounded projection only.
- Public diagnostic compatibility: begins with the first published preview,
  not with private pre-implementation drafts.

## History explanations (2.11)

Reviewers can locate breaks in main and side histories. A comparison before a later main break is advisory and leaves the release decision unchanged.

## Review pack publication (2.12)

A review pack becomes visible at its chosen name only after stored bytes and review evidence pass verification. Existing outputs are preserved.

## Rollout order comparison (2.13)

Reviewers select a reference among 2–50 orders. Each valid alternative retains its own verdict and first violation. Shared retention status is visible even when changing an order cannot resolve it.

## Recovery batches (2.14)

Reviewers can check 1–10 alternative schedules for a single mixed recovery state. The checker returns each decision in input order without executing or optimizing recovery.

## Mensor 3.0 candidate

The [3.0 candidate](../releasing/3.0.0.md) supports a single declaration for scalar order submissions and edits. Keep unsupported forms on their existing generation. Missing deployment evidence holds approval.

[3.1](../releasing/3.1.0.md) tracks moved POST actions by permanent IDs and requires approval from both sides of an ownership change.

[3.2](../releasing/3.2.0.md) accepts compatible old and new POST forms during a verified canary and stops candidate issuance before rollback.

[3.3](../releasing/3.3.0.md) preserves offline drafts and blocks replay until an uncertain submission has a verified receipt.

[3.4](../releasing/3.4.0.md) recovers confirmed edit results for an authorized actor after a lost response. Unknown outcomes require reconciliation.

[3.5](../releasing/3.5.0.md) routes a retained POST only when its intent and field ownership establish a single successor. Conflicting histories stop activation.

[3.6](../releasing/3.6.0.md) allows independent groups to switch only after both complete provider inventories and the full release pass verification.

[3.7](../releasing/3.7.0.md) lets teams compare incremental checks with full results before opting in. Unknown custom validator reads trigger full analysis.

[3.8](../releasing/3.8.0.md) packs only history released by every retention constraint. Unknown inventory or insufficient savings keeps the current representation. Undo creates a new guarded edit and retains prior receipts.

[3.9](../releasing/3.9.0.md) reports the first failed recovery step and affected forms. Missing observations hold the release. A successful isolated replay still requires independent consumer trials and the existing release checks.

The [3.9 recovery check](../releasing/3.9.0.md) blocks invalid queued values before activation. Reconcile pending edits before rollback. Keep the restored sender fenced when staging replacement work.
