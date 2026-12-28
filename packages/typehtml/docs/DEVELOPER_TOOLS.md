# Developer tools

These additive `0.1.0-alpha.8` tools preserve the existing native form handler,
validation order, 422 HTML errors, and 303 success redirects. They run on Node.js
22+ and Bun 1.4+; the optional editor extension has its own installation.

## Shared contract verification

```ts
import { defineContractVerification } from '@0disoft/typehtml/testing';
import { formContract } from './generated/form-definition.ts';

const plan = defineContractVerification(formContract, {
  source: 'form.json',
  baseline: 'baselines/form.json',
  outDir: 'generated',
  comparison: { profile: 'v6', failOn: 'any-risk' },
  generation: { withFetch: true },
});
```

Use relative paths with forward slashes. The comparison defaults above
apply independently. Choose v2 through v7 and `breaking` or `any-risk`.
Omit `generation` for the default output. If enabling Fetch, also run
`generate` with `--with-fetch`. The plan describes checks without running
them or updating baselines.

- `plan.generation`, `plan.comparisons` and `plan.inputs` describe one
  generation step, one comparison per current action and its Doctor projections.
  IDs depend on the form and action IDs, so reordering actions preserves links.
- Use `plan.native(cases)` as the scenarios of a v3 `runFormSubmissionSuite`.
  Supply each scenario's `id`, `actionId`, initial capture and submission
  steps. The plan derives the target, submitter, validation mode and response
  identity. Pass `plan.inputs` to `writeFormSubmissionSuite`.
- Pass `plan.browser({ scenarios, requiredEngines: ['chromium'] })` to
  `writeContractPlaywrightEvidence` for a verify/4 config. Supply each
  scenario's `id`, `actionId` and expected redirect `location`.
  Each selection must cover every current action. Browser capture IDs
  remain stable across scenario reordering.

For a runnable example, use `typehtml init ./my-form --profile contract --with-verification-plan`.
After installing and generating, run `verify:fast` with your package manager.
It checks generated files and each baseline comparison before exercising the
handler and Doctor. Add `--with-browser` at creation to share
`verification.ts` with `verify:browser`. Review the baseline separately
when deleting an action. The plan enumerates actions in the current contract.

## Exercise an existing output consumer

Run this optional fixture in the consumer's own test or CI process. Load the
baseline and candidate with `defineFormContract`, and supply the deployed
consumer's Standard Schema parser and handler. Use synthetic, public values.

```ts
import { runFormOutputConsumerFixture } from '@0disoft/typehtml/testing';

const report = await runFormOutputConsumerFixture({
  baseline, candidate, actionId: 'submit',
  samples: [{ id: 'new-maximum', output: { amount: 401 } }],
  consumer: { schema: legacyReceiptSchema, consume: renderLegacyReceipt },
});
console.log(JSON.stringify(report));
if (report.evidence !== 'passed') process.exitCode = 1;
```

The fixture validates each sample with the candidate's declared output schema,
then runs the old parser and passes its validated value to the consumer. The
report includes both action digests, the declared differences and a status for
each sample. It omits sample values, parser issue text and exception messages.
An empty sample list, an invalid candidate sample or an opaque candidate leaves
evidence unknown unless a consumer failure was observed. A passing sample list
covers those values only. Changes and opaque outputs retain an unknown
declaration result, and existing CLI comparison gates keep their behavior.

### Require consumer evidence in CI

Run the consumer in a fresh test process before calling `typehtml verify`.
Use the same fixture options as above to write a result file.

```ts
import { writeFormOutputConsumerEvidence } from '@0disoft/typehtml/testing';

await writeFormOutputConsumerEvidence({
  baseline, candidate, actionId: 'submit',
  samples: [{ id: 'new-maximum', output: { amount: 401 } }],
  consumer: { schema: legacyReceiptSchema, consume: renderLegacyReceipt },
}, {
  root: process.cwd(), comparisonId: 'purchase-output', path: 'ci/purchase-output.json',
  sources: ['src/legacy-receipt.ts', 'test/purchase-output.ts'],
});
```

The output directory must already exist. Track the consumer's code, validator
and sample definitions, along with any transitive files or dependency lockfile
that can affect the run. Paths are relative to the verify root, with forward
slashes. The writer records action digests, source digests and sample statuses.
It saves failed runs as well as successful ones and rejects a source change
during the fixture.

Use `typehtml-verify/5` with named canonical comparisons and contract links.
The comparison ID must exist in `comparisons` and select the tested action
with `actionId`. Add one evidence entry per tested comparison.

```json
{
  "outputConsumers": [
    {
      "comparison": "purchase-output",
      "path": "ci/purchase-output.json",
      "sources": ["src/legacy-receipt.ts", "test/purchase-output.ts"],
      "requiredSamples": ["new-maximum"]
    }
  ]
}
```

`typehtml verify --config verify.json` reads the saved JSON and hashes the
configured source files. The verifier never imports the consumer. Fresh
consumer rejections and execution or validator errors fail with exit 1.
Missing or stale evidence, absent required samples and unverified candidate
samples return exit 3. Invalid evidence or configuration returns exit 2.
Use `--format text` for review and JSON for CI tooling.

The evidence covers the selected synthetic samples and explicitly tracked
sources. Produce it in a trusted test job. Passing evidence preserves static
`unknown` and does not override the comparison's `failOn` policy.
`typehtml-verify/5` can also include canonical browser evidence. Existing
`typehtml-verify/4` projects still require their browser evidence. Workspace
checkpoint reuse supports both versions.

## Check field names in TypeScript

Use `createFormHelpers` with an inline `defineForm` or `defineSchemaForm` result.
It retains literal wire names rather than inferring names from transformed
business data. Annotations that widen a form to `DefinedForm` or
`DefinedSchemaForm` also widen its known field names; keep the inferred type.
For an unnarrowed union of forms, only names common to every member are safe.
Narrow to the selected form before creating helpers to use its branch-only keys.

```ts
import { createFormHelpers, defineForm, renderAttributes } from '@0disoft/typehtml/v1';

const subscribe = defineForm({
  id: 'newsletter.subscribe', path: '/subscribe',
  input: {
    type: 'object', additionalProperties: false, required: ['email'],
    properties: { email: { type: 'string', minLength: 1, maxLength: 200 } },
  },
  output: {
    type: 'object', additionalProperties: false, required: ['id'],
    properties: { id: { type: 'string' } },
  },
});
const fields = createFormHelpers(subscribe);
const name = fields.name('email'); // literal type: 'email'
const html = `<input ${renderAttributes(fields.field('email'))}>`;
// fields.field('emali'); // TypeScript error; JavaScript callers get a TypeError.
```

`fields.form()` delegates to `getFormProps`. `fields.field(name, options?)`
delegates to the existing field-props helper, including state, ID, control, radio
option, and ARIA options. For a rich form declaring `'user.email'`, use that exact
name, even if the input validator transforms it to a domain field named
`emailAddress`. Arrays use the declared repeated name, such as `tags`, or an
explicit fixed path such as `'items[0].quantity'`.

Existing `getFieldProps` and `getSchemaFieldProps` accept dynamic strings as
before. No JSX component or template compiler is required; spread the attributes
in a compatible host renderer or escape them with `renderAttributes` for HTML.

