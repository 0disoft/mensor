# Forms, framework integrations, and Doctor tooling

This guide covers the existing flat API and additive rich-form APIs. The `bindSchemaForm` example requires `0.2.0` or later. TypeHTML supplies a request boundary and diagnostics; your application supplies authentication, authorization, persistence, GET pages, and framework startup.

The core, adapters, and Doctor run on Node.js 22+ and Bun 1.4+. The optional SQLite idempotency adapter requires Bun 1.4+. No validator library, application server, browser runtime, or reactive form model is bundled by the new form APIs.

## Install

Install the npm alpha in a consumer project:

```sh
npm install @0disoft/typehtml "zod@^4"
# Or:
bun add @0disoft/typehtml "zod@^4"
```

Use `@0disoft/typehtml@0.1.0-alpha.8` for this exact release, or a local `.tgz` path for an archive build. Zod is the example's application dependency. Valibot 1 and ArkType 2 Standard Schema implementations are also tested; install the validator you use rather than all three. TypeHTML does not load your validator library automatically.

| Package entry point | Purpose |
| --- | --- |
| `@0disoft/typehtml` | Both form APIs, field props, form state, Standard Schema validation, security, idempotency interfaces |
| `@0disoft/typehtml/adapters/web` | Hono, Astro, React Router, and SvelteKit Request/Response bridges |
| `@0disoft/typehtml/adapters/node` | Raw Node/Express listener and Fastify route factory |
| `@0disoft/typehtml/adapters/react` | Browser-safe host React hook, native field-props mapping and error-summary focus |
| `@0disoft/typehtml/adapters/svelte` | Browser-safe host Svelte store connection and error-summary focus |
| `@0disoft/typehtml/doctor` | Analysis, rendered HTML capture, output formats, watch, stdio LSP |
| `@0disoft/typehtml/testing` | Native Request construction and an in-process handler test client |
| `@0disoft/typehtml/catalog` | Explicit form registration to read-only HTML and JSON |
| `@0disoft/typehtml/sqlite/idempotency` | Bun-only durable generic SQLite idempotency store |

Existing `/contract`, `/runtime`, and `/reference/order` entry points remain separate. Import package entry points, not implementation files under `dist`.

The [developer tools guide](DEVELOPER_TOOLS.md) documents typed wire-field helpers, reusable English/Korean messages and explicit locale negotiation, native boundary test helpers, the optional VS Code saved-HTML extension, and static catalogs. The original APIs and default English errors remain unchanged.

## Bind a generated wire form

Save this declaration as `profile.wire.json`.

```json
{
  "format": "typehtml-wire-form/1",
  "id": "profile.save",
  "path": "/profile",
  "fields": {
    "person.name": { "type": "string", "required": true, "minLength": 1, "maxLength": 80 },
    "newsletter": { "type": "boolean" }
  }
}
```

Run `typehtml generate --contract profile.wire.json --out-dir generated --root .`. Pass the generated `wireForm` and your validators to `bindSchemaForm`, then pass the result to `createSchemaFormHandler` with your application's hooks.

```ts
import { bindSchemaForm } from '@0disoft/typehtml/v1';
import { z } from 'zod';
import { wireForm } from './generated/form-definition.js';

export const profile = bindSchemaForm(wireForm, {
  input: z.object({ person: z.object({ name: z.string().min(1) }), newsletter: z.boolean() }),
  output: z.object({ status: z.literal('saved') }),
});
```

Serve a native `POST /profile` form with ID `profile`, a hidden `_bc_csrf` input supplied by the host, a required text input named `person.name`, and a checkbox named `newsletter`. In the Doctor configuration, use `generated/form-check.generated.json` as a `form-projection` input and bind the HTML document's `formId: "profile"` to `actionId: "profile.save"`. Run `typehtml doctor --config doctor.config.json`. The handler uses the same names and limits that Doctor checks. The actual validator's refinements and transforms run on the server.

Use `bindTypedSchemaForm(wireForm, validators)` to retain a generated contract's
literal collection, row-member, and upload names for `createFormHelpers`.
`bindSchemaForm` keeps its broader types for dynamic consumers. Both binders
reuse transport prepared by this package and validate external declarations
through the standard form definition path.

## Use the decoded type of a canonical contract

Use `DecodedContractInput<typeof formContract, 'save'>` for the value produced
by the canonical `typehtml-form/2` decoder for a particular action. With no
action ID, the type describes input accepted by any declared action. This also
works with the `formContract` export from a generated `form-definition.ts`.

```ts
import { bindContractAction, type DecodedContractInput } from '@0disoft/typehtml/v1';
import { formContract } from './generated/form-definition.ts';

type Decoded = DecodedContractInput<typeof formContract, 'save'>;

// This example assumes a declared output and a required string field named title.
const save = bindContractAction(formContract, 'save', {
  validateDecoded(input: Decoded) {
    const title = input.title.trim();
    return title === ''
      ? { issues: [{ path: ['title'], message: 'Enter a title.' }] }
      : { value: { title } };
  },
});
```

The decoded type covers string and integer fields, booleans, repeated fields,
dotted object paths and keyed collections. Absent optional scalars may be
omitted. Booleans, repeated fields and collections follow their decoder
defaults. Widened declarations, uploads and explicitly indexed paths yield
`unknown`; narrow those inputs with an application validator. Literal values
are inferred without claiming that numeric bounds or regexes are TypeScript types.

Choose either the existing `input` Standard Schema validator or
`validateDecoded`. The callback runs only after successful decoding through
the bound handler or `validateSchemaFormInput`, under the same validation
timeout and cancellation rules. Use `SchemaFormInput<typeof save>` for the
result after the callback's transformation, which the action receives.

## Infer files in a decoded validator

For a canonical contract with literal upload declarations, import
`DecodedContractInputWithUploads` from `@0disoft/typehtml` or
`@0disoft/typehtml/fetch`. The same type is inferred in the callback
when you set `inferUploads: true`.

```ts
import { bindContractAction, defineFormContract, type DecodedContractInputWithUploads } from '@0disoft/typehtml/v1';

const purchase = defineFormContract({
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit',
  actions: { submit: { path: '/purchase', label: 'Submit', output: {
    type: 'object', additionalProperties: false, required: ['receipt'],
    properties: { receipt: { type: 'string' } },
  } } },
  fields: { 'order.title': { type: 'string', required: true } },
  uploads: { 'order.quotes': { multiple: true, minFiles: 2 }, cover: {} },
  multipart: {},
});
type Purchase = DecodedContractInputWithUploads<typeof purchase, 'submit'>;
const submit = bindContractAction(purchase, 'submit', {
  inferUploads: true,
  validateDecoded(input) {
    const title = input.order.title.trim();
    if (!title) return { issues: [{ path: ['order', 'title'], message: 'Enter a title' }] };
    return { value: { title, quotes: input.order.quotes, cover: input.cover } };
  },
});
```

The first two entries of `quotes` are guaranteed even with
`noUncheckedIndexedAccess`. Required single files and single files with
`minFiles: 1` are present. An optional single file can be absent. Multiple
fields always produce readonly arrays, with at least one entry when required.
The type models minimum counts and leaves maximum enforcement to the decoder.
Dotted file names share nested objects with ordinary fields. Action-specific
field and row requirements still apply.

