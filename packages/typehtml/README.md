# TypeHTML

Typed contracts for native HTML forms and server boundaries.

`@0disoft/typehtml` connects typed input schemas, native forms, and server handlers. Use a flat JSON contract or a Standard Schema validator with explicit transport fields. It provides bounded URL-encoded and opt-in multipart parsing, typed decoded input, public output validation, and a Doctor CLI that finds form/contract mismatches. It uses ordinary HTML and standard `Request`/`Response` routes.

This checkout contains **4.9.0**. The package root and `@0disoft/typehtml/v4` compile `typehtml-form/5`. Pin existing v3 applications to `@0disoft/typehtml/v3` and `/v3/browser` before upgrading. See [state editing, migration and rollback](docs/MIGRATING_V4.md). The /v1 and /v2 entry points remain available.

```ts
import { defineForm, bindFields } from '@0disoft/typehtml';

const form = await defineForm({
  format: 'typehtml-form/5', id: 'purchase', retired: [],
  fields: { f17: { name: 'qty', type: 'integer', required: true } },
  actions: { save: { path: '/save', output: 'opaque', executionVersion: '1' } },
});
const quantity = bindFields(form, 'save').qty.props(); // HTML name is f17
```

For v3, use the [migration guide](docs/MIGRATING_V3.md) to review ID history, move drafts, validate rule reuse and verify older tabs before retiring routes. For enhanced submissions, submitDetailed returns `protocol-error` for an invalid target or `cancelled` if already aborted. Neither outcome sends that invalid request.

## State editing in v4

Use `createEditRouter` for atomic document edits. Ordinary POST handlers keep `defineActions`, HTML 303/422, and multipart uploads. See [the v4 example](docs/MIGRATING_V4.md) and run `node scripts/v4-smoke.mjs` after packing for Node and Bun consumer checks.

## Start a v3 purchase form

With the 4.9.0 CLI, create a two-line purchase request that works without browser JavaScript.

```sh
typehtml init purchase --profile v3 --runtime node --package-manager npm
cd purchase
npm install
npm run generate
npm run check
npm run dev
```

Open http://127.0.0.1:3000/. For Bun, omit both runtime and package manager flags and use Bun for the commands above.
When working from source, run `bun run pack` first, then use
`node dist/cli.js init purchase --profile v3 --package-source artifacts/0disoft-typehtml-4.9.0.tgz`.
Run `node scripts/v3-starter-smoke.mjs` from the repository after packing to check both runtimes.

The server renders the form from `form.v3.json`. Successful submissions redirect with 303.
For an invalid quantity, the server returns 422 with the submitted values. Browsers may catch
invalid values before submitting. Change the application name at `fields.items.fields.q.name`
from `qty` to `amount`, restart and regenerate. Both rows still use the same wire field ID `q`.
The collection and row identity also follow their current aliases.
The check script runs Doctor against generated HTML. Add `--with-verify` during init for isolated request checks.

This local demo shares one identity, one CSRF token and the most recent request in memory.
Supply real session, authorization and persistence hooks before deployment.

## Verify v3 in CI

Use the same generated configuration locally and in CI. From a checkout with the CLI
installed, create the project once and commit its source files.

```sh
typehtml init purchase --profile v3 --with-verify
cd purchase
bun install
bun run verify
```

The verify script regenerates the fixtures before running them. For Node use
`--runtime node --package-manager npm` during init and run `npm install` and
`npm run verify`. To run with explicit environment and cache settings, use the
project-local CLI after generation, for example via npm:

```sh
npm run generate
npx --no-install typehtml verify v3 --config generated/verify.json --environment ci --jobs 4 --checkpoint first.json
npx --no-install typehtml verify v3 --config generated/verify.json --environment ci --previous first.json --checkpoint second.json
```

Use a new output path for each checkpoint. Use only trusted prior checkpoints.
Jobs range from 1 (default) to 32 per project. Only passed checks are cached.
Changing runtime, platform, environment, package version or contract invalidates
the affected project. Changing one fixture invalidates that check.
A checkpoint maps project IDs to typehtml-verify-checkpoint/3 records.
Inspect projects[].statuses, diagnostics, executed and reused in the JSON report.
Exit 0 means all checks passed. Failed, unsupported or invalid input exits 2.
Configuration errors go to stderr.

