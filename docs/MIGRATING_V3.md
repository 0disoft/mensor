# TypeHTML 3.0 through 3.4 migration and rollback

On 4.x, the root uses [v4](MIGRATING_V4.md). The /v3 entry and the v3 namespace compile typehtml-form/4. Use /v3/browser for the browser subset. Existing v2 applications must import their form APIs from @0disoft/typehtml/v2. Keep shared utilities such as escapeHtml and createTemporaryUploadStore at the root. The /v1 entry and root defineWireForm remain available. The v2 starter still generates v2 forms.

## Freeze the source

Keep the exact v2 JSON, package lock, routers, operation store and draft metadata. Run once against that trusted declaration.

```sh
typehtml migrate v3 --from old.json --execution-version 1 --validation-version 1 --to form.json
typehtml impact v3 --from form.json --to next.json
typehtml doctor v3 --contract form.json --html rendered.html
typehtml manifest v3 --contract form.json --build app-1 --to expected.json
typehtml manifest v3 --contract form.json --build app-1 --inventory observed.json --enforce
```

Save the migration stdout, including sourceDigest (the v2 graph), sourcePlans (per-action digests) and the ID map. For a save draft, check its trusted original plan metadata against sourcePlans.save. Never substitute the graph digest or stamp an unknown draft with a guessed plan. The first command allocates IDs for this baseline only. Review past name reuse and versions manually. Commit the mapping and declaration together. Do not regenerate IDs after changes. Use a new ID when a field changes meaning. Retire deleted IDs including descendants in retired. Pass the previous compiled graph to defineForm(next, previous) or run impact against the last release in CI. A single declaration cannot prove history.

## Bind and submit

```ts
import { defineForm, bindFields, formProps } from '@0disoft/typehtml';
const graph = await defineForm({
  format: 'typehtml-form/4', id: 'purchase', retired: [],
  fields: { f17: { name: 'qty', type: 'integer', required: true } },
  actions: { save: { path: '/save', executionVersion: '1', output: 'opaque' } },
});
const form = formProps(graph.plans.save!);
const control = bindFields(graph, 'save').qty.props();
```

Use form.action and the generated name f17. Keep normal CSRF, revision and request key controls as required by the action. Standard POST uses 303 or 422. For enhanced requests use browserTarget and submit with application/vnd.typehtml.submission-v4+json responses. Never route v2 HTML to a v3 plan. Keep the original endpoints until existing pages drain.

Use IDs for input projections, collection key references, rules and addresses such as fItems{QQ}.f17. IDs are unique throughout a form, with separate owners for shared fields and action-local fields. Application names are unique among siblings. Handlers defined with defineActions see ctx.input.qty. External validators consume application names and must be updated with the application. Bump validationVersion for changed validator or rule behavior and executionVersion for changed business semantics. A pure alias rename preserves the plan digest. The definition digest includes aliases.

## Drafts and rollback

```ts
import { snapshotConverter } from '@0disoft/typehtml';
// oldGraph and graph describe the frozen baseline and its generated v3 form.
const bridge = await snapshotConverter(oldGraph, graph, 'save');
const current = bridge.importSnapshot(savedDraft, storedSourcePlanDigest);
const original = bridge.exportSnapshot(current);
```

Require trusted source metadata matching oldGraph.plans.save.digest. Never guess the origin from field names. The bridge supports matching generated text plans, including nested rows. Preserve unknown, manually remapped or irreversible data and uploaded files separately. Use snapshot(plan, revision, entries) for new drafts. Send JSON.stringify(result.patch) in _bc_patch when inspectPatch or session.prepare returns kind patch. Keep _bc_revision equal to the base revision. Only trusted server snapshots validated under the current plan may carry validatedVersion equal to plan.validationDigest.

## Release and recovery

The manifest command requires --inventory with --enforce. Use buildManifest and compareManifest for direct routes. Supply the complete deployed route list, including older URLs, to releaseMatrix.

Compare a live typehtml-manifest/2 inventory with buildManifest. Require all features, action metadata and routes. Collect new typehtml-evidence/2 records and typehtml-verify-checkpoint/3 checks. Retain older evidence for audit. Never relabel it.

Keep form ID, action ID, principalScope, legacyNamespace setting and durable receipt store identical across versions. A v2 key can conflict on v3 and must be resolved through the original handler. Do not generate replacement keys on conflict. If the versions cannot share reservations, drain and direct keyed operations to one version only. For rollback restore the locked v2 application and original routes, export only reversible drafts, and retain v3 IDs, receipts, pending operations and unmatched drafts until reconciled.

## Rename application properties in 3.1

Prepare changes.json as a list of reviewed IDs and aliases. For example, swap two siblings in one step.

```json
[
  {"id":"f17","from":"qty","to":"count"},
  {"id":"f18","from":"count","to":"qty"}
]
```

```sh
typehtml rename v3 --contract purchase.v3.json --changes changes.json --to history.json
typehtml rename v3 --contract purchase.v3.json --apply history.json --to next.v3.json
typehtml impact v3 --from purchase.v3.json --to next.v3.json
typehtml rename v3 --contract next.v3.json --reverse history.json --to restored.v3.json
```

