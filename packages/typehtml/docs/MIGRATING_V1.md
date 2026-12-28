# TypeHTML 1.0 migration

One `typehtml-form/2` definition declares a form ID, its primary action, all
active POST actions, and their shared transport fields and limits. Generate
server declarations, browser action identities, and Doctor projections from
the same file. Use `bindContractAction` with your Standard Schema input
validator and `createSchemaFormHandler` with your application hooks. Actions
with an `output` object use that schema. Set `output` to `"opaque"` to bind a
Standard Schema output validator. Static analysis covers the declaration and
leaves opaque rules and application effects outside its proof.

## Try a local archive

```sh
bun run pack
node dist/cli.js init ../contract-app --profile contract --with-browser --runtime node --package-manager npm --package-source artifacts/0disoft-typehtml-1.6.0.tgz
cd ../contract-app
npm install
npm run generate
npm run check
npm run install:browser
npm run verify:browser
npm run dev
```

For Bun, choose `--runtime bun --package-manager bun` and use `bun run` for
the scripts. The contract starter verifies both buttons with JavaScript on
and off and keeps the redacted `typehtml-browser-submission/4` evidence for
inspection. The plain and rich profiles remain available for existing flows.

## Convert manifests and bindings

```json
{
  "format": "typehtml-form-migration/1",
  "formId": "greeting",
  "primaryActionId": "greeting.create",
  "actions": [
    { "source": "form.json", "label": "Send greeting" },
    { "source": "preview.form.json", "label": "Preview greeting", "formNoValidate": true }
  ]
}
```

Run `typehtml migrate --config migration.json > form.v1.json` and review the
output. Each `source` is relative to the plan. `actionId` defaults to the
original manifest ID. Conflicting shared transport declarations require an
explicit choice about which constraints and limits to use. A flat field that
would become a nested value also requires a deliberate mapping. The converter
prints the new declaration and leaves the destination choice to the caller.

Run `typehtml generate --contract form.v1.json --out-dir generated --root .`.
Import `formContract` from `generated/form-definition.ts` for server code and
`formActions` from `generated/form-actions.ts` for the browser. Build the
shared view with `defineContractFormView(formContract, boundPrimary)` and
attach that view to each action's error options. The returned `binding` names
the primary and secondary actions for Doctor. Include one generated
`action-<id>.form-check.generated.json` input per action. Use
`typehtml compare --action <id> --before baseline.json --after form.v1.json`
to compare an action in a multi-action contract.

## Switch the submission protocol

- Use `keyedFieldName(collection, key, member)` for dynamic field names in
  custom HTML. Emit a hidden `rowOrderName(collection)` control with the
  `encodeRowKey(key)` value for each row, in submitted order. Each row still
  submits its declared key member. The server checks the order and identity,
  then passes the same ordered-array shape to the Standard Schema validator.
  Use opaque technical keys up to 64 characters. Keys are visible in field
  names and do not confer authority. Account for order entries and longer
  names in request and multipart limits.
- For multiple actions, each named submit button sends its declared action ID
  as `_bc_action`. A submission without a button can select the primary
  action on its own path. The server checks that the selector and path agree
  before validation and execution.
- New enhanced submissions use `application/vnd.typehtml.submission-v2+json`.
  Pass the selected action identity to `submitNativeForm` through
  `resolveAction`, or send a host-created request accepting that media type
  and use `sendStructuredSubmission(request, { action })`. The `/2` result
  echoes the action identity. A structured 422 uses stable wire field names.
  Opt into returning public row values by listing a selector such as
  `items[].quantity` in `structuredSubmission.values`. Native 422 HTML still
  uses the shared view and success still redirects with 303.

## Share a POST path in v1.1

Use `createContractFormRouter` when actions in one canonical form should use
the same path. Declare that path on the relevant actions, bind each action as
before, and mount the returned handler at each path the contract declares.
The router uses shared origin, session, rate-limit, CSRF and upload settings.
Each action supplies its own authorization, operation, output projection,
invalid view, and structured response options.

```ts
import { createContractFormRouter } from '@0disoft/typehtml/v1';
import { createContractActionResolver } from '@0disoft/typehtml/browser';
import { formActions } from './generated/form-actions.js';

const handle = createContractFormRouter(formContract, {
  allowedOrigins, authenticate, csrfToken,
}, action => ({
  save: action(saveForm, saveOptions),
  preview: action(previewForm, previewOptions),
}));

const resolveAction = createContractActionResolver(formActions, 'save');
// Pass { resolveAction } to submitNativeForm in the browser.
```

Keep a separate action ID on each native submit button. An untagged POST can
only use the primary action on its path. Unknown, duplicate and path-mismatched
selectors are rejected. Use form and action IDs in application idempotency scopes,
along with the caller or tenant identity. The shared path can represent several
different operations.

Existing manifests with separate paths, their `createSchemaFormHandler`
mounts and the `verify/4` format still work. When merging routes, run generation,
review the contract comparison for the changed path, and recapture browser
evidence for every action. During rollout keep old clients submitting to their
original paths. To roll back, restore the distinct-path declarations, browser
assets, handlers and accepted baselines together. Keep their durable write
and idempotency records.

## Recapture and roll back

Use `defineContractBrowserVerification` and `writeBrowserSubmissionEvidence`
with `format: 'typehtml-browser-submission/4'`. The recorder needs the headers
from each of the four actual POST responses and the enhanced response
bodies. Keep the synthetic inputs in the runner. Redact row members with
selectors such as `items[].quantity` and use synthetic row keys. The report
stores observed action identities and status, alongside the existing redacted
HTML captures and destination evidence. A browser `/3` report cannot satisfy
the `verify/4` gate because it lacks those observed action identities.

TypeHTML 1.5 also supports the optional
[browser engine matrix](DEVELOPER_TOOLS.md#browser-engine-verification).
Keep your single-report configuration for existing evidence or recapture each
declared engine when opting into the matrix.

Deploy v1 HTML, client assets, and handlers together at separately routed
paths while old tabs are active. Preserve the old generated files, accepted
baselines, and CI configuration so the old deployment can be restored.
Keep in-flight submissions and their request keys on the version that issued
them until its results are settled. Keep the application's durable business
writes and idempotency records when rolling back application code. Run the
old and new verification gates during the transition and compare authorized
write counts for any endpoint that can recover a previous submission.