The generated typehtml-verify/7 file contains a nonempty projects array.
Each project has an id, a typehtml-form/4 definition and nonempty checks.
Give each check a unique id within its project and an action ID.

- A template check supplies kind "template" and an html string. Doctor must find
  the requested action alone and no problems. Warnings keep their usual semantics.
- A request check supplies kind "request", entries as key/value strings and
  expect.status. Set html to true for a native 303 or 422. By default the runner
  reads a structured 200 or 422 with the v3 browser parser. For 422, expect.issues
  can assert exact codes and addresses using wire field IDs and row keys.
  HTML checks capture these issues in the router's invalid callback. Optionally set
  expect.kind, expect.executions and a synthetic output for the action.
- Patch actions take snapshot (revision and entries), revision and changes in place
  of entries. For 409, supply an older revision and valid operations. The runner
  checks the revision conflict header and expects no execution.

The starter checks the purchase template, both submission modes and both invalid
responses. A separate synthetic patch project exercises a current and a stale
revision. The runner calls an isolated router with fixture credentials and a fresh
in-memory receipt store per request. It never sends a network POST or loads your
application handlers. Multipart requests, step state and external rules or validators
are unsupported and cannot pass. A local result is not deployment evidence.

## Gate rollout and rollback offline

Run `typehtml release v3 --fleet fleet.json --evidence evidence.json`.
The command reads local JSON, recompiles each form and calls releaseMatrix.
It does not send requests, sign evidence or deploy. Only READY exits 0.
BLOCKED and INCOMPLETE exit 2 with a JSON report. Invalid input exits 2
with an error on stderr. Check rollout.rows and rollback.rows for per-action
reasons and remediation, and paths for served routes and missing HTTP outcomes.

Example fleet shape (replace the illustrative digest and paths with observed values):

```json
{
  "environment": "staging",
  "complete": true,
  "builds": [
    { "build": "A", "graph": "old.v3.json", "routes": ["/observed-old-path"] },
    { "build": "B", "graph": "new.v3.json", "routes": ["/observed-new-path"] }
  ],
  "clients": ["A", "B"],
  "servers": ["B"],
  "rollback": ["A"],
  "scenarios": { "save": ["success", "native", "invalid", "conflict"] },
  "forwards": [],
  "policy": { "fixtureDigest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "ttlMs": 600000 }
}
```

Each graph is a typehtml-form/4 definition or its path relative to fleet.json.
Use actual served pathnames, including approved older routes. A build can include
a receipts array of ReceiptMetadata. Omitted route inventory is unknown. A known
inventory without a required path blocks release. Set complete only after inventory
review. Both the rollout and rollback target lists must have passing observations.

For every forwarded route include { serverBuild, approval } in forwards, using
the exact approval returned by reviewForward(source, current, action). All
approvals are rechecked, including those outside the selected matrix. A forwarded
path requires 200, 303, 422 with a field error and, for keyed or patch actions,
409. Keyed replay requires verified receipts.

The --evidence file accepts up to 64 MiB. The fleet and each separate form definition retain the 2 MiB JSON limit.
Supply a trusted JSON array of typehtml-evidence/2 records from collectEvidence
with the same package version, environment, build IDs, fixture digest and scenarios.
Collect forwarded observations in isolated fixtures. The system clock and TTL
determine freshness. A manifest or a verify checkpoint cannot replace observations.
See test/v3/transition.test.ts for an isolated four-pair example.

## Edit repeated rows

For a text action with patch enabled, use `createEditSession(plan, initial)` with a matching
snapshot. Pass the native control name from the binding, including the encoded row key.
A single existing scalar replacement shares unchanged frozen entries across snapshots.
Treat snapshots as immutable. The session still scans and copies the entry array.

For a paste, submit related changes together so one undo restores the previous values.
Each change call accepts 1 to 256 operations and still enforces the plan limits.

```ts
session.change(
  { op: 'set', name: firstQuantity.name, values: ['3'] },
  { op: 'set', name: secondQuantity.name, values: ['5'] },
);
session.undo();
```

The source checkout includes the measured workload in `docs/acceptance/V370.md`.

## Explain v3 form diagnostics

After running generate in the purchase starter, run:

```sh
npx --no-install typehtml doctor v3 --contract form.v3.json --html generated/index.html --explain
```

To see a warning, remove the minimum from a generated quantity input and rerun
Doctor. Run generate again to restore the fixture. The INTEGER_MIN diagnostic
identifies action `save`, owner `shared/items`, field ID `q` and the current
application alias (initially `qty`). Changing only the alias leaves the ID intact.

The optional diagnostics array lists warnings followed by errors. Each item has
a legacy code, kind, severity, message and scope. When known, actionId, name
(the submitted name), owner, fieldId, alias and one-based source line and column
are included. The language server uses the same items as diagnostic data for
contracts ending in .v3.json. Control ranges use zero-based coordinates.
Missing controls, unknown owners and unresolved targets use a zero-length
document range at the start. An observed HTML location can still appear in
source even when the contract cannot identify the field.

Without --explain the typehtml-html-check/4 output stays unchanged.
In both modes, warnings alone exit 0 and problems exit 2.

## Retained v2 starter and v1 examples

To start a v2 project using the CLI from this version:

```sh
typehtml init purchase --profile v2 --runtime node --package-manager npm --with-verify
cd purchase
npm install
npm run generate
npm run check
npm run verify
npm run dev
```

For an unpublished checkout pass `--package-source artifacts/0disoft-typehtml-4.9.0.tgz` to init after running `bun run pack`.

For a v1 project, select `--profile contract`. The same declaration drives the
runtime, the native form, generated browser action identities, and Doctor. Add
`--with-verify` to check both native actions and their rendered HTML with
`verify:fast` without installing a browser. Add `--with-browser` to also check
enhanced submission and recovery after a row moves during a submission.
See [the v1 guide](docs/MIGRATING_V1.md) for local installation and migration.

