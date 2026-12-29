# TypeHTML 4.9 standalone UI review

For the integrated Mensor candidate see the [standalone UI review](MENSOR_39_UI_REVIEW.md).

This review supersedes the layout choices in V390_SCREEN_REVIEW.md for newly rendered HTML. Existing generated projects retain their own templates. Embedded controls and host-provided pages remain host-owned. The VS Code integration uses native editor UI.

The local comparison gallery uses A for the selected layout on each screen. Scores are design judgments out of 100, equally weighting readability, usability, visual finish, distinctiveness and task efficiency. They are not measured user outcomes.

| Screen | A / B / C / D | Selected design and tradeoff |
| --- | --- | --- |
| Release decision | 92 / 90 / 91 / 89 | Direction table over topology, task queue and handoff. All four client/server pairs, reasons and recovery steps can be compared in place. |
| Catalog | 92 / 83 / 80 / 84 | Route index with field and limit anchors over a top directory, horizontal comparison and single-declaration view. Keeps native find and print useful. |
| Validation | 91 / 86 / 78 / 82 | Sticky linked summary over linear editing, compact rows and preview. Makes multiple corrections easier to revisit on large forms. |
| Order failure | 90 / 84 / 79 / 81 | Recovery guidance before status over split diagnosis, incident log and print view. Keeps duplicate-order warnings close to the next action. |
| Purchase correction | 93 / 83 / 84 / 82 | Linked errors and submitted values on the same sheet over a separate error column, batch grid and review step. |
| Purchase entry | 92 / 83 / 87 / 85 | One quantity column over split guidance, wide batch input and confirmation preview. Preserves product order on phones. |
| Purchase confirmation | 91 / 82 / 84 / 89 | Match entry column widths over next-step split, transaction row and print-first document. Easier to compare quantities after redirect. |
| Order draft | 92 / 87 / 78 / 85 | Product then quantity and constraints over split order, horizontal entry and preview. Keeps the server as the source of totals. |
| Login | 90 / 86 / 78 / 76 | Sequential labeled fields over split guidance, label row and account recap. Preserves autocomplete and avoids repeating credentials. |
| Order start | 89 / 84 / 85 / 80 | Product and unit price before the draft button over two columns, compact row and preflight. Clarifies when quantity is entered. |
| Order receipt | 91 / 87 / 83 / 88 | Total first with selectable ID over split status, one-line receipt and print-first page. Long IDs can wrap independently. |
| Greeting | 90 / 82 / 84 / 86 | Name and count with aligned hints over instructions aside, single toolbar and preview. Stacks for small screens. |
| Single request | 91 / 81 / 86 / 82 | Quantity beside submission over split guidance, wide toolbar and preview. Minimum remains visible. |

## Scope of verification

- Chromium and WebKit desktop engines at 320, 390 and 1200 CSS pixels. Checked document overflow, local link targets, input labels, catalog jumps and error-link focus using local fixtures. Sample visual comparisons use representative values.
- Four release decisions, filter counts and direction navigation. The unfiltered document works without script. Printing includes filtered-out directions. The catalog remains script-free.
- Local two-item purchase form in Chromium, including a server-side 422, preserved values, correction, redirected receipt and new request. The comparison gallery is isolated and does not send orders.
- No physical-device or assistive-technology session, user study, latency benchmark or production deployment. HTML byte counts are fixture-specific.
- Final local run on Bun 1.5.0 passed typecheck, build and all 1,191 tests across 147 files with bun test --timeout 60000. Chromium print media and script-disabled checks showed all four report directions.
