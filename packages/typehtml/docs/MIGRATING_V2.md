# TypeHTML v2

Use `@0disoft/typehtml/v2` or the `v2` namespace of the root or Fetch entry.
Since v3, move v2 root imports to the explicit v2 entry. Move v1 root imports to `@0disoft/typehtml/v1` before upgrading. Regenerate older TypeScript artifacts with the matching CLI. Use --profile v2 for new projects. Older starter profiles retain their v1 imports.
A v2 router only accepts versioned v2 targets. Keep old routes alive until
open pages and pending operations have drained.

## Compile and submit

```ts
import { defineForm, formProps, actionInput, createRouter } from '@0disoft/typehtml/v2';

const graph = await defineForm({
  format: 'typehtml-form/3', id: 'purchase',
  fields: { qty: { type: 'integer', minimum: 1, required: true } },
  actions: { send: { path: '/purchase', output: 'opaque' } },
});
const props = formProps(graph.plans.send!);
```

Use the returned method, action and enctype on the form. Include a hidden
`_bc_csrf` input and a control named `qty`. Map the generated path, including
its digest, to the handler. Use `submitterProps` for secondary actions.
A submitter does not disable unrelated controls. Submit only fields in that
action's projection, for example with separate native forms.

```ts
const handler = createRouter(graph, {
  allowedOrigins: ['https://app.example'],
  authenticate: request => sessions.lookup(request),
  csrfToken: ({ principal }) => sessions.csrf(principal),
  authorize: ctx => purchases.canCreate(ctx.principal),
  execute: ctx => purchases.create(ctx.principal, actionInput(graph, 'send', ctx).qty),
  success: () => ({ location: '/purchases' }),
});
```

Supply your own sessions, persistence, authorization and invalid HTML renderer.
Native success uses a 303. The browser, React and Svelte entries export
`v2.submit(target, body)` and `v2.readResult` for structured 200 and 422 results.
Pass a public `browserTarget(graph, 'send')` to the client. Send URLSearchParams
for text or FormData for multipart. Keep the original controls on errors and
map issues through `controlName`. File bytes and raw input are never echoed.
The router does not retry any operation.

## Migrate

```sh
typehtml migrate v2 --from old.json --check
typehtml migrate v2 --from old.json --plan
typehtml migrate v2 --from old.json --write --to new.json
typehtml migrate v2 --from old.json --verify --to new.json
typehtml generate v2 --contract new.json --to projection.json
typehtml generate v2 --contract new.json --to projection.json --check
typehtml doctor v2 --contract new.json --html rendered.html
```

Supported inputs are form/1, wire-form/1 and form/2 JSON. Add `--typescript`
for a single literal const declaration using defineForm, defineWireForm or
defineFormContract with an optional named package import. The converter
does not evaluate application code. Manually migrate expressions, computed
properties, external schemas and compound fixed names. Verification compares
converted definitions. Re-run submission scenarios independently. Keep a
copy of the old source, handlers, client bundle and evidence for rollback.
Set the initial target explicitly to the former primary action.

## Input and state

- An action may supply `input` (top-level names) or its own complete `fields`.
  Use `from` with an authenticated `previous` hook for steps. The host checks
  the transition again atomically with the write.
- Collections declare `type: 'collection'`, a required string `key` member,
  `maxItems`, and child fields. Use `rowProps(fields, [], 'items', key)`
  and render its hidden identity. Nest with the returned fields and address.
  The first occurrence determines row order. Row keys carry no authority.
  Maximum depth is eight row levels, with 4,096 declaration nodes per field
  set and 32,768 visited nodes per decode. Configure transport limits separately.
- Files use `type: 'file'`. Declare multipart limits and provide a temporary
  upload store. Entries expire after the handler. Group options include
  rowFiles, rowBytes, maxFiles and maxBytes. Store durable copies inside execute.
- Set `binding` to a versioned key in validators for Standard Schema v1.
  Transformed values are unknown to static analysis. Use versioned names for
  rules and bindings whenever their implementation changes.
- For text patches send `_bc_revision` and `_bc_patch` containing an ordered JSON
  array, plus the protocol controls. Example patch
  `[{"op":"set","name":"qty","values":["2"]}]`. Also supported are unset,
  insert (collection name, row, values map, optional before), remove and move.
  The host snapshot returns the current authorized revision and business entries.
  Enforce compare-and-swap inside execute. Use `mergeEdits` on text snapshots
  and resolve conflicts before another save. Never treat a client revision as proof.
