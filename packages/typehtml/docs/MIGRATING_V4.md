# TypeHTML 4.x migration and rollback

## Pick a boundary

The root and `@0disoft/typehtml/v4` compile `typehtml-form/5`. Use `/v4/browser` in clients with the same package instance as the compiler. Keep v3 code, including previously generated starters, on `@0disoft/typehtml/v3` and `/v3/browser`. Move v3 graph, action, field, edit, release and rename imports there. Shared utilities such as escapeHtml, createTemporaryUploadStore and the legacy generated defineWireForm symbol remain at the root. The v1 and v2 subpaths still work. The v3 CLI commands and `init --profile v3` continue to generate v3 data.

For an ordinary form, change the definition format, recompile, regenerate the action URL with formProps and upgrade the enhanced client and server together. bindFields still uses application names and emits stable field IDs. Use defineActions or createRouter. Native 303 and 422, upload handling and ordinary keyed receipts retain their own semantics. State editing uses a distinct atomic store. The same document must never be writable through an independent ordinary submission.

## Minimal state editor

```ts
import {
  defineForm, snapshot, initialize, memoryStore, createEditRouter,
  createEditSession, submitEdit, current
} from '@0disoft/typehtml';

const graph = await defineForm({
  format: 'typehtml-form/5', id: 'supply', retired: [],
  fields: { n: { name: 'quantity', type: 'integer', minimum: 1, required: true } },
  actions: { save: {
    path: '/supply', executionVersion: '1', output: 'opaque',
    patch: true, documentScope: 'orders', requestKey: true,
    limits: { maxValueBytes: 8192, maxBytes: 32768 },
  } },
});
const plan = graph.plans.save!;
const store = memoryStore(); // Process-local demonstration only.
const initial = snapshot(plan, { documentId: 'order-1', epoch: crypto.randomUUID() },
  [{ key: 'n', value: '1' }]);
await initialize(store, plan, initial);
const origin = 'https://example.test';
const route = createEditRouter(graph, {
  store, allowedOrigins: [origin], retention: 256,
  authenticate: () => ({ id: 'demo' }), csrfToken: () => 'demo-token',
  principalScope: p => p.id,
  access: ctx => ctx.principal.id === 'demo' && ctx.documentId === 'order-1',
  authorize: ctx => ctx.principal.id === 'demo',
  location: () => '/saved',
});
const session = createEditSession(plan, initial);
const patch = session.prepare(crypto.randomUUID(), [{
  opId: crypto.randomUUID(), dependsOn: [], reads: ['n'],
  change: { op: 'set', name: 'n', values: ['3'] },
}]);
const result = await submitEdit(plan, patch, 'demo-token', 'commit', {
  origin,
  send(request) {
    // In-process example. A browser supplies Origin on a real POST.
    const headers = new Headers(request.headers);
    headers.set('origin', origin);
    return route(new Request(request, { headers }));
  },
});
if (result.status === 'confirmed') session.commit(result.receipt);
const saved = await current(store, plan, 'order-1');
```

Replace all demo identity and token hooks. Do not expose current(), storage or migration helpers directly to clients. Only project an authorized snapshot. access is the mandatory current document permission check on every request, including lookup and duplicate receipt replay. authorize checks a new validated mutation. Use tenant-qualified document IDs and principal scopes. location is a pure same-origin redirect builder. It can be called before publication. No business side effects belong in validation, access, authorize or location.

## Recovering a lost acknowledgement (4.1)

Keep `submitEdit` for manual 4.0 behavior. To compare results without changing session state, call `lookupEdit(plan, patch, csrf, options)` with the original patch. The lookup sends `_bc_lookup=1` and `TypeHTML-Recovery: current`. Preserve both when forwarding requests. The server checks current `access`, the owner and the exact stored patch. Use a stable tenant and user identity for `principalScope`. Never share it across users.

After an approved rollback, an original batch resolved through its mapped receipt follows the same current-head permission check. A confirmed lookup can include `current.commit` from the same atomic read as the receipt. Only grant `canReadCurrent(ctx)` when this principal may read **every field** of the current document. Otherwise the snapshot is omitted. Budget for both patch and snapshot within the client response limit. A 4.0 host or a document released to v3 supplies no current head. Missing head information never establishes freshness.

