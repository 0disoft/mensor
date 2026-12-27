# Getting started

TypeHTML is a server-side form boundary library and a static form checker. Start with a plain HTML form, then connect your server's authentication and business operation. No browser JavaScript is required.

## Runtime and package manager

| Path | Runtime |
| --- | --- |
| Public core, contract helpers, Doctor, CLI | Node.js 22+ or Bun 1.4+ |
| Starter server | Node.js 22+ (compiled ESM) or Bun 1.4+ |
| SQLite order reference | Bun 1.4+ |

Use npm or Bun to install dependencies. Choose --runtime node or --runtime bun independently from --package-manager npm or --package-manager bun. The installed CLI defaults to Bun and the standalone kit defaults to Node/npm. The v2 and v3 starters run ESM directly. The plain, rich and contract Node starters compile TypeScript before starting.

## Start with the v3 compatibility example

For new v4 projects, follow [the v4 guide](MIGRATING_V4.md).

From the source checkout, use the packed library even before publication.

```sh
bun run pack
node dist/cli.js init purchase --profile v3 --with-verify --runtime node --package-manager npm --package-source artifacts/0disoft-typehtml-4.4.0.tgz
cd purchase
npm install
npm run generate
npm run check
npm run verify
npm run dev
```

Open http://127.0.0.1:3000/ to submit the form. The HTML in generated/ is
a static Doctor fixture. For Bun use --runtime bun --package-manager bun
and use bun install and bun run for the project commands. Keep the local starter
on loopback. Its identity, token and last saved request are shared in memory.