- Only set snapshot.validatedDigest for a previously validated snapshot under
  the exact plan digest. Rule dependency lists name top-level fields. An empty
  list runs every time. Full wire decoding still runs. External validators
  disable selective rule reuse.
- With requestKey enabled supply `_bc_request`, a durable atomic receipt store
  and principalScope. Multipart additionally requires a deterministic identify
  hook. Use the same scope and store with legacyNamespace for migrated v1
  contract actions. Unrecognized receipts require review. Do not switch
  namespaces while pending keys remain. Keep old tombstones through rollback.
  Cross-contract replay requires a reviewed compatibility entry keyed by the
  prior action digest. Reuse requires the same output digest. Converters must
  be pure. A stale snapshot may return 409 before receipt lookup.

## Verify and release

```sh
typehtml contract impact --from old-v2.json --to new-v2.json --consumers consumers.json
typehtml verify v2 --config checks.json --environment local --checkpoint first.json
typehtml verify v2 --config checks.json --environment local --previous first.json --checkpoint second.json
typehtml verify release --baseline old-v2.json --candidate new-v2.json --evidence observations.json --enforce
```

Consumer records have id, action, kind (template, scenario, evidence, output
or receipt) and optional node paths such as `items[].qty`. Review route
changes even for compatible edits. Verify/6 uses inline projects.

```json
{
  "format": "typehtml-verify/6",
  "projects": [{
    "id": "purchase",
    "definition": {
      "format": "typehtml-form/3",
      "id": "purchase",
      "fields": {"qty":{"type":"integer","required":true}},
      "actions": {"save":{"path":"/save","output":"opaque"}}
    },
    "checks": [
      {"kind":"scenario","action":"save","id":"required","entries":[],"issues":["REQUIRED"]},
      {"kind":"evidence","action":"save","id":"qty","node":"qty","expected":{"type":"integer","required":true}}
    ]
  }]
}
```

Template fixtures use html for one action. Output fixtures use value with a
declared object schema. Scenario fixtures test decoded text entries only.
Cache files are trusted local data. Omit --previous for a cold check.
The v2 Doctor reports native control coverage. It does not run scripts,
authenticate requests, or prove that a transaction committed.

Use `observe` with isolated fixtures for each client/server/action combination.
Store the resulting array for --evidence. Include receipt checks for keyed
actions. The release command compares the declared versioned routes and
trusted observations. It does not contact a deployment. Without --enforce
the report is advisory. Enforced exit codes are 0 ready, 3 insufficient
evidence, 2 blocked or restricted. Review forward and rollback separately.
Serve both handlers for staged rollout and preserve both receipt histories.
See examples/purchase-v2.ts in the repository for an in-process replay.

## Typed action handlers and progressive enhancement

Use `defineActions(graph, guards, handlers)` for per-action authorize,
execute and success callbacks. The keys follow the declared actions.
Pass Standard Schema validators by binding ID in guards.validators for
transformed input inference. Keep the original createRouter API for shared
handlers. Example for a form with a send action and a required integer qty:

```ts
const handle = defineActions(graph, guards, {
  send: {
    authorize: ctx => canBuy(ctx.principal),
    execute: ctx => saveQuantity(ctx.input.qty),
    success: () => ({ location: '/received' }),
  },
});
```

From the browser, React or Svelte entry use the shared `v2` namespace.
Pass the public target made on the server using browserTarget(graph, 'send').

```ts
const controller = v2.enhanceForm(form, {
  actions: [target],
  onInvalid: issues => renderSummary(issues),
  onError: error => showFailure(error),
});
```

The first argument to onInvalid contains issues for unchanged values plus
form errors. The second argument carries the original result. Native controls
retain their current values. The helper marks affected controls aria-invalid,
handles cancellation via controller.cancel(), and follows success unless
onSuccess is provided. Call controller.dispose() at unmount. Keep native
method, action, encoding and submitters for fallback.

## Editor and isolated verification

