# Shared HTML facts

The private source in index.ts is embedded at build input time to keep both published packages installable without an unpublished dependency. Use node packages/html-analysis/sync.mjs --write after modifying it, then run the command without --write and both Bun comparisons in fixtures/typehtml. Commit both generated files with the source. Do not edit generated files directly.

The traversal is based on the roles of the original Mensor html-forms.ts (Apache-2.0) and TypeHTML Doctor html.ts and control-choices.ts (MIT, copyright 2026 TypeHTML contributors). Each original license remains in its product directory and archive. No standalone publication or relicensing of this source is proposed. Review attribution before any separate distribution.

Both products keep their own parse5 dependency. Elements, raw attributes and source locations stay attached to the parser tree. The common facts cover document order, duplicate IDs, nearest and explicit form ownership, disabled fieldsets with the first legend exception, and datalist ancestry. TypeHTML retains its form ID lists and excludes datalist descendants. Mensor still treats those descendants as candidates. Neither control-type normalization, final field eligibility, URL resolution nor product diagnostics are unified.