After `session.prepare`, replace the example's submit and commit calls with the following browser flow. Start with `observe`, compare with manual lookup, then enable `auto`. Set `manual` (default) to disable recovery without changing storage.

```ts
import { savePending } from '@0disoft/typehtml/v4/browser';
const saving = savePending(session, csrf, { recovery: 'auto' });
// On subsequent input, replace the entire unsent list with session.stage(intents).
const outcome = await saving;
if (outcome.status === 'confirmed' && outcome.current &&
    outcome.current.commit > outcome.receipt.commit) {
  // Show the newer version separately and reconcile session.staged before saving again.
}
```

A normal confirmation advances the session in all modes. A send failure or interrupted response stream triggers at most one read in observe or auto mode. Observe leaves a recovered receipt pending for explicit `session.commit(outcome.receipt)`. Auto commits only a verified receipt. Cancellation, denial and malformed responses do not authorize a retry. If lookup fails, retain the pending patch for manual lookup. No mode resends it.

`getSnapshot()` advances to the historical acknowledgement. `session.staged` holds a separate in-memory list of later intents with fresh operation IDs. Use `prepareNext(freshBatchId)` only after checking freshness. If the server advanced, reopen from authorized state and review the edits manually. Clear the list with `stage([])` only when safe. The list is not included in captured drafts or persisted across reloads.

## Reviewing row conflicts (4.2)

Capture the original draft with `captureDraft(plan, base, patch)` before submission. After a rejected stale edit, load an authorized current snapshot for the same document. A 409 does not include the latest document. Resolve uncertain submissions through 4.1 lookup first. Never rewrite an already confirmed operation or use an unknown or expired receipt as permission to repeat it.

```ts
import { inspectEditConflicts, rewriteEdit } from '@0disoft/typehtml/v4/browser';

const review = inspectEditConflicts(plan, draft, latest);
if (review.status === 'review') {
  for (const { opId, path, role, kind } of review.conflicts) {
    console.log(opId, path, role, kind);
  }
}
```

- `target`, `parent`, `anchor` (the before row) and `read` identify which reference changed. A deleted or replaced ancestor takes precedence over its descendants. A new row at the same key is `replaced` even with identical values. `occupied` indicates a competing insertion.
- `moved` means a change in relative order between surviving siblings. Either sibling may have been dragged. Index shifts from insertion or deletion alone do not qualify. This comparison cannot detect moves that were later reversed.
- An empty conflict list only describes row identities and order. It does not establish independent edits, unchanged values, or permission to resubmit. Legacy drafts without generation evidence and changed epochs require manual comparison. Invalid v4 evidence throws.

For a rejected single-operation draft, after the user explicitly selects a field in the reviewed snapshot and confirms the value, construct a separate patch:

```ts
const replacement = rewriteEdit(plan, draft, latest, [{
  originalOpId: draft.patch.changes[0]!.opId,
  change: { op: 'set', name: selectedField, values: [confirmedValue] },
  reads: [selectedField],
}]);
```

Supply a full change and read list for every operation in original order. For moves choose the row and the before key explicitly, omitting before only to append. Dependencies are remapped to fresh operation IDs. The new batch binds the reviewed commit and generations. Submit separately via `submitEdit` after confirmation. If the document advances again, repeat review. To disable this flow, omit these helpers and keep the generic conflict response. Wire, draft and storage formats are unchanged.

## Reapplying independent edits (4.3)

After a stale edit, keep the exact original patch. A successful reapplication reserves both batch IDs through receipt expiry. Use the prepared replacement for confirmation and never assign the original ID to a different edit. Use one authenticated identity throughout. Set `reapply: 'observe'` on the edit router hooks first. Record the returned decision without recording document contents. Omitting the hook disables this feature. Existing clients still receive ordinary conflicts.

```ts
import { reapplyEdit, type Patch } from '@0disoft/typehtml/v4/browser';

const assessment = await reapplyEdit(plan, original, csrf);
console.log(assessment.decision);
```