Use `typehtml lsp --config purchase.v2.json` with a form/3 declaration or
generated form-check/3 projection. The .v2.json suffix selects the v2
server. For VS Code set typehtml.doctorConfig to that file and enable
typehtml.liveHtml in a trusted workspace. The server analyzes open HTML
buffers. Nested completion names describe the declaration. Use concrete
row keys for submission. Doctor findings are advisory and separate from
blocking problems.

Use verify v2 with --jobs 4 for independent checks. The default is one.
Check statuses are passed, failed, incomplete, unsupported and error.
Unsuccessful checks still appear in failed for older consumers.
Keep scenario for plain wire checks. Use request to exercise an isolated
handler with a synthetic principal, CSRF token, upload store and execution
counter. Example checks for an action with output opaque:

```json
{"id":"valid","action":"save","kind":"request","entries":[{"key":"qty","value":"2"}],"expect":{"status":200,"kind":"json","executions":1,"cleanup":true}}
```

Supply output for object schemas, files as field/name/text records, or
snapshot, revision and changes for a patch. Compare structured issues by
address and code. Use inspectV2Workspace from the doctor entry with a
fourth argument containing trusted validators and rules where needed.
Only provide the fifth argument's deterministic map for pure implementations
whose version IDs change with every relevant behavior or dependency.
Keep stateful checks serial. Imported application code never runs from a
JSON fixture. Runtime probes are isolated tests, not production assertions.

## Receipt inspection and deployment

Call verifyReceiptStore only on a disposable adapter. It writes synthetic
claims and exercises a real keyed handler. Node and Fetch can supply any
atomic IdempotencyStore implementation. Bun can use SqliteIdempotencyStore.
For a read-only inventory use:

```sh
typehtml receipts inspect --contract purchase.json --metadata redacted.json
typehtml receipts inspect --contract purchase.json --adapter ./trusted-reader.mjs
typehtml contract impact --from old.json --to new.json --workspace checks.json --directional
```

Metadata is an array of ReceiptMetadata records. A trusted module may
instead export readReceiptMetadata(formId) returning an iterable or async
iterable. For Bun, wrap readReceiptMetadata(databaseFilename) from the
sqlite/idempotency entry. The inspector never runs result converters.
Treat conversion counts as review candidates. Keep old keys blocked until
their state is resolved. Directional input compatibility and live route
availability are independent.

Supply a deployment inventory with environment, baseline and candidate
(each with build and routes containing the exact generated paths served),
and scenarios mapping every action ID to a nonempty array of fixture IDs.
Use a separate inventory per deployment environment. Example commands:

```sh
typehtml verify release --baseline old.json --candidate new.json --deployment routes.json --probe ./trusted-fixtures.mjs --save observations.json
typehtml verify release --baseline old.json --candidate new.json --deployment routes.json --evidence observations.json --format html --enforce
```

Adapter and probe modules run as trusted local code. Use isolated targets
and synthetic data only. The fixture(context) export receives client and
server graphs, clientBuild, serverBuild, environment, action and scenario.
It returns origin, send(target) yielding a structured Response, check(result)
and, for keyed actions, receipts() validating the replay. The host may use
an in-process handler or capture responses from a browser. Receipts and
evidence must be freshly checked for every required build pair. The CLI
does not discover deployed routes, contact a production service by itself,
or execute a deployment. Advisory JSON is the default. Text and HTML
include remediation for restricted or missing observations.

## v2.20–2.29 application workflow

All additions are opt-in. Existing submission, checkpoint and form protocols still work.
Workspace request checks run the selected action. Inspect each project's
`missingBindings` separately for whole-router readiness. `diagnostics` describes
failed requests without printing entry values. `cache` reports why a check ran.

### Controls and submission

```ts
import { bindFields, browserTarget, submitDetailed } from '@0disoft/typehtml/v2'
const fields = bindFields(graph, 'save')
const quantity = fields.items.row('sku-1').qty.props()
const identity = fields.items.identity('sku-1')
const outcome = await submitDetailed(browserTarget(graph, 'save'), body)
if (outcome.kind === 'rate-limited') showWait(outcome.retryAfter)
if (outcome.kind === 'conflict') showConflict(outcome.reason)
```