## Test the actual request boundary

The separate `@0disoft/typehtml/testing` entry point builds standard requests and
calls your supplied handler in process. It sends no network traffic, starts no
server, and supplies no authentication or CSRF bypass.

```ts
import { createFormTestClient } from '@0disoft/typehtml/testing';
import { subscribe, handleSubscribe } from './subscribe.js';

const client = createFormTestClient(subscribe, handleSubscribe, {
  origin: 'https://app.example', // must match the handler's allowed origin
});
const response = await client.submit({
  headers: { Cookie: 'session=your-test-fixture-session' },
  csrfToken: 'your-test-fixture-token',
  entries: [['email', 'ada@example.test']],
});
if (response.status !== 303) throw new Error(await response.text());
```

`request(options)` builds a Request without submitting it. The standalone
`createFormRequest(form, options?)` does the same. The default method is POST and
default origin is `https://typehtml.test`; configure your fixture explicitly.
Options include `headers`, `method`, `signal`, `sendOrigin: false`, `csrfToken`,
and `requestKey`. Explicit headers take precedence over default headers. The
entries are ordered `[name, value]` tuples or a `URLSearchParams` and preserve
duplicates and unknown keys for negative tests. They are not a domain object
serializer: submit canonical wire strings yourself.

`rawBody` is mutually exclusive with entries and protocol-token options. For
malformed URL-encoded cases, set the intended Content-Type explicitly:

```ts
const malformed = await client.submit({
  rawBody: '_bc_csrf=fixture&email=%ZZ',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
});
```

When no Content-Type is supplied with `rawBody`, it stays absent on both Node
and Bun. The helper encodes it as UTF-8 bytes to prevent Fetch from silently
adding `text/plain` to a string body.

For multipart requests, pass `multipart: formData` in place of `entries` or
`rawBody`. TypeHTML copies the entries and optional protocol values into a
fresh body. Fetch supplies the Content-Type and boundary.

The result is the original Response. Inspect its status, headers, and HTML body;
errors are not converted into a new JSON wire format. Reading a response body
consumes it as usual. External database or mail hooks remain your test fixture's
responsibility and can execute if you supply real hooks.

### Record a submission fixture

Use `runFormSubmissionFixture` in an app-owned test. It calls the supplied
handler for the initial GET, a rejected secondary submission and a corrected
submission. It reads the secondary action, encoding, and protocol controls
from the rendered form. The fixture supplies complete synthetic business
entries and any files for both POSTs.

```ts
import { runFormSubmissionFixture, trackFixtureUploads, writeFormSubmissionFixture } from '@0disoft/typehtml/testing';

const uploads = trackFixtureUploads();
// Build the test app with uploads.store as the preview handler's uploadStore.
const app = makeTestApp({ uploadStore: uploads.store });
const bindings = [{
  formId: 'order.save', actionId: 'order.save', additionalActionIds: ['order.preview'],
  required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning',
}] as const;
const files = [{ field: 'attachment', filename: 'fixture.txt', contents: new Blob(['sample']) }];
const fixture = await runFormSubmissionFixture({
  handler: app.handle, formId: 'order.save', action: { id: 'order.preview', path: '/preview' },
  submitter: 1, uploads, redactFields: ['title'],
  initial: { id: 'order.initial', path: '/edit', bindings },
  invalid: { id: 'order.invalid', bindings, entries: [['title', 'x']], files },
  corrected: { entries: [['title', 'Corrected']], files, location: '/done' },
});
if (fixture.report.status !== 'passed') throw new Error(JSON.stringify(fixture.report));
await writeFormSubmissionFixture(fixture, {
  root: projectRoot, directory: captureDirectory, // use a new directory under projectRoot
  inputs: [
    { kind: 'form-projection', path: 'generated/form-check.generated.json' },
    { kind: 'form-projection', path: 'preview-generated/form-check.generated.json' },
  ],
});
```

`submitter` is the zero-based index among enabled native submit buttons owned by
the form. The same secondary action must be present on the GET and the 422.
The report distinguishes a wrong button target, an unexpected status, and
failed or missing temporary-file cleanup. Use a different tracker for each
concurrent fixture. The writer stores the redacted HTML, Doctor configuration
and `submission-fixture.json` in one directory. The JSON records statuses,
action identifiers, upload counts and capture digests.

### Run named submission scenarios

Use `runFormSubmissionSuite({ handler, scenarios, uploads, redactFields })`
to run several cases in one app-owned test. Each scenario starts with its own
GET and names the form, the action ID and path, and either `submitter: 'primary'`
or `submitter: 'secondary'`. Selection follows the effective native POST
target even if button order changes. Multiple eligible buttons for one target
make the scenario fail. Set `skipValidation: true` to require that the named
action skips native constraint validation.

A scenario accepts the same `initial`, `invalid`, and `corrected` objects as
the single fixture. Declare either POST or both to assert HTTP 200 → 422,
200 → 303, or 200 → 422 → 303. A corrected response must redirect to the
declared local location. Use unique scenario and capture IDs, including across
different cases in the suite. The `timeoutMs` budget applies to each scenario.
If a case sends files, pass the same tracked store instance to the handler and
suite. The suite checks that each expected upload was opened and disposed.

Use `writeFormSubmissionSuite(suite, options)` to save a passed
`typehtml-submission-fixture/2` report with the redacted HTML and Doctor
configuration. It records statuses, digests and upload observations.
Supply synthetic inputs and list any additional control names to redact
through `redactFields`. The suite never writes request bodies or file contents
as evidence. Generate a working example with
`typehtml init <directory> --profile rich --with-scenarios`.

#### Verify canonical buttons that share a POST path

In a `typehtml-submission-fixture/3` suite, set a scenario's `actionIdentity`
to the matching `formContract.actions[actionId]`. Keep the form ID, action
ID, path, and primary or secondary selection in the scenario. The fixture
uses the rendered button's `_bc_action` value and its effective target. A 422
or 303 response must carry the expected form ID, action ID and contract digest.
Pass only business fields as fixture entries. The selector, CSRF token and
optional request key come from the rendered form.

#### Verify rejected submissions

Set `format: 'typehtml-submission-fixture/3'` on
`runFormSubmissionSuite` to include rejection scenarios alongside the
existing correction and redirect cases. A rejection scenario runs the initial
GET and one POST. Choose HTTP 403 or 409 and supply the POST data through
`rejected.entries` and optional `rejected.files`.

```ts
const suite = await runFormSubmissionSuite({
  format: 'typehtml-submission-fixture/3',
  handler,
  scenarios: [{
    id: 'duplicate-order',
    formId: actions.binding.formId,
    action: checkout,
    submitter: 'primary',
    initial: { id: 'checkout-get', path: '/checkout', bindings: [actions.binding] },
    rejected: {
      expectedStatus: 409,
      entries: [['product', 'sample']],
      capture: { id: 'checkout-conflict', bindings: [actions.binding] },
    },
  }],
});
```

Omit `capture` for a status-only check. A captured page must still render the
selected form and native action so Doctor can link it to the same contract.
For multipart cases with a tracker, the suite checks disposal of all handles
opened before rejection. An early rejection may open zero handles.