Only enable `reapply: 'auto'` on the server for hosts that declare every read and rule dependency accurately and retain atomic history. The client must also opt in. Keep the replacement for recovery before dispatch.

```ts
let pendingReplacement: Patch | undefined;
const result = await reapplyEdit(plan, original, csrf, {
  mode: 'auto',
  onPrepared(patch) { pendingReplacement = patch; },
});
```

The first request is a lookup with `TypeHTML-Reapply: inspect`. Unknown alone is insufficient. The server must have advanced beyond the original base with uninterrupted receipts, no prior batch or used operation IDs, and matching generation and value guards. It checks every intervening operation, including reverted changes. Only disjoint set/unset edits qualify. Shared rows (including ancestors), read or write paths, shared rule dependencies, structural operations, opaque bindings and rules without declared dependencies require manual review. An expired original requires resynchronization.

A positive decision describes the lookup only. Check `result.outcome.status` for the actual result. A confirmed original needs no replacement. For auto reapplication a new batch keeps the exact operations and IDs, and carries `_bc_reapply` (original base commit, colon, original batch ID). The server repeats the proof against the current head, validates and authorizes the write, and atomically records the original reference with the receipt. An intervening write stops the attempt. No retry loop runs.

On transport loss, use `lookupEdit` with the prepared replacement if one exists. Preserve it until resolved. The sample variable is memory-only. After replacement confirmation reopen authorized current state, keeping later staged edits separate. Do not pass a replacement receipt to the original session's commit method. Disable the hook and return to manual review for rollback. Preserve the inspection header and form fields in any request adapter.

## Restarting an edit queue (4.4)

Opt in with `captureEditQueue`. Prepare ordered patches against **one original snapshot**. Keep dependent operations together in the same patch. Use a fresh operation ID and batch ID for each new edit and batch respectively. Only text set/unset operations are supported. The host supplies an opaque account and tenant scope and an allowlist of exact wire names, including reads and necessary row key fields. A projected base missing required fields is rejected. Never expand the allowlist just to satisfy validation.

```ts
import { captureEditQueue, openEditQueue, type QueueDraft } from '@0disoft/typehtml/v4/browser';

const policy = { scope: authenticatedScope, fields: ['n'] };
const initialQueue = captureEditQueue(plan, initial, [patch], policy);
await persist(initialQueue); // Persist before the first dispatch.

// On restart load only this user's record after authentication.
const savedQueue: QueueDraft | null = await load();
if (savedQueue) {
  const queue = openEditQueue(plan, savedQueue, policy, persist);
  const proposal = await queue.resume(freshCsrf);
  if (proposal.status === 'ready' || proposal.status === 'reapply') {
    // Use the exact batch ID after the user accepts this proposal.
    const outcome = await queue.sendNext(proposal.batchId, freshCsrf);
    if (outcome.status === 'confirmed') await queue.resume(freshCsrf);
  }
}
```

Provide one writer per storage key and an atomic `persist(draftOrNull)` callback. Resolve it after durable replacement or removal. The SDK does not choose storage. Persist only the returned queue draft, never a request, credentials, CSRF token, raw file or full controller. Use non-sensitive IDs. The v4 draft holds the projected base and first patch. `extensions.queue` holds the original commit, ordered tail, acknowledged count, last confirmed commit and any dispatched attempt. Up to 256 batches are allowed within JSON limits. Await `queue.append(patch)` to checkpoint later work, including while a request is in flight.

- `resume` uses authenticated, read-only lookups. It checkpoints confirmed heads in order and returns one proposal. `ready` requires a current base and valid guards. `reapply` requires the 4.3 independence proof with server auto mode. Preserve the `TypeHTML-Queue: inspect` request and response headers. Earlier servers cannot offer a proposal.
- `sendNext` rechecks the head, persists the exact outgoing batch before dispatch and runs the normal commit path. A replacement keeps the original operation IDs. After interruption, reopen the saved queue with a fresh token. A missing acknowledgement never triggers an automatic resend. `review` blocks the tail for manual reconciliation, including expiry, overlapping edits and uncertain attempts. Keep the queue until resolved.
- `empty` means the persisted queue was cleared. A v4 draft without queue metadata returns `unsubmitted` and remains available as `queue.unsubmitted`. No past delivery is inferred. Earlier v3 drafts still require manual comparison.
- Before disabling, call `queue.stop()`, await outstanding operations and keep unresolved records. Reopen for lookup and reconcile before returning to manual editing. Do not dispatch the outer draft separately. Browser storage deletion, cross-tab coordination and indefinite offline recovery are outside this contract.