Widened upload maps, dynamic cardinality and indexed paths fall back to
`unknown`. Without the option, the callback and `DecodedContractInput`
keep their existing behavior. Use the option only with `validateDecoded`.
The [upload lifetime rules](UPLOADS.md) still apply. Read or persist files
during the authorized operation and finish before the response.

## Require files for specific actions

Declare file slots once. Leave a file optional in the shared declaration
when drafts can omit it.

```ts
const purchase = defineFormContract({
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit',
  fields: {}, multipart: { maxFiles: 4 },
  uploads: { quotation: {}, attachments: { multiple: true, maxFiles: 3 } },
  actions: {
    draft: { path: '/purchase', label: 'Save draft', output: 'opaque' },
    submit: { path: '/purchase', label: 'Submit', output: 'opaque',
      validation: { requiredUploads: ['quotation'], minFiles: { attachments: 2 } } },
  },
});
```

The router reads the request once using the shared multipart limits.
After action selection, missing required files or too few selected files
produce a 422 before the application's validator runs. A draft still
respects the shared file limits. Supply an output validator for each opaque
action when binding it.

Use distinct, declared names in `requiredUploads`. A required slot needs
at least one file. Each `minFiles` value must be an integer between the
shared minimum count and the slot maximum. Zero cannot remove a shared
required flag. The sum of effective minima must fit the multipart file
limit. Allow room for protocol fields and other controls in the part and
entry budgets.

With `inferUploads: true`, the submit callback receives a definite
`quotation` and at least two entries in `attachments`. Drafts retain the
optional file and a possibly empty list. These guarantees depend on literal
action declarations.

The shared file control gets HTML `required` only when every action running
browser validation requires the file. If all buttons skip browser validation,
the primary attributes remain. Use `formNoValidate` on a draft button only
if you want it to skip all browser constraints. HTML cannot enforce a minimum
of two files. Doctor uses the selected action's projection and reports
conditional supply when the snapshot cannot prove the count.

## Declare validation for each action

Keep a field optional in the shared declaration when one action may submit
without it. An action's `validation.requiredFields` adds presence requirements
for the listed fixed fields and requires a nonempty value for listed strings.
An action's `validation.minRows` overrides the shared minimum for each listed
collection. Counts are inclusive from zero through the collection's existing
maximum. `validation.requiredRowFields` maps collection names to exact member
names. It requires each listed member in every submitted row and applies the
same nonempty rule to strings. Use `minRows` to require a row to exist.

```ts
const contract = defineFormContract({
  format: 'typehtml-form/2',
  formId: 'purchase',
  primaryActionId: 'send',
  fields: { reason: { type: 'string', maxLength: 180 } },
  collections: {
    items: {
      minItems: 1, maxItems: 10, rowKey: 'id',
      fields: {
        id: { type: 'string', required: true, minLength: 1, maxLength: 64 },
        description: { type: 'string', maxLength: 180 },
      },
    },
  },
  actions: {
    preview: { path: '/purchase', label: 'Preview', formNoValidate: true,
      output: 'opaque', validation: { minRows: { items: 0 } } },
    send: { path: '/purchase', label: 'Send request',
      output: 'opaque', validation: { requiredFields: ['reason'], requiredRowFields: { items: ['description'] } } },
  },
});
```

Here the preview accepts a blank or missing reason and item description, and
can submit zero rows. Sending requires a nonempty reason and description for
each row and inherits the one-row minimum. Both actions
still validate any supplied values and rows. Existing shared required fields,
codecs, row identity, maximum counts and request limits apply to both actions.
Use the action-specific `validateDecoded` callback or an input schema that
accepts the selected action's decoded shape. Literal fixed and row member
lists refine the decoded type. A dynamically assembled list can enforce additional fields at
runtime, while its type retains the guarantees of the shared declaration.
Row minima remain runtime bounds on ordinary arrays.

The shared native view renders non-file field attributes from the primary action.
`formNoValidate` on Preview lets it submit that form even when the primary
action's browser constraints are unmet. The server selects and validates the
action for both a native POST and a structured submission. Regenerate after
editing the contract and use `typehtml compare --action send --format v6` with
the baseline and candidate manifests to replay the selected action's declared
URL-encoded inputs.
For structured feedback, allowlist a row field as `items[].description` in
`structuredSubmission.fields`. Returned errors identify the row by its stable
key and still point to the same control after a reorder.
Capture fresh evidence for changed actions before reusing it as a release gate.

## Run a canonical form in a Fetch runtime

Import server functions from `@0disoft/typehtml/fetch`. Generate the Fetch
module from the same `typehtml-form/2` contract used by Node, Bun and Doctor.

```sh
typehtml generate --form form.json --out-dir generated --with-fetch
typehtml generate --form form.json --out-dir generated --with-fetch --check
```

`form-definition.fetch.ts` exports a promise for the typed contract. Await it
once in the server module to retain action IDs and inferred inputs. The same
command still writes the existing Node/Bun module and Doctor projections.
Set `"withFetch": true` in the matching `verify.json` generation entry so
verification also checks the Fetch module.

```ts
import { bindContractAction, createContractFormRouter } from '@0disoft/typehtml/fetch';
import { formContract } from './generated/form-definition.fetch.js';
import { authenticate, csrfToken, save } from './application.js';

const contract = await formContract;
const send = bindContractAction(contract, 'send', {
  validateDecoded: value => ({ value }),
});
const handle = createContractFormRouter(contract, {
  allowedOrigins: ['https://forms.example'],
  authenticate,
  csrfToken,
}, action => ({
  send: action(send, {
    authorize: ({ principal }) => principal.canSubmit,
    execute: ({ input, principal, request }) => save(input, principal, request.signal),
    project: receipt => ({ receipt }),
    success: () => ({ location: '/thanks' }),
    structuredSubmission: {},
  }),
}));

export default { fetch: handle };
```

This example uses a single `send` action with a declared receipt output.
With multiple actions, bind and configure all declared actions. The
router accepts URL-encoded canonical POSTs, including native and structured
responses, action-specific validation and keyed rows. Supply a host-owned
session and CSRF token or a `verifyCsrf` hook for your token scheme. The
default synchronizer comparison uses Web Crypto. Bound any external work
as appropriate for the runtime and pass `request.signal` to it.

For a handwritten TypeScript declaration, use `await defineFormContract(declaration)`.
For JSON supplied at runtime by the host, use `await parseFormContract(bytesOrText)`.
All three paths compute the same canonical digests for the same declaration.