The first command prints a preview and optionally saves only the typehtml-rename/1 mapping with its form ID and definition digests. Review and version it alongside the contract. Output files must be new. Apply checks both digests. Reverse requires the exact resulting definition. Review intervening edits separately.

In code use const { history } = await previewRename(graph, changes), then await applyRename(graph, history). Pass true as the third argument for rollback. The compiler checks the final set of sibling names together, including action fields and nested collections. The ID-based wire definition, dependencies, row keys, validation digests and URLs must remain equal. A retired ID replaced by a new ID of the same name in the same scope appears under replaced in compareForms. Such replacements require a separate contract change.

Update handlers, externally bound validators and generated application types together. Dynamic references remain unverified. Swapping two same-typed names can still typecheck with the wrong application semantics. Test the resulting values and revert application changes together with the mapping if needed.

## Merge drafts across definitions in 3.2

Keep a trusted archive of the original compiled declarations or their source JSON. At save time call captureDraft(graph, snapshot). Store the returned typehtml-draft/1 separately from the declaration. It records the definition digest as well as the snapshot's action, transport digest and revision. Recompile archived declarations with defineForm when loading. For v3.0 snapshots use the known original graph. Never infer provenance from a field name or an unchanged action URL.

```ts
import { captureDraft, reconcileVersions, resumeDraft } from '@0disoft/typehtml';

// original and edited share a data revision. Each snapshot belongs to its own graph.
const base = { graph: originalGraph, draft: captureDraft(originalGraph, original) };
const local = { graph: editGraph, draft: captureDraft(editGraph, edited) };
const remote = { graph: currentGraph, draft: captureDraft(currentGraph, latest) };
const result = reconcileVersions(base, local, remote);
if (result.kind === 'resolved') {
  const session = resumeDraft(currentGraph, result);
  const submission = session.prepare({ csrfToken });
  // Send only a patch result. Keep the server revision and normal CSRF and request key controls.
} else if (result.kind === 'conflict') {
  console.log(result.details.map(detail => [detail.key, detail.kind, detail.choices]));
} else {
  console.log(result.reason);
}
```

For a reviewed alias change, await renameDraft(local, history) to produce a new source. Pass true as a third argument to undo that rename. If qty moves from f17 to the alias amount and a new f18 takes the label qty, past edits stay with f17. The current value of f18 is independent.

- Sources must be valid, text-only patch snapshots. A wrong definition, foreign form or action, invalid source data or mismatched base revision throws. Preserve incomplete form text separately. A submitted edit still in flight must use its submitted snapshot as the ancestor when merging edits made during the request.
- Rerun reconcileVersions with the same inputs and a fourth argument mapping conflict keys to choices. Accumulate choices across rounds. A normal value or order conflict accepts local or remote. A schema conflict such as schema:f17 accepts only remote to explicitly set aside the incompatible edit. Alternatively review the original entries and manually re-enter the intended values in the new contract. A collection identity change covers its entire subtree.
- Keep originals, converted snapshots when available, omittedIds, decisions and conflict details separately. The library performs no storage writes. Keep choices tied to the exact three inputs. Never submit a conflict preview. The result may be invalid under tighter constraints or patch limits. Only a resolved result has a draft ready for the current graph.
- The browser checks field constraints and patch structure. The server remains responsible for application validators, rules, authorization and current revision. Validation stamps are not copied. On a stale response, fetch fresh data and reconcile again. For rollback reopen the originals with the archived graphs and keep any new draft as a separate export. Reverting code does not undo writes.

## Reuse deterministic rule successes in 3.3

Existing applications keep their current behavior without validationReuse. The optional cache lives in one server process. Share a handle between trusted router builds to carry matching evidence across a contract change. Restarting the process drops all records. There is no import from the client, verify checkpoints, release evidence or v2.

```ts
import { createRouter, createRuleCache, rowRule } from '@0disoft/typehtml';

const cache = createRuleCache(4096);
const plan = graph.plans.save!;
// Declare rules: { quantity: ['lines'] } and validationVersion on save.
// lines is a collection ID. qty is the application alias for the integer field f17.
const route = createRouter(graph, {
  ...hooks,
  rules: {
    quantity: rowRule(plan, 'lines', row =>
      typeof row.qty === 'number' && row.qty > 0
        ? []
        : [{ address: [{ field: 'f17' }], code: 'POSITIVE' }]),
  },
  validationReuse: {
    cache,
    deterministic: { quantity: { version: '1', mode: 'shadow' } },
    context: ({ principal }) => ({
      scope: JSON.stringify([principal.tenantId, principal.id, principal.policyVersion]),
      source: 'direct',
    }),
  },
});
```

Only mark a rule deterministic if the declared dependency paths and scope cover every input. Use stable, nonempty server-derived scopes. Include all relevant principal, permission and business context. Leave rules reading the clock, databases or other mutable state unlisted. Never depend on side effects. Bump the rule version when its meaning changes, even if field IDs stay the same. Keep action validationVersion and executionVersion accurate.