## Undoing one confirmed edit (4.5)

Opt in on the edit router after migration. Set `undo.fields` to the exact wire names whose prior values the store may retain. Start with one reversible text field such as `n`. Allowing a collection path such as `rows` permits structural edits including retention and restoration of **all fields and descendants** of removed rows. Use this only for collections whose entire contents may be retained and disclosed to the authorized editor. A scalar inside an existing row needs its own exact path. Normal receipts still contain the submitted patch.

Provide `undo.allow(ctx)` to check current permission to view the old value and reverse the selected operation. The server checks document access and original principal scope first. Validation and `authorize` also run on both preview and commit, with `ctx.compensates` identifying the original commit and operation. Keep hooks free of side effects.

```ts
import { previewUndo, commitUndo } from '@0disoft/typehtml/v4/browser';

const proposal = await previewUndo(plan, savedReceipt, selectedOpId, csrf);
if (proposal.status === 'preview' && await confirmChanges(proposal.patch.changes)) {
  const result = await commitUndo(plan, proposal, csrf);
  if (result.status === 'confirmed') await reloadAuthorizedDocument();
}
```

Offer only successful previews. Each selects one original operation. A nested row restoration can include several insertions and a move. Restored rows receive new generations. A preview never reserves a write. Preserve the exact proposal and submit it through `commitUndo`. The server reconstructs the change at confirmation, rejects a stale or modified patch and atomically appends a new commit with the source reference. For a lost response use `lookupEdit(plan, proposal.patch, csrf)`. Never replay the original edit.

Later dependent operations, including in the same batch, block undo. Shared rules, opaque validators with later work and same-collection structural changes are handled conservatively. Missing history, prior compensation, unavailable inverses and oversized inverse patches require manual review. Budget for the preview lookup and the encoded compensation in the action limits. Expiry removes inverse data with the original receipt. There is no backfill for older records or undo of a compensation.

Remove the undo hook to stop capturing inverses and accepting new compensation requests. Existing commits remain in history under normal retention. Keep the atomic store intact. This feature only changes document data. It cannot refund payments, cancel orders or undo external side effects.

## Reusing confirmed rule successes (4.6)

This opt-in applies to v4 edit routes. Declare `validationVersion` and complete rule dependency paths on the action. For a top-level collection with ID `lines`, declare `rules: { length: ['lines'] }`. Bind its rule to the same compiled plan. For example, given an application field named `label` with wire ID `t`:

```ts
import { createRuleCache, rowRule } from '@0disoft/typehtml/v4';

const cache = createRuleCache(4096);
const length = rowRule(plan, 'lines', row =>
  String(row.label).length > 160
    ? [{ address: [{ field: 't' }], code: 'LONG' }]
    : [],
);
// Include these properties in the edit router hooks.
const validation = {
  rules: { length },
  validationReuse: {
    cache,
    deterministic: { length: { version: '1', mode: 'shadow' as const } },
    scope: () => currentPermissionScope(),
  },
};
```

Use only pure, deterministic rules. Return a stable permission scope including tenant and permission revision, or null to force full evaluation. Declare every input the rule reads. The SDK cannot infer missing reads from host code. Bump the rule version when its behavior changes. Rules without dependencies or without a deterministic declaration, transformed inputs and undo requests run normally.

Start in `shadow` (default). Inspect `cache.stats()`. A confirmed success establishes a position. The next eligible comparison still executes the rule. Only after a successful comparison and publication can `mode: 'reuse'` skip unchanged work. A mismatch or non-cancellation exception on a predicted success disables this cache. `clear()` discards positions without re-enabling it. Investigate before creating a fresh cache. Remove `validationReuse` for immediate full evaluation on subsequent requests.