Use `typehtml-verify/3` to check saved rejection evidence. Set a required
scenario's `statuses` to `[200, 403]` or `[200, 409]`, and set
`requireRejectionCapture` to `true` when CI must verify the redacted POST page.
Include that capture state in `doctor.states` and link its form actions
through `contracts`.

## Reuse English and Korean validation messages

`createFormMessages(locale, { fields?, labels? })` provides plain-text messages
for TypeHTML's internal required, length, numeric, literal, enum, pattern,
integer, checkbox, cardinality, and sparse-array codes. Bounds come from explicit
declarations, never from parsing an English error message. It snapshots labels
and constraints at creation. Pass `form.input.schema.properties` for a flat form
or `form.fields` for a rich form.

```ts
import { createFormMessages, createFormState, resolveFormLocale } from '@0disoft/typehtml/v1';

const locale = resolveFormLocale({
  supportedLocales: ['en', 'ko'], fallbackLocale: 'en',
  preferredLocales: ['ko-KR'], // optional, trusted user/session preference
  acceptLanguage: request.headers.get('Accept-Language'),
});
const messages = createFormMessages(locale, {
  fields: form.input.schema.properties, labels: { email: '이메일' },
});
const state = createFormState(rawValues, issues, { locale, messages });
```

Built-in messages accept English/Korean regional locale tags. `resolveFormLocale`
canonicalizes the application's 1–32 supported locales and requires its fallback
to belong to that list. Explicit preferred locales take precedence. Header
quality weights, specificity, wildcard ranges, and `q=0` exclusions are honored;
invalid header items are ignored, duplicate ranges use their first occurrence,
and the header is limited to 8,192 characters. When no preference matches, even
if the header excludes every supported locale, the explicit application fallback
is returned. This helper chooses UI language; it does not generate HTTP 406.

Neither helper changes handler defaults or guesses a locale automatically. A
`locale: 'ko'` alone still controls only language metadata. Supply `messages` to
the handler's `errors` options or to `createFormState` to translate messages.
Translate page titles, summary headings, and submit labels in your host renderer.
For per-request language, select the appropriate configured handler or use an
`invalid` renderer that calls these helpers with that request's preferences.
Vendor `SCHEMA` messages and unknown codes retain the vendor's original text;
use the validator's own locale support or explicit `messages.SCHEMA` / `message`
callbacks. User callbacks and per-code overrides continue to work.

## Connect saved HTML snapshots to VS Code

The optional `typehtml-vscode-0.2.0.vsix` is separate from the npm archive. Install
`@0disoft/typehtml` (or a local tarball) in the application, build the VSIX from the public repository as described below, use VS Code's **Extensions: Install from
VSIX...**, then configure a trusted local workspace:

```json
{ "typehtml.doctorConfig": "snapshots/doctor.config.json" }
```

The extension uses the existing stdio LSP and the local CLI at
`node_modules/@0disoft/typehtml/dist/cli.js`. Node.js 22+ must be available; a
user-only `typehtml.nodePath` setting can select its executable. Config and CLI
paths must stay within the workspace. Restricted Mode and virtual workspaces do
not run workspace executables. Open/save HTML files to refresh diagnostics; use
**TypeHTML: Restart Saved-Snapshot Doctor** after changing contracts/config or
recapturing HTML externally. Clients shut down before replacement and are
disposed on deactivation.

Saved HTML is the default. Set `"typehtml.liveHtml": true` in the trusted
folder to send full HTML buffers to its local CLI. Only files with a unique
entry in the Doctor config receive previews. Changes refresh that document
only. The Problems panel marks them **TypeHTML (preview)**. Save or close
to restore disk diagnostics. Previews never update verification evidence.

Use **Go to Definition** on a control to open the matching verified JSON
declaration. **Quick Fix** offers a versioned edit for a unique one-edit
field typo or missing multipart enctype. It skips conflicts, existing
encoding overrides and forms with alternate actions. No change is automatic.
The extension limits JSON-encoded text to 960 KiB to fit the 1 MiB RPC
frame. Save larger files for normal disk checks. JSX/TSX/Astro/Svelte
sources are outside this mode. Capturing selected
rendered states remains a separate explicit operation. A successful snapshot
check does not prove complete application correctness. The extension source and
build instructions are under `integrations/vscode` in the source repository;
neither the VSIX nor its dependencies are included in the core npm package.

Build it with Bun 1.4+ and Node.js 22+/npm installed:

```sh
git clone https://github.com/0disoft/typehtml.git
cd typehtml/integrations/vscode
npm ci
npm run package
```

The generated archive is `../../artifacts/typehtml-vscode-0.2.0.vsix`. It has no Marketplace listing. See the extension's [source README](https://github.com/0disoft/typehtml/blob/main/integrations/vscode/README.md) for workspace/trust behavior.

## Generate a static form catalog

Explicitly list static `typehtml-form/1` manifests in `catalog.config.json`:

```json
{
  "format": "typehtml-catalog/1",
  "title": "Account forms",
  "forms": ["forms/subscribe.json", "forms/profile.json"]
}
```

```sh
typehtml catalog --config catalog.config.json --out-dir form-catalog
```

This writes `catalog.json` and `index.html` into a **new** directory whose parent
already exists. Existing outputs are not overwritten. Manifest paths resolve
relative to, and must remain within, the config directory, including symlinks.
Design snapshot directories and source-containing output paths are rejected.
No application modules, route discovery, authenticated submissions, remote
assets, or scripts are executed. The HTML displays every registered form's wire
fields, presence policy, constraints, protocol names, transport limits, and
coverage status directly. It contains no token values or active forms.

Programmatic use also accepts rich definitions without executing their validators:

```ts
import { createFormCatalog, renderFormCatalog, serializeFormCatalog } from '@0disoft/typehtml/catalog';

const catalog = createFormCatalog([subscribe, profileForm], { title: 'Account forms' });
const html = renderFormCatalog(catalog);
const json = serializeFormCatalog(catalog);
```

The returned snapshot is deeply frozen and preserves each definition's field
order. Duplicate IDs/routes are rejected. `CATALOG_LIMITS` bounds a catalog to
256 forms, 8,192 fields, a 200-code-unit title, and 8 MiB each of serialized JSON
and rendered HTML. The CLI also bounds aggregate source bytes, including the
config, to 8 MiB (`maxSourceBytes`) and each file to 2 MiB, enforcing the remaining
budget before parsing another manifest. Rich forms expose explicit transport constraints only; opaque Standard
Schema refinements/transforms and output types are not inferred. This catalog is
not an OpenAPI exporter, a server generator, or proof of application completeness.

HTML size is checked during escaping, so output that grows past the limit stops
before later fields are rendered. Presence labels distinguish declared required
keys, arrays that need values because of `minItems`, and absent optional arrays
or checkboxes that decode to `[]` or `false`. The JSON `required` flag records the
declaration; it is not a complete summary of every value constraint.

### Include rich contracts

Set `format` to `typehtml-catalog/2` in the catalog configuration and list any mix of flat `typehtml-form/1` and `typehtml-wire-form/1` manifests in `forms`. The version 2 HTML and JSON include collection declarations, file fields, encoding and multipart limits. Keep `typehtml-catalog/1` for consumers that need the original flat output.

