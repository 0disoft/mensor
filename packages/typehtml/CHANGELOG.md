# Changelog

## Unreleased

- Prepare independent releases from packages/typehtml in Mensor. Doctor shares DOM indexing while retaining its datalist and protocol rules. No import, transport, store or CLI migration is required.

## 4.9.0

- Added [optional edit recovery verification](docs/MIGRATING_V4.md#verifying-edit-recovery-49) across baseline, forward, rollback and candidate builds. Collect reproducible evidence with the SDK or CLI and opt into a required gate after observation.

- Preserved original batch reservations after reapplication and returned authorized recovery heads for mapped receipts after rollback.
- Hardened commit evidence consistency, checkpoint requirements and recovery probes for stale generations and inactive builds.

## 4.8.0

- Added [reviewed v4 build transitions](docs/MIGRATING_V4.md#moving-pending-edits-between-approved-builds-48) with conditional document cutover, pending queue reconciliation, reversible batch mappings and a rollback path that preserves confirmed edits.

## 4.7.0

- Added [opt-in history compaction and rollback](docs/MIGRATING_V4.md#compacting-confirmed-history-47). Server checkpoints respect pending work, validation, undo and migration windows. Physical rollback preserves newer edits and expired request rejection.

## 4.6.0

- Added [history-based validation reuse](docs/MIGRATING_V4.md#reusing-confirmed-rule-successes-46) for deterministic edit rules. Successful comparisons and commits gate reuse. Scalar edits preserve already validated immutable row structure.

## 4.5.0

- Added [selective undo](docs/MIGRATING_V4.md#undoing-one-confirmed-edit-45) for opted-in document edits. Preview and confirmation check ownership, current permissions and subsequent dependencies. Compensation creates a new commit and restores deleted rows with fresh identities.

## 4.4.0

- Added [restartable edit queues](docs/MIGRATING_V4.md#restarting-an-edit-queue-44) with host-controlled text persistence, ordered receipt lookup and explicit dispatch. Ordinary v4 drafts remain unsubmitted on open.

## 4.3.0

- Added [opt-in reapplication](docs/MIGRATING_V4.md#reapplying-independent-edits-43) for stale, independent scalar edits. Inspect before enabling writes. Both the original operation IDs and a new batch reference are retained.

## 4.2.0

- Added [manual row conflict review](docs/MIGRATING_V4.md#reviewing-row-conflicts-42) for target, ancestor, anchor and read generations. Explicit rewrite choices get new batch and operation IDs. No automatic replay or wire changes.

## 4.1.0

- Added [read-only recovery and optional automatic confirmation](docs/MIGRATING_V4.md#recovering-a-lost-acknowledgement-41) for lost edit acknowledgements. Current snapshots require explicit permission. Sessions preserve later staged intents separately. Existing v4 submissions and persisted formats remain unchanged.

## 4.0.0

- Breaking change to the root compiler, browser protocol and stateful editing API. See [migration and rollback](docs/MIGRATING_V4.md). Existing v3 consumers must use /v3.
- Added generation-bound patches, atomic document stores, manual receipt lookup, migration fences and structural preflight. Native non-edit submissions retain their HTML and multipart behavior.

## 3.9.0

- Follow collection and row identity aliases in the purchase starter, including during verification. Keep CLI help synchronized with supported starter options.
- Reject invalid verification expectations with check context. Read large offline evidence arrays with a dedicated 64 MiB limit.
- Added offline release v3 with fleet and evidence files. CI passes only when both rollout and rollback are READY.
- Index route approvals per matrix call and reuse review calculations for shared graphs. Preserve full evidence qualification while emitting only selected paths.

## 3.8.0

- Added verify v3 for isolated native, structured and patch requests, HTML checks, parallel jobs and per-project v3 checkpoints.
- Enabled --with-verify on the v3 starter. Its generated purchase and patch fixtures run without a live server.
- Kept verify v2 and its existing workspace and checkpoint formats.

## 3.7.0

- Reuse frozen session entries for single scalar replacements and v3 draft projection. Row operations, repeated fields and batches keep the general patch path.
- Added a reproducible editing benchmark and regression checks for snapshot isolation, pending edits, undo, redo and patch equivalence.

## 3.6.0

- Added optional --explain diagnostics to doctor v3 and shared them with the language server for .v3.json contracts.
- Resolve current aliases by action and stable field ID. Keep unresolved diagnostics at document scope and preserve default CLI reports.

## 3.5.0

- Added an opt-in v3 purchase starter for Node and Bun with stable row fields, native submission, HTML error recovery and Doctor checks.
- Centralized starter profile checks and corrected the supported profile list for --with-verify to include v2.

## 3.4.0

- Report source plan digests and version impact, reject invalid CLI modes, verify original field addresses in forwarding evidence, classify malformed submission targets and fence cache clears across in-flight rules.

- Added reviewed v3 action forwarding for older tabs, with original response envelopes, current authorization and a single execution path.
- Separate direct and forwarded release evidence, require isolated transition checks and report missing HTTP outcomes in releaseMatrix.
- See [the migration guide](docs/MIGRATING_V3.md) for eligibility and rollback.

## 3.3.0

- Opt in to server-local reuse of deterministic validation passes. Start in shadow mode and review cache statistics before enabling reuse.
- Added rowRule for independent checks on top-level text collections. Changed rows are checked again and reordered collections get a new cache key.
- See the [v3 guide](docs/MIGRATING_V3.md) for eligibility, fallback, retention and rollback.

## 3.2.0

- Added versioned text drafts, reviewed rename replay and three-way reconciliation against the current server revision.
- Preserve originals alongside schema conflicts. Merge independent row moves and surface deletion versus reorder conflicts.
- Resume a resolved draft with a fresh edit session. Existing single-plan APIs keep their defaults.

## 3.1.0

- Preview simultaneous field name changes with previewRename, review the mapping and replay or reverse it with applyRename.
- Use typehtml rename v3 or the VS Code preview command. The impact report now separates same-name ID replacements.
- Pure alias changes preserve HTML names, routes, validation digests and existing ID-based drafts.

## 3.0.0

- Breaking change. Root forms use typehtml-form/4, stable field IDs, versioned validators and execution, scoped edits and v4 submission results. Keep previous routes on /v2 or /v1.
- Added v3 migration, impact, HTML doctor and manifest commands. See [migration and rollback](docs/MIGRATING_V3.md).

## 2.38.1 — Fix submission cancellation, row feedback and release checks

- Stop cancelled submissions, release response streams and discard stale row and collection errors.
- Keep edited rows in position when merging server deletions.
- Correct workspace impact reports, contract comparisons and rollout decisions with incomplete inventories.
- Detect missing, duplicate and mismatched native form controls in Doctor.

## 2.38.0 — Stream journal aggregation and verify manifests with isolated probe batches

## 2.37.0 — Support async atomic receipts and PostgreSQL transaction callbacks

## 2.36.0 — Index workspace HTML and preview scoped LSP field renames

## 2.35.0 — Bind localized errors and selected edit state with detailed submit callbacks

## 2.34.0 — Select nested rules and attest validator-preserved dependencies

## 2.33.0 — Add bounded editing history and conflict-aware submission sessions

## 2.32.0 — Reuse decoded fields and row tokens within each reconciliation

## 2.31.0 — Share three-way order decisions and expose conflict details

## 2.30.0 — Inspect patch transport budgets with exact or minimum tokens

## 2.29.0 — Check live client fleets against rollout and rollback inventories

## 2.28.0 — Journal independent probes and resume fresh evidence

## 2.27.0 — Commit SQLite action results and v2 receipts atomically

## 2.26.0 — Connect submission lifecycle to React effects and Svelte actions

## 2.25.0 — Index ordered rows and minimize move counts

## 2.24.0 — Generate snapshot patches and resolve three-way edits

## 2.23.0 — Resolve HTML references against scoped contract locations

## 2.22.0 — Bind projected fields and connect accessible validation summaries

## 2.21.0 — Bound response reads and expose typed submission outcomes

## 2.20.0 — Scope replay readiness and explain cache decisions

## 2.19.0 — v2 application and rollout tooling

- 2.10–2.12 add the native v2 starter, indexed patch processing and typed per-action handlers.
- 2.13–2.15 add progressive HTML enhancement, editor diagnostics and isolated request fixtures.
- 2.16–2.17 add bounded verification workers, explicit deterministic binding versions and receipt inspection.
- 2.18–2.19 add directional impact, workspace consumers, deployment inventories and build-scoped observations with text and HTML reports.
- See [the v2 guide](docs/MIGRATING_V2.md) for CLI examples and adapter requirements.

## 2.9.0 — Versioned native form contracts

- 2.0 introduced the form/3 compiler, action-specific URLs, structured keyed errors, receipts and migration commands.
- 2.1 added action projections and step transitions. 2.2 added nested keyed rows. 2.3 added request-owned row files.
- 2.4 added revisioned patches and conflict reporting. 2.5 added rule dependencies. 2.6 added reviewed receipt replay.
- 2.7 added impact reports. 2.8 added scoped verification checkpoints. 2.9 added release and rollback decisions.
- See [Migrating to v2](docs/MIGRATING_V2.md) for the new protocol, remaining v1 entry points and operational limits.

## 1.29.0 — Fetch action idempotency

- Enable optional host-backed idempotency per Fetch action using Web Crypto. Upload actions require an explicit input identity.
- Check store behavior with `verifyIdempotencyStore` from `@0disoft/typehtml/testing` or the portable `@0disoft/typehtml/testing/idempotency` entry point.

## 1.28.0 — Portable idempotency core

- Separate canonical JSON, token-fenced execution and the memory store from Node crypto. Node and Bun retain the synchronous digest and request-key APIs.
- Reuse the same replay and expiry rules for memory and SQLite. Existing keys and receipts require no migration. Built-in Fetch router idempotency remains unavailable.

## 1.27.0 — Live HTML previews in Doctor

- Opt into versioned editor diagnostics via LSP `initializationOptions.liveHtml` or VS Code 0.2.0's `typehtml.liveHtml`. Saved diagnostics remain the default.
- Navigate to verified JSON declarations and review versioned quick fixes for unambiguous field typos and missing multipart encoding.

## 1.26.0 — Recover choices and ordered inputs after a 422

- Opt into `restoreChoices: true` for checkbox, radio, multiple-select and repeated text patches. The existing scalar `values` patch keeps its format.
- Apply a freshly resolved plan with `captureFormFeedback(...).apply(state)` or merge `feedbackValuePatch(plan)` into controlled React or Svelte state. File errors can prompt reselection without assigning file values.

## 1.25.0 — Replay canonical multipart submissions

- Opt into `compare --format v7` or select v7 in verify/4 and verify/5. Check action-specific upload requirements, file counts, byte limits and multipart part budgets using bounded synthetic requests.
- Confirm a breaking change only when the previous decoder accepts the same bytes rejected for the targeted rule. Unconfirmed replay targets remain unknown. Existing comparison defaults and v1 through v6 scopes are unchanged.

## 1.24.0 — Require uploads per action

- Set `validation.requiredUploads` and `validation.minFiles` on canonical actions. File names and transport limits remain shared. The selected action validates file counts before application validation.
- Literal rules refine `DecodedContractInputWithUploads` and callbacks using `inferUploads: true`. Doctor checks each action's effective bounds. Native file inputs use the common requirement of buttons that run browser validation.

## 1.23.0 — Infer uploaded files in canonical forms

- Import `DecodedContractInputWithUploads` from the default or Fetch entry point to infer optional and required files, nested fields and minimum-length readonly file lists.
- Set `inferUploads: true` alongside `validateDecoded` in `bindContractAction`. Existing decoded input types and callbacks retain their defaults. File storage, decoding and stream lifetimes are unchanged.

## 1.22.0 — Incremental verification for output consumers and replay

- Reuse successful verify/5 consumer checks after confirming both action contracts, required samples, evidence bytes and tracked sources. Report hits in workspace JSON and text.
- Reuse canonical v5 and v6 comparison results in verify/4 and verify/5 workspaces with matching replay settings. The v4 comparison profile still runs in full.
- Show checkpoint eligibility for these steps in `verify --explain`. Existing verification config formats remain unchanged.

## 1.21.0 — Share canonical verification plans

- Use `defineContractVerification` from the testing entry point to derive stable per-action comparisons, Doctor inputs and native or paired browser selections. The new helper defaults to v6 and any-risk. The existing browser helper retains v3 and its original IDs.
- Use `init --profile contract --with-verification-plan` to check baselines and native submissions with `verify:fast`. Add `--with-browser` to reuse the plan for browser evidence.

## 1.20.0 — Preview verification plans

- Run `verify --explain` for a project or workspace to inspect the configured steps, evidence requirements and checkpoint eligibility in JSON or text.
- Share comparison profile definitions across the CLI, verification config parser, comparison engine and checkpoint checks. Existing comparison defaults, report formats and gates are preserved.

## 1.19.0 — Stream uploads in Fetch runtimes

- Pass a private `TemporaryUploadStore` to the Fetch canonical router to accept multipart submissions with the same streaming limits and request cleanup as Node and Bun.
- Generate a typed Fetch module for multipart canonical contracts with `generate --with-fetch`. The generated contract uses the same manifest and digests across runtimes.
- The Node and Bun entry points continue to provide temporary disk storage by default.

## 1.18.0 — Share compilation across actions

- Compile immutable input lookups once for actions with identical effective field and collection rules. Each action keeps its own address, declaration and behavior digests.
- The Node/Bun and Fetch compilers share this preparation within a single form contract.

## 1.17.0 — Replay canonical form comparisons

- Opt into `compare --format v6` or a v6 comparison step in verify/4 or verify/5. The selected URL-encoded canonical action can now provide replay evidence for tighter row counts, required row members, and smaller body or entry budgets.
- Classify a replayed change as breaking when the old decoder accepted the same bytes and the new decoder rejected the targeted rule. The default and profiles v1 through v5 keep their comparison and gate behavior.

## 1.16.0 — Require row fields per action

- Use `validation.requiredRowFields` to require collection members on a selected action. For example, a draft can omit an item description while final submission requires it for every submitted row.
- Literal rules refine the selected action's decoded row types. Native forms and Doctor use the effective action declarations, and structured errors retain stable row identities after a reorder.

## 1.15.0 — Generate typed Fetch contracts

- Opt in to `generate --with-fetch` to emit a typed, asynchronous Fetch contract alongside the existing Node/Bun and Doctor files.
- Set `"withFetch": true` on a verification generation step to reject a missing or stale Fetch module.
- Verify the generated modules from the same package archive with DOM-only TypeScript, Node, Bun and local workerd.

## 1.14.0 — Canonical forms in Fetch runtimes

- Use `@0disoft/typehtml/fetch` for URL-encoded canonical POST handlers with Web Crypto and Fetch streams.
- The Fetch router shares the contract digests, action validation and response formats with Node and Bun.
- Existing Node and Bun entry points retain their synchronous compiler, upload support and storage adapters.

## 1.13.0 — Validation rules per canonical action

- Declare required fixed fields and minimum collection row counts per action.
- The decoder, decoded input types, Doctor projections and contract comparison use the selected action's effective declaration.
- Contracts that omit action validation retain their existing generated artifacts and digests.

## 1.12.0 — Shared HTML parsing for Doctor capture evidence

- Analyze a newly parsed HTML capture and check its redaction evidence
  using one scripting-enabled parse. Keep the separate `noscript` parse,
  exact file digests, source rechecks, and existing report formats.

## 1.11.0 — Coordinated browser submission and feedback

- Use `submitFormWithFeedback` from the browser, React, or Svelte entry point
  to capture the submitted controls, recover a structured 422 and focus the
  summary after the host commits it. Cancellation suppresses late focus.
- Browser starters use the shared DOM feedback helper. Existing submission
  and feedback helpers and native fallback remain available.

## 1.10.0 — Atomic SQLite action registration

- Register a canonical router action with `registerSqliteAtomicAction` on Bun.
  Current authorization, synchronous business SQL, and the replay receipt
  use one immediate SQLite transaction.
- Share request identities and durable replay records with the existing
  generic router policy. Existing receipts remain usable across migration
  and rollback when their scope, input fingerprint and shape are preserved.

## 1.9.0 — Output consumer evidence in CI

- Write versioned evidence from a canonical output consumer test, with both
  action digests, tracked source digests and redacted sample statuses.
- Use `typehtml-verify/5` to require fresh evidence for named comparisons.
  Consumer failures fail CI. Missing or stale evidence is incomplete.
  Static comparison policies retain their existing results.

## 1.8.0 — In-process verification for canonical starters

- Use `init --profile contract --with-verify` to add `verify:fast` on Node.js
  and Bun. It checks generated files and TypeScript, exercises both native
  actions against the app handler, and verifies captured HTML with Doctor.
- Submission suites can verify canonical actions that share a POST path.
  They use the rendered action selector and check the action identity and
  contract digest in each 422 and 303 response.
- Add `--with-browser` alongside `--with-verify` to also generate the existing
  Playwright workflow for Chromium, Firefox, and WebKit.

## 1.7.0 — Output consumer evidence and action replay

- Test synthetic canonical action outputs against a baseline Standard Schema
  consumer and its real callback. Reports pair declaration differences and
  action digests with sample outcomes, leaving static gates conservative.
- Opt into durable action replay in the canonical router. It scopes the keyed
  request by form, action and principal, checks current authorization, and
  restores bounded JSON receipts through the current response hooks.
- Verify response loss, concurrency, and changed-input conflicts against a
  shared Bun SQLite replay store.

## 1.6.0 — Incremental Doctor binding verification

- Reuse Doctor bindings backed by unchanged HTML bytes and verified projection
  declarations. Verify capture metadata and fall back to full analysis when
  cached work cannot support the current run.
- Share observed file hashes during the first checkpoint check, keep the final
  recheck, and avoid rewriting an identical checkpoint.
- Measure full verification, warm checkpoints, and one-action changes with the
  canonical workspace benchmark, including file reads and parses by phase.

## 1.5.0 — Browser engine evidence and action diagnostics

- Require independent native and enhanced submission evidence for each configured
  Chromium, Firefox, and WebKit engine in a canonical verify project.
- Opt into order-independent capture and comparison IDs and action-level
  diagnostics with the affected artifact path. Workspace reuse lists identify
  matrix cases by engine and scenario.
- Run the canonical browser starter on all three engines using the public
  Playwright observation and evidence helpers. Existing single-report verify
  configs and positional IDs continue to work.

## 1.4.0 — Decoded contract types and shared form feedback

- Derive `DecodedContractInput` from canonical declarations. Use the optional
  `validateDecoded` callback to validate or transform the decoder's result.
  Existing Standard Schema bindings and generated artifacts remain compatible.
- Use `captureFormFeedback` from the browser, React or Svelte entry point to
  derive a safe value patch, field errors and summary links. The DOM helper
  applies the same plan. Edits made while a request is pending are preserved.
- Provide public row and submitter attributes and Playwright evidence helpers.
  Canonical action comparison caches use action hashes, and output changes
  report exact declaration paths and values under the existing strict policy.

## 1.2.0 — Incremental workspace verification

- Opt in to a CI checkpoint for `verify/4` projects. Unchanged actions can
  reuse comparison and browser evidence checks, and exact Doctor inputs can
  reuse analysis. Generated artifacts and current contract links are checked
  on every run.
- Workspace config, toolchain or tracked host changes fall back to full
  verification at the affected scope. Both report formats show which checks
  were reused. [Incremental verification](docs/DEVELOPER_TOOLS.md#incremental-workspace-verification)
- Clean up each validated action projection when publishing a new local
  generation so repeat generation succeeds after a contract edit.

## 1.1.0 — Shared action routes and recovery after row reordering

- Canonical form actions can share a POST path. The contract router reads the
  bounded body once, checks the native submitter ID, and runs the selected action.
- Doctor resolves native actions by selector and path. The browser resolver
  uses the same action IDs, and `verify/4` checks the identity observed on each POST.
- A pending structured 422 can attach errors to unchanged keyed controls after
  a reorder while preserving newer values. The contract starter exercises both
  features. [Upgrade guide](docs/MIGRATING_V1.md#share-a-post-path-in-v11)

## 1.0.0 — Canonical forms and observed action evidence

- Add `typehtml-form/2` with shared transport declarations, separate form and
  action IDs, action output contracts, and generated browser and Doctor inputs.
- A bound v1 action uses stable row addresses with explicit native order
  fields, plus `typehtml-submission-result/2` for enhanced submission.
- `typehtml verify` accepts `typehtml-verify/4`, which requires browser
  evidence identifying the action and contract observed on each POST.
- `init --profile contract --with-browser` demonstrates both submission
  paths, and `migrate --config` converts explicit groups of legacy manifests.
  [Migration guide](docs/MIGRATING_V1.md)

## 0.28.0 — Enhanced rich starter and explicit submission recovery

- Add `init --profile rich --with-browser` for Node.js and Bun. It generates
  an optional browser module and a paired verification command that derives
  both buttons' evidence links from the native verification plan.
- Offer opt-in HTTP status, `Retry-After`, and uncertain transport errors
  through the browser entry point and the React and Svelte adapters. A
  keyed example recovers a completed result after a lost response.

## 0.27.0 — Verify native and enhanced submissions together

- Add browser evidence `/3` and the opt-in `verify` profile `v3`. Each
  action pairs a native 303 with a structured 200 at the expected destination
  and links the HTML 422 and enhanced DOM recovery to the same form contract.
- Build a single archive in GitHub Actions and verify it in fresh consumers,
  production framework fixtures, and separate Chrome, Firefox, and WebKit jobs.

## 0.26.0 — Submitter preflight and browser form recovery

- Verify that the browser includes the selected submitter before constructing a
  real form body for enhancement. An unsupported browser submits natively.
- Both framework adapters export `captureFormRecovery` for applying structured
  422 values to unchanged controls and focusing the submitted form's summary.
  Errors for edited fields or uncertain row identities appear in the summary.

## 0.25.0 — Optional JavaScript submission for native forms

- Opt in to structured 422 errors and 200 navigation results from either form
  handler. Keep HTML rendering and redirects for native requests.
- Use one browser submission helper from the React and Svelte adapters. It
  preserves the submitter, form encoding, and repeated values, and integrates
  with the existing task state and cancellation.

## 0.24.0 — Multi-form verification and faster contract comparison

- Compose multiple native form verification plans into one app config with
  named generation and comparison steps, shared evidence, and per-form links.
- Use the native form verification planner in newly generated scenario starters.
- Reuse validated comparison declarations within project verification and skip
  field comparisons for identical contract bytes. Keep per-file input digests,
  comparison reports, and compatibility gates.

## 0.23.0 — Browser evidence for first-submit success and rejection

- Opt in to browser submission evidence /2 to verify a first-submit 303, a 422
  without a resubmission, or a status-only 403/409. The full recovery sequence
  and the browser evidence /1 writer remain supported.
- Share submission phase and capture rules across HTTP fixtures and browser
  observations while preserving their saved report formats.

## 0.22.0 — Browser submission evidence and native form verification

- Save host-observed no-JavaScript form submissions as portable, redacted Doctor
  captures. Opt in to checking their request paths, status sequence, and capture
  digests against contract links in project and workspace verification.
- Derive native form scenarios and named verification steps from the app's action
  declarations and a mapping to its current and baseline contract files.

## 0.21.0 — Faster rich-form validation and comparison replay

- Group rich-form inputs once for codec validation and 422 form state. Reuse the scalar
  runtime validator for URL-encoded and multipart submissions with collection rows.
- Count comparison candidate bytes as entries are added and serialize each candidate
  once. Preserve comparison report formats, witness hashes, and gate behavior.

## 0.20.0 — CI verification summaries and portable captures

- Add `--format text` to single-project and workspace verification. The summary
  shows failed projects, named steps, compatibility risks, and incomplete evidence
  using the same checks and exit codes as the JSON report.
- Opt in to `portable: true` in HTTP capture or the capture and submission writers.
  The generated Doctor config resolves its root from its own location, so copied
  capture evidence can be verified with the same sources and projections in another checkout.

## 0.19.0 — Workspace verification and explicit comparison evidence

- Use `verify --workspace` to aggregate existing app configurations with bounded
  concurrency, stable project ordering and separate app evidence in one CI report.
- Use `compare --format v5` or a named verify/3 comparison with `"profile": "v5"`
  to see why transport replay did not confirm a rejection. A replay witness now
  ties a collection or upload rejection to its own declaration in v5.
- The default comparison profile, v1–v4 reports and single-app verify formats
  and exit codes continue to work.

## 0.18.0 — Shared native action declarations and rejection scenarios

- `defineNativeFormActions` creates view options and a Doctor binding from the same primary and secondary action declaration. The scenario starter uses it with named `verify/3` links.
- Opt into submission suite `/3` to assert HTTP 403 and 409, optionally capture a rejection page that still renders the selected form, and require that evidence in `verify/3`. Existing fixture and suite formats remain supported.

## 0.17.0 — Named verification steps and shared Doctor analysis

- Opt into `typehtml-verify/3` to reference generation and comparison steps by ID. The matching report identifies those steps by name. Existing verify configs and reports remain supported.
- Doctor shares radio groups and select option facts across native activations of the same parsed form while keeping each submitter's validation, evidence, and analysis limits.

## 0.16.0 — Named submission scenarios and transport replay

- Run primary and secondary form submissions by action with
  `runFormSubmissionSuite`. Save redacted 200 and 422 states together with
  statuses, capture digests and tracked upload cleanup. Declare required
  scenarios in `typehtml-verify/2`.
- Create a runnable final submission and preview example with
  `init --profile rich --with-scenarios`.
- Select `compare --format v4` or a v4 verification profile to replay identical
  request bytes through the previous and current transports. Confirmed
  rejections include a body digest and parser result in the report.

## 0.15.0 — Custom row recovery and native secondary actions

- Use `prepareNativeCollectionRows` in a custom renderer to share the built-in
  renderer's row restoration, typed wire names, stable IDs, and hidden key inputs.
- Opt in to `formNoValidate` on a secondary button to skip that button's browser
  constraints. Server validation still applies to each submitted action.

## 0.14.0 — Opt-in starter verification

- Add `init --profile rich --with-verify` for a starter with wire baselines and a `verify` script. The script exercises the preview form in-process and checks the generated files, wire compatibility, and redacted submission evidence together.
- Reuse immutable contract parses and indexed action lookups within each `verify` run. Every step still reads, hashes, and records the files it uses.

## 0.13.0 — Native row recovery and submission fixtures

- Opt in to host-owned collection ordering in a native view. Restore submitted values and errors by row key on a 422, focus the first invalid field and prompt the user to reselect files.
- Use `@0disoft/typehtml/testing` for multipart requests and in-process submission fixtures. Exercise the rendered secondary action, its 422 and a corrected 303, and check temporary file cleanup.
- Pass saved submission reports to `typehtml-verify/2` to check their capture digests and action links alongside generation and comparisons.

## 0.12.0 — Active collection rows and richer compatibility checks

- Rich form decoding and default native rendering traverse fixed fields and submitted collection rows. Expanded manifests, generated files, error order, and stable row IDs keep their existing behavior.
- Opt in with `compare --format v3` to distinguish row and file count changes from changes between single-file and array inputs. A tighter count includes a previous accepted count when the comparison can establish one within the old transport limits.
- Select v3 per comparison using `"profile": "v3"` in `typehtml-verify/2`. Existing comparison and verification defaults are preserved.

## 0.11.0 — Verified contract links and capture replay

- Opt in with `typehtml-verify/2` to link generated output and the comparison's current manifest to Doctor's verified state, form, action, and projection. The new report explains missing and conflicting links.
- Watch and LSP reuse successful capture redaction checks after rereading and hashing the selected HTML and metadata. Both continue to validate the configured policy and rebuild their session caches during reconciliation.

## 0.10.0 — Incremental Doctor and CI verification

- Reuse Doctor binding analysis in watch and LSP sessions after rereading declared inputs. Reapply report ordering, budgets, and truncation on each run.
- Run generation freshness, manifest comparison, and explicit capture-state checks with `typehtml verify --config verify.json`. The versioned report includes each check and the SHA-256 of the files it read.

## 0.9.0 — Doctor evidence by captured state

- Opt in to verify capture metadata against the selected HTML bytes, state ID, recorded HTTP status, and redaction policy. Masked values remain unknown to constraint checks.
- Use `doctor --format json-v2` to inspect native action coverage by selected state, form, and action. Explicit capture and action requirements can make a run incomplete. Existing Doctor report formats remain available.

## 0.8.0 — Shared native form views

- Share native page layout, field presentation, and fixed submit buttons across initial and HTML 422 responses with `defineNativeFormView`. The rich starter demonstrates a secondary action and keyboard error recovery.
- `bindTypedSchemaForm` preserves generated collection, row-member, and upload names for typed helpers. Both wire binders reuse validated, library-owned transport.

## 0.7.0 — Fixed native form actions

- Render one form with multiple fixed POST targets and bind each native activation to its own declared Doctor projection.
- Doctor sessions overlap up to four bounded projection and source reads and apply results in configuration order.
- Add installed-package production build and HTTP probes for Next.js Route Handlers and SvelteKit's Node adapter.

## 0.6.0 — Doctor sessions and wire comparison

- Doctor watch and LSP reuse bounded, exact-byte-verified projections and native activation facts. Findings and analysis budgets are rebuilt for each run.
- `compare --format v2` distinguishes changes to accepted wire payloads from decoded input changes, including optional fields that decode to `false` or `[]` when omitted.

## 0.5.0 — Contract snapshots and selected HTTP states

- Generation, catalog ingestion, Doctor, and comparison validate one bounded byte snapshot per contract read.
- `typehtml init --profile rich` binds Standard Schema validators to a generated wire form and demonstrates nested fields and HTML 422 responses.
- Capture config `typehtml-capture/2` supports explicit HTTP 200 and 422 states, control-value redaction, and structured capture metadata. Framework adapters share the response and redaction checks.

## 0.4.0 — Wire contract review

- Compare two declared form contracts and optionally fail CI on wire compatibility risks.
- Add a Next.js Node Route Handler example and an installed-package smoke fixture.
- Extend the installed-package browser probe with optional Firefox and WebKit runs.

## 0.3.0 — Repeated Doctor analysis and rich catalogs

- Reuse verified HTML parses in the Doctor watch and language-server sessions, with the same analysis budgets and report ordering.
- Opt in to `typehtml-catalog/2` to include flat and rich wire contracts with collection, upload, and multipart details.

## 0.2.0 — Shared wire declarations

- Use the same internal form metadata and transport preparation for static wire declarations and Standard Schema boundary handlers.
- Bind input and output validators directly to a generated wire declaration with `bindSchemaForm`.
- Check the installed CLI alias and byte-for-byte wire artifacts from `0.1.0-alpha.8`. Preserve the reference contract's source bytes across Windows checkouts.

## 0.1.0-alpha.8 — Browser hydration and accessibility verification

- Expose the existing error-summary focus helper through the browser-safe React and Svelte entry points, avoiding Node crypto/storage imports in browser bundles; preserve the root export and behavior.
- Add fresh installed-package Chrome verification for development/production SSR hydration, pre-hydration edits, native controls and no-JavaScript POST, host state/cancellation, keyboard focus and automated accessibility checks.
- Distribute the core through npm's `alpha` channel and retain local core, starter-kit and VSIX 0.1.4 artifacts. The extension runtime remains unchanged and is not published to the Marketplace.

## 0.1.0-alpha.7 — Eight-stage regression fixes

- Check fixed indexed array holes after declared text and file slots are assembled; retain rejection of actual gaps and existing URL-encoded defaults.
- Preserve raw scalar values when a selected native choice becomes disabled, including explicit boolean false tokens.
- Reject scalar boolean rendering overrides that can silently change false into a submitted true token; keep existing field-props APIs unchanged.
- Avoid an unhandled abort rejection when an injected submission scheduler expires synchronously and then throws.
- Fully revalidate caller-owned rich projections on lookup; cache only owned immutable projections.
- Redact sensitive select/datalist option label attributes and duplicate raw labels as well as values/text.
- Extend installed Node/Bun and native DOM probes and refresh local core, starter-kit and VSIX 0.1.3 artifacts without publication.

## 0.1.0-alpha.6 — Portable installation and richer native forms

- Add a relocatable starter kit containing a standalone initializer and local package; choose Node/Bun runtime independently from npm/Bun installation.
- Share immutable transport declarations across decoding, HTML helpers and verified rich Doctor projections.
- Add bounded dynamic object rows with explicit stable identity and immutable host array helpers.
- Add opt-in streaming multipart uploads with byte/count/time bounds, private temporary storage and request-owned cleanup.
- Extend Doctor to rich native form structure and carry schema locations, reasons and fixes through JSON, text, SARIF and LSP; retain unknown opaque validation and redacted values.
- Share initial/422 native rendering, labels, choices, accessible errors and validation-only previews; add optional React/Svelte connections using host state without automatic submission retries.
- Capture explicitly selected Hono/Astro/SvelteKit response states with bounded reads and control-value redaction.
- Refresh local npm tarball, starter kit and VS Code extension 0.1.2; no registry or Marketplace publication.

## 0.1.0-alpha.5 — Developer tools regression fixes

- Restrict typed helper names to keys shared by every form in an unnarrowed union.
- Preserve absent raw-request Content-Type consistently on Node and Bun instead of synthesizing text/plain.
- Correct custom error-ID links for repeated text fields exposed through the typed helper.
- Enforce catalog HTML budgets during rendering and describe repeated-field presence accurately.
- Reject immutable design output paths even when their directories are filesystem links.
- Refresh the separate VS Code extension without sending document bodies that can exceed LSP frame limits.
- Rebuild local npm and VSIX installation artifacts; no registry or Marketplace publication.

## 0.1.0-alpha.4 — Local developer tools

- Add opt-in field-name type checking from explicit wire declarations, preserving existing dynamic helpers.
- Add a separate testing entry point for native Request construction and in-process handler submission, including duplicate and malformed request cases.
- Add reusable English/Korean validation messages using declared bounds and explicit quality-aware locale negotiation; retain default and opaque vendor messages.
- Add read-only static form catalogs with bounded JSON/HTML exports and a static-manifest CLI command.
- Add an independently packaged local VS Code extension connecting saved HTML snapshots to the existing Doctor LSP.
- Extend fresh installed-package runtime and declaration checks. Keep npm and editor publication separate and unperformed.

## 0.1.0-alpha.3 — Local regression fixes

- Stop canceled requests before starting business effects after asynchronous guards.
- Separate projected output-schema input from its transformed success type; retain nested repeated-field error links.
- Preserve scalar radio values on invalid redisplay and generate required radio selection hints even for empty allowed values.
- Enforce rendered HTML deadlines against elapsed monotonic time and snapshot render/fetch callbacks per collection.
- Treat disabled checked radios as conditional required-field supply instead of falsely passing Doctor; assemble fragmented LSP frames in linear time.
- Enforce idempotency JSON size during encoding and reject malformed Unicode scope identities before storage.
- Check SQLite replay authorization inside the immediate transaction, retain callback snapshots, and reject bound asynchronous callbacks.
- Retain local-only packaging; no npm publication.

## 0.1.0-alpha.2 — Local package

- Preserve the flat-form API and share its request boundary with additive Standard Schema forms (Zod, Valibot, ArkType).
- Add explicit boolean, ordered repeated-array and fixed nested-path codecs without relaxing scalar/protocol duplicate rejection.
- Add native HTML attributes, accessible error/state helpers and configurable error messages/locales.
- Add thin Hono, Astro, React Router, SvelteKit endpoint, Node/Express and Fastify adapters.
- Extend Doctor to scalar textarea/select/radio/checkbox controls, bounded rendered-HTML capture, text/SARIF output, managed watch and saved-snapshot stdio LSP.
- Add signed session-bound CSRF and bounded pluggable rate limiting.
- Add fenced generic idempotency, bounded memory storage and a separate Bun SQLite adapter with same-database atomic business/outcome writes.
- Declare optional request-key protocol in static manifests; retain keys and exact ordered values on invalid-form redisplay.
- Include new integration documentation and extend fresh npm/Bun consumer verification. No registry publication.

## 0.1.0-alpha.1 — Unreleased

- Introduce the scoped `@0disoft/typehtml` package with compiled ESM and TypeScript declarations.
- Add reusable form definitions with inferred input/output types and a standard Request/Response handler.
- Expose explicit authentication, CSRF, authorization, execution, projection, invalid-response, and success hooks.
- Add the `typehtml` CLI, safe project initialization, and a minimal native-form starter. Keep `boundary` as an alias.
- Support generic JSON form manifests for type/projection generation and source-verified Doctor checks.
- Keep the Bun SQLite order implementation as an explicitly separate reference profile.
- Adopt the MIT license.
- Index Doctor HTML, field, and coverage processing; bound analysis work and submission evidence with explicit incomplete results.
- Reuse prepared immutable Origin policies in form handlers and the reference app.
- Use indexed intent retention cleanup and bounded SQLite session maintenance. `pruneExpired()` now deletes one batch of at most 100 sessions; use `pruneExpiredAsync()` to drain expired sessions while yielding between batches.
- Preserve native session-prune cancellation reasons, snapshot Doctor limits before asynchronous loading, and retain resolved target diagnostics when submission evidence is truncated.

The v0.5 design snapshot and earlier implementation/verification records remain available under `docs/design/` and `docs/acceptance/`. This alpha does not claim framework coverage or exactly-once generic execution.