The server examines every retained change since the position plus the proposed patch. Row rules check affected rows, with full evaluation on collection order or membership changes. Whole-input rules use the declared dependency paths. Missing history, expired positions and cold scopes trigger fresh checks. Validation errors and denied or failed writes never advance positions. Authorization and receipt publication remain mandatory. The process-local cache stores no row values or client-provided evidence. Reuse across requests requires the same cache, store instance, rule function, contract, document, epoch, principal, permission scope and version.

Run `bun scripts/v4-rule-bench.ts` for paired full, shadow and reuse comparisons. Recheck timings with production rules and storage before enabling reuse.

## Compacting confirmed history (4.7)

Opt in on the server after reviewing reconnect, queue, validation, undo and migration requirements. The memory and SQLite adapters support this option. Custom adapters require an atomic `switchHistory` and versioned `archive` read in addition to ordinary compare-exchange. Use one policy across **all** writers for the document.

```ts
import type { HistoryPolicy } from '@0disoft/typehtml/v4';

const compaction: HistoryPolicy = {
  every: 32,
  reconnect: 128,
  undo: 64,
  protect(head) {
    const pins = protectedPositions(head);
    return {
      pending: pins.unresolvedBaseCommits,
      validation: pins.otherValidatorCommits,
      migrating: pins.migrationActive,
    };
  },
};
// Pass { ...editHooks, retention: 64, compaction } to createEditRouter.
```

All windows count **commits**. For wall-clock policies include the corresponding base commits in the server registry. Supply synchronous, trusted positions for this contract, document and epoch. For 4.4 queues register `extensions.queue.baseCommit` until the queue is resolved. Coordinate pin registration with writes. The router cannot discover offline clients. The attached 4.6 cache contributes positions automatically. Register other workers separately. Retire obsolete positions explicitly. A migrating document holds its floor and skips switches.

On each accepted write the largest of retention (default 256), reconnect and undo determines the minimum tail length. The earliest protected position may extend it. The floor never moves backwards. Requests below it remain expired even after rollback. Explicit `expireThrough` cannot advance a managed floor. Releasing pins takes effect at the next write. Enabling compaction starts replay at the existing head. Already discarded or pre-enable data cannot be reconstructed.

After `every` expired replay receipts accumulate, the server replays the previous checkpoint and changes, compares the result including generations against the live snapshot, and independently replays the retained tail from the candidate. It switches the active record and one isolated previous segment atomically. A verification error, stale version or failed switch leaves the prior publication intact. SQLite uses a savepoint and `typehtml_history_v4`. The current validated snapshot, operation IDs and expired batch IDs stay in the primary record. ID lists can still grow. Protect the backup like original data. Expired patches may physically remain until the next rotation even though receipt lookups are blocked.

For rollback stop writers, review the current record, then call `restoreHistory(store, plan, documentId, reviewed.version)` before another rotation. This verifies and reinstates the older replay segment with intervening work. It preserves the current document, live receipts, expiry floor and duplicate guards. Only one previous segment is available. To opt out, first reconcile protected work, configure adequate ordinary retention, then remove the hook everywhere. The next ordinary publication retires the segment and isolated backup. Keep migration fences and independent disaster recovery backups.

## Moving pending edits between approved builds (4.8)

Use a single authoritative v4 store. This server-only workflow handles one reviewed pair of builds for a document. It supports application alias and endpoint path changes with stable wire field IDs. The mapping records both names and ownership. Changed execution, output, validation, storage scope, field shape, ownership or incomplete mapping stops review. Do not use this path for v3 drafts, independent databases or external effects.

1. Compile both graphs. Run `reviewEditTransition(before, after, 'save')` during release review. Inspect both graph digests, the mapping and build IDs. Record the approved object in trusted deployment configuration. Never accept approval from a client or automatically approve the current graphs on each request.
2. Configure the matching `build` on each edit router and deploy build-aware writers on **both** sides before activation. Fence older writers and stop queue senders. Pin unresolved base positions in 4.7 and hold compaction during migration. Back up the original queues and records. Keep authorization scopes stable.
3. Activate against the reviewed document version. Activation projects the snapshot, retained receipts and any replay segments onto the matching wire contract, preserving document commit, generations, operation IDs and deduplication state. The store version changes. Existing writes using an earlier version lose their compare-exchange.