See [diagnostics](../README.md#explain-v3-form-diagnostics), [CI checks](../README.md#verify-v3-in-ci)
and [release gates](../README.md#gate-rollout-and-rollback-offline) for the v3 workflow.
The examples below keep the plain profile. The standalone starter kit supports
plain and rich profiles.

## Install from npm

Check the published version with `npm view @0disoft/typehtml version` before using the default tag. Do not install the unrelated unscoped `typehtml` package.

```sh
# Existing project:
npm install @0disoft/typehtml
# Or:
bun add @0disoft/typehtml
```

To create a Node/npm project without cloning this repository:

```sh
npx --yes --package=@0disoft/typehtml typehtml init ./my-app --runtime node --package-manager npm
cd my-app
npm install
npm run generate
npm run check
npm run dev
```

For a Bun project:

```sh
bunx --package @0disoft/typehtml typehtml init ./my-bun-app --runtime bun --package-manager bun
cd my-bun-app
bun install
bun run generate
bun run check
bun run dev
```

Open `http://127.0.0.1:3000/`. Choose a new or empty target directory. Runtime and package-manager flags are explicit because the installed CLI defaults to Bun. Append the exact published version to the package name to pin a registry install.

## Install from a local archive

The starter kit archive in `artifacts/typehtml-starter-<version>.tar.gz` contains a standalone initializer, the local npm tarball, a guide, and the optional VSIX. Extract it, then run:

```sh
node create-typehtml.mjs ../my-app --package-manager npm --runtime node
cd ../my-app
npm install
npm run generate
npm run doctor
npm run dev
```

No source checkout or manual dependency edit is needed. The initializer copies the tarball to `vendor/typehtml.tgz` and records `file:./vendor/typehtml.tgz`. Third-party dependencies may still require network access. Maintainers run `bun run pack`, package the VSIX under `integrations/vscode`, then run `bun run starter:pack`.

Maintainers can also build an installable npm tarball from the public source repository:

```sh
# Run from the TypeHTML repository.
bun install
bun run pack
node dist/cli.js init ../my-typehtml-app --package-manager bun --package-source artifacts/0disoft-typehtml-1.6.0.tgz
```

The package artifact is copied into the generated project automatically:

```sh
cd ../my-typehtml-app
bun install
bun run generate
bun run doctor
bun run dev
```

For npm installation:

```sh
# Run the initializer from the built TypeHTML checkout.
node dist/cli.js init ../my-typehtml-app --runtime node --package-manager npm --package-source artifacts/0disoft-typehtml-1.6.0.tgz
cd ../my-typehtml-app
npm install
npm run generate
npm run doctor
npm run dev
```

Use a new or empty target directory. `init` refuses to overwrite an existing project's files and never runs package installation or a server for you. Paths containing spaces should be quoted using your shell's syntax.

Add `--profile rich` to either local package command for a nested
`contact.name` field and two generated wire contracts. The app binds Standard
Schema validators with `bindTypedSchemaForm`. Submit a whitespace-only name
using **Preview greeting** to see a native HTML 422 with both buttons and the
original input. Follow the error link, correct the name, and submit again.
The default profile is `plain`.

Local archives remain supported alongside the public npm package. Archives under `artifacts/` are generated files, not tracked Git files. The optional VSIX is built separately from source; it is not in the core npm package and has no Marketplace listing. See [developer tools](DEVELOPER_TOOLS.md) for its build/install path.

## Verify a rich starter in CI

To check both final submission and preview in CI, pass
`--profile rich --with-scenarios` to the installed CLI. To try this checkout
from its local archive, run `bun run pack` and then:

```sh
node dist/cli.js init ../verified-app --profile rich --with-scenarios --runtime node --package-manager npm --package-source artifacts/0disoft-typehtml-1.6.0.tgz
cd ../verified-app
npm install
npm run generate
npm run verify
```

For the Bun runtime and package manager, use `--runtime bun --package-manager bun`,
then run `bun install`, `bun run generate`, and `bun run verify`. The `verify`
script exercises each action with an initial 200, an invalid 422, and a
corrected 303 directly against the generated app. Preview skips browser
validation and still receives a 422 from the server for invalid input. The script writes temporary redacted
captures, checks them alongside generated files and wire baselines with
`typehtml-verify/3`, then removes the temporary files. It returns the gate's
exit code and needs no running server.

`--profile rich --with-verify` remains available in the CLI and starter-kit
initializer for the original single-preview fixture.

Commit the accepted contracts in `baselines/`. Review and update those files
deliberately when accepting wire changes. The verify command never rewrites the
baselines or regenerates stale output. Commit updated generated artifacts before
running the verification gate on a clean CI checkout.

## Verify a canonical starter in-process

Add `--profile contract --with-verify` to scaffold a single-declaration form
with `verify:fast`.

```sh
npx --yes --package=@0disoft/typehtml typehtml init ./my-app --profile contract --with-verify --runtime node --package-manager npm
cd my-app
npm install
npm run generate
npm run verify:fast
```

For Bun, select `--runtime bun --package-manager bun` and use `bun install`,
`bun run generate`, and `bun run verify:fast`. The check verifies generated
files and TypeScript, then exercises both native actions through the app
handler. Each action must render an initial 200, return an HTML 422 for
invalid data, and return its own corrected 303 redirect. Doctor checks the
captured HTML against the declaration. The command needs no browser or
listening server and removes its temporary redacted captures.

Add `--with-browser` alongside `--with-verify` to also scaffold Playwright
checks for native and enhanced submissions in Chromium, Firefox, and WebKit.
After `npm run install:browser`, run `npm run verify:browser` to produce
browser evidence for the `typehtml-verify/4` gate.

## Enable browser submission in a rich starter

Add `--with-browser` to a rich starter to enable JavaScript submission for
both the primary and preview buttons. The generated form also submits with
JavaScript disabled. Try the local package with:

```sh
node dist/cli.js init ../browser-app --profile rich --with-browser --runtime node --package-manager npm --package-source artifacts/0disoft-typehtml-1.6.0.tgz
cd ../browser-app
npm install
npm run install:browser
npm run verify:browser
```

For Bun, use `--runtime bun --package-manager bun` and run the same scripts
with `bun run`. `verify:browser` starts its own loopback server, runs each
action in Chromium with JavaScript on and off, and checks 422 input recovery,
error focus, the final redirect, and the number of POSTs. It reports the
directory of the redacted browser evidence. The generated `verify` script
also remains available for HTTP checks without a browser. `npm run dev` or
`bun run dev` builds the client bundle before starting the app.

## Starter files

| File | Purpose |
| --- | --- |
| `form.json` | Single authoritative form definition with arbitrary application fields |
| `generated/` | Types, form definition, hashes, and Doctor projection produced by `generate` |
| `index.html` | Native form snapshot used by Doctor and served by the example |
| `app.ts`, `server.ts` | Shared Web handler with a thin Node or Bun server entry point |
| `doctor.config.json` | Explicit HTML/form/action bindings and document URL |
| `package.json` | Install, generate, Doctor, and development commands |
| `README.md` | Instructions for the generated application |

Edit `form.json`, regenerate, and keep the HTML field names and constraints aligned. Run `generate:check` to detect stale generated output. The starter's local in-memory sessions represent anonymous visitors, not a real account system. Its operation is a teaching example without durable storage or exactly-once guarantees.

## Existing projects

Install `@0disoft/typehtml` (or a local tarball), import `defineForm` and `createFormHandler` from `@0disoft/typehtml/v1`, and connect the returned handler to a matching POST route. Keep your current renderer, router, authentication system, and package manager.

The [API guide](API.md) covers the handler hooks. Hooks must call your real policies and persistence code. A project that has no authenticated accounts must explicitly choose how it represents a public requester; TypeHTML does not infer access policy from field names.

## Generate and check form contracts

Use a JSON form manifest as the single source when you want both generated TypeScript types and Doctor projections:

```sh
typehtml generate --contract form.json --out-dir generated --root .
typehtml generate --contract form.json --out-dir generated --root . --check
typehtml doctor --config doctor.config.json
```

`--form` is an alias for `--contract`. `--root` defaults to the current working directory. Use the same root in the Doctor configuration so source paths and hashes resolve consistently. The output directory is dedicated to generated files: generation refuses to replace a directory containing unrelated files, an authoritative source, or an immutable design snapshot. `--check` changes no files and returns exit 1 when generated content is stale.

Doctor takes explicit HTML documents, document URLs, form IDs, and intended action IDs. It reads the static snapshot and its verified source projection. It does not execute a framework, render templates, run application imports, or discover every route.

| Doctor exit | Meaning |
| --- | --- |
| `0` | No blocking result for the configured gate |
| `1` | Confirmed blocking diagnostic |
| `2` | Configuration or execution error |
| `3` | Required declared analysis is incomplete |

An unsupported field or activation is not a successful check. Audit mode may allow partial results while retaining their analysis status in JSON. Use required rule groups when incomplete selected boundaries must block a release.

## Before deployment

The starter is a local learning application. Replace its local session and storage choices with your service's implementations. Configure the trusted origin explicitly, use HTTPS cookies, and add the rate limits your service requires. The generic form handler does not infer trusted proxy headers or a client IP.

Put database policy checks and mutations in the transaction that owns their consistency. Add your application's durable idempotency protocol where repeated POSTs could repeat an operation. The generic handler does not make external mail, payments, or arbitrary callbacks exactly once.
