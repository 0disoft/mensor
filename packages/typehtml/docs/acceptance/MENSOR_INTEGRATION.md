# Local acceptance after relocation

The original commit 6489cab and the Mensor import at 08b0fcf have identical TypeHTML trees. The unchanged pre-adapter build and final candidate passed all 1,191 tests, frozen Bun install, generation check, strict type check, pack, package smoke and v4 smoke. The immutable design snapshot did not change.

The 13 screens listed in [the 4.9 review](V490_SCREEN_REVIEW.md) were rendered again with the same review fixtures against both checkouts. All 13 HTML strings matched. Chromium and WebKit with JavaScript disabled at widths 320, 390 and 1200 produced 78 checks without document overflow or missing field labels. These are local fixture comparisons, not device tests. A packaged v3 starter in Chromium at 390px responded with 422 to a native invalid POST, retained 0 and 4, focused the erroneous input from the keyboard link, then redirected with 303 and rendered the 2/4 receipt.

Development and production React/Svelte hydration and accessibility probes passed locally on Chrome, Firefox and WebKit. The original Firefox job timed out after native required-field validation. The relocated probe focuses the Preview button before its original click. Hosted confirmation is pending. Local Next.js, SvelteKit and workerd checks passed.

The npm package name, version and entry points remain unchanged. Two SQLite-dependent entry points require Bun. This is local acceptance only. No hosted run of the new workflows, registry publication, external registry consumer test, physical device review or production traffic test is claimed.