```ts
import { createEditTransition } from '@0disoft/typehtml/v4';

const before = { build: 'A', graph: oldGraph };
const after = { build: 'B', graph: newGraph };
const transition = await createEditTransition(before, after, approvedPair);
await transition.activate(store, reviewed.snapshot.documentId, reviewed.version);
const result = await transition.transfer(
  store, 'A', savedQueue, { scope: authenticatedOwner, fields: allowedNames },
  ctx => canTransferDocument(ctx.documentId, ctx.epoch, ctx.build, ctx.scope),
);
```

Use the actual saved source build ID and a trusted host policy. Derive `scope` from the same authenticated tenant and user as `principalScope`. The final callback must check current permission to transfer this queue. Run after reauthentication on the server. Do not expose the store or administration methods as request handlers.

- `confirmed` closes the queue with the original confirmed commit numbers. No business handler runs.
- `ready` contains the confirmed prefix positions and the remaining target draft. The server reserves batch links before returning it. Persist the draft and build together, then use `openEditQueue` with the active plan and fresh CSRF. The normal router validates and authorizes each write. A stale independent edit still needs 4.3 auto mode to be proposed. No automatic dispatch occurs on transfer.
- `held` preserves the original for review. Stop on gaps, conflicts, expiry, changed generation, missing authorization or missing evidence. Do not generate a fresh operation ID to bypass a hold. A failed conditional switch requires reading and reviewing current state again.

For rollback stop dispatch, read and review the active B record, then call `transition.rollback(store, id, reviewedB.version)`. Transfer the saved B queue with source build `'B'` to recover pending A batch IDs. An original A queue can also be reconciled if the client lost the B response. Completed changes stay committed. The mapping expires with its recovery window and both batch identities remain blocked after expiry. Unpin the migration only after resolving outstanding queues. Keep each build's configuration and source evidence for the supported rollback window.

## Wire and operations

- Form /5 compiles to typehtml-compiled-form/3. Use typehtml-transport/4 with /_th/v4/, application/vnd.typehtml.submission-v5+json and typehtml-submission-result/5. Do not manufacture URLs or substitute the protocol label on an older plan.
- State actions require patch, unique documentScope, requestKey and opaque output. They accept URL-encoded text changes only. Mixed graphs pass EditHooks as the last argument of defineActions or createRouter. createEditRouter mounts only edit endpoints. Disallowed prior steps, transport limits, rule bindings, CSRF and origin checks still apply.
- A store key combines form ID, document scope and document ID. Node names are aliases. Do not reuse an epoch after reinitializing a document. Snapshot /4 includes commit and the row generation map. Use rowAddress(collection, businessKey) to build canonical paths, including every parent. patchEnvelope derives generation guards for the target, its parents, reads and before anchor. Moves preserve identity. Inserts derive a new identity from the non-reusable operation ID.
- Patch /4 carries baseCommit, batchId and 1–256 ordered operations. Declare dependencies on earlier operations in the same batch. Reads describe the exact wire values before that operation. The server always compares the whole base commit. No automatic merge occurs. applyPatch returns a preview at the base commit. Only the store publishes the next commit.
- For a native submission render the entries from editBody(plan, patch, token, 'commit') as escaped hidden controls. Do not send additional fields or _bc_revision. Allow room for the patch JSON and its URL encoding. The browser helpers for ordinary forms use submit and readResult. State editing uses submitEdit, including for manual lookup.
- Keep the exact immutable patch until confirmation. On lost acknowledgement, call submitEdit with 'lookup' and the same patch, authenticated as the same owner. A confirmed receipt /4 records the original commit, not the latest document. Reopen from the authorized current snapshot before further editing if the document has advanced. Unknown does not prove a write failed. Expired requires resynchronization. A conflict needs review. Never invent a fresh ID to retry an uncertain operation. For rejected edits discard the local session only after preserving unsent work. There is no automatic retry or rebase in 4.0.
- The default receipt window is 256 commits per document. expireThrough additionally retires an explicit prefix. Tombstone IDs and operation IDs remain reserved. Keep backups and restrict storage access. Receipts, drafts and preflight inputs may contain actual field values. Use synthetic fixtures for CI.

