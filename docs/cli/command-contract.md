# Command Contract

## 2.10 composition explanations

The compose command keeps its current JSON, flags and exit codes. Use the [read-only SDK](../releasing/2.10.0.md) with the same parts.json to inspect potential repairs.

## 2.9 revision verification

No flags or exit codes change. Keep release directories immutable until the command finishes. If a verification fails, inspect the pinned release and restore an intact copy before retrying. See [revision limits](../releasing/2.9.0.md).

## 2.8 combined analysis

2.8 adds an [SDK operation](../releasing/2.8.0.md). The CLI still runs check, snapshot and impact-index as independent commands with the existing output formats and exit codes.

## 2.7 SARIF output

Use `mensor check [root] [--config file] --sarif [--diagnose]`. Completed v4 checks write a single deterministic SARIF 2.1.0 run to stdout. Exit 0 means clean, 1 means violations, and 2 means unverified or a pre-report failure. A failure before report construction has empty stdout and a stderr message. --json and --sarif are mutually exclusive. See [PR handling](../releasing/2.7.0.md).

## 2.6 input diagnostics

Pass --diagnose to the default 2.x check, snapshot, impact-index, compile, bundle or review commands. On thrown input failures the CLI writes guidance to stderr and exits 2. With --json the same guidance replaces only failure.message in the v4 error envelope on stdout. Existing successful output, findings, manual decisions, batch rows and codes stay unchanged. Migration and standalone index tools retain their own options. See the [diagnostic examples](../releasing/2.6.0.md).

## 2.5 producer compatibility

The first line of --help uses the same full package version as --version. compare and impact reject unapproved static producers even if both versions match. Check the original package versions before retrying. See the [compatibility guide](../releasing/2.5.0.md).

A valid 1.x feature on the default check exits 2 with a FeatureContract v2 migration hint. Use `mensor migration-v1 check` only for replay. Unknown commands exit 2 with a help hint.

## 2.4 mixed deployment recovery

Use `mensor recovery-check . --recovery recovery.json --json` for a read-only mixed-state check. It accepts one explicit proposal. Exit codes are 0 for static success, 1 for a conflict, 2 for manual review or invalid input. Inspect kind, status, conflict and unchecked. See the [recovery guide](../releasing/2.4.0.md).

## 2.3 packed review

Use `mensor pack-review . --context review.json --out review.pack --json` for a portable input. Rollout, retention-check and release-review accept --pack in place of --context. Keep order files separate. See the [packed review guide](../releasing/2.3.0.md).

## 2.2 release composition

Use `mensor compose . --parts parts.json --json` to inspect coverage. Add `--out combined` for a fresh full release. Complete coverage exits 0, conflicting evidence exits 1, and gaps or invalid input exit 2. Require kind release-composition and status complete before using the release ID. See the [composition guide](../releasing/2.2.0.md).

## 2.1 action history

Run `mensor history . --lineage lineage.json --json` to check a pinned chain and explicit joins. Exit codes are 0 for passed, 1 for failed and 2 for manual or input errors. Require kind action-history and inspect status. See the [history guide](../releasing/2.1.0.md).

## Core commands

Use `mensor bundle . --genesis --out old` to start a reviewed lineage. Two-release review accepts `--context review.json` or a verified pack. The v4 error envelope identifies the producer with `"version": "2.14.0"`. Loose file pairs, rename flags and --full-server cannot authorize a release. See the [migration guide](../releasing/2.0.0.md).

## Earlier versions and migration-v1 replay

- Status: Active
- Owner: Maintainer

The [1.0 guide](../releasing/1.0.0.md) supersedes historical examples below.

## Runtime Target

The initial implementation targets Node.js 22 or newer and ESM. The runtime
floor was checked against the official Node.js release schedule when the
toolchain decision was recorded. Future CI must test the minimum supported
major and one newer supported major; package metadata alone is not compatibility
evidence.

## Commands