Render the hidden identity with its row. Supply the existing CSRF and request-key
controls. A transport error or cancellation can occur after a write. Never
automatically repeat a POST. Responses are capped at 2 MiB.
Pass `errors: {container, message: issue => translate(issue.code), focus: 'first'}`
to enhanceForm for a linked error list. Focus defaults to the summary.
The editor resolves HTML name attributes against effective submit targets,
searches open documents and declines ambiguous fixes.

Use `createTypeHtmlHook(React)` from `@0disoft/typehtml/adapters/react` outside
the component, call the resulting hook with stable enhancement options, and
attach its ref to the native form. It also returns state and cancel. For Svelte
import `typeHtml` from the Svelte adapter and attach `use:typeHtml={options}`.
Keep native method, action and encoding attributes in server markup.

### Editing and persistence

`diffSnapshots(plan, original, edited)` compares field values, repeated values and
row order. Unrelated control order is immaterial. Both snapshots need the same
revision. Only for kind `patch`, submit JSON.stringify(result.changes) in
`_bc_patch` with result.revision in `_bc_revision`. Do not split batches above
256 operations. Handle unchanged, unsupported, stale, invalid and too-many-changes
locally. For a stale server version use
`reconcileSnapshots(plan, original, edited, latest, choices)`. A conflict returns
a preview and unresolved paths. Choose local or remote per path and rerun.
A resolved preview still requires checking the returned patch kind.

Bun users can supply `receipts: sqliteReceipts({store, principalScope, authorize,
revision, execute})` from `@0disoft/typehtml/sqlite/idempotency`. For keyed
actions this replaces the normal execute hook. Non-keyed actions use the router's
execute hook. Locked callbacks receive (context, db) and must be synchronous.
Read the current revision in the locked revision callback for patches. The router
still validates the supplied snapshot before receipt lookup, so a stale snapshot
may produce 409 before replay. Only writes using that SQLite transaction are
atomic. Remote services and success redirects are outside the transaction.

### Trusted evidence and rolling upgrades

Use a digest covering the trusted probe and its fixture inputs. Keep journals
under the same trust boundary as the release job. A digest identifies inputs,
it does not authenticate a journal. Use a new output path per run.

```sh
typehtml verify release --baseline old.json --candidate new.json --deployment deploy.json --probe ./fixture.mjs --journal --fixture-digest "$DIGEST" --ttl-ms 3600000 --save first.jsonl
typehtml verify release --baseline old.json --candidate new.json --deployment deploy.json --probe ./fixture.mjs --journal --fixture-digest "$DIGEST" --ttl-ms 3600000 --resume first.jsonl --save second.jsonl
typehtml verify release --matrix fleet.json --journal --fixture-digest "$DIGEST" --ttl-ms 3600000 --journal-input second.jsonl --enforce
```

Resume explicitly only on isolated, safe-to-repeat fixtures. It reuses fresh
completed passes and failed assertions, and executes incomplete or stale probes.
The journal stores metadata and verdicts without response bodies. Combine
complete JSONL lines for additional build pairs. Contract paths resolve from
the command's working directory.

```json
{
  "environment": "staging", "complete": true,
  "builds": [
    {"build":"a","graph":"old.json","routes":["/old-route"]},
    {"build":"b","graph":"new.json","routes":["/old-route","/new-route"]}
  ],
  "clients":["a","b"], "servers":["b"], "rollback":["a"],
  "scenarios":{"save":["submit"]}
}
```

Use actual compiled URLs in routes. Mark complete only when all live clients
(including cached tabs), servers and rollback builds are accounted for.
An optional receipts array per build accepts redacted receipt metadata.
The sample blocks rollback if a new client requires /new-route. With --enforce,
READY exits 0, BLOCKED exits 2 and INCOMPLETE exits 3.

## Editing and deployment additions in 2.30–2.38

The existing v2 definition and wire formats remain valid. A new action policy changes its digest and URL. Deploy matching templates and keep the previous routes available during rollout.

### Prepare and reconcile text edits

Use `inspectPatch(plan, original, edited, { csrfToken, requestKey })` to calculate the UTF-8 size of the URL-encoded body. The report gives `kind`, `ok` and, when available, `bytes`, `exact`, `reason`, `field`, `actual` and `limit`. Missing host tokens use minimum lengths. Only a `patch` has changes to send. Field validation can still produce 422.

