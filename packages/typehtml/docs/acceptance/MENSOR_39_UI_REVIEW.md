# Mensor 3.9 integration · standalone UI review

This supersedes the layout selections in [the prior screen review](V490_SCREEN_REVIEW.md) for newly generated TypeHTML documents. Existing projects retain their own files. Embedded controls, editor-native surfaces, the Mensor host form fragment, agent trials and example applications remain host-owned. No public schema, package version, submission endpoint, authentication check or storage contract changed.

## Decisions

The local comparison gallery covers four alternatives per screen. Scores below are design judgments about readability, usability, finish, distinctiveness and task efficiency. They are not user research. The original catalog scores retain one decimal place.

| Screen | Alternatives in order | Scores | Adopted rationale |
| --- | --- | --- | --- |
| Catalog | Explorer / comparison / field index / checklist | 92.6 / 92.8 / 92.4 / 88.8 | B with A's route index. Align presence, constraints and transport rules. Keep the original declaration sections searchable and printable. |
| Order failure | Recovery / split diagnosis / status log / letter | 95 / 87 / 89 / 91 | A groups the status with the error and keeps the duplicate-order warning above the return link. |
| Validation | Linear / fixed index / label grid / proof sheet | 88 / 95 / 84 / 87 | B keeps a long list of corrections reachable beside fields and stacks it on mobile. |
| Purchase correction | Inline / linked rail / ledger / correction slip | 91 / 94 / 88 / 90 | B pairs issue links with highlighted rows and preserves the order of previously entered items. |
| Release | Summary / decision rail / dense matrix / print brief | 95 / 89 / 91 / 88 | A links the decision directly to evidence. Clear a conflicting filter before jumping. |
| Order draft | Steps / split / toolbar / order slip | 90 / 94 / 86 / 89 | B separates fixed product facts from editable quantity. Keep constraints beside confirmation. |
| Order start | Product first / split / price row / specification | 94 / 89 / 88 / 92 | A makes the unit price visible before instructions. No client-side total. |
| Order receipt | Result / split total / compact row / print receipt | 90 / 86 / 89 / 94 | D separates selectable order ID and status from the total. |
| Login | Sequential / help rail / label grid / credential sheet | 95 / 88 / 87 / 84 | A distinguishes tenant from personal credentials and preserves autocomplete. |
| Single request | Vertical / split / fast row / specification | 89 / 84 / 95 / 87 | C aligns the quantity field and submit action while keeping the minimum visible. |
| Greeting | Sequential / parallel / toolbar / letter | 90 / 94 / 86 / 89 | B devotes more room to the name and keeps the count hint attached. |
| Purchase entry | Item list / split / ledger / requisition | 88 / 89 / 95 / 92 | C reduces spacing between rows and highlights the focused item. |
| Purchase confirmation | Result / next step / compact / saved receipt | 88 / 90 / 91 / 94 | D matches the entry columns, emphasizes saved quantities and lowers the priority of starting over. |

## Limits and checks

The catalog uses native selects and CSS :has with numeric group IDs. No script, active form or external resource is required. Browsers without selector support and print media show the full directory and declarations (print omits navigation). The comparison is optional for multiple forms. It is omitted above 512 Ki UTF-16 code units of serialized source, 32,768 form-by-row combinations or 1 Mi UTF-16 code units of additional markup and rules. The existing 8 MiB HTML limit still applies. Repeated values share rules within a row. Complex field rules remain JSON. This is a display comparison, not semantic compatibility verification.

On the local eight-form fixture, HTML grew from 18,719 to 44,366 bytes. A single headless Chrome run across all 64 pairs measured about 3.4 ms p95 from changing select indices through a forced layout read. This excludes paint, input delivery and network time. No end-to-end speedup is claimed.

- Windows Chrome at 320, 390, 768 and 1240 CSS pixels. Thirteen final documents had no document-level width overflow, missing fragment targets or unlabeled visible input/select controls in the fixtures. Checked error focus, filtered release navigation, print visibility and 64 catalog comparisons.
- A JavaScript-disabled Chrome session against the local generated two-item starter received 200, 422, 303, 200 and 200. A valid quantity survived the error and the corrected receipt showed both quantities. Starting again reset the input.
- Bun typecheck, build, package smoke with npm and Bun, and 1,192 TypeHTML tests passed. Local archive SHA-256 625e3d7cb0b3ba85b2c9d416ef95cf3cd1e0ad984219aab6329e091442dfdbc3. The earlier candidate review references a pre-renewal archive. Use fresh evidence for this build.
- The Mensor 3.9 archive consumer passed strict declaration checks, 17 Node 24 tests, 17 Bun tests and Chrome flows. Node 22, WebKit, Firefox, physical devices, screen readers and production traffic were not retested in this UI pass. No registry publication, provider cutover or repository archive.