## Review wire changes before merging

```sh
typehtml compare --before previous.wire.json --after current.wire.json
typehtml compare --before previous.wire.json --after current.wire.json --fail-on any-risk
typehtml compare --before previous.wire.json --after current.wire.json --format v2 --fail-on any-risk
typehtml compare --before previous.wire.json --after current.wire.json --format v3 --fail-on any-risk
typehtml compare --before previous.wire.json --after current.wire.json --format v4 --fail-on any-risk
typehtml compare --before previous.wire.json --after current.wire.json --format v5 --fail-on any-risk
typehtml compare --before previous.form.json --after current.form.json --action send --format v6 --fail-on breaking
```

The default report remains `typehtml-form-diff/1`. With `--format v2`, each
change has a `wireEffect` and a `decodedShape` for payloads shared by the two
declarations. For example, an added optional boolean accepts the old omitted
field and now decodes it to `false`. The v2 comparison classifies simple string,
integer, and repeated-count bounds. It reports unknown for unsupported codec
and declaration changes. With v2, `--fail-on breaking` gates wire breakage and
`--fail-on any-risk` also gates changed or unknown decoded shape. Standard
Schema validators and application behavior remain outside this comparison.

With `--format v3`, the `typehtml-form-diff/3` report also compares normalized collection row counts, upload field counts and the total multipart file count. Count changes include `counts.before` and `counts.after` with their `min` and `max`. A stricter interval is `breaking` when a bounded example passes the old declared transport checks. Its count appears as `counts.witnessCount`. Unproven tightening, changed row identities, and structural changes that need review are `unknown`. A single-file to array change can keep the wire compatible while changing decoded input. File picker hints affect the browser UI. Actual file content and validator behavior remain outside the comparison.

For canonical actions, an `/output` finding can include `outputChanges` with
the property or constraint path, previous and current values, and whether a
bound was widened or narrowed. This detail describes declared constraints.
The finding stays `unknown` for strict gating because application projections
and downstream readers are outside the comparison.

With `--format v4`, the `typehtml-form-diff/4` report replays identical
URL-encoded or multipart bytes through both declared transports. It checks
stricter row and upload counts and body, entry, key, value and multipart limits.
A confirmed rejection includes `transportWitness` with the body SHA-256,
content type, size, part counts and observed rejection code. Replay uses
synthetic inputs and a disposable upload store in memory. It does not save
the body, run declared regexes, call external validators or execute app logic.
It tries at most 64 bodies across the comparison and skips duplicates within
each target, with up to 256 parts and 256 KiB per body. If the replay cannot establish breakage within
that scope, the tightening remains `unknown`. Timeout changes stay unproven.

With `--format v5`, `typehtml-form-diff/5` adds `replay.reason` to every
`unknown` change. For a transport replay to establish `breaking`, the old
transport must accept the same bytes that the new transport rejects for the
declared rule under review. For collection and upload counts, the rejection
must identify the affected declaration. The report still records body digests
and verdicts alongside the existing declaration and decoded-shape results.

| `replay.reason` | Meaning |
| --- | --- |
| `out-of-scope` | The changed rule or transport is unsupported for replay. This includes regex, timeout, and structural changes. |
| `no-candidate` | The comparison could not construct a sample within the old declarations and replay size bounds. |
| `before-rejected` | All attempted samples were rejected by the previous transport. |
| `no-confirmed-rejection` | The old transport accepted a sample, while the new transport accepted it or rejected it for a different rule. |
| `budget-exhausted` | The comparison reached its shared 64-attempt limit with a candidate still untried. |

If a change has multiple failed attempts or bounds, its reason uses this
precedence from highest to lowest — budget exhausted, no confirmed rejection,
before rejected, no candidate, out of scope. Gate selection works the same
way as the earlier profiles. The `any-risk` gate includes unknown changes.

With `--format v6`, the `typehtml-form-diff/6` report also replays URL-encoded
canonical actions from `typehtml-form/2`. Use `--action` for a multi-action
contract. The sample uses the action selector, keyed names and row order
fields of a native request. It can prove tighter row counts, newly required
or nonempty row members, and lower body byte or entry count limits. For changes
to individual row members, the report names the member in the JSON pointer.
The report keeps the digest, counts and rejection code. It uses the same
replay budget and reason codes as v5.

Canonical replay requires the same action, form ID, primary action, path and
request-key declaration. Changes to canonical multipart, key and value byte
limits, regex declarations and timeouts have no replay evidence in this
profile. Gates retain their documented meanings and v1 through v5 keep
their existing behavior.

With `--format v7`, `typehtml-form-diff/7` keeps v6 URL-encoded replay and
also compares matching canonical multipart actions. For example, compare
a baseline that accepts drafts without quotes to a new contract that
requires two quotes on final submission.

```sh
typehtml compare --before previous.form.json --after current.form.json --action send --format v7 --fail-on breaking
```

When the old send action accepts zero files and the new one rejects them,
the change at `/uploads/quotes/files` includes a `transportWitness` with
`count: 0` and `after.code` set to `MIN_FILES`. Compare the draft action
separately. The same proof rule applies to newly required files, lower
upload maxima, multipart file counts, per-file and aggregate file bytes,
body bytes and part counts. An unrelated failure cannot prove a change.
For example, a request rejected for exceeding the file count does not
establish an aggregate byte limit violation.

Replay uses the real multipart parser with a discard store, and the same
64-request, 256-part and 256 KiB bounds described above. It checks
declared transport behavior only. An unconfirmed tightening remains
`unknown` with a replay reason. Use `--fail-on any-risk` to flag those
cases too. Selecting v7 leaves default CLI and starter profiles unchanged.

The command reads flat, rich or canonical static manifests. Reports exit with code 0 by default, code 1 when the chosen `--fail-on breaking` or `--fail-on any-risk` gate is triggered, and code 2 for invalid arguments or manifests.

## Check rich native transport contracts

`schemaFormWireManifest(form)` exports the explicit wire data from a
`defineSchemaForm` result. It preserves nested names, booleans, repeated arrays,
bounded collections, upload slots and multipart limits. It does not inspect or
execute Standard Schema validators, infer their output, or require a fabricated
public output schema. Existing `schemaFormManifest(form, { output })` and
`getSchemaFormProfile` retain their original scalar-only contract.

```ts
import { writeFile } from 'node:fs/promises';
import { schemaFormWireManifest } from '@0disoft/typehtml/v1';
import { profileForm } from './profile-form.js';

await writeFile('profile.wire.json', JSON.stringify(
  schemaFormWireManifest(profileForm), null, 2,
));
```

```sh
typehtml generate --form profile.wire.json --out-dir generated --root .
typehtml doctor --config doctor.config.json --format text
```

The source format is `typehtml-wire-form/1`; the generated projection is
`typehtml-form-check/1`. A Doctor input still uses
`{ "kind": "form-projection", "path": "generated/form-check.generated.json" }`.
Rich and legacy projections can coexist in one config. The generator reads only
JSON data and emits a static `wireForm`, a projection, and source/behavior
digests. Bind actual runtime input/output validators in application code with
`defineSchemaForm`; generated transport data is not a request handler. Source
bytes, behavior digest, and all regenerated normalized fields must match before
Doctor connects a rich projection to HTML. `--check` detects stale generation.