For multipart uploads, declare `multipart` and `uploads` on the canonical
contract and pass `uploadStore` to the Fetch router. The host supplies a
private `TemporaryUploadStore` and can copy files to durable storage during
authorized execution. [Request-owned uploads](UPLOADS.md#fetch-runtimes)

### Idempotent Fetch actions

Declare `protocol: { requestKey: 'required' }` in the contract and send the
same hidden `_bc_request` value on retries. Generate it once per operation
with `createIdempotencyKey()` from `@0disoft/typehtml/fetch`. In the router
configuration, opt in only on actions that need replay. For example, given
a bound save action, authenticated principals and a host-supplied store:

```ts
import type { IdempotencyStore } from '@0disoft/typehtml/fetch';

// Inside the configure callback, with store: IdempotencyStore
const save = prepare(boundSave, {
  authorize: ({ principal, input }) => canSave(principal, input),
  idempotency: {
    store,
    principalScope: principal => JSON.stringify([principal.tenantId, principal.id]),
  },
  execute: ({ input, signal }) => saveReceipt(input, signal),
  project: receipt => receipt,
  success: receipt => ({ location: '/receipt/' + receipt.id }),
});
```

The router rechecks authorization before any claim or replay. Use bounded
JSON receipts. The Fetch `idempotencyDigest` returns a Promise using Web
Crypto and matches the synchronous root export. Actions with upload slots
require `identifyInput`. Compute a trusted content digest during validation
and return it with every other effect-relevant field from this synchronous
selector. File names alone do not establish content identity.

Use a shared atomic store for production. The in-memory implementation is
for local testing only. A crash between an external effect and completion
can leave a blocked key requiring reconciliation. See [idempotency](#optional-idempotency)
for the store contract and Bun SQLite atomic alternative.

### Check a store implementation

```ts
import { verifyIdempotencyStore } from '@0disoft/typehtml/testing/idempotency';
import { idempotencyDigest } from '@0disoft/typehtml/fetch';

const report = await verifyIdempotencyStore(disposableStore, { digest: idempotencyDigest });
console.log(report.checks);
```

Also exported by `@0disoft/typehtml/testing` for Node and Bun. The probe writes
synthetic records under fresh scopes, including pending and unknown keys.
Use an isolated test database. It advances the supplied claim clock without
sleeping and throws on the first failed check. Passing these checks does
not establish durability across crashes or consistency across replicas.

## Define a Standard Schema form

`fields` is the explicit URL-encoded transport allowlist and codec profile. `input` validates the decoded object and may transform it; business hooks receive the validator's output type. `output` validates the explicitly projected public result. Unknown request keys are rejected before a validator can silently strip them.

When the output schema transforms data, `project` returns its input type (`InferStandardInput<typeof outputSchema>`), while `success` receives its validated, transformed output type. These types may differ. A cancellation observed before authorization or before business execution prevents a new effect from starting; an effect already running is not retried or rolled back by the generic boundary.

```ts
// profile-form.ts
import { z } from 'zod';
import {
  createSchemaFormHandler, defineSchemaForm,
  type SchemaFormInput, type SchemaFormOutput,
} from '@0disoft/typehtml/v1';
import { sessions, maySaveProfile, saveProfile } from './host.js';

export const profileForm = defineSchemaForm({
  id: 'profile.save',
  path: '/profile',
  fields: {
    'user.name': { type: 'string', minLength: 1, maxLength: 80, required: true },
    tags: { type: 'array', items: { type: 'string', enum: ['news', 'updates'] }, maxItems: 4 },
    notify: { type: 'boolean' },
    'items[0].quantity': { type: 'integer', minimum: 1, maximum: 10, required: true },
    note: { type: 'string', maxLength: 500, control: 'textarea' },
  },
  input: z.object({
    user: z.object({ name: z.string().min(1).transform((name) => name.toUpperCase()) }),
    tags: z.array(z.enum(['news', 'updates'])),
    notify: z.boolean(),
    items: z.array(z.object({ quantity: z.number().int().min(1).max(10) })),
    note: z.string().optional(),
  }),
  output: z.object({ profileId: z.string() }),
  limits: { maxEntries: 64, maxKeyBytes: 128, maxValueBytes: 4096 },
  validationTimeoutMs: 10_000,
});

export type ProfileInput = SchemaFormInput<typeof profileForm>;
export type ProfileOutput = SchemaFormOutput<typeof profileForm>;

export const handleProfile = createSchemaFormHandler(profileForm, {
  allowedOrigins: ['https://app.example'],
  authenticate: (request) => sessions.authenticate(request),
  csrfToken: ({ principal }) => principal.csrfToken,
  authorize: ({ principal, input }) => maySaveProfile(principal.userId, input),
  execute: ({ principal, input, request }) => saveProfile(principal.userId, input, request.signal),
  project: (saved) => ({ profileId: saved.publicId }),
  success: ({ profileId }) => ({ location: `/profiles/${encodeURIComponent(profileId)}` }),
  errors: {
    locale: 'ko', title: '입력을 확인해 주세요', summaryTitle: '수정할 항목', submitLabel: '다시 제출',
    messages: { REQUIRED: '필수 항목입니다.', MAXIMUM: '허용된 최댓값을 초과했습니다.' },
  },
});
```

`host.js` is application code: `sessions.authenticate` returns a principal object with `userId` and `csrfToken`, or `null`; `maySaveProfile` returns a boolean; `saveProfile` returns a record containing `publicId`. No sample authentication bypass is installed by TypeHTML. Serve the initial form and redirected GET page in your application. Use your actual public origin in both the handler and Node adapter configuration.

The shared handler keeps the existing order: route/method/query/Accept and transport header checks, origin checks, authentication, optional rate limiting, bounded body parsing, CSRF verification, input validation, authorization, execution, public projection/output validation, redirect. Authentication failure is 401; authorization denial remains 404; malformed transport or unknown fields are 400; ordinary invalid input is 422. Business execution is never retried implicitly.

### Transport values and names

| Declaration | Decoded value and submission rules |
| --- | --- |
| `type: 'string'` | One unchanged string; empty strings remain empty. Optional absent strings remain absent. `required` requires presence; `minLength: 1` also rejects an empty value. |
| `type: 'integer'` | One safe integer in canonical decimal syntax. Decimal points, exponents, leading zeroes, and negative zero are rejected. Optional absent integers remain absent. |
| `type: 'boolean'` | `trueValue` defaults to `on`; missing input becomes `false`. An explicit `falseValue` may map another token to `false`. Other tokens are invalid. `required: true` separately requires a submitted entry. |
| `type: 'array'` | Repeated occurrences of that exact declared name become an ordered array. Duplicates remain duplicates. No occurrences become `[]`; `minItems` still applies. `required: true` separately requires at least one submitted entry. |
| `'user.name'` | A fixed, explicitly declared nested object path. |
| `'items[0].quantity'` | A fixed, explicitly declared indexed path. Indexes must be contiguous from zero in the resulting value. |

Only declared array names permit repeated entries. Scalar, CSRF, and request-key duplicates are rejected. For example, `tags=b&tags=a&tags=b` remains `['b', 'a', 'b']`; TypeHTML does not sort or deduplicate it. A browser multiple-select submits options in document order, not click order. Use repeated controls when order or repeated equal values matter.

Paths are limited to 16 segments, indexes `0` through `1023`, and 1024 declared fields. Overlapping declarations such as `a` and `a.b`, mixed containers such as `a[0]` and `a.b`, noncanonical indexes such as `[01]`, and prototype-related segments are rejected. Request keys never invent new paths or indexes. Sparse indexed results produce a `SPARSE_ARRAY` issue. Transport byte, key-length, entry-count, and timeout limits continue to apply; increase an explicit limit when a legitimate form needs more entries or longer nested names.

Boolean profile controls are checkbox-based. To model a radio/select with textual choices, use a string or integer `enum`. String/integer `control` hints support text, textarea, select, radio, and checkbox; scalar radio/checkbox props require an explicit submitted option value. Opt-in files use separate `uploads` declarations and explicit `multipart` limits; see [uploads](UPLOADS.md).

### Bounded object rows and stable UI identity

Use the optional `collections` sidecar for variable-length arrays of object rows. Existing `fields` declarations and fixed indexed paths keep their meaning. Collection-only forms may declare `fields: {}`.

```ts
import {
  appendCollectionRow, createCollectionRows, createFormHelpers, defineSchemaForm,
  moveCollectionRow, removeCollectionRow,
} from '@0disoft/typehtml/v1';
import { z } from 'zod';

const orderForm = defineSchemaForm({
  id: 'order.edit', path: '/orders', fields: {},
  collections: {
    items: {
      minItems: 1, maxItems: 20, rowKey: 'rowId',
      fields: {
        rowId: { type: 'string', required: true, minLength: 1, maxLength: 64 },
        quantity: { type: 'integer', required: true, minimum: 1 },
        selected: { type: 'boolean' },
        tags: { type: 'array', items: { type: 'string' }, maxItems: 4 },
      },
    },
  },
  input: z.object({ items: z.array(z.object({ rowId: z.string(), quantity: z.number(), selected: z.boolean(), tags: z.array(z.string()) })) }),
  output: z.object({ saved: z.boolean() }),
});
const helpers = createFormHelpers(orderForm);
const rows = createCollectionRows([{ key: 'draft-a', value: { quantity: 1 } }], 20);
const added = appendCollectionRow(rows, { key: 'draft-b', value: { quantity: 2 } }, 20);
const reordered = moveCollectionRow(added, 'draft-b', 0);
const removed = removeCollectionRow(reordered, 'draft-a');
const row = helpers.row('items', 0, removed[0]!.key);
row.rowKey();             // Hidden rowId props; include exactly once per submitted row.
row.field('quantity');    // name: items[0].quantity; ID follows the stable row key.
row.name('selected');     // Typed native/JSX binding; unknown members are rejected.
```

Pass these immutable results to your framework's existing state mechanism and render them with its normal keyed-list API. TypeHTML generates no random identity and introduces no reactive state. The application supplies a stable, unique key; add/remove/reorder helpers return new frozen arrays and row wrappers without changing or freezing the caller's values. Indexes determine wire order and must be reassigned from zero after removal or reorder. Keys remain ordinary untrusted input, are included in the decoded object, and never grant access to database records.

Every submitted member activates its row, including an unchecked-independent member such as `tags`. Active rows must include the required key and required members, use contiguous indexes, and have unique keys within that collection. Missing checkbox and repeated members become `false` and `[]` only in active rows; unused capacity does not create phantom rows. An entirely absent optional collection becomes `[]`. Duplicate scalar keys, undeclared members, noncanonical indexes, out-of-range indexes, and prototype paths remain rejected. Member errors retain their exact wire paths; the default 422 page renders active rows only and preserves repeated-value order. Unique valid submitted keys keep labels, controls, and error links stable across reorder; invalid or duplicate keys use distinct index-based IDs.

`maxItems` is mandatory, finite, and at most 1024. Compilation is bounded by `fixed fields + sum(max(1, maxItems) × member fields) <= 1024`; a zero-capacity collection still reserves its domain for overlap checks. Collection paths may contain fixed object segments, and members may use existing fixed nested paths, but collections cannot nest inside collection rows. Collection domains cannot overlap fixed fields or other collection domains. The existing depth, entry, key-byte, value-byte, body-byte, and deadline limits still apply. The legacy scalar Doctor projection explicitly rejects collections; the normalized transport IR exposes their exact bounded allowlist without invoking application validators.

### Validation boundaries and cancellation

`validateStandard(schema, value, { signal, timeoutMs, libraryOptions })` can also be called directly. It validates an isolated structured clone, supports synchronous and asynchronous Standard Schema v1 implementations, and returns a standard success or issue result. `InferStandardInput`, `InferStandardOutput`, and `StandardSchemaV1` are exported types. `standardIssuesToInputIssues` maps vendor issue paths to native issue names; schema form handlers additionally map array-element issues to the declared repeated field.

The default validation timeout is 30 seconds. Original thrown errors and exact abort reasons propagate from the direct helper; `StandardValidationTimeoutError` identifies an expired deadline. The HTTP handler turns unexpected errors into its generic 500 response and supplies the original error to `onError`. A timeout stops awaiting a vendor result; it cannot interrupt blocking JavaScript or force an uncooperative validator to stop its own I/O. Host validators should bound external calls themselves.

`prepareFields`, `fieldPath`, `decodeFormFields`, and `FIELD_LIMITS` are lower-level profile/codec helpers. Prepare trusted configuration before decoding directly. Direct codec validation does not perform authentication, CSRF, origin checks, or business authorization.

## HTML attributes and error state

Use `getFormProps(form)` with either form definition. Use `getFieldProps(flatFormOrObjectSchema, name, options)` for the original scalar profile, or `getSchemaFieldProps(schemaForm, name, options)` for the richer profile. These return plain attribute values. `renderAttributes` escapes values for quoted HTML attributes and rejects event-handler attribute names; framework renderers should receive plain props through their own attribute conventions.

```ts
import {
  createFormState, csrfField, escapeHtml, getFormProps, getSchemaFieldProps,
  getOptionProps, renderAttributes, renderErrorSummary, renderFieldErrors,
} from '@0disoft/typehtml/v1';
import { profileForm } from './profile-form.js';

const state = createFormState(
  { 'user.name': 'Ada', tags: ['news'] },
  [{ field: 'user.name', code: 'CUSTOM', message: 'Choose a different name' }],
  { locale: 'en' },
);
const name = getSchemaFieldProps(profileForm, 'user.name', { state });
const tags = getSchemaFieldProps(profileForm, 'tags', { state, control: 'select' });
const nameHtml = `<input${renderAttributes(name)}>${renderFieldErrors(state, 'user.name')}`;
const tagsHtml = `<select${renderAttributes(tags)}>${['news', 'updates'].map((value) =>
  `<option${renderAttributes(getOptionProps(value, state.rawValues.tags))}>${escapeHtml(value)}</option>`
).join('')}</select>`;
// Include the other required controls from profileForm in the complete application form.
```

`createFormState` snapshots raw strings/arrays and localized messages. `FormMessages` supports strings or functions keyed by issue code; `message(issue)` can provide a custom resolver. Setting `locale` supplies language metadata; it does not translate vendor messages automatically. Vendor issues use code `SCHEMA`, so translate them with a vendor-aware resolver when appropriate. `formFieldId(name)` returns the stable default ID used by props and error links. If you provide custom IDs, pass the matching error ID to `renderFieldErrors` and a `fieldId` resolver to `renderErrorSummary`.

`getOptionProps` provides option selection; checkbox/radio props use `optionValue` and expose `checked`. Errors supply `aria-invalid` and `aria-describedby`. Textarea contents must be escaped as text between the tags, rather than serialized as a `value` attribute. React users should translate HTML attribute spellings such as `class`, `inputmode`, and `minlength` to the framework's expected prop conventions.

HTML hints remain subordinate to server validation. Contract string lengths count Unicode code points while browser lengths count UTF-16 units: generated `maxlength` is a conservative upper bound, and supported text inputs also receive a code-point length pattern. Textareas have no native pattern. Canonical integer text controls use `inputmode` and `pattern`; `control: 'number'` additionally exposes numeric `min`, `max`, and `step` for the original scalar helper, but the server still rejects noncanonical decimal syntax. Arbitrary vendor refinements and arbitrary field regexes are not converted into equivalent HTML constraints.

The default invalid renderer already preserves escaped raw values and field errors. Rich-form fallback rendering uses repeated text controls for arrays so a 422 round trip preserves their order and duplicates. It avoids inserting empty optional scalar fields that were absent. Explicit boolean false tokens remain representable after failure. Use a custom `invalid` hook to render your application's original layout and controls. `renderSchemaFormErrors(form, raw, issues, csrfToken, options, requestKey?)` is the public complete-page fallback; `createFormState`, `renderErrorSummary`, and `renderFieldErrors` support host-owned UI fragments.

## Submit one form to fixed POST endpoints

Pass alternative form definitions to the native renderer. Each button uses
its target definition's path and encoding. The primary button stays first for
implicit submission.

```ts
renderNativeForm(saveForm, csrfToken, {
  submitLabel: 'Save',
  additionalActions: [{ form: draftForm, label: 'Save draft' }],
});
```

Register a separate handler for each fixed path. Each handler applies its own
authentication, authorization, CSRF policy, validation, and limits. Share a form
only when all targets accept the same CSRF token and request-key field policy.
Use a shared view to keep the same layout and controls on the initial and 422 pages.

```ts
const view = defineNativeFormView(saveForm, {
  submitLabel: 'Save',
  additionalActions: [{ form: draftForm, label: 'Save draft' }],
  summaryAutofocus: true,
});

const initialPage = view.render(csrfToken);
const save = createSchemaFormHandler(saveForm, { ...saveHooks, errors: { view } });
const draft = createSchemaFormHandler(draftForm, { ...draftHooks, errors: { view } });
```

Both handlers should accept the fields rendered by the shared view. The view
owns the field layout and submit buttons. An optional `document` function wraps
the rendered markup for both states. Pass `requestKey` to the initial render
when the handlers require it. The default invalid renderer carries the submitted
request key forward. Applications can continue using a custom `invalid` callback,
which takes precedence over the shared view.

For Doctor, generate and include both projections under `inputs`. Set
`actionId` to the primary declaration and `additionalActionIds` to the
alternative IDs in the same document binding. `enumerate-native` verifies
each selected submitter and flags declared paths without a native POST.
`implicit-only` follows the first native submitter in document order.

Use `defineNativeFormActions` when the same action list drives a view and a
Doctor capture. Pass `viewOptions` to the native view and use `binding` in the
selected state's `bindings`. The helper uses the primary action ID as the
rendered form ID and enumerates its native actions in Doctor.

```ts
const actions = defineNativeFormActions(checkout, {
  additionalActions: [{ form: saveDraft, label: 'Save draft', formNoValidate: true }],
});
const view = defineNativeFormView(checkout, { ...actions.viewOptions, submitLabel: 'Place order' });
const selection = {
  id: 'checkout-initial',
  url: 'https://shop.example/checkout',
  expectedStatus: 200,
  bindings: [actions.binding],
};
```

Import both helpers from `@0disoft/typehtml`. Register the handlers for each
fixed POST path and include those actions' generated projections in the
Doctor configuration.

## Framework bridges

To verify the packed package against real Next.js and SvelteKit Node production
builds, run `bun run pack` and `bun run framework:smoke:production`. The fixtures
exercise native validation, fixed POST endpoints, redirects, and temporary
upload cleanup. Dependencies are installed into disposable projects.

Each bridge forwards the native Request/Response boundary. The TypeHTML form path must equal the exposed POST path. These helpers do not generate routes, read an already-parsed body object, translate native responses into framework-specific action data, or start a server. The snippets below use `handleProfile` from the first example.

### Hono

```ts
import { Hono } from 'hono';
import { toHono } from '@0disoft/typehtml/adapters/web';
import { handleProfile } from './profile-form.js';
const app = new Hono();
app.post('/profile', toHono(handleProfile));
export default app;
```

### Astro endpoint

```ts
// src/pages/profile.ts — requires an Astro server deployment.
import { toAstro } from '@0disoft/typehtml/adapters/web';
import { handleProfile } from '../../profile-form.js';
export const prerender = false;
export const POST = toAstro(handleProfile);
```

This is a native API endpoint, not an Astro Actions registration. The host still configures its Astro server adapter and GET page.

### React Router action

```ts
// Resource route for /profile: export no default UI component.
import { toReactRouter } from '@0disoft/typehtml/adapters/web';
import { handleProfile } from './profile-form.js';
export const action = toReactRouter(handleProfile);
```

Use a [resource route](https://reactrouter.com/how-to/resource-routes) without a default UI component and a native form targeting `/profile` for the complete HTML/303 flow. A UI route's action may be processed as action data rather than directly serving the HTML body. Client-enhanced submission helpers that expect framework action data require application-specific handling of the returned HTML Response.

### SvelteKit endpoint

```ts
// src/routes/profile/+server.ts
import { toSvelteKit } from '@0disoft/typehtml/adapters/web';
import { handleProfile } from '../../../profile-form.js';
export const POST = toSvelteKit(handleProfile);
```

Use a dedicated POST endpoint and a native form action. This adapter is **not** a `+page.server.ts` form action and does not return SvelteKit `ActionResult`/`fail` data. Do not apply `use:enhance` expecting its action protocol. A separate GET page, for example `/profile/edit`, avoids ambiguity with page actions at the POST endpoint path.

### Next.js App Router

In a Route Handler that uses the Node.js runtime, forward the original Web `Request` directly. The boundary reads the request body itself, including bounded multipart data. Use your configured origin and application hooks when constructing `submitProfile`.

```ts
// app/profile/route.ts
import { submitProfile } from '../../lib/profile.js';

export const runtime = 'nodejs';
export const POST = (request: Request) => submitProfile(request);
```

Set the native form's `method` to `post` and `action` to `/profile`. Add `enctype="multipart/form-data"` only for a TypeHTML form with multipart explicitly enabled. The Route Handler returns the boundary's response directly, including HTML status 422 or the status 303 redirect.

### Node and Express

```ts
import { createServer } from 'node:http';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';
import { handleProfile } from './profile-form.js';
const listener = toNodeListener(handleProfile, { origin: 'https://app.example' });
// Attach listener to your application's server/routing setup; it does not start a server.
const server = createServer(listener);
```

```ts
import express from 'express';
import { toExpress } from '@0disoft/typehtml/adapters/node';
import { handleProfile } from './profile-form.js';
const app = express();
app.post('/profile', toExpress(handleProfile, { origin: 'https://app.example' }));
// Register body-consuming middleware after the TypeHTML route.
app.use(express.urlencoded({ extended: false }));
```

The Node bridge requires the untouched raw request stream and rejects consumed or text-decoded bodies with `RAW_BODY_REQUIRED`. Never parse the body first and reconstruct a Request: that loses duplicate-key and wire-encoding evidence. `origin` is the canonical public origin; Host and forwarded proxy headers do not select it. The adapter propagates client disconnects to the Request signal, handles response backpressure and cookies, and has a configurable `responseTimeoutMs` (30 seconds by default). That timeout bounds response streaming, not application business execution.

### Fastify

```ts
import Fastify from 'fastify';
import { createFastifyRoute } from '@0disoft/typehtml/adapters/node';
import { handleProfile } from './profile-form.js';
const app = Fastify();
app.route(createFastifyRoute('/profile', handleProfile, { origin: 'https://app.example' }));
```

The factory returns a POST route whose `onRequest` hook hijacks the reply before content-type parsing consumes the stream. Do not replace it with an ordinary handler using `request.body`, and do not install an earlier hook that consumes this route's raw body. The host owns server start/stop, TLS, proxy configuration, and request execution deadlines.

## Optional signed CSRF and rate limiting

Existing synchronizer-token behavior remains the default. Origin/Referer and Fetch Metadata checks remain active; an explicitly same-site but cross-origin request is not equivalent to same-origin.

```ts
import { createSignedCsrf, InMemoryRateLimiter, createSchemaFormHandler } from '@0disoft/typehtml/v1';
import { profileForm } from './profile-form.js';
import { loadCsrfSigningKey, sessions, maySaveProfile, saveProfile } from './host.js';

const csrf = createSignedCsrf({ secret: loadCsrfSigningKey(), ttlMs: 3_600_000 });
const limiter = new InMemoryRateLimiter({ limit: 30, windowMs: 60_000, maxKeys: 10_000 });

const handler = createSchemaFormHandler(profileForm, {
  allowedOrigins: ['https://app.example'],
  authenticate: (request) => sessions.authenticate(request),
  csrfToken: ({ principal }) => csrf.issue(principal.sessionId),
  verifyCsrf: ({ token, principal }) => csrf.verify(token, principal.sessionId),
  rateLimit: ({ principal, request }) => limiter.consume(`profile.save:${principal.userId}`, request.signal),
  rateLimitTimeoutMs: 2000,
  authorize: ({ principal, input }) => maySaveProfile(principal.userId, input),
  execute: ({ principal, input, request }) => saveProfile(principal.userId, input, request.signal),
  project: (saved) => ({ profileId: saved.publicId }),
  success: ({ profileId }) => ({ location: `/profiles/${encodeURIComponent(profileId)}` }),
});
```

The host loads a persistent secret containing at least 32 bytes and owns session cookies, key rotation, and authentication. Issue a token for the authenticated session when rendering the initial form and emit it with `csrfField(token)`. `verifyCsrf` validates the submitted token; `csrfToken` issues a token available to invalid renderers. Token expiry uses `now >= expiresAt`; tokens are session-bound but not single-use. `createSignedCsrf` also exposes `assert` and injectable clock/random sources for testing.

`RequestRateLimiter.consume(key, signal?)` is the shared-store interface. Its implementation must consume atomically across replicas. `InMemoryRateLimiter` is bounded and process-local; it does not implement a distributed limit. The handler bounds the optional rate-limit hook, returns 429 with `Retry-After` on denial, and fails closed with 503 when the limiter fails or times out. No rate-limit store is selected unless you opt in.

Outside a form handler, use `consumeRateLimit(limiter, key, { signal, timeoutMs })` for a validated decision or `assertRateLimit(limiter, key, signal?, { timeoutMs })` to throw on denial. `RateLimitError` carries 429 and retry delay; `RateLimitUnavailableError` carries 503 and preserves the failure cause. Neither helper retries writes to a limiter.

## Optional idempotency

Add `protocol: { requestKey: 'required' }` to either form definition when the action requires `_bc_request`. This declares the transport requirement, preserves it in generated scalar profiles, and exposes the key as `context.requestKey`. A handler cannot disable a declared key. The older-style `acceptRequestKey: true` handler option also opts in at runtime, but a definition-level declaration keeps Doctor's protocol projection aligned.

```ts
import { createIdempotencyKey, idempotencyField } from '@0disoft/typehtml/v1';
const requestKey = createIdempotencyKey();
const hiddenHtml = idempotencyField(requestKey);
// Render hiddenHtml once on the initial form; reuse this same key after validation failure.
```

`idempotencyField` escapes one hidden `_bc_request` input. With no argument it generates a new key; do not call that no-argument form when redrawing an existing submission. Keys contain 16–128 base64url characters. Both default invalid renderers preserve the submitted key in 422 HTML. Custom invalid renderers must preserve `context.requestKey` themselves. Adding a key alone does not enable storage or replay.

```ts
import {
  executeIdempotent, idempotencyDigest, InMemoryIdempotencyStore, FormHttpError,
  type FormContext,
} from '@0disoft/typehtml/v1';
import type { ProfileInput } from './profile-form.js';
import { maySaveProfile, savePublicReceipt } from './host.js';

// Development only. Inject a durable shared IdempotencyStore for production effects.
const replayStore = new InMemoryIdempotencyStore({ maxRecords: 10_000 });

// Use as the execute hook for a form declaring protocol.requestKey = 'required'.
async function saveOnce({ input, principal, request, requestKey }: FormContext<ProfileInput, { userId: string }>) {
  if (requestKey === undefined) throw new FormHttpError(400, 'MISSING_REQUEST_KEY');
  const outcome = await executeIdempotent({
    store: replayStore,
    scope: `profile.save:v1:${principal.userId}`,
    key: requestKey,
    inputDigest: idempotencyDigest(input),
    authorize: () => maySaveProfile(principal.userId, input),
    execute: (signal) => savePublicReceipt(principal.userId, input, signal),
    signal: request.signal,
    ttlMs: 86_400_000,
    timeoutMs: 10_000,
  });
  return outcome.value;
}
```

### Compatibility with existing idempotency records

Version 1.28 keeps the synchronous `idempotencyDigest(input)` API. It returns
lowercase SHA-256 hex over the UTF-8 bytes of `encodeIdempotencyValue(input)`.
Object keys are sorted and array order is significant. The canonical action
scope remains `JSON.stringify(['typehtml-contract-action/1', formId, actionId, principalScope])`.
The request key is a separate part of the store identity. Keep the same
principal scope and input mapping when upgrading. No SQLite migration or
key rotation is required.

A mismatched digest remains a conflict even after expiration. At or after
expiry, a matching digest cannot replay or reclaim the key. Before expiry,
pending and unknown records block execution. A completed result still
requires authorization. Fetch actions use the same execution core with an asynchronous digest.

Adapt the principal type to the host session. The saved outcome must be bounded plain JSON, such as a public receipt reference, not a database connection, Date, undefined-valued object, or private user record. `encodeIdempotencyValue` supplies canonical JSON; `idempotencyDigest` hashes it; result encoding rejects cycles, holes, accessors, nonfinite numbers, negative zero, depth above 32, more than 10,000 nodes, and data above 64 KiB. `executeIdempotent` returns `{ value, replayed }` and rechecks authorization on every call, including replay. It makes at most one automatic business attempt.

`IdempotencyStore` exposes atomic `claim`, token-fenced `complete`, and `markUnknown` methods. Redis, PostgreSQL, D1, or other providers must implement the same atomic/durable contract; no ready-made adapters for those providers are bundled. A KV interface without adequate atomic coordination is insufficient. `assertIdempotencyIdentity` and `assertIdempotencyClaim` validate adapter inputs. `IdempotencyError` exposes structured 403/409/410/503 statuses and codes.

A pending, unknown, or expired key is never automatically reclaimed. TTL limits replay and is compared using `now >= expiresAt`; it does not erase the uniqueness tombstone. Conflicting input, concurrent work, uncertain completion, and expired replay are distinguishable failures. The bounded in-memory store rejects new claims at capacity and is unsuitable across restarts or replicas. A production provider must define an explicit archival/reconciliation policy rather than silently deleting blocked records.

### Replay a canonical router action

For a contract that declares request keys, opt in per action when registering
with `createContractFormRouter`. For example, bind a purchase action to the
same Bun SQLite replay store on each router instance:

```ts
import { createContractFormRouter } from '@0disoft/typehtml/v1';
import { SqliteIdempotencyStore } from '@0disoft/typehtml/sqlite/idempotency';
import { contract, purchaseForm, guards, mayPurchase, savePurchase } from './host.js';

const store = new SqliteIdempotencyStore('./app.sqlite');
const post = createContractFormRouter(contract, guards, action => ({
  buy: action(purchaseForm, {
    authorize: ({ principal, input }) => mayPurchase(principal, input),
    async execute({ principal, input, signal }) {
      return savePurchase(principal, input, signal); // a bounded JSON receipt
    },
    project: receipt => receipt,
    success: ({ receiptId }) => ({ location: '/purchase/' + receiptId }),
    idempotency: {
      store,
      principalScope: ({ tenantId, userId }) => JSON.stringify(['purchases', tenantId, userId]),
    },
  }),
}));
```

The router checks authentication, CSRF, validated input and current action
authorization on every request. It derives the storage scope from the form ID,
action ID and application-provided principal scope, and hashes the validated
input. Choose a stable principal scope that separates applications and tenants
sharing a store. For a non-JSON input, provide `identifyInput(input)` to return a
bounded JSON fingerprint containing every value that determines the effect.
For uploads, use a stable content identity when bytes affect the write.

Keep the receipt suitable for persistence and retain support for older
receipts across deployments that reuse the same scope. Replays pass the receipt
through the current projection, output validation and response logic.
Concurrent requests and a different input under the same key return
`IDEMPOTENCY_BUSY` and `IDEMPOTENCY_CONFLICT` respectively. A completed request
can replay even when the client missed the success response. The router uses
the generic claim/completion protocol, so a crash between a business write
and completion can still leave a blocked key. Use the SQLite registration
helper below when both records belong to one database.

### Register a same-database SQLite action

On Bun, call `registerSqliteAtomicAction` in the router's registration
callback for each action that needs one transaction. The host creates and
migrates its business tables.

```ts
import { createContractFormRouter } from '@0disoft/typehtml/v1';
import { registerSqliteAtomicAction, SqliteIdempotencyStore } from '@0disoft/typehtml/sqlite/idempotency';
import { contract, purchaseForm, guards } from './host.js';

const store = new SqliteIdempotencyStore('./app.sqlite');
const post = createContractFormRouter(contract, guards, action => ({
  buy: registerSqliteAtomicAction(action, purchaseForm, {
    idempotency: {
      store,
      principalScope: ({ tenantId, userId }) => JSON.stringify(['purchases', tenantId, userId]),
    },
    authorize({ principal }, db) {
      return db.query('SELECT 1 FROM purchase_permissions WHERE tenant_id = ? AND user_id = ?')
        .get(principal.tenantId, principal.userId) !== null;
    },
    execute({ principal, input }, db) {
      const row = db.query<{ receiptId: number }, [string, string]>(
        'INSERT INTO purchases (tenant_id, product) VALUES (?, ?) RETURNING id AS receiptId',
      ).get(principal.tenantId, input.product);
      if (row === null) throw new Error('purchase did not return a receipt');
      return row;
    },
    project: receipt => receipt,
    success: ({ receiptId }) => ({ location: '/purchase/' + receiptId }),
  }),
}));
```

Keep `principalScope` and `identifyInput` pure. Keep authorization read-only
and use the supplied connection for synchronous business SQL. The helper
owns the transaction and checks current permissions even on replay. The
receipt commits with the business write. The router runs projection,
output validation, and response hooks after commit.

To migrate or roll back between generic and SQLite atomic registration, keep
the database, form and action IDs, principal scope, input fingerprint and
receipt shape compatible. The helper uses the existing replay table and
leaves pending, unknown and expired keys blocked. Retries after a rolled-back
atomic write can reuse its key. Use a transactional outbox for effects such
as email or external HTTP calls.

### Durable Bun SQLite storage and atomic database writes

```ts
import { SqliteIdempotencyStore } from '@0disoft/typehtml/sqlite/idempotency';
import { idempotencyDigest } from '@0disoft/typehtml/v1';

const store = new SqliteIdempotencyStore('./app.sqlite');
// The application creates/migrates profile_updates before handling requests.
function insertProfileOnce(
  principal: { userId: string; canCreateProfile: boolean },
  input: { user: { name: string } }, key: string, signal?: AbortSignal,
) {
  return store.executeAtomic({
    scope: `profile.insert:v1:${principal.userId}`,
    key, inputDigest: idempotencyDigest(input), signal,
    authorize: (db) => {
      const permission = db.query('SELECT can_create FROM profile_permissions WHERE user_id = ?')
        .get(principal.userId) as { can_create: number } | null;
      return permission?.can_create === 1;
    },
    execute: (db) => {
      const row = db.query('INSERT INTO profile_updates (owner_id, name) VALUES (?, ?) RETURNING id')
        .get(principal.userId, input.user.name) as { id: number };
      return { profileId: String(row.id) };
    },
  });
}
// Call store.close() when the host shuts down.
```

The application creates/migrates both tables in this example. The generic `claim`/`complete` interface can use this store too. `executeAtomic` is the stronger same-database path: synchronous authorization and business SQL, the uniqueness claim, and the saved result commit in one immediate SQLite transaction. `authorize(db)` runs inside that transaction before claiming or replaying a key; keep it read-only and query current permissions through the supplied connection. Existing zero-argument authorization callbacks remain compatible. Execute business SQL through the same supplied transaction connection; callbacks must be synchronous. SQLite cannot roll back an external HTTP request, email, or payment. Use a transactional outbox and downstream idempotency for such effects. The generic asynchronous wrapper also cannot promise exactly-once behavior across a side effect and a crash before completion; it blocks uncertain keys instead of automatically retrying them.

## Static Doctor profiles for schema forms

[Standard Schema](https://standardschema.dev/schema) standardizes validation and type inference, not constraint introspection. Its [JSON Schema interface](https://standardschema.dev/json-schema) is separate. TypeHTML therefore derives HTML hints and Doctor profiles from the declared transport fields, never from hidden vendor internals.

`getSchemaFormProfile(schemaForm, { output })` returns `{ form, runtimeValidationCoverage: 'not-statically-analyzed' }` for representable flat string/integer forms. `output` is an explicitly declared public `ObjectSchema`; it is not inferred from the vendor validator. `schemaFormManifest` returns the JSON-serializable scalar manifest and retains any declared request-key protocol.

```ts
import { writeFile } from 'node:fs/promises';
import { defineSchemaForm, schemaFormManifest, getSchemaFormProfile } from '@0disoft/typehtml/v1';
import { z } from 'zod';

const feedback = defineSchemaForm({
  id: 'feedback.send', path: '/feedback',
  fields: { message: { type: 'string', minLength: 1, maxLength: 500, required: true } },
  input: z.object({ message: z.string().refine((value) => !value.includes('blocked')) }),
  output: z.object({ receiptId: z.string() }),
});
const outputProfile = {
  type: 'object', additionalProperties: false, required: ['receiptId'],
  properties: { receiptId: { type: 'string' } },
} as const;
const profile = getSchemaFormProfile(feedback, { output: outputProfile });
await writeFile('feedback.profile.json', JSON.stringify(schemaFormManifest(feedback, { output: outputProfile }), null, 2));
// profile.runtimeValidationCoverage is 'not-statically-analyzed'.
```

**Runtime submissions must still use `createSchemaFormHandler(feedback, ...)`.** Do not build a production handler from `profile.form`: that would omit the vendor's refinements and transforms. A Doctor result does not prove the example's blocked-word refinement or any output/business behavior.

Arrays, booleans, nested paths, collections, uploads and patterns outside the legacy scalar profile are explicitly rejected by `SchemaProfileUnsupportedError`; they are not silently dropped. For richer structure, use `schemaFormWireManifest` and the verified `typehtml-form-check/1` projection described in [developer tools](DEVELOPER_TOOLS.md). Opaque validators remain unknown. Doctor consumes supplied rendered HTML; it does not parse JSX/TSX/Astro source code or execute templates.

## Capture selected rendered HTML

First generate the scalar projection:

```sh
npx --no-install typehtml generate --form feedback.profile.json --out-dir generated
npx --no-install typehtml generate --form feedback.profile.json --out-dir generated --check
```

The `--check` variant writes nothing and exits 1 when artifacts are stale. Generation reads static JSON and never imports application modules.

Save this capture configuration as `capture.json`, adapting the URL, form ID, and action ID to the HTML your host actually serves:

```json
{
  "format": "typehtml-capture/1",
  "root": ".",
  "inputs": [{ "kind": "form-projection", "path": "generated/form-check.generated.json" }],
  "allowedOrigins": ["http://127.0.0.1:3000"],
  "selections": [{
    "id": "feedback-initial",
    "url": "http://127.0.0.1:3000/feedback/edit",
    "bindings": [{
      "formId": "feedback.send", "actionId": "feedback.send", "required": true,
      "submitterPolicy": "enumerate-native", "constraintMismatchSeverity": "warning"
    }]
  }],
  "timeoutMs": 10000,
  "concurrency": 4,
  "maxSnapshots": 100,
  "maxBytes": 2097152,
  "maxTotalBytes": 104857600
}
```

```sh
# Start/manage your own application separately; capture never starts it.
npx --no-install typehtml capture --config capture.json --out-dir .typehtml-snapshots
npx --no-install typehtml doctor --config .typehtml-snapshots/doctor.config.json
```

Run these commands from the project root when `root` is `.`. The output must be a new directory inside the Doctor root; its parent must exist. Capture stages artifacts and never overwrites an existing output directory. Keep captured HTML in private, ignored directories: it may contain hidden CSRF tokens, submitted values, or other application data. Select development fixtures or sanitized states for shared reports; do not commit authenticated production HTML accidentally.

CLI capture uses GET with explicit allowed origins, no redirect following, and no implicit authentication. Responses must be successful UTF-8 HTML. Defaults are 100 selected states, 4 concurrent captures, 2 MiB per document, 100 MiB total, and a 30-second per-state timeout. Byte checks also apply to streamed responses; readers/timers are cleaned up on error or cancellation. IDs are unique safe filenames; credentials in URLs are rejected.

For authenticated server-rendered states, use a host-owned renderer or injected fetch implementation programmatically:

```ts
import { collectRenderedHtml, writeRenderedCollection } from '@0disoft/typehtml/doctor';
import { renderFeedbackState } from './host-renderer.js';

const controller = new AbortController();
const collection = await collectRenderedHtml({
  allowedOrigins: ['https://app.example'],
  selections: [{
    id: 'feedback-invalid', url: 'https://app.example/feedback/edit',
    bindings: [{ formId: 'feedback.send', actionId: 'feedback.send', required: true,
      submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' }],
  }],
  signal: controller.signal,
  render: (selection, { signal }) => renderFeedbackState(selection.id, { signal }),
});
const written = await writeRenderedCollection(collection, {
  directory: '.typehtml-invalid-snapshot', root: '.',
  inputs: [{ kind: 'form-projection', path: 'generated/form-check.generated.json' }],
});
console.log(written.configPath); // Never log the captured HTML or session material.
```

The renderer can close over application-owned fixture/session data and return a string or HTML Response. A custom `fetch` can attach host-authorized credentials; TypeHTML does not discover or read them. Renderers should honor the supplied AbortSignal: a timeout bounds awaiting a callback but cannot stop uncooperative host work.

Declare every selected route/state separately. Capturing an initial and invalid form does not prove any other branch, route, dynamic script behavior, authentication state, or application's completeness. Each artifact records its SHA-256 and selected-state execution assumption. Reports retain `applicationCompleteness: 'not-evaluated'`.

## Reports, watch, and editor diagnostics

```sh
npx --no-install typehtml doctor --config doctor.config.json --format json
npx --no-install typehtml doctor --config doctor.config.json --format text
npx --no-install typehtml doctor --config doctor.config.json --format sarif > doctor.sarif
npx --no-install typehtml doctor --config doctor.config.json --format text --watch
npx --no-install typehtml lsp --config doctor.config.json
```

JSON remains the default. Text includes locations and explicit analysis status. SARIF 2.1.0 includes rule IDs, locations, stable fingerprints, coverage metadata, and execution status. Unknown findings are review results rather than confirmed defects. Upload SARIF through your chosen CI/editor integration; this package does not create GitHub workflows or publish reports automatically.

Exit codes remain 0 for the selected checks passing, 1 for confirmed blocking defects, 2 for execution/configuration failures, and 3 for incomplete required analysis or resource limits. An empty findings list is not application-wide correctness proof. Default analysis budgets remain 1000 native paths, 100,000 control visits, and 4 MiB of compact submission evidence; exceeding a budget is explicit rather than a success.

Watch mode analyzes serially, polls only selected dependencies, detects projection repairs, and stops on SIGINT/SIGTERM. It does not recursively watch a workspace or run capture again. Each rerun emits another complete report; concatenated JSON/SARIF watch output is a stream of reports, not one uploadable JSON document. Use a single non-watch run for a CI artifact. Programmatic `watchDoctor(configPath, { signal, onReport, intervalMs?, maxRuns? })` requires a host-owned cancellation signal; `runDoctor`, `formatDoctorReport`, and `doctorToSarif` also work directly.

The stdio language server publishes diagnostics for persisted selected HTML/configuration files on initialization and document open/save events. Configure an LSP client's command as `typehtml`, arguments `lsp --config <absolute-doctor-config>`. Saved-file diagnostics are the default. For full-text HTML sync, send `initializationOptions: { liveHtml: true }` during initialize. Use versioned didOpen/didChange notifications, didSave and didClose. The server also advertises definition and codeAction in this mode. Clients must respect the 1 MiB message limit. Preview diagnostics carry the document version and never count as saved evidence. JSX/Astro source, templates and inferred routes stay out of scope. `runDoctorLanguageServer(configPath, input, output)` is available for a host integration. A separate local VSIX is described in [developer tools](DEVELOPER_TOOLS.md) and included in the starter kit.

Doctor recognizes textarea, single/multiple select, radio groups, and checkboxes structurally. Required fields supplied only by optional native choices remain conditional/unknown; it does not fabricate missing-field certainty. Multiple possible submissions of a scalar remain defects, including multiple-select controls against a scalar contract. File/image controls, directionality fields, custom elements, runtime security, and unsupported constraint comparisons remain explicitly unknown/unsupported or not evaluated where appropriate.
