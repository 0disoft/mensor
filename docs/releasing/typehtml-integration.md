# TypeHTML integration log

Branch integration/typehtml. Mensor 2.14.0 base 85c1d99840922cb58125548750c5d08b484429c8 includes 95 local commits beyond d3d0631. TypeHTML 4.9.0 source 6489cab8923094adf22ee2526e911779a91310d2, annotated tag v4.9.0. Both main worktrees initially clean. No concurrent edits observed. Original checkout read only. No remote, publisher, settings or archive operations approved. npm latest 0.10.2 for each Mensor package and 2.38.1 for TypeHTML. TypeHTML 4.9.0 absent. No publisher authority established.

Each numbered commit's first parent is its rollback point. Inspect files with git show --stat. Revert dependent commits in reverse order on a separate branch. For the import only, use the first Mensor parent. Never reset the source checkouts.

## 01 Baseline

Node 24.24, pnpm 12.3.4, Bun 1.5. Frozen install, clean tsc6 build, typecheck and root test command (671 passed). Compared original TypeHTML sources read-only using bun fixtures/typehtml/compare.mjs <source>. Six HTML fixtures, package surfaces and generated build manifest pinned in baseline.json. Re-run without arguments after relocation. No runtime changes. TypeHTML full baseline runs on the unchanged imported tree before adapter changes.

Chromium (Playwright 1.66.1) FormData and intercepted native POST included f17, suggest and _bc_csrf, excluded off. Mensor marks suggest successful. TypeHTML excludes datalist descendants, Doctor had zero problems. Preserve both policies. Other hashes are per-product fingerprints, not a cross-product equivalence claim. Next import the exact source tree.