```ts
import { createEditSession } from '@0disoft/typehtml/v2';

const editor = createEditSession(plan, initial, { historyLimit: 20 });
editor.set('title', 'Purchase order');
editor.insert('items', 'b', { qty: ['2'] });
editor.undo();
editor.redo();
const patch = editor.prepare({ csrfToken });
if (patch.kind === 'patch') {
  // The host posts the revision and changes using its normal request tokens.
  const outcome = await save(patch);
  if (outcome.ok) editor.commit(outcome.snapshot);
  else if (outcome.latest) editor.rebase(outcome.latest);
  else editor.reject();
}
```

A successful preparation reserves one submission. Release it with `reject()` on validation, cancellation or send failure. Resolve uncertain writes before retrying. Commit the authoritative saved snapshot, including the new revision. Edits made during submission are merged against it. Commit and rebase clear the old undo history. The default history holds 50 previous drafts. Use zero for large documents when undo is unnecessary.

Use `reconcileDetailed` for the regular reconciliation result plus conflict details. Resolve each outstanding `editor.conflicts` entry with `editor.resolve(detail.key, 'local' | 'remote')`, then inspect the updated list. Row keys are decoded in `detail.address`. Conflict kinds are `value`, `row-order`, `delete-edit` and `concurrent-insert`. The legacy string paths remain available. Files still require separate multipart actions.

### Validation and UI

Dependencies may include `items[].qty`, `orders[].lines[].price` or `items#order`. Structural changes invalidate descendant rules. An empty list always runs. Selective execution needs a trusted snapshot validated against this plan digest. For externally bound patch actions, optionally declare `ruleReuse: { version: 'v1', preserved: ['items[].qty'] }`. This attests that the named dependencies are preserved by the transformation and that dependent rules are deterministic. Bump the version when those assumptions change. Standard Schema validation still runs. Only rules whose entire dependency set is covered can be skipped.

Browser v2 exports `createEditSession`, `selectEdit`, `issueMessages` and `bindIssues`. Supply a stable, unique ID prefix to `bindIssues(issues, issueMessages(catalog), prefix)`. Render the returned list with its IDs and use `at(address, true).props` for a row including descendants. Select stable values with `createEditHook(React.useSyncExternalStore)` from the React adapter or `editStore(session, selector)` from the Svelte adapter. Pass `onConflict`, `onRateLimited` or `onTransportError` to `enhanceForm` for detailed dispatch. The host controls retries.

### Static HTML workspaces

`typehtml lsp --config form.v2.json --html-root ./templates` includes closed HTML files under that directory. Open buffers win. Send watched-file changes to refresh disk state. Select a static control in HTML and use LSP rename, or request `typehtml/previewRename` with the same parameters for changes and directional impact. Only unambiguous leaf names in source definitions are supported. Review generated routes, dynamic references, row identities and fixtures separately. Generated projections must be regenerated.

### PostgreSQL

Import `postgresReceipts` and `postgresReceiptSchema` from `@0disoft/typehtml/postgres/idempotency`. Apply the DDL during provisioning. The host supplies the database driver and a transaction callback with a parameterized `query(sql, params)` returning `{ rows }` on one connection. Use READ COMMITTED, commit after the callback resolves, roll back on rejection. Pass the adapter as `hooks.receipts`. It runs its own authorize and execute callbacks for keyed requests. Patch actions also need a locked revision read. Keep external effects outside the atomicity guarantee. See `scripts/v2-postgres-smoke.ts` in the source repository for the complete transaction example. Expired keys remain reserved.

### CI

```sh
typehtml manifest v2 --contract form.v2.json --build web1 --to desired.json
typehtml manifest v2 --contract form.v2.json --build web1 --inventory observed.json --enforce
```

Observed inventory must contain the build and routes. Optional formId and graph digest are checked when present. A mismatch exits with status 2 under enforcement. A match does not establish fleet completeness. Continue to verify both rollout and rollback.

Journal inputs are read incrementally. `compactEvidence` accepts an async record source and an evidence policy. For independent probe fixtures only, add `--isolated --jobs 4` to `verify release --journal --probe ...`, or supply `isolated: true, concurrency: 4` to `collectEvidence`. The default is sequential. Batches are bounded to 32 and saved in declaration order. A host should isolate side effects even if a journal write fails.
