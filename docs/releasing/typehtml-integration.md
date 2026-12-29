# TypeHTML integration log

See the [post-merge decision and archive gates](3.9.0-review.md#release-decision-and-fallback) for current status. The [action-specific release review](#action-specific-release-review) and [final local review](#final-local-review) below record earlier integration work. Branch names, rollback points and measurements describe those historical commits.

Branch integration/typehtml. Mensor 2.14.0 base 85c1d99840922cb58125548750c5d08b484429c8 includes 95 local commits beyond d3d0631. TypeHTML 4.9.0 source 6489cab8923094adf22ee2526e911779a91310d2, annotated tag v4.9.0. Both main worktrees initially clean. No concurrent edits observed. Original checkout read only. No remote, publisher, settings or archive operations approved. npm latest 0.10.2 for each Mensor package and 2.38.1 for TypeHTML. TypeHTML 4.9.0 absent. No publisher authority established.

Each numbered commit's first parent is its rollback point. Inspect files with git show --stat. Revert dependent commits in reverse order on a separate branch. For the import only, use the first Mensor parent. Never reset the source checkouts.

## 01 Baseline

Node 24.24, pnpm 12.3.4, Bun 1.5. Frozen install, clean tsc6 build, typecheck and root test command (671 passed). Compared original TypeHTML sources read-only using bun fixtures/typehtml/compare.mjs <source>. Six HTML fixtures, package surfaces and generated build manifest pinned in baseline.json. Re-run without arguments after relocation. No runtime changes. TypeHTML full baseline runs on the unchanged imported tree before adapter changes.

Chromium (Playwright 1.66.1) FormData and intercepted native POST included f17, suggest and _bc_csrf, excluded off. Mensor marks suggest successful. TypeHTML excludes datalist descendants, Doctor had zero problems. Preserve both policies. Other hashes are per-product fingerprints, not a cross-product equivalence claim. Next import the exact source tree.

## 2b isolate Bun verification and package boundaries

01 ae9e723. Import 08b0fcf (parents ae9e723, 6489cab) has identical tree b7c7c089b7aa4de941470a1f5c9174a0d339c9ea and both branches as ancestors. Tag mapping in fixtures/typehtml/original-tags.txt. Root CI mirrors TypeHTML build and seven consumer jobs, no publishing. Mensor's four release targets unchanged. pnpm install --frozen-lockfile, check:structure, lint, typecheck, build and release:pack -- --version 2.14.0 passed. Bun frozen install, typecheck, generate:check, test --timeout 60000 (1191), build, pack and baseline compare passed. Original and relocated archives have 582 files each, seven differ only in line endings. Initial package-smoke inherited frozen lockfile in the empty consumer. Retry without that environment override and TypeHTML consumer smoke in progress. Docker daemon unavailable. Next compare common facts without changing runtime paths.

## 3 compare shared HTML facts against both parsers

02b 3651f27. Independent Mensor package-smoke retry and TypeHTML package:smoke and v4:smoke all passed. Private source module, no registry dependency. Strict tsc6 with parse5 declaration path passed after setting the temporary project root. bun fixtures/typehtml/facts.mjs compared ownership, legend exceptions, ordering and duplicate IDs under parse5 8.0.1 and 8.1.1. compare.mjs unchanged. Next embed checked source copies, one consumer at a time. Original logic remains recoverable at this commit.

## 4a use shared HTML facts for Mensor

03 76a71bc. First compile exposed control map key variance and inferred nonportable declaration paths. Explicit parse5 types corrected both. pnpm run build and typecheck, compare.mjs, facts.mjs and 309 compiler tests passed. Keep TypeHTML policy independent. Old code recoverable at 76a71bc. No external engine install.

## 4b adapt Doctor to shared HTML facts and check generated sources

04a 9805bfd. node packages/html-analysis/sync.mjs, bun fixtures/typehtml/compare.mjs and facts.mjs passed. TypeHTML frozen install, typecheck, generate:check, 1191 tests, build and pack passed. Mensor release:pack and 671 tests passed. Independent installed reruns pending. Legacy code is retained in 76a71bc, not in either live parse path. Compare pinned hashes before any subsequent engine update. Next add optional link artifacts.

## 5 bind reviewed persistent IDs to TypeHTML graphs and build digests

04b 02fec36. Isolated local install of five tarballs using npm --offline --ignore-scripts --no-save --package-lock=false. New opt-in peers only. Strict tsc6 -p packages/typehtml-integration and node --test packages/typehtml-integration/test/*.test.mjs passed (2). Corrected validationVersion access to the public plan during typecheck. Link verification re-derives the exact record from reviewed inputs. No submitted values or automatic codec conversion. Next expose separate diagnostics.

## 6 check artifacts against live project analysis and Doctor

05 573c970. TypeHTML package and v4 smoke reruns passed. Strict compilation and three integration tests passed against installed archives. Initial Doctor rejection for omitted _bc_csrf was correct. Declared the field in the test contract and template without a token. Raw diagnostics preserved, only identical Mensor records counted together. No cross-source merging without common location and rule. CLI link/check reads data only. New checked verdict covers static links, never deployment or decoder equivalence. Next correlate changes by ID.

## 7 correlate pinned history and impact with TypeHTML changes

06 b0114b5. Strict build and four tests passed. Mensor analyzeHistory, traceImpact and compareEvidence use pinned endpoints. TypeHTML compareForms and reviewEditTransition retain separate evidence. Reused names and missing lineage are manual. An initial test with an empty required hidden field was correctly rejected by historical replay. Positive replay uses fixed non-secret fixture values. No new ID allocation or implicit v3 migration. Next benchmark verified reuse.

## 8 reuse Doctor results per graph and bind analysis evidence

07 553e25e. Strict compile and 5 tests passed. Run node packages/typehtml-integration/benchmark.mjs sequential, full and warm separately. Node 24.24 i5-11400F, one 219-byte document, 100% repeated, 3 warmups + 20 samples each. p50/p95 ms and peak RSS KiB respectively 36.21/45.44/146184, 18.37/23.34/134076, 18.31/22.61/134108. All hashes 10072bb2…1192c. Combined p50 improved 49.3%, warm vs sequential 49.4%, warm vs full only 0.35% (40% incremental target NOT established). Memory within 10% here only. Always recheck Mensor inputs. Per graph/environment bounded process cache, no persisted checkpoints. Next validate release context separately.

## 9 combine independent deployment and recovery checks

08 7777e7b. Strict tsc6 declaration build and six tests passed after binding the deployment result type to the public prepared verifier. Single and batch recovery, malformed order, foreign pin, build mismatch, missing verification, disabled recovery and confirmed failure exercised. Preflight runs TypeHTML verify including assessRecovery. Gate always requires both engines. Exceptions denote invalid or unverifiable inputs, never approval. No production authorization or v3 evidence substitution. Next verify installed candidate and handoff.

## 10a stabilize Firefox native validation and preview handoff

09 1d52984. Original hosted TypeHTML run 52153704887 and local Firefox timed out awaiting Preview after native required-field validation. Reproduced on the exact view. Escape alone was unreliable. Moving focus to Preview before the unchanged click yielded 422 four times. Firefox development and production hydration and accessibility passed. Chrome and WebKit passed independently. Node --check, Bun typecheck and build passed. No assertion or timeout changed. Chromium without JS also exercised the packed v3 purchase starter (390px, 200/422, preserved quantities, keyboard error link, 303/200 and receipt). Next record package boundaries and local release evidence.

## 10b hold incomplete evidence and verify installed integration surfaces

10a 3136a6c. Emit compact link JSON. Explicitly hold missing action evidence and mismatched template digests. Reject wrong verification versions. Strict tsc6 -p packages/typehtml-integration, seven tests on Node 22.24 and 24.24, npm pack and smoke.mjs with freshly installed six archives passed on both versions and Bun. 24 TypeHTML export paths accounted for. Node correctly rejects the two Bun-only SQLite/order imports. Both typehtml and boundary report 4.9.0. Mensor reports 2.14.0. No workspace dependencies or local source paths in package metadata. Connector 0.1.0-alpha.0 is a local preview and its peers are not yet available from npm.

## 10c prepare independent verification and release handoff

10b 88ee449. Root TypeHTML CI preserves seven consumer jobs and checks the independent typehtml-vX.Y.Z tag. A second read-only workflow exercises packed integration consumers under Node 22/24. No publish step. Both YAML files parsed with Bun. TypeHTML metadata, docs, API guide, changelog and acceptance notes updated. New paths target a future approved merge. The existing Mensor release workflow, schemas, databases, version policies, product CLIs and both lockfiles remain unchanged.

Final pnpm run check passed, including 671 tests, lint, package install, release readiness, docs, performance smoke and adoption. Also ran contract, migration-check, smoke, release-check -- --version 2.14.0 --tag next and release:pack -- --version 2.14.0. Local pnpm lock normalization was removed after verifying its expected blob. TypeHTML Bun install --frozen-lockfile, typecheck, generate:check, build, test --timeout 60000 (1191), pack, package:smoke, v4:smoke passed. Fetch/workerd (rerun after local output path error), Next production and SvelteKit production passed. Browser versions installed into temporary storage for Firefox and WebKit. See packages/typehtml/docs/acceptance/MENSOR_INTEGRATION.md for browser details. Strict TypeScript consumer of the final installed connector passed. No remote jobs triggered.

## Release decision after 59fcfea

Local candidate only. No GitHub branch, tag, npm release, dist-tag, trusted publisher change, deprecation or archive operation was made. Keep both upstream products maintained. Do not reuse any published version. Release decision pending for the separate original TypeHTML 4.9.0 tag versus an independently versioned relocation build. The original artifact starts 26f9ca7aa250 and the local rebuilt candidate starts d96787e054d3. These are different artifacts.

### Reproduction and outputs

Run the steps in .github/workflows/typehtml-integration.yml from the workspace root. The optional package requires the four Mensor archives and the TypeHTML archive for the complete installation test. Its direct peers are compiler, contract and TypeHTML. For the optional module use node_modules/.bin/tsc6 -p packages/typehtml-integration followed by node --test packages/typehtml-integration/test/*.test.mjs. This performs strict type checking and declaration emit. Run npm pack ./packages/typehtml-integration --pack-destination dist/integration --ignore-scripts after creating the output directory. Never publish these tarballs automatically.

| Local tarball | Bytes | SHA-256 prefix |
|---|---:|---|
| dist/release/0disoft-mensor-cli-2.14.0.tgz | 69444 | 1b652670b3d5 |
| dist/release/0disoft-mensor-compiler-2.14.0.tgz | 217449 | 578a146b8267 |
| dist/release/0disoft-mensor-contract-2.14.0.tgz | 65296 | 16210241b077 |
| dist/release/0disoft-mensor-reference-runtime-2.14.0.tgz | 16283 | b81677a6b99c |
| packages/typehtml/artifacts/0disoft-typehtml-4.9.0.tgz | 606513 | d96787e054d3 |
| dist/integration/0disoft-mensor-typehtml-0.1.0-alpha.0.tgz | 12784 | ff796e4b5b08 |

These are local, ignored build outputs. Re-run packaging after any version or metadata change. Test logs were summarized here before removing disposable consumers. Reproduction uses no global checkout links. No schema migration, data conversion, application execution during static analysis or changes to the agent runner. Code for raw DOM facts is maintained once and copied into each product with a byte check. Product-specific analysis and both recovery engines remain separate. The static checker does not infer equivalent decoding or prove registration in manifest mode. Unsupported edits remain manual. A required recovery gate that is off cannot produce a joint approval. A real positive combined release has not been established. Do not infer it from a successful local test run.

### External gates and rollback

These were the pre-merge conditions. PR #24 has since merged. Preserve both
histories on main and use the [current recovery procedure](3.9.0-review.md#remaining-release-gates).

1. Recheck source main and outstanding changes before any authorized push. TypeHTML had zero open PRs and issue #1 open, Mensor four open PRs. Original TypeHTML main CI 52153704887 failed on Firefox. Mensor remote main CI 43867122902 passed for d3d0631 only. Neither run validates this branch. A push includes 95 previously local Mensor commits and TypeHTML ancestry.
2. Review the independent version, license notices, permissions and provenance. Only Mensor's existing npm-release environment was observed. No TypeHTML-specific publisher authorization was established. No typehtml-v* tag collision was observed. Confirm the original npm owner and fallback build before a separate publishing approval. Public registry smoke for these exact candidates is unavailable. The Docker Desktop Linux engine was unreachable. Historical multi-version replay matrices and physical devices were not run.
3. After approval, verify hosted CI and publish only approved versions and tags. The private source component needs no registry entry. Keep Mensor's four-package publisher separate. Publish the optional connector only after all peers are available. Compare integrity and test clean installs from npm before announcing migration. If a release fails, leave published versions intact, halt downstream publication and use the approved prior channel or a separately approved patch.
4. Keep the original repository active until the final SHA is included in main, the new path has actually published, consumers and recovery are proven, and issue, documentation and support handoff is complete. Archive requires separate explicit approval. If local rollout is abandoned, main remains at 85c1d99 and the TypeHTML checkout remains at 6489cab. No branch deletion is needed.

## Final local review

Reviewed the original Integration Prompt and Handoff against 36aa3c1. The original documents were left intact. Both starting heads remain ancestors. The imported subtree at 08b0fcf equals the entire 6489cab tree (b7c7c089b7aa4de941470a1f5c9174a0d339c9ea). Local main still contains 95 commits beyond origin/main.

| Stage | Original commits | Review and outcome |
|---|---|---|
| 1 | ae9e723 | Both original and relocated sources match fixtures/typehtml/baseline.json. |
| 2 | 08b0fcf, 3651f27 | History, isolated install, license and package boundaries retained. |
| 3 | 76a71bc | 00a60d2 adds independent expected control ownership, legend, datalist and duplicate ID cases in fixtures/typehtml/facts.mjs. |
| 4 | 9805bfd, 02fec36 | Generated HTML sources match the shared implementation. No policy or schema changes. |
| 5 | 573c970 | Verified reviewed IDs, logical aliases, wire names, URL and digest tampering. Unsupported codecs and edits stay manual. |
| 6 | b0114b5 | afd64f7 adds file, stream and occurrence references in connector src/project.ts. Missing locations remain unknown. Raw reports retained. |
| 7 | 553e25e | 06d5102 adds field deltas, handler source comparison and stricter lineage checks in src/changes.ts and test/link.test.mjs. No identity inference across removed wire names. |
| 8 | 7777e7b | fa9f638 adds opt-in analysis reuse in compiler src/filesystem.ts and public.ts with analyze-project tests and public API guidance. afd64f7 connects it to createInspector and benchmark.mjs. No disk cache. |
| 9 | 1d52984 | 79a7a57 binds recovery pins, groups, retained providers and template files in src/release.ts. Connector README and test/check.test.mjs cover the review. Hold for joint release. |
| 10 | 3136a6c, 88ee449, 59fcfea, 36aa3c1 | Local package acceptance passed. External gates above remain open. |

Each review change is based on the previous first-parent commit. Use git show --stat with the listed SHA for exact paths. Roll back in reverse order to 36aa3c1 to undo only this review. For a fresh analysis use inspectProject. Keep the separate product reports and independent release checks if disabling the connector.

### Verification after review

- Windows, Node 24.24.0, pnpm 12.3.4. Frozen install, build, typecheck, pnpm run check (672 passed, zero skipped, including the compiler test suite, followed by fixture, migration, CLI, package, performance, adoption and docs checks), release-check -- --version 2.14.0 --tag next and release:pack -- --version 2.14.0 passed. Removed only the recognized platform lockfile churn.
- Bun 1.5.0 in packages/typehtml. Frozen install, typecheck, generate:check, build, pack, bun test --timeout 60000 (1191 passed), v4:smoke and package:smoke passed. Fetch/workerd, production Next and SvelteKit, development and production Chrome, Firefox and WebKit passed. The earlier screen comparison is unchanged and was not repeated in this review.
- node packages/html-analysis/sync.mjs, bun fixtures/typehtml/facts.mjs and compare.mjs against both checkouts passed. Connector strict typecheck, emit and seven tests each on Node 22.24.0 and 24.24.0 passed (typecheck and emit on Node 24). Installed all six tarballs outside the workspace. smoke.mjs verified CLI, Node and Bun imports and 24 TypeHTML entries. A strict consumer compiled against those packages.
- Updated local archives supersede two rows above. Compiler 218814 bytes, SHA-256 prefix b5d482584249. Connector 14016 bytes, c4941ef766b8. The other four matched. Existing entry points and version numbers are unchanged. createProjectAnalyzer is additive. No database, runner, publisher or remote changes.

### Repeat analysis measurements

Run node packages/typehtml-integration/benchmark.mjs with MENSOR_BENCH_DOCUMENT unset and then set to large. Each mode runs in its own process on an i5-11400F with three warmups and 20 samples, one project, one form, 100% unchanged input. Sizes refer to HTML. The larger case adds 1024 distinct paragraphs. The benchmark compares report, snapshot, impact and Doctor output hashes across all samples and modes.

| HTML bytes | Mode | p50 ms | p95 ms | Max RSS KiB |
|---:|---|---:|---:|---:|
| 219 | sequential | 38.70 | 43.03 | 146432 |
| 219 | full | 18.30 | 24.51 | 134524 |
| 219 | warm | 5.50 | 6.87 | 128420 |
| 47151 | sequential | 59.40 | 83.10 | 167656 |
| 47151 | full | 32.76 | 43.32 | 152324 |
| 47151 | warm | 5.71 | 6.75 | 128540 |

Zero output differences. Full p50 saved 52.7% and 44.8% against sequential. Warm p50 saved 70.0% and 82.6% against full. The larger of the two integrated RSS peaks was 8.1% and 9.1% lower than sequential respectively. These meet the three local goals. They do not estimate multi-project throughput or production memory. Separate edit tests exercised restored timestamps, directory changes, missing config, caller mutation and blocked templates.

### Decision

Keep the optional connector in local preview. The all-required policy cannot currently yield a positive joint approval for ordinary forms without an edit matrix or for unsupported patches. Never count off as passed. npm latest was 2.38.1 for TypeHTML and 0.10.2 for all four Mensor products. The connector returned 404. No candidate was published. Remote CI still refers to the two older heads above. Docker was unavailable. Next verify the integrated SHA in hosted CI after approval, resolve the relocation version and publisher, then perform separately authorized registry and rollback acceptance before considering archive.

## Action-specific release review

This update supersedes the joint approval and Docker holds recorded at cf3c50e. Local verification passed for f0bb5b6 on integration/typehtml. No publication or remote changes were made.

### Stage 9

The connector's src/release.ts adds the explicit by-action policy and baselineLink. See [the usage example](../../packages/typehtml-integration/README.md#action-specific-joint-approval). The default all-required policy, Mensor order and recovery requirements, TypeHTML native results, independent static checks and existing product packages remain intact. Restrict approval to reviewed builds and mappings provided by a trusted caller. No change to storage, runner, schema or existing product entry points.

The installed tests in test/check.test.mjs and test/fixture.mjs exercised these decisions with real pinned revisions, forward and rollback plans, native receipts and collected recovery observations.

| Scenario | Expected and observed |
|---|---|
| POST only, source-bound template, matching pins and no edit policy | checks-passed, edit recovery not applicable |
| Explicit off, unknown baseline or reassigned ID | hold |
| Edit with verified commit replay and complete required recovery | checks-passed, static edit reservation preserved in raw report |
| Both kinds, both proofs | checks-passed |
| Missing template, incomplete edit matrix, observe or wrong previous build | hold |
| Recovery count mismatch or missing target route | blocked |
| Corrupt commit replay or unknown policy | rejected input |

The result applies only to the reviewed graph and deployment checks. Manual operational checks remain separate. To roll back, omit the new policy and return to the previous hold behavior, or revert f0bb5b6 and rebuild the connector against the same peers.

### Stage 10

- Connector strict typecheck and emit passed. Node 22.24.0 and 24.24.0 each passed all nine tests. The integration package is now 15413 bytes, SHA-256 b7fca82502f16225263292e8aef971891dcd543489e855c13cf90b69e7af7183.
- Installed six local archives into each of two clean consumers, once with the relocated TypeHTML 4.9.0 and once with the original 4.9.0 fallback. Each passed smoke.mjs, all nine tests using installed imports and CLI, and Node and Bun surface probes. The relocated consumer also compiled under strict TypeScript. This verifies the local fallback, not a registry rollback.
- Docker Desktop 29.10.2 was started for verification and stopped afterwards. The native Windows command rejected the per-user executable path. The unchanged runner built on Windows passed under Ubuntu WSL using the approved /usr/bin/docker path with node scripts/run-docker-integration.mjs. Success, timeout, output limit and nonzero exit all verified cleanup. Windows native execution still needs an approved installation.
- Remote heads and npm latest versions still match the preceding review. The npm identity and maintainers matched 0disoft. Only the npm-release environment was visible on Mensor. No conflicting typehtml-v tag was observed. Registry write permissions and trusted publishing were not exercised.
- Keep public release and archive on hold pending a version decision for the two different 4.9.0 artifacts, authorized push and hosted CI for this SHA, publisher confirmation, authorized release, integrity checks and fresh registry acceptance. The original checkout and original tag remain unchanged.