```text
mensor check [root] [--cache-dir <absolute-path> [--verify-cache]] [--config <path>] [--json] [--report-version 3] [--sarif]
mensor impact-index [root] [--config <path>] [--json]
mensor inspect-form [root] --source <file> [--json]
mensor impact [root] --baseline <path> --current <path> [--file <path> --export <name>] [--renames <path>] [--json]
mensor snapshot [root] [--config <path>] [--json]
mensor rollout [root] --baseline-bundle <dir> --current-bundle <dir> [--verify-order <path> | --order-template] [--renames <path>] [--json | --explain | --explain-json]
mensor rollout [root] --baseline <manifest> --current <manifest> --baseline-index <index> --current-index <index> [--verify-order <path> | --order-template] [--renames <path>] [--json | --explain | --explain-json]
mensor rollout [root] --baseline-bundle <dir> --current-bundle <dir> --verify-orders <path> ... [--renames <path>] [--json]
mensor rollout [root] --baseline <manifest> --current <manifest> --baseline-index <index> --current-index <index> --verify-orders <path> ... [--renames <path>] [--json]
mensor release-review [root] --baseline-bundle <dir> --current-bundle <dir> --verify-order <file> --retained <manifest> ... [--renames <file>] [--retained-renames <n>:<baseline|current>:<file> ...] [--full-server <baseline|current> ...] [--json]
mensor retention-check [root] --baseline-bundle <dir> --current-bundle <dir> --retained <manifest> ... [--retained-renames <n>:<baseline|current>:<file> ...] [--full-server <baseline|current> ...] [--json | --explain]
mensor retention-check [root] --baseline <manifest> --current <manifest> --retained <manifest> ... [--retained-renames <n>:<baseline|current>:<file> ...] [--full-server <baseline|current> ...] [--json | --explain]
mensor compatibility [root] --baseline <manifest> --current <manifest> [--renames <path>] [--json | --explain | --explain-json]
mensor compare [root] --baseline <path> --current <path> [--renames <path>] [--json]
mensor migrate [root] [--config <path>] [--json]
mensor index-node-routes [root] --source <path> --receiver request [--out <path>] [--json]
mensor bundle [root] [--config <path>] [--feature <id> ...] --out <new-directory> [--json]
mensor compile [root] [--config <path>] [--out <path>] [--json]
mensor compile [root] [--config <path>] --feature <id> [--feature <id> ...] --out <new-directory> [--json]
mensor index-hono-routes [root] --source <path> --receiver <name> [--out <path>] [--json]
mensor index-ts-forms [root] --source <path> --tag <identifier> [--out <path>] [--json]
mensor index-hono-jsx-forms [root] --source <path> --jsx-config <path> --build-config <path> --renderer <path> [--out <path>] [--json]
```

- [--verify-orders](../releasing/1.20.0.md) accepts 1 to 50 files with a 16 MiB individual and 32 MiB total limit. Use only the table or --json (rollout-order-batch v1). Only rollout with --verify-orders uses the batch exit policy. Other commands reject that option with usage exit 2. Batch exits in priority order are 3 for usage or I/O, 2 for invalid inputs or manual review, 1 for conflicts or blocked plans and 0 for all verified.
- [Deployment usage errors](../releasing/1.19.0.md) identify invalid retention options with a fixed example on stderr. Unknown deployment option names are withheld in parser errors. The JSON failure code remains cli.usage_invalid with exit 2.
- [release-review](../releasing/1.23.0.md) checks one order and retained pages from the same two bundles. The human view and release-review v1 JSON return 1 for confirmed failures, 2 for manual review and 0 only for static success. Usage and invalid inputs return 2, I/O and internal errors return 3. Order renames never propagate to retained pairs.
- [Retention bundle mode](../releasing/1.22.0.md) requires a pair of project-relative directories without individual server paths. A partial inclusion record conflicts with --full-server for that side. Missing inclusion never implies complete coverage. The retained files stay explicit.
- [retention-check](../releasing/1.18.0.md) checks 1–5 previous manifests against both servers. It returns 0 for compatible, 1 for incompatible, 2 for unknown or invalid input, and 3 for I/O or internal failure. Missing POST routes are uncertain unless the relevant inventory is declared complete.
- [--explain-json](../releasing/1.16.0.md) emits deployment-explanation v1 with command, report and notes. Use it alone as the output mode for compatibility or rollout, including rollout --verify-order. Use --json for release-review. Existing exit codes and v3 error envelopes apply. For --explain-json, retention-check and release-review, duplicate keys and schema instance paths are omitted from diagnostics. Use the issue code and available offsets or schema keywords.
- [--explain](../releasing/1.12.0.md) adds human advice to compatibility,
  retention-check and rollout. It cannot be combined with --json. Misuse returns exit 2.
  With valid input, verdicts and exit codes are unchanged.