## Atomic adapter and ownership

Use sqliteStore(db) with an existing Bun SQLite Database or a Node DatabaseSync supporting prepare, exec, get and run. Node's built-in SQLite availability depends on the runtime. Neither module is imported by the portable entry. Use a dedicated connection in autocommit mode. A single conditional INSERT or UPDATE on typehtml_documents_v4 persists the entire document, row identities, commit history and replay fence. The reference adapter is intended for modest document histories. Stored ID sets can grow, and updates serialize the document record. memoryStore does not survive restart.

Custom stores must advertise typehtml-atomic/1 and implement load and linearizable compareExchange. Null version means create only. A false result must publish nothing. The host must durably commit before returning true, prevent out-of-band writes, and return immutable state. The SDK cannot prove a custom implementation is atomic. This contract covers document writes only. External payments, messages, multiple stores and unrelated host transactions are outside the boundary.

## Cutover

1. Pin the old runtime. Inventory live routes, pending tabs, persisted drafts and receipts. Back up the original definition and data. Quiesce old writes, drain in-flight requests and reconcile outstanding effects. Do not translate old receipts into v4 confirmations.
2. Supply an explicit map from every patch action ID to its unique scope. Ordinary-only graphs use an empty object. The converter refuses typed patch outputs. Review these manually. Keep the form and wire IDs, retired IDs, aliases, constraints, validator and execution versions.
3. Use migrateV3(oldGraph, scopes), then migration(oldGraph, newGraph, actionId). For offline cutover use importDocument once per frozen original. For staged cutover use stageLegacy, direct **all** old writes through legacyWrite with expected revision and authorized validated entries, then activate with the final reviewed revision. The CAS rejects a racing old writer. The product must fence the original database and old routes itself. Reopen stale clients. A change to document scope creates a separate storage key and requires a new cutover.
4. Keep old drafts for manual comparison only. captureDraft creates typehtml-draft/2 for a v4 base plus a pending patch. No v3 draft establishes an old write's commit status.
5. Before release, verify both the old and new consumers. A v4 checkpoint never substitutes for v3 evidence or vice versa.

## Rollback

If still staged, keep the v3 writer. After activation use pauseWrites, review the returned version, snapshot, receipts and unresolved external requests, then call releaseToV3(store, id, reviewedVersion). It projects only the exact reviewed contract, checks wire values, assigns a fresh v3 revision and atomically switches writer. Keep the stored record and use its legacy snapshot and legacyWrite on the rollback path. Previously issued v3 revisions cannot write. This is a one-way release. A new migration requires a new reviewed baseline. If the round trip fails, leave writes paused and investigate. Only use resumeWrites before releasing ownership. Never overwrite newer commits with an old backup.

## Verifying edit recovery (4.9)

Start with the existing `typehtml-verify/8` config below. Keep its structural evidence.
Add `recovery: { mode: 'observe', policy }`. Use synthetic documents only.
For the minimal editor above, the following example compares two builds of the same contract. Replace the build IDs and baseline graph with the actual reviewed pair. Keep the same fixture when verifying saved observations.

```ts
import { reviewEditTransition, type Verification } from '@0disoft/typehtml';

if (result.status !== 'confirmed') throw new Error('The fixture edit was not confirmed');
const baseline = { build: 'previous', graph };
const candidate = { build: 'candidate', graph };
const approval = await reviewEditTransition(baseline, candidate, 'save');
const config: Verification = {
  format: 'typehtml-verify/8', environment: 'ci', build: candidate.build,
  extensions: {}, drafts: [],
  evidence: [{
    format: 'typehtml-evidence/3', environment: 'ci', build: candidate.build,
    action: plan.id, actionDigest: plan.digest, contract: graph.digest, extensions: {},
    kind: 'commit', base: initial, saved: saved.snapshot, receipt: result.receipt, floor: result.floor,
  }],
  recovery: { mode: 'observe', policy: {
    baseline: { build: baseline.build, definition: baseline.graph.definition },
    retention: 256, fixtures: [{ approval, base: initial, patch }],
  } },
};
```