Rich analysis checks exact canonical names, scalar duplicates versus allowed
repeats, array presence/count bounds, active collection members, contiguous row
indexes, and conflicting row keys where native values are known. Collection
members are required only in rows that can actually submit; declared future rows
are not invented. It also checks upload control kind, single/multiple structure,
declared native encoding, finite native option/checkbox tokens, and supported
integer boundary witnesses. Diagnostic JSON, SARIF and LSP include `schemaPath`,
`reason` and `remediation` for rich findings. Text/editor messages show the fix.

Counts are represented by minimum/maximum intervals per wire name, not by
enumerating every combination of checkbox states. One thousand independent
checkboxes produce one native activation and one count interval for their name.
Each successful file input contributes at least one multipart part, including an
empty file placeholder. Guaranteed entry/part counts exceeding `maxEntries` or
`maxParts` are defects; possible choice-dependent overflow remains unknown.
The existing path, control-visit and evidence-byte budgets still stop incomplete
analysis with exit 3. A confirmed defect retains exit 1 even if later work is
incomplete; configuration/execution errors retain exit 2.

Runtime refinements, transforms, output validation, authorization, effects,
actual selected file content/MIME/bytes and future JavaScript mutations are not
static proof. Rich `constraints` coverage therefore remains `unknown`, including
when a bounded witness is found. Native `accept` is a hint, never a security
guarantee. Selected file counts and optional choices can also leave cardinality
unknown; applications still enforce their runtime limits. Requiring unknown
rule groups in a release audit yields exit 3 instead of a success claim.

A `redacted-snapshot` is analyzed structurally: literal tokens, integer/value
constraints and row-key equality are skipped, and value-dependent select supply
remains unknown. Redacted placeholder values are never reported as real invalid
tokens or duplicate identities. Use explicit rendered-state capture for important
framework states; Doctor does not parse JSX/Astro/Svelte source as a new template
language or analyze arbitrary application data flow.

## Check actions across selected captures

```sh
typehtml doctor --config snapshots/doctor.config.json --format json-v2
```