- [Rollout bundle input](../releasing/1.15.0.md) requires two root-relative directories in place of all four artifact paths. Invalid inclusion records return 2. Missing required files return 3.
- [--order-template](../releasing/1.14.0.md) emits only order v1 on success, including with --json. It excludes --verify-order, --verify-orders, --explain and --explain-json. Blocked (1) and manual (2) send findings to stderr with empty stdout, or the non-planned plan to stdout with --json.
- [--verify-order](../releasing/1.13.0.md) accepts one root-relative order. For rollout, it checks that order alone. It returns 0 for verified, 1 for conflict or blocked, 2 for manual or invalid input and 3 for I/O or internal errors.
- The read-only rollout command returns 0 for planned, 1 for blocked,
  2 for manual review or invalid inputs, and 3 for filesystem or internal
  errors. See the [rollout guide](../releasing/1.8.0.md).
- The read-only compatibility command returns 0 for compatible, 1 for
  incompatible, 2 for unknown or invalid input, and 3 for filesystem or
  internal failure. See [matrix scope](../releasing/1.7.0.md).
- [bundle](../releasing/1.10.0.md) requires a fresh --out directory. It writes
  impact.json, optional inclusion.json and finally manifest.json. JSON stdout
  contains the manifest alone. A directory without manifest.json is incomplete.
- With --feature, compile requires a new directory for inclusion.json and
  manifest.json. JSON stdout contains just the v2 manifest. See
  [partial compilation](../releasing/1.6.0.md).
- Only check accepts --cache-dir. Use a private absolute directory outside
  the project. Optional --verify-cache compares against a full check and
  requires --cache-dir. Cache stats appear only on human stderr.
  See [incremental checks](../releasing/1.3.0.md).
- `root` defaults to the current working directory.
- `--config` defaults to `mensor.project.jsonc` inside `root`.
- `--json` selects the canonical machine-readable report.
- `--sarif` selects deterministic SARIF 2.1.0 output for a completed check. It
  is mutually exclusive with `--json` and `--report-version`.
- `--report-version` selects JSON revision `3` and is invalid without
  `--json`. The default is revision `3`. It is valid only for `check`.
- `--out` selects the artifact path relative to `root` and defaults to
  `.mensor/manifest.json` for `compile`, `mensor.route-index.json` for
  `index-hono-routes` and `index-node-routes`, and `mensor.form-index.json` for both form index commands.
- `--source` is repeatable for index commands. `--receiver` is
  repeatable for both route commands; `--tag` is repeatable only for
  `index-ts-forms`. Each command requires all of its named inputs.
- `--jsx-config`, `--build-config` and `--renderer` are required only for
  `index-hono-jsx-forms` and rejected by other commands.
- Artifact and configuration paths must resolve inside `root`. The optional
  private cache directory must be absolute and outside the project.
- Index output paths must be distinct from every selected source and activation
  input. Existing project and feature contracts are protected too. Selecting an input as `--out` is a usage failure (exit 2) before any
  artifact write; the input bytes are preserved. Path equality follows the host
  filesystem path rules, including case-insensitive Windows paths.
- Environment variables do not alter contract or rule behavior in the MVP.
- The read-only [inspect-form command](../releasing/1.9.0.md) takes one source and no contract. Missing or duplicate form IDs are observations, not a check verdict.
- The CLI applies compiler defaults of 10,000 discovered files, 1 MiB per
  source file, 64 MiB across the discovered source tree, and 64 directory
  levels below `sourceRoot`.

