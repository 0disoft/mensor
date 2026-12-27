# TypeHTML 3.9 standalone screen review

This local review supersedes the archive and screen checks in V390_UI.md for
the redesigned templates. It does not describe an npm release. Templates in
existing generated projects are not updated automatically.

## Selection

The design comparisons used local fixtures. Scores in the separate comparison
gallery are design judgments covering readability, usability, visual quality,
originality and task efficiency. They are not user-study or timing results.

| Surface | Alternatives considered | Selected behavior |
| --- | --- | --- |
| HTML release report | Matrix, task list, route trace, handoff | A. Two client builds by two server builds. Open a blocked direction first, then an unknown one, then baseline. Preserve the computed decision. |
| Catalog | Index, search, tabs, dual comparison | A. Keep all declarations visible with a sticky index, compact mobile anchors and return links. No scripts or new controls. |
| Order login | Single column, account guide, quick entry, review | A. Explicit labels and autocomplete in keyboard order. |
| Order start | Product sheet, next-step split, express order, confirmation | A. Put product and unit price before the draft action. |
| Draft order | Linear form, product split, compact row, live estimate | B. Keep product context beside quantity constraints, stacking on narrow displays. |
| Order receipt | Receipt, follow-up split, transaction log, annotated copy | A. Selectable order number and prominent server total. |
| Order failure | Recovery, contextual split, diagnostic log, handoff | A. Keep retry and duplicate-order guidance before the HTTP status. |
| Greeting | Letter, guided form, single row, preview | A. Group name, quantity and instructions. The generated CSP allows only the shipped stylesheet by hash. |
| Single-item request | Single field, guided form, compact entry, preview | A. Expose the minimum before entry. Preserve the existing plain receipt. |
| Standalone validation | Inline, error index, batch edit, comparison | B. Link the summary to the form, use a side column on wide screens and one reading order on mobile. |
| Purchase request | Item sheet, guidance split, batch entry, live comparison | A. Align quantities with the heading and preserve item order. |
| Quantity correction | Inline sheet, error navigator, quick edit, comparison | A. Keep submitted values and target the invalid field. |
| Purchase receipt | Saved sheet, follow-up split, log, printable memo | A. Retain the input column geometry and the plain response for non-HTML clients. |

## Behavior and boundaries

- Release links, Previous and Next use URL fragments. With no CSS support for
  relational selectors the details remain visible. Print shows all directions.
  Copy buttons are progressive enhancements. Clipboard refusal selects the
  target and prompts manual copying. Text and JSON reports are unchanged.
- Order pages use the same-origin /_typehtml/order.css route under the existing
  contract CSP. Hosts using order HTML renderers outside createOrderApp need
  to serve that asset or provide their own styling. No scripts are required.
- The static catalog still escapes declarations and enforces its byte limit.
  Sharing the base stylesheet avoids separate framework and font downloads.
  The design pass did not benchmark latency or establish a speedup.
- The VS Code commands use native editor UI. Host-owned embedded controls,
  custom document callbacks and the immutable v0.5 examples are outside this
  standalone screen pass.

## Checks

- Final Bun suite passed 1,105 tests in 136 files with 8,165 assertions.
- TypeScript and archive build passed. The installed npm/Bun consumer matrix
  and Node/Bun v3 starter smoke passed. Archive SHA-256
  7ea67c3d709e5d783d323cf3a1116bb7570ac1ad9cee8d801e624e6a50d8184e.
- Local Playwright checks on Chromium, Firefox and WebKit at 320, 390, 768 and
  1200 CSS pixels covered the 13 fixtures above. No horizontal document overflow.
  Checked all four matrix links, wraparound and print visibility, catalog navigation
  and error-link focus. WebKit used JavaScript disabled.
- Chromium also ran a loopback SQLite demo at 390px without JavaScript from
  credential login through submission of three units and a KRW 36000 receipt.
  An installed plain starter retained its styles from entry through redirect
  and returned to the form. Keyboard matrix activation and clipboard denial
  were exercised. Clipboard success on a user device, assistive technologies,
  physical phones, physical print and third-party host styling were not tested.