Save `graph.definition` as `new.json` and `config` as `probe.json` using JSON serialization.

- Set `policy.baseline` to the previous `{ build, definition }`. The top-level build and contract identify the candidate. Use distinct build IDs and the reviewed 4.8 approval for each edit action.
- Set `retention` and match enabled features with `compaction: { every, reconnect, undo }`, `reapply`, `undoFields` and `deterministic` rule versions. Use the same values as the application. The probe advances through the longest retention window plus a rotation, so work scales with the window.
- Supply one `policy.fixtures` entry per edit action with `{ approval, base, patch }`. Use a commit-zero baseline snapshot and one set operation changing an existing text value. For a collection, target a row and include a separate `reinsert` patch on the same base that deletes and reinserts that row with the same key and values but a new generation.

```sh
typehtml verify v4 --contract new.json --config probe.json --collect-recovery recorded.json
typehtml verify v4 --contract new.json --config recorded.json
```

Collection writes a new config including fixtures and observations. Choose an unused path and protect the file in CI. Each case uses a fresh memory store and actual edit requests. For custom rules or validators use `await collectRecoveryEvidence(graph, { environment, build, policy }, buildInfo => bindingsFor(buildInfo))` with isolated, side-effect-free bindings and assign the returned array to `recovery.evidence`. The CLI does not load application callbacks.

Baseline → baseline, baseline → candidate, candidate → baseline and candidate → candidate each exercise a lost save acknowledgement, row replacement (collections only), delayed duplicate, expired history and revoked access. The row probe advances only the commit number and retains the stale generation guards. Cross-build delayed delivery checks that the inactive build refuses the original request as well as verifying the active duplicate. Regenerate observations from earlier 4.9 development builds before enforcing these checks. Verification compares original batch and operation IDs, total and original commit counts, final snapshot digest, outcome, retention floor and checkpoint. Changing the environment, builds, contracts, approvals, feature settings or fixtures requires fresh evidence.

Inspect `result.recovery.status` in observation mode. Promote the recorded config to `mode: 'required'` only after review. Complete matching evidence passes. Missing, stale or duplicate cases are unverified (hold). A current observation contradicting expected state or counts is blocked even with other cases missing. Both hold and block exit 2 in required mode. To disable enforcement, return to observe or remove recovery entirely (off, unverified). Neither changes the normal structural exit behavior. A mode change updates the verification checkpoint.

This verifies the supplied cases. The host is responsible for trustworthy inputs, real storage durability, actual authorization and deployment checks.

## Structural checks

```sh
typehtml migrate v4 --from old.json --scopes scopes.json --to new.json
typehtml manifest v4 --contract new.json --build local
typehtml doctor v4 --contract new.json --html form.html
typehtml draft v4 --contract new.json --from draft.json
typehtml verify v4 --contract new.json --config verify.json --checkpoint first.json
typehtml verify v4 --contract new.json --config verify.json --previous first.json
```

Use buildManifest for typehtml-manifest/3. Verification /8 requires environment, build, extensions, drafts and evidence. Each evidence /3 item binds environment, build, graph digest (contract), action ID, actionDigest and extensions. Use kind template with html for ordinary forms or kind commit with base, saved, floor and receipt for edits. The check reconstructs the submitted changes against the base and compares the supplied saved state. For the same action, document and epoch, supply unique commit numbers, batch IDs and operation IDs. Adjacent commits must agree on the shared snapshot, in either input order. Gaps do not prove continuity. The checkpoint /4 fingerprint covers all inputs. Matching inputs still undergo validation. Extensions may list required features in required. Unknown requirements stop verification. Unknown metadata never enables a new write operation.

This is structural preflight. It cannot establish who produced a fixture, validate external business logic, or certify a production fleet. See scripts/probes/v4-commit.mjs for a working fixture. Run bun run pack, bun run package:smoke, node scripts/v3-starter-smoke.mjs and node scripts/v4-smoke.mjs from the checkout.