Use [the decoded contract type](docs/FORM_INTEGRATIONS.md#use-the-decoded-type-of-a-canonical-contract)
before application validation and [the feedback plan](docs/FORM_UX.md#restore-reordered-rows-on-a-422)
when your app renders recovered values and errors.

Enable [live HTML previews](docs/DEVELOPER_TOOLS.md#connect-saved-html-snapshots-to-vs-code) with `typehtml.liveHtml` for diagnostics, contract navigation and quick fixes before saving.

Opt in to [choice and repeated input recovery](docs/FORM_UX.md#restore-choices-and-repeated-inputs) with `restoreChoices: true` in the DOM, React or Svelte feedback APIs.

For an existing project:

```sh
npm install @0disoft/typehtml@1.29.0
# Or:
bun add @0disoft/typehtml@1.29.0
```

For typed multipart forms, use [upload inference](docs/FORM_INTEGRATIONS.md#infer-files-in-a-decoded-validator)
with `inferUploads: true` in `bindContractAction`. [Per-action upload rules](docs/FORM_INTEGRATIONS.md#require-files-for-specific-actions) let a draft omit files required for final submission.

## Share a verification plan

Run `typehtml init ./my-form --profile contract --with-verification-plan` to
generate a shared [verification plan](docs/DEVELOPER_TOOLS.md#shared-contract-verification).
Add `--with-browser` for paired browser evidence. After installation and
generation, run `npm run verify:fast` or `bun run verify:fast`.

## Historical v1.29.0 plain starter

Requirements: Node.js 22+ or Bun 1.4+ for the package and CLI. Choose a Node.js 22+ compiled ESM or Bun 1.4+ starter with --runtime node|bun, independently of the package manager.

```sh
npx --yes --package=@0disoft/typehtml@1.29.0 typehtml init ./my-typehtml-app --runtime node --package-manager npm
cd my-typehtml-app
npm install
npm run generate
npm run doctor
npm run dev
```

The initializer writes a small editable project. It does not install dependencies or start a server. Open `http://127.0.0.1:3000/` after starting it. Add `--profile rich --with-verify` to generate an in-process submission check and wire baselines. The [getting started guide](docs/GETTING_STARTED.md) covers the verification example, Bun commands, and local archive installation.

## Define a form

```ts
import { defineForm } from '@0disoft/typehtml/v1';

export const subscribe = defineForm({
  id: 'newsletter.subscribe',
  path: '/subscribe',
  input: {
    type: 'object',
    additionalProperties: false,
    required: ['email'],
    properties: {
      email: { type: 'string', minLength: 3, maxLength: 254 },
    },
  },
  output: {
    type: 'object',
    additionalProperties: false,
    required: ['status'],
    properties: { status: { type: 'string', const: 'subscribed' } },
  },
});
```

Input types are inferred from the literal schema. Length, integer bounds, and other supported constraints are still checked at runtime. Use `createFormHandler` to connect your authentication, CSRF token, authorization, business operation, public projector, and success location. The [API guide](docs/API.md) includes the complete handler and its responsibilities.

Since `0.2.0`, a generated rich wire form can be passed directly to `bindSchemaForm` with your input and output validators. See [the shared wire declaration example](docs/FORM_INTEGRATIONS.md#bind-a-generated-wire-form).

## CLI

```sh
typehtml --help
typehtml --version
typehtml init ./my-app
typehtml generate --contract form.json --out-dir generated --root .
typehtml generate --contract form.json --out-dir generated --root . --check
typehtml doctor --config doctor.config.json
typehtml doctor --config doctor.config.json --format sarif
typehtml doctor --config doctor.config.json --format text --watch
typehtml capture --config capture.json --out-dir snapshots
typehtml verify --config verify.json --explain --format text
typehtml verify --config verify.json
typehtml verify --workspace verify.workspace.json
typehtml verify --workspace verify.workspace.json --format text
typehtml verify --workspace verify.workspace.json --incremental .typehtml/verify.json --environment ci-image-v1
typehtml lsp --config doctor.config.json
typehtml catalog --config catalog.config.json --out-dir form-catalog
typehtml compare --before previous.wire.json --after current.wire.json --fail-on any-risk
```

`boundary` is a compatibility alias for the same CLI. Generation emits data and TypeScript types; it does not generate a server. Doctor defaults to one JSON report and does not execute application modules. Capture fetches only explicitly selected HTML states; watch and LSP start only when requested. See the [integration guide](docs/FORM_INTEGRATIONS.md) for complete options and examples.

Use `typehtml doctor --config snapshots/doctor.config.json --format json-v2` to inspect capture verification and native action coverage by state. See [Doctor action coverage](docs/DEVELOPER_TOOLS.md#check-actions-across-selected-captures).

`typehtml verify --config verify.json` checks generated output, baseline manifests, and required capture states in one CI run. Opt in to `typehtml-verify/2` to require that generation, comparison, and Doctor use the same authoritative contract. Run `compare --format v3` or select `"profile": "v3"` on a verify/2 comparison to check collection and upload counts. [Verification config and exit codes](docs/DEVELOPER_TOOLS.md#verify-generated-files-manifests-and-captures-in-ci)

Canonical projects can require independent evidence from Chromium, Firefox, and
WebKit, and include per-action diagnostics in the verify report.
[Browser engine verification](docs/DEVELOPER_TOOLS.md#browser-engine-verification)

Use [verify --explain](docs/DEVELOPER_TOOLS.md#preview-a-verification-plan) to review the configured steps, comparison profiles, evidence paths and incremental eligibility before collecting evidence.

For a canonical `verify/4` or `verify/5` project, workspace incremental verification can replay
unchanged Doctor bindings when the project needs fresh analysis. It also reuses
checks whose action semantics and evidence are still current. Untracked or
changed runtime inputs trigger a full run. Canonical v5, v6 and v7 comparisons
and verified output consumer results are eligible for reuse. [Incremental workspace verification](docs/DEVELOPER_TOOLS.md#incremental-workspace-verification)

Use `verify --workspace` to run existing app verifiers together and keep each app's evidence in the CI report. Use `compare --format v5` or opt in with `"profile": "v5"` on a named verify/3 comparison to see why a change remains unknown. [Workspace verification](docs/DEVELOPER_TOOLS.md#verify-multiple-apps-in-ci) · [Comparison profiles](docs/DEVELOPER_TOOLS.md#review-wire-changes-before-merging)

Select `compare --action <id> --format v7` or `"profile": "v7"` in verify/4 or verify/5 to replay canonical multipart and URL-encoded submissions. Profile v6 keeps its URL-encoded canonical scope. [Canonical comparison](docs/DEVELOPER_TOOLS.md#review-wire-changes-before-merging)

Use `verify --format text` with a project or workspace config to see failed steps and their reasons. Add `"portable": true` to a capture config to move the snapshots and their inputs between checkouts. [Verification summaries](docs/DEVELOPER_TOOLS.md#read-verification-failures-in-ci) · [Portable captures](docs/FRAMEWORK_CAPTURE.md#move-capture-evidence-between-checkouts)

Use `typehtml-verify/3` to link the same evidence by stable generation and comparison IDs. [Named verification steps](docs/DEVELOPER_TOOLS.md#name-verification-steps)

Use `defineNativeFormActions` to share a native view's action declaration with Doctor. Submission suite `/3` can verify HTTP 403 and 409 responses with optional redacted HTML evidence. [Native actions](docs/FORM_INTEGRATIONS.md#submit-one-form-to-fixed-post-endpoints) · [Rejection scenarios](docs/DEVELOPER_TOOLS.md#verify-rejected-submissions)

The [developer tools guide](docs/DEVELOPER_TOOLS.md) covers opt-in field-name type checking, native Request/Response test helpers, English/Korean validation messages, the separately built VS Code extension for saved HTML, and read-only HTML/JSON form catalogs. The existing form APIs and default responses are preserved.

## Support and responsibilities

- Native POST forms with flat JSON contracts, or Standard Schema validators with explicit string/integer/boolean, repeated-array, fixed nested-path and bounded dynamic-row transport fields.
- Opt-in multipart files with streaming byte, count and deadline limits. Node and Bun provide temporary disk storage by default. The Fetch router accepts a host-provided private temporary store. [Uploads](docs/UPLOADS.md)
- Strict duplicate/unknown-key rejection, bounded body reads, origin/CSRF checks, explicit authentication and authorization hooks, and validated public output.
- Selected static form snapshots: explicit form bindings, effective submitter targets, declared rich field supply/cardinality, upload structure, request limits and bounded integer constraint witnesses.
- Node.js 22+ and Bun 1.4+ for the core and CLI. The SQLite order reference is a separate Bun-only entry point.
- `bun run example` binds the order demo to loopback by default. For an explicit external bind, set `DEMO_HOST`, a non-default `DEMO_PASSWORD`, and the corresponding `ALLOWED_ORIGIN`.
- HTML attribute/state/i18n helpers; Hono, Node/Express, Fastify, Astro, React Router, and SvelteKit endpoint adapters.
- Optional signed CSRF, bounded rate-limit integration, [Fetch action idempotency](docs/FORM_INTEGRATIONS.md#idempotent-fetch-actions), fenced store checks, and a separate Bun SQLite idempotency adapter.

The generic handler does not supply an account system or automatically coordinate database transactions. Your application owns side effects. The generic idempotency wrapper makes no exactly-once claim for external effects; the Bun SQLite adapter can commit same-database business writes and outcomes atomically. Memory stores are development-only.

Doctor supports selected input, textarea, select, checkbox, radio, collection-row and file-control structure through verified rich manifests. Opaque validator refinements, file content, future JavaScript changes and complete application behavior are not static proof. Unsupported and unknown results stay visible; an empty finding list does not prove whole-application safety. [Native form UX](docs/FORM_UX.md) shares initial/422 rendering and offers optional host React/Svelte connections. [Framework capture](docs/FRAMEWORK_CAPTURE.md) collects explicitly selected Hono/Astro/SvelteKit response states with control-value redaction. TypeHTML adds no UI framework, template language or reactivity model.

## Development and evidence

```sh
bun test
bun run typecheck
bun run pack
bun run package:smoke
bun run generate:check
```

The [source repository](https://github.com/0disoft/mensor/tree/main/packages/typehtml) retains the immutable v0.5 design snapshot under `docs/design/v0.5/` and the implementation audit and P0 decision under `docs/acceptance/`. These research records are not included in the npm tarball. Reference tests are not evidence of product fit or of an unimplemented adapter.

Maintainers: see [release instructions](https://github.com/0disoft/mensor/blob/main/packages/typehtml/docs/RELEASING.md) for local packaging, npm channels and registry verification. The VS Code extension is not published to the Marketplace or bundled in the npm core package.

## License

[MIT](LICENSE).