1. Start with shadow (default). Rules run normally. Two successful checks of the same key establish agreement. Inspect cache.stats() for comparisons, hits and disabled names. A mismatch against a prior pass blocks that rule name and clears the shared cache.
2. After review, rebuild the router with mode 'reuse' and the same cache. Confirmed hits skip only that rule. Unseen keys still require two checks. A skipped rule cannot detect its own drift. Return to shadow to audit it. Disable reuse by removing the option and call cache.clear(). Clearing also prevents validation already in flight from repopulating the cache with later rule results. A disabled name requires a fresh cache after investigation.
3. Use source 'direct' only for known direct inputs. For a merged draft supply the trusted server-side reconcileVersions result as source. Return null for ambiguous provenance. Conflicts, invalid or lossy conversions, a mismatched revision, target or decoded input, missing scopes, external validator bindings and multipart plans all force full evaluation. An enabled policy also bypasses older validated snapshot shortcuts. Parsing, authentication, authorization and receipt processing retain their normal checks.

Ordinary rules match ID paths, field ownership and schema, decoded values, repeated order, nested row identities, versions and scope. Prefer rowRule for expensive independent checks on one top-level collection. Declare that entire collection as its sole dependency. Return issue addresses relative to the row. Row identities and order participate in every row key, so insertion, deletion or reordering prevents matching the previous layout. A different row value invalidates that row. For cross-row constraints use an ordinary rule.

The bounded cache holds up to 4,096 entries by default. Short serialized row inputs can be retained in server memory until eviction or clearing. Do not enable it for data that cannot be retained. Use bun scripts/v3-rule-bench.ts to compare the full and reuse paths locally.

## Forward older v3 tabs in 3.4

Use reviewForward(oldGraph, currentGraph, 'save') during release preparation. Await the result, review the entire typehtml-forward/1 descriptor, and store the approved JSON with the release. It binds the exact source and destination definitions, action, URLs, field IDs, optional additions and the generated 3.1 alias history. Its digest identifies the mapping. Keep the approval under trusted operator control. Never accept a descriptor from a submitted form.

```ts
import { createTransitionRouter } from '@0disoft/typehtml';

const handle = await createTransitionRouter(currentGraph, currentHooks, [{
  source: archivedGraph,
  approval: reviewedMapping,
  rules: archivedRules,
  validators: archivedValidators,
  invalid: renderOldErrors,
  enabled: () => rolloutEnabled,
  fallback: archivedHandler,
}]);
```

The router recompiles the mapping at setup and rejects drift or duplicate URLs. Keep v1 and v2 handlers on their original routes. A pure alias change with the same URL already works directly. For a distinct old v3 URL the router uses the current guard, identity, CSRF and step policy, reads the body once, validates the old fields and rules, then decodes the same stable IDs under the current aliases and runs current validation and authorization. Original validator output is never used as a new wire input. Both validation passes run in full. Provide the appropriate rule and validator bindings for each build. Keep validation side-effect free.

Only matching form/action, execution version, output contract, limits, step, request-key and patch policy qualify. Review opaque results, handler behavior and redirects manually. Bump executionVersion when behavior changes. Every old ID must keep its owner, codec and collection identity. Changes to constraints can produce 422 with the original ID address. New IDs are limited to top-level optional string or integer fields without a target binding, rules or patches. Leave other shapes, multipart submissions and irreversible edits on the old handler. Patches use the old envelope and require a current snapshot that can also be captured as an old draft. Incompatible snapshots or stale revisions require resolution.

The current router executes once and returns the original plan digest for structured responses. Native submissions retain 303 and 422. The TypeHTML-Forward response header carries the mapping digest. Use a common durable receipt store, principal scope and namespace for both builds and the fallback. For keyed operations a pending or incompatible receipt can return 409. Only configure receipt compatibility after reviewing the prior execution semantics. Never issue another POST or a replacement key to recover an unknown outcome.

### Deployment checks and rollback

- Supply forwards as an array of { serverBuild, approval } in both the deployment used by collectEvidence and the fleet used by releaseMatrix. Include each actually served old URL in that server's observed routes alongside its direct URLs. An enabled reverse transition needs its own review. Supply the original compiled graphs for all participating builds.
- Collect with isolated set to true against disposable test handlers and stores. Never mirror live writes. Name each scenario, send once with redirects disabled and provide check for structured responses and checkHttp for native 303 and expected 409. Verify exact error addresses and redirect locations. For keyed scenarios provide receipts that checks actual execution counts and replay state. Test the same key across both URLs and rollback. Empty receipt attestations are insufficient.
- Inspect the paths array for direct and forward entries. Each forwarded pair needs verified 200, 303 and structured 422 responses, plus 409 for keyed or patch actions. For 422, collect fresh evidence with fieldError set by the verifier from a field issue addressed to the original client contract. A form-only error cannot establish field mapping. Each listed scenario must pass. A mismatched response header, missing evidence or unserved route cannot certify a transition. Preserve the header through your proxy.
- Disable the mapping before reverting. A disabled route uses the supplied fallback or returns 404. A failed active request never falls through to a second handler. Retain receipts and pending records, drain old tabs and recollect evidence for the actual route configuration.