`fix`, `watch`, `init`, generic provider discovery, and plugin commands are not
part of the current CLI.

## Output

Human mode writes concise diagnostics for a terminal. JSON mode writes exactly
one JSON document followed by one LF newline to stdout. JSON mode does not emit
progress, color codes, banners, timing, or debug logs to stdout.

For an invalid feature contract, human mode retains the configuration error
line and may append up to three sorted, deduplicated decoder-path hints to
stderr. An otherwise-valid enum decoder rejected only for additional properties
gets a reminder that only `kind` and `values` are allowed; `trim` and `empty`
belong to text decoders. Ambiguous decoder candidates and malformed enum values
do not receive this hint. These hints use existing schema issues, without
rereading input files. JSON failure envelopes, error codes and exit codes are
unchanged.

When `check`, `compile` or `bundle` cannot find the selected project contract or one of
its parent directories, human mode adds the root-relative contract path and
suggests checking the selected root, `--config`, or creating the project and
referenced feature contracts. Installation does not create these files. The
hint is not used for a missing root, unrelated feature files, unreadable files
or wrong filesystem types. No extra filesystem reads or writes are performed.
The existing `filesystem` failure, `path.missing` code and exit status `3`
are preserved, as are JSON failure envelopes.

Check Output v3 includes schemaVersion, producer, analysisId, deployment,
actions, status, inspection, diagnostics and summary. Use parseCheckOutputV3.
Only passed is a green verdict. Unverified has priority over failed.
An external deployment requires a complete RouteIndex v2 for the declared
source and receiver pairs. Manifest deployments use generated dispatch.
Runtime behavior remains outside the static inspection boundary.

[Impact review](../releasing/1.2.0.md) uses two impact indexes, never a bare snapshot.
Its exit code follows check. The comparison remains a separate gate.

Snapshot prints JSON including the complete check and declared scope.
Compare never runs the application or recomputes either input. See the
[comparison rules](../releasing/1.1.0.md) for separate exit and approval rules.

The migrate command prints a read-only v1 upgrade plan. It never chooses
the deployment, writes a project, or promotes old evidence.

On a clean `compile`, human mode names the root-relative artifact path and JSON
mode writes the canonical RuntimeManifest v2 bytes after the same bytes have
been committed to disk. The CLI creates a temporary file in the destination
directory, flushes it, and renames it over the target. Compilation diagnostics,
invalid output paths, and write failures do not replace an existing artifact.
The destination parent must resolve inside `root`; directory and symbolic-link
targets are rejected.
The output must not replace a project/feature contract, configured index, or
source file consumed by compilation. Such a collision is a usage failure
(exit 2) and leaves the input untouched. The compiler supplies this input list;
the CLI also checks an existing destination for project or feature contract
content within the default input size limit. It does not rescan the tree.

For `index-node-routes`, select a returned request function with explicit
pathname rejection, GET return and POST rejection guards. Use its request
parameter name as the receiver. See the [bounded profiles](../releasing/1.0.0.md).

On a clean `index-hono-routes`, human mode names the root-relative RouteIndex
path and JSON mode writes the canonical RouteIndex v2 bytes after the same
bytes are committed to disk. The command reads only explicitly listed source
files, matches only explicitly named receiver identifiers, and never imports
application modules. Direct and chained static `get` and `post` calls are the
entire supported syntax. Dynamic paths, mounted/composed routers, `on`, `all`,
optional chains, invalid UTF-8, syntax errors, and unsafe paths
are configuration failures and preserve existing output. Empty sources remain in the index.

On a clean `index-ts-forms`, human mode names the root-relative FormIndex path
and JSON mode writes the canonical FormIndex v1 bytes after the same bytes are
committed to disk. The command reads only explicitly listed TypeScript or
JavaScript files and matches only explicitly named identifier tags. Static
no-substitution tagged templates use the compiler's pure HTML extractor.
Interpolation marks the source document incomplete rather than executing or
guessing the expression. Syntax errors, invalid UTF-8, unsafe paths, missing
tags, and any explicit source with no selected template are configuration
failures and preserve existing output. Tag matching is syntactic and does not
resolve aliases or shadowed bindings.