`json-v2` emits `boundary-doctor-report/0.2-draft` and adds three arrays to the Doctor report. `states` describes each configured document and its optional [capture evidence](FRAMEWORK_CAPTURE.md#verify-capture-evidence-in-doctor). `actionCoverage` records each declared action for each selected form, with the native activations found in that document. `actionRequirements` records the outcome of each explicitly required state, form, and action tuple. Array indices are zero-based. Each activation links to its submission and any retained findings by index. Manual HTML documents have a `documentIndex` and a null `stateId`.

An action is `verified` when its evaluated native activations check the target, field supply, and cardinality without a blocking finding. An action can also be `missing`, `incomplete`, or have a `defect`. The separate `capture.status` indicates whether the selected HTML matches its recorded metadata. Value-dependent constraints on redacted HTML remain `unknown`. Whole-application completeness remains `not-evaluated`.

To require the rich starter's preview action on both the initial and validation-error screens, add this setting to the Doctor config's `audit` object. Configure both documents with capture evidence and bind `greeting.preview` through `additionalActionIds` wherever it is expected to render.

```json
{
  "requiredActionEvidence": [
    { "stateId": "initial", "formId": "greeting.create", "actionId": "greeting.preview" },
    { "stateId": "invalid", "formId": "greeting.create", "actionId": "greeting.preview" }
  ]
}
```

Each tuple requires verified capture metadata and verified native action coverage. A preview action visible only on the initial screen cannot satisfy the invalid-screen tuple. Missing or unverified evidence yields exit 3 when a confirmed blocking defect or execution error has not already determined the exit code. This policy applies across output formats and works independently of `releaseRequiredRuleGroups`.

Existing configs keep their default JSON, text, and SARIF output. Use `--watch --format json-v2` to update the report when selected files change, including the linked metadata. Library consumers can call `runDoctorEvidence` or `watchDoctorEvidence` from `@0disoft/typehtml/doctor`.

## Preview a verification plan

```sh
typehtml verify --config verify.json --explain --format text
typehtml verify --workspace verify.workspace.json --explain
typehtml verify --explain --workspace verify.workspace.json --incremental .typehtml/cache.json --environment ci-image-v1
```

Use this before generating files or capturing pages. The planner reads the
workspace and project configuration files, validates their structure and
resolves project roots. It lists the ordered checks, effective defaults,
comparison gates, Doctor states, contract links and required evidence.
It leaves generation, input existence checks and checkpoint I/O to a normal
verification run. Run the same command without `--explain` to enforce the gates.

The default JSON format is `typehtml-verify-plan/1`. Exit 0 means the plan was
created. Invalid arguments or configuration return exit 2. Workspace plans
include errors by project so you can still inspect valid projects.
A plan cannot certify that evidence exists or matches an action.

Incremental eligibility describes configuration only. Supply both workspace
flags, declare sharedInputs and runtimeInputs, and use verify/4 or verify/5. Actual reuse
depends on unchanged tracked inputs, environment and a usable checkpoint.
Canonical v2, v3, v5, v6 and v7 comparisons can reuse a saved comparison. For v6,
canonical replay is limited to URL-encoded transport. Other profiles retain
their existing replay scope. The environment key is omitted from the plan.

| Verify configuration | Comparison profiles |
| --- | --- |
| verify/1 | v2 implicitly |
| verify/2 | v2, v3, v4 |
| verify/3 | v2, v3, v4, v5 |
| verify/4 and verify/5 | v2, v3, v4, v5, v6, v7 |

Standalone `compare` defaults to v1. Verification defaults to v2.

## Verify generated files, manifests, and captures in CI

```sh
typehtml verify --config verify.json
```

Point the config to checked-in generated outputs, a baseline manifest from the version you support, the proposed manifest, and the saved Doctor config. List each capture state to require. The rich starter can add a generation and comparison entry for `preview.form.json` alongside the primary form.

```json
{
  "format": "typehtml-verify/1",
  "root": ".",
  "generation": [{ "source": "form.json", "outDir": "generated" }],
  "comparisons": [{ "before": "baseline/form.json", "after": "form.json", "failOn": "any-risk" }],
  "doctor": { "config": "snapshots/doctor.config.json", "states": ["initial", "invalid"] }
}
```

The root defaults to the directory containing `verify.json`. Resolve build, manifest and Doctor config paths from that root. Doctor resolves its own relative `root` from the same directory used for the verification root. Verify evaluates the full Doctor config, including existing action requirements, and also requires verified capture metadata for every ID in `doctor.states`.

For a canonical contract generated with `generate --with-fetch`,
set `"withFetch": true` on its generation entry in any verify config profile.
A missing or stale `form-definition.fetch.ts` then fails the generation check
with exit 1. Keep the option enabled when regenerating that directory.

The command emits one `typehtml-verify-report/1` JSON report with each generation check, v2 manifest comparison and Doctor result, plus the SHA-256 digests of files each step read. Comparisons default to `breaking`. Set `any-risk` to also fail on uncertain wire compatibility or a changed or unknown decoded-input shape. Collection and upload changes retain the existing comparison's `unknown` result. When multiple checks fail, exit 2 takes precedence over 1, then 3.

| Exit | Result |
| --- | --- |
| `0` | All checks passed. |
| `1` | Generated output is stale, a comparison failed its gate, or Doctor confirmed a blocking defect. |
| `2` | Configuration or execution failed, or a shared input was read with different bytes during the run. |
| `3` | Required evidence is missing, inconsistent, or analysis is incomplete. |

The command reads existing snapshots and generated files. Create those files in separate preparation steps.

### Require the same contract across checks

Select `typehtml-verify/2` and add a `contracts` array to link each selected Doctor state, form, and action to its generation and comparison steps. The step indices are zero-based. For the config above, the primary form can use the following links. Add a separate entry for the preview contract when the selected bindings declare that action.

```json
{
  "format": "typehtml-verify/2",
  "root": ".",
  "generation": [{ "source": "form.json", "outDir": "generated" }],
  "comparisons": [{ "before": "baseline/form.json", "after": "form.json", "failOn": "any-risk" }],
  "doctor": { "config": "snapshots/doctor.config.json", "states": ["initial", "invalid"] },
  "contracts": [
    {
      "generation": 0,
      "comparison": 0,
      "actions": [
        { "stateId": "initial", "formId": "greeting.create", "actionId": "greeting.create" },
        { "stateId": "invalid", "formId": "greeting.create", "actionId": "greeting.create" }
      ]
    }
  ]
}
```

Every declared action in the selected states needs one link. Each link checks that generation, the comparison's `after` file, and Doctor's projection use the same resolved authoritative file and exact source bytes. Doctor's action ID, route and behavior digest must agree with the comparison, and the projection bytes must match a checked generated projection. A byte-identical copy of the projection can be read from a different location. The selected capture and its native action coverage must both be verified.

With `typehtml-verify/2`, set `"profile": "v3"` for the collection and upload
rules or `"profile": "v4"` for transport replay. Each entry defaults to v2 and
keeps its own `failOn` setting.

To check saved submission evidence, set `"submissionFixtures": ["capture/submission-fixture.json"]`
on a verify/2 configuration. Select the fixture's two capture states in
`doctor.states` and link both form actions for each state through `contracts`.
Verify checks the saved statuses and HTML digests against Doctor and matches the
secondary action to the compared contract. This CI step reads files and leaves
execution of the fixture in the app's tests.

Use `submissionSuites` to require named scenarios. Include the suite's capture
states in `doctor.states` and link them through `contracts` as usual:

```json
{
  "submissionSuites": [{
    "path": "capture/submission-fixture.json",
    "required": [
      { "id": "final", "formId": "order.save", "actionId": "order.save", "statuses": [200, 303] },
      { "id": "draft", "formId": "order.save", "actionId": "order.preview", "statuses": [200, 422, 303], "requireUploadCleanup": true }
    ]
  }]
}
```

The verifier checks each named case against the specified form and action.
It verifies all captures in the report against Doctor and the linked contracts.
`statuses` and `requireUploadCleanup` are optional CI assertions. A missing
scenario or missing required upload evidence returns exit 3. Conflicting
statuses, action links or capture digests return exit 2.

`typehtml-verify-report/2` retains the step results and adds `links` with the files and digests used, or the reason verification could not finish. Conflicting links and invalid mappings yield exit 2. Incomplete links yield exit 3 unless an execution error or a definite failure already takes precedence. `typehtml-verify/1` keeps its original output and exit behavior.

### Name verification steps

Use `typehtml-verify/3` to keep contract links stable when generation or comparison
steps move. Give each step an ID and reference those IDs in `contracts`.

```json
{
  "format": "typehtml-verify/3",
  "generation": [{ "id": "greeting-types", "source": "form.json", "outDir": "generated" }],
  "comparisons": [{ "id": "greeting-baseline", "before": "baseline/form.json", "after": "form.json", "failOn": "any-risk" }],
  "doctor": { "config": "snapshots/doctor.config.json", "states": ["initial", "invalid"] },
  "contracts": [{
    "generation": "greeting-types",
    "comparison": "greeting-baseline",
    "actions": [
      { "stateId": "initial", "formId": "greeting.create", "actionId": "greeting.create" },
      { "stateId": "invalid", "formId": "greeting.create", "actionId": "greeting.create" }
    ]
  }]
}
```

IDs are case-sensitive and unique within each step list. They start with an
ASCII letter, followed by up to 100 ASCII letters, digits, underscores, or
hyphens. Duplicate IDs and unresolved references fail before checks run.
`typehtml-verify-report/3` emits an `id` on generation and comparison step
results and uses the same IDs in its contract links. Select `"profile": "v5"`
on a named comparison to include [replay reasons](#review-wire-changes-before-merging)
in that step. Comparisons still default to v2, and submission evidence and exit
codes follow the verify/2 rules.

In a `typehtml-verify/4` or `typehtml-verify/5` comparison step, set
`"profile": "v6"` and the canonical `"actionId"` to enable keyed replay.
Use `"profile": "v7"` to include canonical multipart replay.
With `"failOn": "breaking"`, a proven rejection fails that step with exit 1.
The JSON report contains the witness or the reason it could not be established.

### Verify native browser submissions

Run your browser test with JavaScript disabled and record the original responses
from a document GET returning 200, an invalid native POST returning 422, and a
corrected native POST returning 303. Use the original POST response before the
browser follows its redirect.

`writeBrowserSubmissionEvidence` from `@0disoft/typehtml/testing` accepts these
observations as `{ request: { method, url }, response }` with a Fetch `Response`.
Set `javaScriptEnabled: false`, provide the app's origin, and give the initial and
invalid observations their selected `stateId`. Each scenario also declares an
`id`, a native Doctor `binding`, and the selected `action` with its ID and path.
Convert the two HTML responses from your browser runner using the original bytes,
status, and content type. For the 303 supply a response with no body and the
observed status. The writer masks declared `redactFields` and protocol controls,
then saves a portable Doctor bundle and `browser-submissions.json` together.
Only pathnames are saved from request URLs. Choose test pages with fixture data
throughout, since field redaction does not cover unrelated text elsewhere on a page.

Add `browserEvidence` to a `typehtml-verify/3` project to require the report.
The GET and 422 states must be selected by Doctor and linked to the specified
form and action. The gate checks the captured paths, statuses, hashes, and
contract links. The browser runtime and its JavaScript setting are host-reported.

```json
{
  "browserEvidence": {
    "path": "capture/browser-submissions.json",
    "required": [{
      "id": "preview",
      "formId": "profile.save",
      "actionId": "profile.preview",
      "initialStateId": "preview-initial",
      "invalidStateId": "preview-invalid"
    }]
  }
}
```

A missing report or required scenario leaves verification incomplete. A
malformed report or an observation that conflicts with the selected action or
capture is a verification error. The workspace gate includes the result with
the rest of the project's checks.

#### Verify first-submit success or rejection

Pass `format: 'typehtml-browser-submission/2'` to
`writeBrowserSubmissionEvidence` to record any of `200 → 303`,
`200 → 422`, `200 → 403`, `200 → 409`, or `200 → 422 → 303`.
Each scenario uses an ordered `steps` array of the same
`{ request: { method, url }, response }` observations. Supply a `stateId` on
the GET 200 and on a POST 422 when present. For 303, 403, and 409 provide the
observed status in a response with no body. The bundle stores only the method,
pathname, and status for those steps.

```json
{
  "browserEvidence": {
    "profile": "v2",
    "path": "capture/browser-submissions.json",
    "required": [{
      "id": "blocked-preview",
      "formId": "profile.save",
      "actionId": "profile.preview",
      "initialStateId": "preview-initial",
      "statuses": [200, 403]
    }]
  }
}
```

Each required scenario pins its full status sequence. Add `invalidStateId`
for a sequence with 422. Include the selected states in `doctor.states` and
link them to the specified form and action in `contracts`. The original writer
call with `initial`, `invalid`, and `corrected` continues to produce /1
evidence and uses the original configuration above.

For an existing app, use `defineNativeFormVerification(primary, nativeActions,
{ contracts, scenarios })` from the testing entry point. Key `contracts` by
action ID and supply that action's `source`, `baseline`, and `outDir`. Define
each scenario with an `id`, `actionId`, `initial` state ID and path, `invalid`
state ID and entries, and `corrected` entries and redirect location. Use
`plan.scenarios` with `runFormSubmissionSuite`, `plan.inputs` to write the
Doctor bundle, and
`plan.config({ doctorConfig, submissionReport })` for saved HTTP test evidence.
For native browser evidence use `plan.config({ doctorConfig, browserReport })`.
Pass `root` if the verification config lives below the app root.

### Verify native and enhanced browser submissions together

Use `writeBrowserSubmissionEvidence` from `@0disoft/typehtml/testing` with
`format: 'typehtml-browser-submission/3'`. One scenario selects a form binding
and one of its actions. Run it in separate browser contexts with JavaScript
disabled and enabled, starting both at the same document URL.

- `native` contains `initial` (GET 200), `invalid` (POST 422 HTML), and
  `success` (POST 303). Supply the final browser URL as `destinationUrl` on
  `success`. Its response supplies the `Location` header.
- `enhanced` contains `initial` (GET 200), `invalid` (a structured POST 422
  plus `dom: { stateId, url, html }` after the app has committed its errors),
  and `success` (structured POST 200). Supply the decoded `location` from the
  structured response and the observed `destinationUrl` on `success`. Use the
  actual structured response headers for both POST observations. The DOM is
  linked to the original HTTP 200 document. The separate POST observation
  records HTTP 422.
- Supply a `stateId` for each `initial` and for `native.invalid`. Each response
  observation contains `request: { method, url }` and its `Response`.
  Supply `hostObservations` with `nativeInvalidPosts`, `nativeSuccessPosts`,
  `enhancedInvalidPosts`, `enhancedSuccessPosts`, and `enhancedSummaryFocused`.
  Count actual network requests per attempt and check the active element in
  the submitted form's summary. These facts come from the host browser.

Use this selection in a `typehtml-verify/3` config and include the four state
IDs in `doctor.states` and the matching form/action contract links.

If you already have a native verification plan, pass it to
`definePairedBrowserVerification` from `@0disoft/typehtml/testing` to derive
the v3 configuration and the four `stateIds` for each scenario. Feed those IDs
to your browser recorder. The helper includes the contract links for every
reachable action on that form, including additional submitters. The browser
still supplies the actual HTTP and DOM observations.

```json
{
  "browserEvidence": {
    "path": "capture/browser-submissions.json",
    "profile": "v3",
    "required": [{
      "id": "save-parity",
      "formId": "profile.save",
      "actionId": "profile.save",
      "location": "/done?result=saved",
      "nativeInitialStateId": "native-initial",
      "nativeInvalidStateId": "native-invalid",
      "enhancedInitialStateId": "enhanced-initial",
      "enhancedDomStateId": "enhanced-dom"
    }]
  }
}
```

The gate checks both POST sequences, the configured destination, every capture
digest and contract link, one POST per attempt, and focus on the enhanced
summary. It uses the same portable Doctor bundle and HTML control redaction as
the native profiles. Use synthetic test data and exclude scripts or markup
containing application secrets from host captures. Saved destinations include
query strings and fragments, so use stable public destinations in fixtures.
Existing browser profiles `v1` and `v2` retain their native-only configuration.

The GitHub Actions workflow builds once and shares the tarball and SHA-256 with
the package, production framework, and browser jobs. The default local browser
command still uses Chrome. Set `TYPEHTML_SMOKE_ARCHIVE` and
`TYPEHTML_SMOKE_SHA256` to verify an existing archive. Set
`TYPEHTML_BROWSER_EVIDENCE_DIR` to retain the paired evidence and contract
inputs for each engine and mode. Run the installed `typehtml verify --config
verify.json` inside a retained bundle to recheck it.

### Compose native verification plans

Pass a plan for each form to `composeNativeFormVerification` to verify both in one app.

```ts
import { composeNativeFormVerification } from '@0disoft/typehtml/testing';

const plan = composeNativeFormVerification({ profile: profilePlan, newsletter: newsletterPlan });
const config = plan.config({
  doctorConfig: 'capture/doctor.config.json',
  submissionReport: 'capture/submission-fixture.json',
});
```

Pass the combined `plan.scenarios` and `plan.inputs` to the existing suite
runner and writer. Each action links to the capture states from its own form.
The caller's namespace prefixes each single-plan step ID, for example
`profile-action-1`. Assign an optional `stepId` in an action's contract mapping
to keep that action's generation and comparison IDs stable if its order changes.
Scenario IDs and capture IDs are kept as supplied and must be unique across
all plans, ignoring case. Each action ID must have its own projection, and
generation directories must be distinct and non-overlapping. The composer
checks directory names lexically. Keep outputs relative to the same app root,
using ordinary directories without filesystem aliases.

### Verify multiple apps in CI

```sh
typehtml verify --workspace verify.workspace.json
```

```json
{
  "format": "typehtml-verify-workspace/1",
  "concurrency": 2,
  "projects": [
    { "id": "checkout", "root": "apps/checkout", "config": "verify.json" },
    { "id": "admin", "root": "apps/admin", "config": "ci/verify.json" }
  ]
}
```

Each `root` is relative to the resolved workspace config directory, and each
`config` is relative to its app root. Existing app configs keep their verify
version and resolve their own paths as usual. In workspace mode a project's
verification inputs must stay within its app root, including through symlinks.
If an existing CI config reads a shared baseline outside its app root, include
the baseline in the app root before enabling workspace verification.

List 1–32 projects with IDs unique without regard to case. IDs begin with
an ASCII letter followed by up to 100 ASCII letters, digits, underscores or
hyphens. Concurrency defaults to 2 and accepts 1–8. Each app runs read-only
verification against its saved evidence with its own snapshot cache.

The `typehtml-verify-workspace-report/1` report includes the workspace config
digest and results in the declared project order, even when a different app
finishes first. Use `projects[].id` to locate the app and `projects[].report.steps`
to locate the named comparison, Doctor state or submission scenario alongside
its original evidence. App configuration errors stay with the app, and a
workspace configuration error returns an empty project list. All declared
projects run even when one fails. CI uses the same precedence as single-app
verification, from highest to lowest — error (2), failed (1), incomplete (3),
passed (0).

### Browser engine verification

The contract starter runs the same native and enhanced action scenarios in
Chromium, Firefox, and WebKit. An existing canonical project can opt in by
passing `requiredEngines` to `defineContractBrowserVerification`.

```ts
const plan = defineContractBrowserVerification(formContract, {
  source: 'form.json',
  baseline: 'baselines/form.json',
  outDir: 'generated',
  requiredEngines: ['chromium', 'firefox', 'webkit'],
  stableIds: true,
  scenarios: [
    { id: 'checkout', actionId: 'checkout', location: '/done' },
  ],
});
```

Include every contract action in the scenarios. Pass one recording for each
scenario and engine to `writeContractPlaywrightEvidence`, using the launched
browser's engine name as the recording's `engine`. The writer saves one
portable Doctor capture bundle and a `typehtml-browser-submission-matrix/1`
report. Each engine must cover the same scenario IDs, form actions, and
destinations. The total across all engines is limited to 32 scenario runs.
An absent required case is incomplete. Conflicting capture or action evidence
is an error. Engine names are observations supplied by the recorder.

`stableIds: true` derives capture and comparison IDs from their declared
identities. Recapture after enabling it in an existing project. With neither
engine requirements nor stable IDs, the plan keeps its single v4 report and
positional IDs.

The plan enables `browserEvidence.details` for a matrix by default. Set it
explicitly to use the same diagnostics for a single report. The browser step's
`scenarioDiagnostics` lists the form, action, scenario, optional engine,
verification status, and evidence file for each case. For failures it includes
the reason and, when available, the capture state. The text report shows
failed cases, and the JSON report includes all cases. Incremental workspace
verification lists reused cases under `incremental.projects[].reused.scenarios`
using `engine:scenarioId` for matrix cases.

### Incremental workspace verification

Use `typehtml-verify-workspace/2` to declare the application inputs that can
affect evidence outside the verify config. Existing `typehtml-verify/4` and `typehtml-verify/5`
project configs and browser evidence keep their formats.

```json
{
  "format": "typehtml-verify-workspace/2",
  "sharedInputs": ["packages/form-hooks", "package-lock.json"],
  "projects": [
    {
      "id": "checkout",
      "root": "apps/checkout",
      "config": "verify.json",
      "runtimeInputs": ["src", "browser-probe.ts", "package.json"]
    }
  ]
}
```

List shared hooks and lockfiles under `sharedInputs`. Under each project's
`runtimeInputs`, list its validators, server and client code, templates, and
fixture runner inputs. Paths are relative to the workspace and project roots
respectively. A directory includes its files recursively, including additions
and deletions. Use an empty array only when there are no additional inputs in
that scope. Omitting a list or encountering an unreadable, redirected, or
oversized input runs full verification at that scope. Keep the checkpoint and
generated evidence outside the tracked runtime directories.

```sh
mkdir -p .typehtml
typehtml verify --workspace verify.workspace.json --incremental .typehtml/verify-checkpoint.json --environment ci-image-v1 --format text
```

Keep the checkpoint in a trusted CI cache keyed to the checkout. It stores
successful analysis and file fingerprints, including resolved paths and
Doctor results. Use an environment key that identifies the runner image,
browser build and runtime settings relevant to the probe. TypeHTML also
includes its version, runtime version, OS and architecture automatically.
Keep secrets out of the environment key.

The first successful run writes a checkpoint. Later runs always read the
current manifests and verify generation and provenance links. A comparison
is reused only with the same action semantics on both sides. For v5, v6 and v7
the source bytes must also match, along with the selected action, profile,
replay algorithm and its limits. The v4 comparison profile always runs.

For verify/5, a successful output consumer check can reuse its sample results
when both action contracts, comparison ID, required samples, evidence digest,
and tracked source hashes still match. Verification reads the evidence and
source files on every run. A hit skips decoding the evidence and is listed in
`incremental.projects[].reused.outputConsumers` by comparison ID. A browser
scenario is reused only with the same observed action, capture, destination,
and verified links. Doctor first attempts to reuse the full analysis. When
only part of the evidence has changed, it can replay bindings whose exact
HTML bytes, configuration, and verified projection declarations still match.
The current run still validates capture metadata and redaction, applies the
analysis limits, and rereads the inputs that support reused evidence before
accepting it. A field shared by multiple actions invalidates the affected
form's bindings and action hashes.

An environment change, incompatible checkpoint, or workspace change starts a
full run. A change to one project's runtime inputs reruns that project. Failing
or incomplete verification preserves the previous successful checkpoint.
The workspace report's `incremental.projects[].reused` records comparison
IDs, the Doctor analysis, and scenario IDs. Partial Doctor reuse is also
reported as `incremental.projects[].doctorBindingsReused`. An identical
checkpoint is left in place. Exit codes and individual project reports match
full mode. Use the command without the two incremental flags
to run both modes side by side or return to full verification. Run the
application's browser fixture to produce evidence after changing its runtime
or action contract. This command checks saved evidence without launching
a browser.

#### Measure consumer verification

Run `bun scripts/verify-consumer-benchmark.ts` for five paired measurements
of full and incremental workspace verification. Each run starts from the
same successful checkpoint for 100 contracts across ten projects. One
candidate output bound changes. The benchmark asserts byte-identical JSON
reports after removing incremental diagnostics and exactly 99 reused
comparisons and 99 reused consumer checks. Times include checkpoint I/O.

#### Measure canonical verification

Run the workspace benchmark with a previously built distribution and the
candidate distribution:

```sh
bun scripts/verify-workspace-benchmark.ts --canonical <baseline-dist> <candidate-dist> 7
```

It checks full and incremental reports for equality across two projects
with two forms and two engine groups each. It measures full verification,
warm checkpoint runs, and an edit to one independent form action. The
candidate reports p50/p95 durations, file content reads, bytes, and JSON/HTML
parses by phase. Durations within a phase are summed across projects, so they
can exceed elapsed wall time. The benchmark builds synthetic, portable
browser evidence and measures verification of the saved artifacts.

### Read verification failures in CI

```sh
typehtml verify --config verify.json --format text
typehtml verify --workspace verify.workspace.json --format text
```

The summary lists each project in config order. A non-passing step shows
its ID or zero-based index, outcome, and reported reason. That can include
stale files, risky contract changes and v5 replay reasons, Doctor states
and findings, or the ID of an incomplete submission scenario. Unverified
contract links appear below the steps. Long detail lists show the first
five entries and a count of the remaining items.

Use the default output or `--format json` for the full verification artifacts
and input digests. The chosen output format uses the same checks and exit
codes. When producing evidence in one CI job and consuming it in another, opt
in to [portable captures](FRAMEWORK_CAPTURE.md#move-capture-evidence-between-checkouts).

## Doctor watch and LSP reuse

Watch and LSP sessions reread selected inputs and replay completed binding analysis when document bytes, projection, and verified source state still match. Replayed results use the current report's ordering, budgets, and finding cap. Config changes rebuild the affected analysis, and both sessions periodically recheck persisted inputs from a fresh cache to recover missed notifications. Standalone Doctor performs a full analysis.

The same sessions cache successful capture redaction checks by exact HTML and metadata digests and state ID. They still reread the files, check containment, and validate the current status, URL and redaction policy before using the cached result.
