# TypeHTML integration log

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