## Exit Status

`index-hono-jsx-forms` follows the same canonical output and atomic replacement
contract. It accepts only the explicit static HonoX subset in
[Hono JSX FormIndex v1](../architecture/hono-jsx-form-index-v1.md). It binds the
selected renderer and both configuration files into the artifact so stale
activation evidence fails consumer freshness checks. Unsupported form syntax
produces incomplete evidence, not a guessed complete form. Inputs are never
executed; successful indexing is not a runtime-behavior attestation.

Invalid JSX activation or source syntax exits 2. All indexers exit 3 for
missing or unreadable sources, changes during reads or failed output writes.
Its output must be a portable relative `.json` path distinct from every input.

- `0`: checking or compilation completed with no error diagnostics
- `1`: project contract violations were found; compile output was not replaced
- `2`: invalid arguments, configuration or unverified evidence
- `3`: an unexpected filesystem, parser, manifest-write, or internal failure
  prevented completion

Warnings alone do not produce exit status `1`. A failure before a report can be
constructed still respects `--json` by emitting a documented machine-readable
error envelope.

The failure envelope is:

```json
{
  "schemaVersion": 3,
  "producer": {
    "name": "mensor",
    "version": "1.23.0"
  },
  "status": "error",
  "failure": {
    "kind": "configuration",
    "code": "path.invalid",
    "message": "configFile contains an empty, current-directory, or parent-directory segment."
  }
}
```

All pre-report errors use the v3 error envelope without inspection.

`file` and `issues` are present only when the compiler failure owns those
facts. Revision 3 omits `file` when the rejected value is absolute,
backslash-delimited, or root-escaping rather than copying a non-canonical path
into the envelope. JSON failures go to stdout with one LF and no stderr output.
Human-mode setup failures go to stderr.

SARIF mode writes one SARIF 2.1.0 run for a completed report. Diagnostic
errors produce exit status 1 or 2 for unverified targets. Failures before report construction use
the normal human stderr path and do not fabricate a SARIF run.

## Failure Separation

Project violations are expected compiler results and prevent compile output.
Invalid configuration is a user-correctable setup failure. Filesystem and
internal failures must remain distinguishable so automation does not mistake a
broken checker or failed manifest write for a clean project.

## Compatibility

Command names, flag meaning, JSON field meaning, and exit statuses are public
contracts after the first preview release. Help text and prose may improve in a
patch release, but automation-facing meaning requires compatibility treatment.

## History explanations (2.11)

The history command retains its flags, JSON and exit codes. Use [explainHistory](../releasing/2.11.0.md) to inspect gaps and merge coverage separately.

## Review pack publication (2.12)

pack-review retains its flags and JSON output. The project directory must support hard links and staged reads. See [save and retry guidance](../releasing/2.12.0.md).

## Rollout order comparison (2.13)

rollout accepts --compare-to N with 2–50 --verify-order paths. N is one-based. Both --context and --pack support this opt-in output. Existing batch exit precedence (3, 1, 2, 0) is preserved. See [comparison semantics](../releasing/2.13.0.md).

## Recovery batches (2.14)

recovery-batch [root] --recovery batch.json [--json] accepts 1–10 candidate step arrays. Exit precedence is 1 for failed, 2 for manual or invalid, 0 for all passed. Shared errors exit 2. See [batch review](../releasing/2.14.0.md).

## Diagnostic guidance across review commands

With --diagnose, fixed option errors keep their corrective instructions, including the one-based --compare-to range. Oversized files and malformed recovery batch envelopes have separate guidance. For pack-review, check the destination name on an existing output, free disk space on a full volume, and confirm write permissions and hard link support on a link failure. No raw filesystem errors or order contents are included. Diagnostic labels are human guidance. Existing JSON envelopes and exit codes are unchanged.
