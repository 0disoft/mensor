# Mensor

Mensor is a deterministic contract checker for agent-edited, server-rendered
HTML applications.

The runnable [`examples/dogfood-tasks`](examples/dogfood-tasks/) application
keeps compiler checks tied to real GET/POST behavior instead of fixtures alone.

The project turns architectural knowledge that normally lives in a maintainer's
head into machine-readable project contracts. It links static HTML forms,
action input contracts, optional source-bound route facts, source-file roles,
import boundaries, and feature ownership, then reports violations in stable
JSON that a person, CI job, or coding agent can act on.

## TypeHTML maintenance

For TypeHTML questions or bugs, use [Mensor issues](https://github.com/0disoft/mensor/issues)
and include the installed package version. Follow [SECURITY.md](SECURITY.md)
for private reports. See the [release and compatibility guide](docs/releasing/3.20.0.md)
before changing versions. Install the standalone package with `npm install @0disoft/typehtml`.

[TypeHTML](packages/typehtml/README.md) retains its package name and CLI.
The 2.x pnpm workspace runs independently of TypeHTML. Its
[optional connector](packages/typehtml-integration/README.md) uses reviewed IDs
and static artifacts.

## Mensor 3 installation

The approved release pairs Mensor 3.29.1 with TypeHTML 4.9.0. In a new
consumer, install the four public packages together from npm.

~~~sh
npm install @0disoft/mensor-contract @0disoft/mensor-compiler @0disoft/mensor-reference-runtime @0disoft/mensor-cli
npx --no-install mensor --version
~~~

The [3.29.1 patch](docs/releasing/3.29.1.md) fixes review diagnostics, receipt recovery
and cancellation during authentication. It retains TypeHTML 4.9.0.

The [3.29.0 release](docs/releasing/3.29.0.md) under `major/` identifies missing
external runs and forecasts when credit drops. It includes [recovery rehearsals](docs/releasing/3.28.0.md),
[SQLite history benchmarks](docs/releasing/3.27.0.md),
[receipt recovery](docs/releasing/3.26.0.md),
[bounded form observation](docs/releasing/3.25.0.md),
[invalidation traces](docs/releasing/3.24.0.md), [field impact](docs/releasing/3.23.0.md),
[migration preflight](docs/releasing/3.22.0.md)
and [grouped diagnostics](docs/releasing/3.21.0.md).
Historical compiler IDs are not an npm version list. Keep different 3.x releases
and the 2.x workspace in separate consumers because
they share package names.

## Status

For the pnpm workspace, the release status is as follows.
Version `2.14.0` is the current release candidate. The last published preview
documented here is 0.10.2. See [the migration guide](docs/releasing/2.0.0.md).
A v2 project must explicitly choose manifest or external deployment.

## Registry Installation

After 2.14.0 is published, use the following command. For local evaluation use
the workspace build and `pnpm mensor`.

```text
pnpm add --save-dev @0disoft/mensor-cli@2.14.0
```

Use [2.14 recovery batches](docs/releasing/2.14.0.md) to verify alternatives from one observed state.

Use [2.13 order comparisons](docs/releasing/2.13.0.md) to check alternatives against a chosen rollout order.

See [2.12 pack publication](docs/releasing/2.12.0.md) for storage requirements and retries.

Use [2.11 history explanations](docs/releasing/2.11.0.md) to locate missing parents and distinguish checked merges from advisory comparisons.

Use [2.10 composition explanations](docs/releasing/2.10.0.md) to find feature candidates for missing routes.

See [2.9 revision verification](docs/releasing/2.9.0.md) for input limits, file stability and replay checks.

Use the [2.8 combined compiler API](docs/releasing/2.8.0.md) when a job needs more than one of the report, evidence snapshot and impact index.

Use `mensor check . --sarif` to produce a local code-scanning report. See [2.7 PR review](docs/releasing/2.7.0.md) for exit codes and CI handling.

If your first check exits 2 with an input error, try `mensor check . --diagnose`. See [2.6 input diagnostics](docs/releasing/2.6.0.md).

See the [2.5 producer compatibility guide](docs/releasing/2.5.0.md) before mixing revisions.

See [2.4 recovery checks](docs/releasing/2.4.0.md) for interrupted deployments, [2.3 packed review](docs/releasing/2.3.0.md) for portable review and [2.2 composition](docs/releasing/2.2.0.md) for partial bundles and [2.1 action history](docs/releasing/2.1.0.md) for multi-generation checks. Read the [2.0 migration and rollback guide](docs/releasing/2.0.0.md) before using this local candidate. Release approval is pending.

## First local 2.x check

Run `pnpm run build` at the repository root. Save this as `trial.mjs` there.
It creates a fresh example beside the pinned 1.x app and stops if that directory exists.
The fixed ID belongs only to this demo. Use the [reviewed identity map](docs/releasing/2.0.0.md) for existing projects.

```js
import fs from "node:fs";
const root = "examples/mensor-trial";
fs.mkdirSync(root);
fs.cpSync("examples/dogfood-tasks", root, { recursive: true });
const file = root + "/src/features/tasks/feature.mensor.jsonc";
const feature = JSON.parse(fs.readFileSync(file, "utf8"));
feature.version = 2;
feature.$schema = feature.$schema.replace("feature-contract-v1", "feature-contract-v2");
feature.actions[0].persistentId = "act_taskdemo1";
feature.actions[0].form.documentPath = "/";
fs.writeFileSync(file, JSON.stringify(feature, null, 2));
```

```sh
node trial.mjs
node packages/cli/dist/src/bin.js check examples/mensor-trial --json
node packages/cli/dist/src/bin.js bundle examples/mensor-trial --genesis --out first --json
```

Expect schemaVersion 4 and status passed, then scope full and a release ID.
Keep that ID with `examples/mensor-trial/first/release.json`. Use it as
`--parent-id` with `--parent first` and a fresh output for the next revision.
The sample title is free text. A later history check can return manual with
unknown-values even when check passed and the parent chain is intact. Review the
submission evidence before approving a rollout.

Remove the trial script and example when finished. See the [2.14 release review](docs/releasing/2.14.0-review.md).

## 1.x replay reference

The examples below document the previous contract. Use the pinned 1.23.0 tools or prefix commands with `mensor migration-v1` in a separate evaluation directory.

Check [older pages against two deployment bundles](docs/releasing/1.22.0.md) with `retention-check --baseline-bundle old --current-bundle next --retained older/manifest.json`.

Compare [several rollout orders](docs/releasing/1.20.0.md) by repeating `--verify-orders <file>` with `rollout`.

See [how to correct deployment options](docs/releasing/1.19.0.md) when a retention command fails.

Check [already open pages](docs/releasing/1.18.0.md) against the proposed and rollback servers with `retention-check`.

Use [prepareRolloutVerification](docs/releasing/1.17.0.md) in the compiler to check several proposed orders against the same release pair.

Use [structured CI explanations](docs/releasing/1.16.0.md) with `--explain-json` on compatibility, rollout and order verification.

Compare [deployment bundles](docs/releasing/1.15.0.md) with `mensor rollout . --baseline-bundle old --current-bundle next`.

Generate an [editable order](docs/releasing/1.14.0.md) with `rollout --order-template` before editing route groups.

Check a proposed rollout and rollback with [1.13 order verification](docs/releasing/1.13.0.md) before switching routes.

Use [1.12 submission explanations](docs/releasing/1.12.0.md) to locate a field
or form that needs a browser or server test. Add `--explain` to compatibility
or rollout in human mode. Keep `--json` for automation.

The [1.11 rollout update](docs/releasing/1.11.0.md) validates each input artifact
once per plan. Keep the baseline and candidate on the same producer version.

For a passing manifest deployment, run `pnpm exec mensor bundle . --out release-a`
to produce a manifest and full impact index from one analysis. See the
[1.10 bundle guide](docs/releasing/1.10.0.md) for partial selection and rollback.

Before the first check, you can inspect a static form without a project contract:

```sh
pnpm exec mensor inspect-form . --source views/task.html
```

Replace the example path with a project-relative UTF-8 HTML file. See the
[1.9 inspection guide](docs/releasing/1.9.0.md) for output and limits.

To enable checks, create `mensor.project.jsonc` at the application root
and the feature contracts it lists. Follow the
[complete contract authoring example](packages/contract/spec/README.md#complete-authoring-example)
and adapt its paths, form identity, field names and handler export to your
actual application. Installation does not create these files; Mensor has no
`init` command and does not generate application code.

For a complete static-HTML reference, inspect the existing
[tiny-tasks fixture](fixtures/valid/tiny-tasks/): its project contract lists
`src/features/tasks/feature.mensor.jsonc`, which links `views/index.html` and
the `createTask` export in `server/create-task.ts`. Both source paths are
relative to that feature contract. Keep your application's files and behavior;
the fixture is a reference, not a replacement application.

From the directory containing `mensor.project.jsonc`, run:

```text
pnpm exec mensor check . --json
pnpm exec mensor check . --json --report-version 3
```

Exit `0` means the configured checks passed; revision 3 also reports which
checks ran in `inspection`. Exit `1` reports source/contract mismatches in
`diagnostics`. Exit `2` can mean a configuration failure or a completed `unverified` report.
Inspect `status` before reading `failure` or `diagnostics`. Exit `3` indicates
a filesystem or internal failure. For a concrete correction, see
[check, correct, and recheck](packages/contract/spec/README.md#check-correct-and-recheck).
Application runtime tests remain separate.

The following are optional workflows, not additional setup steps. Static HTML
does not need a FormIndex producer. Use an indexer only for the matching source
format, replace the example source paths and identifiers with real ones, and
configure the resulting `routeIndex` or `formIndex` in the project contract.
Compile a runtime manifest only when you need that artifact after a clean check.

```text
pnpm exec mensor check . --sarif
pnpm exec mensor compile . --out .mensor/manifest.json
pnpm exec mensor index-hono-routes . --source src/routes.ts --receiver app
pnpm exec mensor index-ts-forms . --source src/views.ts --tag html
```

See the [1.8 rollout guide](docs/releasing/1.8.0.md), [1.7 compatibility guide](docs/releasing/1.7.0.md), [1.6 partial manifest guide](docs/releasing/1.6.0.md), [1.4 split check guide](docs/releasing/1.4.0.md), [1.3 incremental guide](docs/releasing/1.3.0.md), [1.2 impact guide](docs/releasing/1.2.0.md), [1.1 evidence comparison guide](docs/releasing/1.1.0.md), [1.0 migration](docs/releasing/1.0.0.md), [`0.10.2` release note](docs/releasing/0.10.2.md), the
[`0.10.1` release note](docs/releasing/0.10.1.md), the
[release runbook](docs/releasing/runbook.md), the [`0.10.0` migration
note](docs/releasing/0.10.0.md), and the prior
[`0.2.0` release audit](docs/product/0.2.0-release-audit.md) for the publication
process and compatibility boundary.

## Review Evidence Changes

From a passing revision, save a snapshot outside the source tree. Run the
same analyzer after the edit, without replacing the baseline.

```text
pnpm exec mensor snapshot . --json > baseline.json
pnpm exec mensor snapshot . --json > candidate.json
pnpm exec mensor compare . --baseline baseline.json --current candidate.json --json
```

The standalone comparison checks for removed actions, changed targets and
weaker inspection even when both checks passed. Keep the ordinary check in CI.

## Trace Changed Exports

Capture the reviewed revision with `mensor impact-index . --json > before.json`.
Repeat on the candidate into `after.json`, then run
`mensor impact . --baseline before.json --current after.json`.
The result follows dependencies to registered actions and their forms on
both revisions. Keep the full check in CI.

## Contract Path Bases

Mensor uses two path bases. Project-level discovery paths do not become
`sourceRoot`-relative merely because discovered source lives below that root.

| Contract field | Path base |
| --- | --- |
| `sourceRoot` | project root |
| `featureContracts[]` | project root; include the `sourceRoot` prefix when applicable |
| `formIndex` | project root |
| `routeIndex` | project root |
| `fileRoles[].withinFeature` | directory containing the feature contract |
| action `form.template` | directory containing the feature contract |
| action `handler.file` | directory containing the feature contract |

For example, a feature contract stored at
`src/features/guestbook/feature.mensor.jsonc` is listed by that complete path
in `featureContracts`, while its handler may be declared as
`server/create-entry.ts` inside the feature contract.

## Source Checkout

The current preview runs from a source checkout with Node.js 22 or newer and
pnpm 12:

```text
pnpm install --frozen-lockfile
pnpm build
pnpm mensor check fixtures/valid/tiny-tasks --json
pnpm mensor check fixtures/valid/tiny-tasks --json --report-version 3
pnpm mensor compile fixtures/valid/tiny-tasks --out .mensor/manifest.json
pnpm mensor index-hono-routes fixtures/valid/hono-static-tasks --source src/features/tasks/routes/tasks.mjs --receiver app
```

Both checks emit Check Output v3 with inspection and action evidence. To
inspect a deterministic contract failure, run:

```text
pnpm mensor check fixtures/invalid/form-field-missing --json
```

That command exits `1` and reports `form.field_missing`. The complete project
and feature contract authoring example lives in
[`packages/contract/spec/README.md`](packages/contract/spec/README.md). This is
the contributor path for exercising the current source tree; registry
installation is the supported consumer path.

## First Proof

The current proof:

1. loads JSONC project and feature contracts without executing project code;
2. extracts static HTML forms and TypeScript/JavaScript source facts;
3. detects form, route, handler, import-boundary, placement, and ownership
   violations;
4. emits byte-stable diagnostics through `mensor check --json`;
5. atomically writes RuntimeManifest v2 only after a clean compile; and
6. rejects checker-clean repairs that weaken a protected contract or delete
   feature semantics.

## Product Boundary

Mensor is not a web framework, router, template engine, ORM, deployment
platform, or LLM wrapper. It does not replace htmx, Turbo, Unpoly, LiveView,
Livewire, or a server framework. It checks contracts around applications built
with those kinds of tools.

The built-in provider supports TypeScript or JavaScript projects with static
`.html` files. A public canonical FormIndex can instead supply source-bound
facts for other template files; unresolved evidence fails closed and no
producer is run by the compiler. The CLI can explicitly index caller-selected
TypeScript or JavaScript files containing no-substitution templates tagged by
caller-selected identifiers. Interpolation marks a document incomplete, and
the producer never imports or executes the source.
For external deployments, a required canonical RouteIndex v2 lets an explicit producer supply static route
facts without granting the compiler code-execution authority. The CLI includes
bounded Node and Hono producers for explicitly listed source files and receivers.
It accepts only static direct or chained `get` and `post` calls; dynamic paths,
mounted routers, `on`, `all`, and optional chaining fail closed.
In manifest mode, Mensor does not inspect application route
declarations and does not run the `route.missing` rule. A passing check means
only that every configured static contract check passed; it never proves
runtime application semantics.
RuntimeManifest v2 and a bounded Request/Response reference consumer are
implemented. General dynamic-template adapters, production framework integration,
autofix, arbitrary plugins, cloud processing, and telemetry remain deferred.

## Repository Shape

- `packages/contract`: serializable contracts, diagnostics, and validation
- `packages/compiler`: discovery, source facts, semantic linking, and rules
- `packages/cli`: command parsing, output, and exit codes
- `packages/reference-runtime`: bounded manifest dispatch and form decoding
- `internal/fixture-kit`: deterministic fixture and repair-test support
- `fixtures`: valid and intentionally broken example projects

See [the product specification](docs/product/02-spec.md),
[system boundary](docs/architecture/00-system-boundary.md), and
[workspace boundaries](docs/monorepo/workspace-boundaries.md) before adding
or changing implementation boundaries.

## Contributing And Security

Contributions are accepted under the Apache License 2.0 and require a DCO 1.1
sign-off. See [CONTRIBUTING.md](CONTRIBUTING.md) and [DCO.txt](DCO.txt).
Report suspected vulnerabilities through the private process in
[SECURITY.md](SECURITY.md).

## License

Mensor is licensed under the Apache License, Version 2.0. See
[LICENSE](LICENSE).

## Mensor 3.x guides

For local evaluation of the unified order form, see the [3.0 candidate guide](docs/releasing/3.0.0.md). The default workspace still builds 2.14.0.

Evaluate [3.1 one-to-one moves](docs/releasing/3.1.0.md) with the current candidate archives.

See [3.2 routing for open tabs](docs/releasing/3.2.0.md) before enabling a canary.

See [3.3 offline draft and queue handoff](docs/releasing/3.3.0.md) before moving pending edits.

See [3.4 lost-response recovery](docs/releasing/3.4.0.md) for staged receipt lookup and replay.

See [3.5 POST action splits and joins](docs/releasing/3.5.0.md) for intent mapping, duplicate handling and rollback.

See [3.6 provider deployment](docs/releasing/3.6.0.md) for signed route assignments and dependency-aware rollback.

See [3.7 incremental verification](docs/releasing/3.7.0.md) to compare a long-lived analyzer against full checks.

See [3.8 SQLite history](docs/releasing/3.8.0.md) for opt-in recovery journals, retention checks and the storage trial.

See the [3.9 recovery rehearsal](docs/releasing/3.9.0.md) to replay a partial writer change, a delayed receipt and offline recovery without deploying.

See the [3.29 release review](docs/releasing/3.29.0-review.md) for test results,
performance limits and release gates. For earlier releases see
[3.19.0](docs/releasing/3.19.0-review.md). The
[3.9 review](docs/releasing/3.9.0-review.md) documents the earlier rollout.
