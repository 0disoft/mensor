# TypeHTML 3.4.0 final local acceptance

This record supersedes the pre-audit archive in V340.md. Windows, source through c9a789f, Node 26.15.1 and Bun 1.5.0. Tested archive SHA-256 `d69199d10e0e2f9634daa5c34a481a4e02c042943fbd9b3d32225ebd861d1b9b`.

## Roadmap checks

- 3.0 A/B/C — graph, edit, runtime and release tests cover ID history, owner projections, nested addresses, patch versions, validation identity and keyed replay. Migration reports the original action digests separately from the graph digest.
- 3.1 — rename and rename-editor tests cover reviewed swaps, conflicts, replacement and rollback. Check dynamic application references manually.
- 3.2 — drafts and cutover tests cover source validation, row conflicts and rebase. The purchase order crosses v2 import, a nested name swap, reuse of a previous name, remote edits and keyed retry. A replay writes once, changed input gets 409 with the same key and an independent operation saves the expected values. The original snapshot round-trips.
- 3.3 — reuse tests include invalidation during a multi-rule request. In scripts/v3-rule-bench.ts, 40 paired samples at 1% change required 4,000 → 40 and 40,000 → 400 rule calls. Full and reused responses matched including ordered 422 issues. Local p95 in ms for 100 and 1,000 rows respectively was 5.00 → 3.93 and 36.94 → 28.30 on Bun source, 8.58 → 5.25 and 53.64 → 28.01 on Node dist. These synthetic figures do not predict production latency.
- 3.4 — forward and transition tests cover direct and forwarded builds, 200/303/422/409, conflicting submissions, replay and incomplete evidence. Recollect earlier forwarded 422 observations to prove the original field address.

## Execution

- Typecheck, generate:check, pack (including build), Node and Bun CLI versions, VS Code extension typecheck and build passed.
- bun test --timeout 60000 --only-failures passed 1,080 tests across 132 files with 7,843 assertions. An initial SQLite crash probe exited before SIGKILL because its pending promise kept no live handle. The bounded wait now keeps it alive. Both recovery cases passed ten repeated runs each before the full rerun.
- bun run package:smoke passed outside the repository with npm and Bun installs. bun scripts/v2-smoke.mjs --browser passed installed CLI and types plus Chromium, Firefox and WebKit on v2 direct, v3 direct and v3 forwarded flows.

Local package checks passed. No manual VS Code host session, minimum runtime matrix, live proxy, shared durable multi-process receipt contention or production rollout was exercised in this audit. Before enabling forwarding, verify the deployed route inventory, response headers, authorization and shared receipt scope. Keep the old handler for unsupported mappings and multipart. Review external rule determinism before enabling reuse.
