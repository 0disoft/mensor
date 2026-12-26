# TypeHTML 3.9.0 release review

Compared the original TypeHTML-v3.5.0-v3.9.0-roadmap.ko.md with changes from
8c2fc6a through fe5af37 and the final review fixes. Windows, Node.js 26.15.1,
Bun 1.5.0. No production requests or publication.

## Acceptance by milestone

1. **Starter** — src/init-profiles.ts and src/v3/starter.ts. The CLI usage and
   help use the same profile source as option validation. Before the fix, swapping
   the identity and quantity aliases returned 404. The starter now reads the
   collection and both aliases from the form and shares the actual row controls
   with the generated checks. Both installed runtimes passed a script-free
   HTTP 422, restored form resubmission, 303, saved receipt and CSRF refusal.
   Tests cover qty → amount, collection rename and a swap of the current aliases.
2. **Doctor** — src/v3/doctor.ts and src/v2/editor.ts. Compared the built CLI
   and framed LSP stdio on Node and Bun. Both identified q and the same HTML
   source position. The test suite also covers aliases, unresolved owners,
   action-local fields and unchanged default JSON and exit status.
3. **Editing** — src/v2/session.ts, src/v2/patch.ts and src/v3/edit.ts.
   Three alternating pairs of the 3.6.0 archive and final 3.9.0 ESM build using
   scripts/edit-benchmark.mjs. Median p95 at 100 rows was 0.6906 → 0.1678 ms.
   At 1,000 rows it was 5.7061 → 0.7653 ms. The engine passed both gates.
   History, pending commits, conflict resolution and patch replay passed.
   See [stage measurements](V370.md) for method and scope.
4. **CI verification** — src/v3/workspace.ts. The installed starter ran all
   seven checks in serial and parallel with identical reports. Reuse hit all
   seven on unchanged data and none after alias changes. Malformed checks now
   identify their project/check. A null execution expectation no longer defaults
   silently. Local checkpoints remain separate from release evidence.
5. **Release** — src/v3/fleet.ts, src/v3/release.ts and src/v3/routes.ts.
   The installed starter smoke collected 12 isolated observations from two
   purchase versions across four combinations. Both runtime CLIs returned
   READY, then INCOMPLETE for rollback alone after removing its observations.
   The separate forwarding tests exercise required HTTP statuses and receipts.
   The former 2 MiB JSON budget rejected the 24,172,001-byte full fixture.
   The release CLI now bounds evidence at 64 MiB and retains the other limits.
   The CLI and API returned identical JSON for 40,000 synthetic observations
   and 10,000 paths. Rechecked sparse and full 10/50/100 build runs. The
   [paired measurements](V390.md) still apply to the unchanged matrix engine.

## Verification and limits

- bun run typecheck, bun run pack (including build) and bun test passed.
  1,105 tests across 136 files, zero failures.
- node scripts/v3-starter-smoke.mjs passed with fresh npm/Node and Bun consumers.
- bun run package:smoke passed for the same archive, including public types,
  installed LSP, v2, plain, rich, contract and shared-plan starters.
- Package SHA-256 B14D9BF21C2FE8235FC0B6B05A5DBC7A32A72E1B5BEFC11A23EEA92EA4238EA8.
- No manual VS Code session, minimum-runtime matrix, remote CI, live release
  inventory or production receipt store was tested. The purchase example is
  local and single-user. The smoke evidence does not certify a real deployment.
- Registry latest was 2.38.1 during review. Use the local archive until the
  intended package version is published and its tag is confirmed.
