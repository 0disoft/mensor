import { parseFeatureContract, parseProjectContract, parseProjectContractV2 } from "@0disoft/mensor-contract";
import { readFileSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { parseArgs } from "node:util";

import {
  checkProject,
  checkRetentionFiles,
  inspectForm,
  type CheckProjectSuccess,
  createIncrementalChecker,
  compileProject,
  compileDeploymentArtifacts,
  deploymentBundleFiles,
  compilePartialProject,
  planMigration,
  snapshotProject,
  indexProjectImpact,
  traceImpactFiles,
  compareEvidenceFiles,
  planRolloutFiles,
  serializeRolloutOrder,
  verifyRolloutOrderFiles,
  compareDeploymentFiles,
  type CompilerFailure,
  type DeploymentExplanation,
} from "@0disoft/mensor-compiler";

import {
  HonoRouteIndexError,
  produceHonoRouteIndex,
} from "./hono-route-index.js";
import {
  produceTypeScriptTemplateFormIndex,
  TypeScriptTemplateFormIndexError,
} from "./typescript-template-form-index.js";
import {
  writeCanonicalArtifactAtomic,
  writeManifestAtomic,
  writePartialBundle,
  writeBundle,
} from "./manifest-output.js";
import { formatDiagnosticReportSarif } from "./sarif.js";
import { produceHonoJsxFormIndex } from "./hono-jsx-form-index.js";
import { normalizeSourcePath } from "./template-source.js";
import { retentionFlags, retentionOptions } from "./retention.js";
import { explanationFailure, formatExplanationJson, formatExplanations, formatRetention } from "./explain.js";
import { formatFormInspection } from "./inspect-form.js";
import { humanFailureHints } from "./human-failure-hints.js";
import type {
  CliFailureEnvelope,
  RunCliOptions,
} from "./types.js";

type CliReportVersion = 3;

export const cliVersion = readPackageVersion();

function readPackageVersion(): string {
  let value: unknown;
  try {
    value = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
  } catch {
    throw new Error("CLI package metadata must contain valid JSON.");
  }
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !("version" in value) ||
    typeof value.version !== "string" ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(value.version)
  ) {
    throw new Error("CLI package metadata must declare a semantic version.");
  }
  return value.version;
}

const helpText = `Usage: mensor <check|compile|index-hono-routes|index-node-routes|index-ts-forms|index-hono-jsx-forms|migrate|snapshot|compare|impact-index|impact|compatibility|retention-check|rollout|inspect-form|bundle> [root] [options]

Commands:
  bundle             Write manifest and full impact index together to a new --out directory.
  inspect-form       List static forms before writing contracts. Requires one --source.
  rollout            Plan route groups and reverse order without deploying.
  retention-check    Check already open pages against baseline and current servers.
  compatibility      Compare old and new manifest pages against both servers.
  impact-index       Capture symbol references and action evidence as JSON.
  impact             Trace changed exports to affected forms in two indexes.
  snapshot           Print the check and comparison scope as JSON.
  compare            Compare two snapshots or Check Output v3 reports.
  migrate            Print a read-only v1 migration plan as JSON.
  check              Check project contracts against static source facts.
  compile            Check contracts and atomically write a runtime manifest.
  index-node-routes  Index a bounded Node request router.
  index-hono-routes  Produce a source-bound RouteIndex from explicit Hono sources.
  index-ts-forms     Produce a FormIndex from explicit tagged HTML templates.
  index-hono-jsx-forms Produce a FormIndex from explicit HonoX TSX routes.

Options:
  --file <path>      Select a project-relative symbol file for impact.
  --export <name>    Select an export in --file, even if unchanged.
  --order-template         Print an editable JSON order for a planned rollout.
  --verify-order <path>    Verify a proposed rollout and rollback order.
  --baseline-bundle <dir>  Baseline deployment bundle for rollout.
  --current-bundle <dir>   Current deployment bundle instead of four file paths.
  --baseline-index <path>  Baseline impact index for rollout.
  --current-index <path>   Current impact index for rollout.
  --retained <path>  Earlier page manifest for retention-check. Repeat 1 to 5 times.
  --retained-renames <n>:<baseline|current>:<path>  Reviewed moves for one retained pair.
  --full-server <baseline|current>  Declare a complete POST inventory for retention-check.
  --baseline <path>  Baseline for compare, compatibility, retention-check, rollout or impact.
  --current <path>   Current artifact (root-relative).
  --renames <path>   Reviewed action moves for compare, impact, compatibility or rollout.
  --cache-dir <path> Enable incremental check in a private absolute directory outside the project.
  --verify-cache     Compare the incremental check with a complete check and return the latter on drift.
  --config <path>    Root-relative project contract path.
  --explain-json     Emit the deployment report and structured reasons for CI.
  --explain          Explain compatibility, retention-check or rollout in human output only.
  --json             Write one canonical JSON document to stdout.
  --sarif            Write SARIF 2.1.0 for a completed check to stdout.
  --feature <id>     Select features for compile or bundle. Repeatable. --out must name a new directory.
  --out <path>       Root-relative output path.
  --source <path>    One path for inspect-form; repeat for index commands.
  --receiver <name>  Router receiver identifier; repeat for multiple receivers.
  --tag <name>       Tagged-template identifier; repeat for multiple tags.
  --jsx-config <path> Standalone Hono JSX TypeScript configuration.
  --build-config <path> Explicit static HonoX Vite configuration.
  --renderer <path>  Explicit transparent Hono _renderer.tsx.
  --report-version   Select check JSON output revision 3. Requires --json.
  --help             Show this help.
`;

function rolloutOptions(command: string | undefined, values: ReturnType<typeof parseArgs>["values"]) {
  const orders = stringArray(values["verify-order"]) ?? [];
  const template = values["order-template"] === true;
  if (template && (command !== "rollout" || orders.length || values["explain"] === true)) {
    return { error: "Use --order-template with rollout without --verify-order or --explain." };
  }
  if (orders.length && (orders.length !== 1 || !orders[0] || command !== "rollout")) {
    return { error: "Use --verify-order once with rollout and an order path." };
  }
  const left = stringArray(values["baseline-bundle"]) ?? [];
  const right = stringArray(values["current-bundle"]) ?? [];
  if (left.length || right.length) {
    if (command !== "rollout" || left.length !== 1 || right.length !== 1 || !left[0] || !right[0] ||
        ["baseline","current","baseline-index","current-index","config"].some(key => values[key] !== undefined)) {
      return { error: "Use rollout with --baseline-bundle and --current-bundle once each, without individual paths or --config." };
    }
    return { template, order: orders[0], bundles: { baselineBundle: left[0], currentBundle: right[0] } };
  }
  return { template, order: orders[0] };
}

export async function runCli(options: RunCliOptions): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...options.argv],
      allowPositionals: true,
      strict: true,
      options: {
        config: { type: "string" },
        "cache-dir": { type: "string", multiple: true },
        "verify-cache": { type: "boolean" },
        file: { type: "string", multiple: true },
        export: { type: "string", multiple: true },
        "order-template": { type: "boolean" },
        "verify-order": { type: "string", multiple: true },
        "baseline-bundle": { type: "string", multiple: true },
        "current-bundle": { type: "string", multiple: true },
        "baseline-index": { type: "string", multiple: true },
        "current-index": { type: "string", multiple: true },
        retained: { type: "string", multiple: true },
        "retained-renames": { type: "string", multiple: true },
        "full-server": { type: "string", multiple: true },
        baseline: { type: "string", multiple: true },
        current: { type: "string", multiple: true },
        renames: { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
        json: { type: "boolean" },
        explain: { type: "boolean" },
        "explain-json": { type: "boolean" },
        feature: { type: "string", multiple: true },
        out: { type: "string" },
        receiver: { type: "string", multiple: true },
        "report-version": { type: "string" },
        sarif: { type: "boolean" },
        source: { type: "string", multiple: true },
        tag: { type: "string", multiple: true },
        "jsx-config": { type: "string" },
        "build-config": { type: "string" },
        renderer: { type: "string" },
      },
    });
  } catch (error) {
    return writeUsageFailure(
      options,
      options.argv.includes("--explain-json") ? "Invalid arguments for --explain-json. Check --help." : errorMessage(error),
      options.argv.includes("--json") || options.argv.includes("--explain-json"),
      3,
    );
  }

  const explainJson = parsed.values["explain-json"] === true;
  const json = parsed.values["json"] === true || explainJson;
  const sarif = parsed.values["sarif"] === true;
  const rawReportVersion = parsed.values["report-version"];
  const reportVersionValue = typeof rawReportVersion === "string"
    ? rawReportVersion
    : undefined;
  if (rawReportVersion !== undefined && reportVersionValue === undefined) {
    return writeUsageFailure(
      options,
      "--report-version requires one value.",
      json,
      3,
    );
  }
  const reportVersion = parseReportVersion(reportVersionValue);
  if (reportVersion === undefined) {
    return writeUsageFailure(
      options,
      "--report-version must be 3. Use the 0.x CLI to read earlier projects.",
      json,
      3,
    );
  }
  if (reportVersionValue !== undefined && !json && !sarif) {
    return writeUsageFailure(
      options,
      "--report-version requires --json.",
      false,
      reportVersion,
    );
  }
  if (explainJson && (sarif || parsed.values["json"] || parsed.values["explain"] || parsed.values["order-template"])) {
    return writeUsageFailure(options, "Use --explain-json without --json, --explain, --sarif or --order-template.", true, reportVersion);
  }
  if (sarif && json) {
    return writeUsageFailure(
      options,
      "--sarif and --json cannot be combined.",
      false,
      reportVersion,
    );
  }
  if (sarif && reportVersionValue !== undefined) {
    return writeUsageFailure(
      options,
      "--sarif cannot be combined with --report-version.",
      false,
      reportVersion,
    );
  }
  if (parsed.values["help"] === true) {
    options.stdout(helpText);
    return 0;
  }
  const command = parsed.positionals[0];
  if (explainJson && command !== "compatibility" && command !== "rollout") {
    return writeUsageFailure(options, "Use --explain-json with compatibility or rollout.", true, reportVersion);
  }
  if (command === "retention-check") {
    if (parsed.positionals.length > 2) return writeUsageFailure(options, "Specify at most one comparison root.", json, reportVersion);
    const inputs = retentionOptions(path.resolve(options.cwd, parsed.positionals[1] ?? "."), parsed.values);
    if (typeof inputs === "string") return writeUsageFailure(options, inputs, json, reportVersion);
    const result = await checkRetentionFiles(inputs);
    if (!result.ok) {
      writeFailure(options, result.failure, json, reportVersion);
      return result.failure.kind === "configuration" ? 2 : 3;
    }
    const { report } = result;
    options.stdout(json ? JSON.stringify(report, null, 2) + "\n" : formatRetention(report, parsed.values["explain"] === true));
    return report.status === "compatible" ? 0 : report.status === "incompatible" ? 1 : 2;
  }
  if (retentionFlags.some(key => parsed.values[key] !== undefined)) {
    return writeUsageFailure(options, "Use --retained, --retained-renames and --full-server only with retention-check.", json, reportVersion);
  }
  const mode = rolloutOptions(command, parsed.values);
  if (mode.error) return writeUsageFailure(options, mode.error, json, reportVersion);
  const explain = parsed.values["explain"] === true;
  if (explain && (json || (command !== "compatibility" && command !== "rollout"))) {
    return writeUsageFailure(options, "Use --explain with compatibility or rollout without --json.", json, reportVersion);
  }
  if (command === "inspect-form") {
    const sources = stringArray(parsed.values["source"]);
    if (parsed.positionals.length > 2 || sources?.length !== 1 || !sources[0] ||
        Object.keys(parsed.values).some(key => key !== "source" && key !== "json")) {
      return writeUsageFailure(options, "Use inspect-form [root] --source <relative HTML path> [--json].", json, reportVersion);
    }
    const result = await inspectForm({
      root: path.resolve(options.cwd, parsed.positionals[1] ?? "."),
      source: sources[0].replaceAll("\\", "/"),
    });
    if (!result.ok) {
      writeFailure(options, result.failure, json, reportVersion);
      return result.failure.kind === "configuration" ? 2 : 3;
    }
    options.stdout(json ? JSON.stringify(result.report, null, 2) + "\n" : formatFormInspection(result.report));
    return 0;
  }
  const routeIndex = command === "index-hono-routes" || command === "index-node-routes";
  const indexCommand = routeIndex || command === "index-ts-forms" || command === "index-hono-jsx-forms";
  if (
    (
      command !== "check" && command !== "migrate" && command !== "snapshot" && command !== "compare" &&
      command !== "rollout" && command !== "compatibility" && command !== "impact" && command !== "impact-index" &&
      command !== "compile" && command !== "bundle" &&
      !indexCommand
    ) ||
    parsed.positionals.length > 2
  ) {
    return writeUsageFailure(
      options,
      "Expected command check, inspect-form, compile, bundle, migrate, snapshot, compare, compatibility, retention-check, rollout, impact, impact-index, index-hono-routes, index-node-routes, index-ts-forms, or index-hono-jsx-forms and at most one project root.",
      json,
      reportVersion,
    );
  }

  const features = stringArray(parsed.values["feature"]) ?? [];
  const bundle = command === "bundle";
  if (bundle && parsed.values["out"] === undefined) {
    return writeUsageFailure(options, "Use bundle --out <new directory> [--feature <id>].", json, reportVersion);
  }
  if (features.length && !bundle && (command !== "compile" || parsed.values["out"] === undefined)) {
    return writeUsageFailure(options, "Use compile --feature <id> --out <new directory>.", json, reportVersion);
  }
  const cachePaths = stringArray(parsed.values["cache-dir"]) ?? [];
  const verify = parsed.values["verify-cache"] === true;
  const cacheDirectory = cachePaths[0];
  if ((cachePaths.length || verify) && (command !== "check" || cachePaths.length !== 1 ||
      !cacheDirectory || !path.isAbsolute(cacheDirectory))) {
    return writeUsageFailure(options, "Use check --cache-dir <absolute private directory> [--verify-cache].", json, reportVersion);
  }
  const oldIndexes = stringArray(parsed.values["baseline-index"]) ?? [];
  const newIndexes = stringArray(parsed.values["current-index"]) ?? [];
  const indexPaths = oldIndexes.length === 1 && newIndexes.length === 1 && oldIndexes[0] && newIndexes[0]
    ? { baselineIndex: oldIndexes[0], currentIndex: newIndexes[0] } : undefined;
  if (!mode.bundles && (command === "rollout" ? !indexPaths
    : oldIndexes.length || newIndexes.length)) {
    return writeUsageFailure(options, "Use rollout with --baseline-index and --current-index.", json, reportVersion);
  }
  const baseline = stringArray(parsed.values["baseline"]);
  const current = stringArray(parsed.values["current"]);
  const renames = stringArray(parsed.values["renames"]);
  const file = stringArray(parsed.values["file"]) ?? [];
  const selected = stringArray(parsed.values["export"]) ?? [];
  if ((file.length || selected.length) &&
      (command !== "impact" || file.length !== 1 || selected.length !== 1 || !file[0] || !selected[0])) {
    return writeUsageFailure(options, "Use --file and --export together with impact.", json, reportVersion);
  }
  if (command !== "rollout" && command !== "compatibility" && command !== "compare" && command !== "impact" && ["baseline", "current", "renames"].some(k => parsed.values[k] !== undefined)) {
    return writeUsageFailure(options, "--baseline, --current and --renames require compare, impact, rollout or compatibility.", json, reportVersion);
  }
  if (command !== "check" && reportVersionValue !== undefined) {
    return writeUsageFailure(
      options,
      "--report-version is available only for check.",
      json,
      reportVersion,
    );
  }
  if (command !== "check" && sarif) {
    return writeUsageFailure(
      options,
      "--sarif is available only for check.",
      false,
      reportVersion,
    );
  }
  if ((command === "check" || command === "migrate" || command === "snapshot" || command === "compare" || command === "impact-index" || command === "impact" || command === "rollout" || command === "compatibility") && parsed.values["out"] !== undefined) {
    return writeUsageFailure(
      options,
      "--out is available only for compile, bundle and index commands.",
      json,
      reportVersion,
    );
  }
  if (
    indexCommand
    && parsed.values["config"] !== undefined
  ) {
    return writeUsageFailure(
      options,
      "--config is unavailable for index commands.",
      json,
      reportVersion,
    );
  }
  if (
    !indexCommand &&
    (
      parsed.values["source"] !== undefined
      || parsed.values["receiver"] !== undefined
      || parsed.values["tag"] !== undefined
    )
  ) {
    return writeUsageFailure(
      options,
      "--source requires inspect-form or an index command. --receiver and --tag require an index command.",
      json,
      reportVersion,
    );
  }

  const root = path.resolve(options.cwd, parsed.positionals[1] ?? ".");
  const jsxConfig = parsed.values["jsx-config"];
  const buildConfig = parsed.values["build-config"];
  const renderer = parsed.values["renderer"];
  if (command !== "index-hono-jsx-forms" && [jsxConfig, buildConfig, renderer].some((value) => value !== undefined)) {
    return writeUsageFailure(options, "--jsx-config, --build-config and --renderer are available only for index-hono-jsx-forms.", json, reportVersion);
  }
  if (command === "index-hono-jsx-forms" && [jsxConfig, buildConfig, renderer].some((value) => typeof value !== "string" || value.length === 0)) {
    return writeUsageFailure(options, "JSX indexing requires --jsx-config, --build-config and --renderer.", json, reportVersion);
  }
  const configValue = parsed.values["config"];
  if (
    typeof configValue === "string" &&
    (path.isAbsolute(configValue) || path.win32.isAbsolute(configValue))
  ) {
    writeFailure(
      options,
      {
        kind: "configuration",
        code: "cli.config_not_relative",
        message: "--config must be relative to the selected project root.",
        file: configValue,
      },
      json,
      reportVersion,
    );
    return 2;
  }
  if (!routeIndex && parsed.values["receiver"] !== undefined) {
    return writeUsageFailure(
      options,
      "--receiver is available only for index-hono-routes and index-node-routes.",
      json,
      reportVersion,
    );
  }
  if (command !== "index-ts-forms" && parsed.values["tag"] !== undefined) {
    return writeUsageFailure(
      options,
      "--tag is available only for index-ts-forms.",
      json,
      reportVersion,
    );
  }
  const config =
    typeof configValue === "string"
      ? configValue.replaceAll("\\", "/")
      : undefined;
  if (command === "compare" || command === "impact" || command === "rollout" || command === "compatibility") {
    const pair = baseline?.length === 1 && current?.length === 1 && baseline[0] && current[0]
      ? { baseline: baseline[0], current: current[0] } : undefined;
    const source = mode.bundles ? { rollout: mode.bundles }
      : pair && indexPaths ? { rollout: { ...pair, ...indexPaths } }
      : pair && { comparison: pair };
    if (config !== undefined || !source || (renames && (renames.length > 1 || renames[0] === ""))) {
      if (mode.bundles) return writeUsageFailure(options, "Use at most one non-empty --renames path.", json, reportVersion);
      const indexes = command === "rollout" ? " --baseline-index <file> --current-index <file>" : "";
      return writeUsageFailure(options, "Use " + command + " --baseline <file> --current <file>" + indexes + " [--renames <file>].", json, reportVersion);
    }
    const common = { root, ...(renames?.[0] ? { renames: renames[0] } : {}) };
    const notes: DeploymentExplanation[] | undefined = explain || explainJson ? [] : undefined;
    if (source.rollout) {
      const files = { ...common, ...source.rollout };
      const result = mode.order ? await verifyRolloutOrderFiles({ ...files, order: mode.order }, notes)
        : await planRolloutFiles(files, notes);
      if (!result.ok) {
        writeFailure(options, explainJson ? explanationFailure(result.failure) : result.failure, json, reportVersion);
        return result.failure.kind === "configuration" ? 2 : 3;
      }
      const { report } = result;
      if (mode.template && !("conflict" in report)) {
        const template = serializeRolloutOrder(report);
        if (template !== undefined) {
          options.stdout(template);
          return 0;
        }
        if (json) options.stdout(JSON.stringify(report, null, 2) + "\n");
        else {
          options.stderr("Rollout " + report.status + ". No order generated. Run rollout with --explain instead of --order-template.\n");
          for (const finding of report.findings) options.stderr(finding + "\n");
        }
        return report.status === "blocked" ? 1 : 2;
      }
      if (explainJson && notes) options.stdout(formatExplanationJson(report, notes));
      else if (json) options.stdout(JSON.stringify(report, null, 2) + "\n");
      else {
        if ("conflict" in report) {
          options.stdout("Rollout order " + report.status + "\n");
          const issue = report.conflict;
          if (issue) {
            options.stdout(issue.direction + " step " + issue.step + " requires " + JSON.stringify(issue.first) +
              " before " + JSON.stringify(issue.then) + " formId=" + JSON.stringify(issue.formId) +
              " reasons=" + issue.reasons.join(", ") + "\n");
          }
        } else {
          options.stdout("Rollout " + report.status + "\n");
          for (const direction of ["forward", "rollback"] as const) {
            report[direction].forEach((group, i) => options.stdout(direction + " " + (i + 1) + " " + JSON.stringify(group) + "\n"));
          }
        }
        if (notes) {
          if (report.status === "blocked") options.stdout("A page fails against its own server. Fix that revision before rollout.\n");
          if (report.status === "manual") options.stdout("Resolve uncertain evidence before choosing an order.\n");
          if ("conflict" in report && report.conflict?.direction === "rollback") {
            options.stdout("The following constraints describe forward rollout. Reverse them for rollback.\n");
          }
          options.stdout(formatExplanations(notes));
        } else {
          for (const finding of report.findings) options.stdout(finding + "\n");
        }
        options.stdout("Manual checks " + report.manualChecks.join(", ") + "\n");
      }
      return report.status === "planned" || report.status === "verified" ? 0 : report.status === "manual" ? 2 : 1;
    }
    const inputs = { ...common, ...source.comparison };
    if (command === "compatibility") {
      const result = await compareDeploymentFiles(inputs, notes);
      if (!result.ok) {
        writeFailure(options, explainJson ? explanationFailure(result.failure) : result.failure, json, reportVersion);
        return result.failure.kind === "configuration" ? 2 : 3;
      }
      const { report } = result;
      if (explainJson && notes) options.stdout(formatExplanationJson(report, notes));
      else if (json) options.stdout(JSON.stringify(report, null, 2) + "\n");
      else if (notes) options.stdout("Compatibility " + report.status + "\n" + formatExplanations(notes));
      else for (const pair of report.pairs) {
        options.stdout(pair.pageRevision + " pages -> " + pair.serverRevision + " server " + pair.status + "\n");
        for (const form of pair.forms) {
          if (form.issues.length) options.stdout("  " + JSON.stringify([form.page, form.formId, form.path, form.issues]) + "\n");
        }
      }
      return report.status === "compatible" ? 0 : report.status === "incompatible" ? 1 : 2;
    }
    if (command === "impact") {
      const impact = await traceImpactFiles({
        ...inputs, ...(file[0] && selected[0] ? { symbol: { file: file[0], name: selected[0] } } : {}),
      });
      if (!impact.ok) {
        writeFailure(options, impact.failure, json, reportVersion);
        return impact.failure.kind === "configuration" ? 2 : 3;
      }
      const { report } = impact;
      if (json) options.stdout(JSON.stringify(report, null, 2) + "\n");
      else {
        options.stdout("Affected actions: " + report.summary.affected + " (unknown: " + report.summary.unknown + ")\n");
        for (const item of report.affected) {
          for (const revision of ["before", "after"] as const) {
            const side = item[revision];
            if (!side) continue;
            const origin = side.chain.map(s => s.file + "#" + s.name + ":" + (s.range.start.line + 1));
            if (side.registration) origin.push(side.registration.file + ":" + (side.registration.range.start.line + 1));
            origin.push(side.path, JSON.stringify(side.key), side.form.file + "#" + side.formId + ":" + (side.form.range.start.line + 1));
            options.stdout(revision + " [" + side.certainty + "] " + origin.join(" -> ") + "\n");
          }
        }
      }
      return report.currentStatus === "passed" ? 0 : report.currentStatus === "failed" ? 1 : 2;
    }
    const result = await compareEvidenceFiles(inputs);
    if (!result.ok) {
      writeFailure(options, result.failure, json, reportVersion);
      return result.failure.kind === "configuration" ? 2 : 3;
    }
    const { comparison } = result;
    if (json) options.stdout(JSON.stringify(comparison, null, 2) + "\n");
    else {
      options.stdout("Evidence comparison (" + comparison.coverage + "): " + comparison.status + "\n");
      for (const change of comparison.changes) {
        const label = change.key ? JSON.stringify(change.key) : "project";
        options.stdout(change.kind + " " + label + " " + change.field + " " +
          JSON.stringify(change.before) + " -> " + JSON.stringify(change.after) + "\n");
      }
    }
    return comparison.status === "passed" ? 0 : comparison.status === "regressed" ? 1 : 2;
  }
  if (command === "migrate") {
    const result = await planMigration(root, config);
    if (!result.ok) {
      writeFailure(options, result.failure, json, reportVersion);
      return result.failure.kind === "configuration" ? 2 : 3;
    }
    options.stdout(JSON.stringify(result.plan, null, 2) + "\n");
    return 0;
  }
  if (indexCommand) {
    const sources = stringArray(parsed.values["source"]);
    const selector = routeIndex ? "receiver" : "tag";
    const selectors = stringArray(parsed.values[selector]);
    if (sources === undefined || selectors === undefined) {
      return writeUsageFailure(options, "--source and --" + selector + " must each contain string values.", json, reportVersion);
    }
    const outputValue = parsed.values["out"];
    const output = typeof outputValue === "string"
      ? normalizeRelativeOutput(outputValue)
      : routeIndex ? "mensor.route-index.json" : "mensor.form-index.json";
    if (output === undefined) {
      return writeUsageFailure(options, "--out must be relative to the selected project root.", json, reportVersion);
    }

    const artifact = routeIndex ? "RouteIndex" : "FormIndex";
    const prefix = routeIndex ? "route_indexer" : "form_indexer";
    const inputs = { root, sources, producerVersion: cliVersion };
    try {
      let text: string;
      let label: string;
      let inputFiles = sources;
      if (routeIndex) {
        const kind = command === "index-node-routes" ? "node" : "hono";
        label = kind === "node" ? "Node" : "Hono";
        ({ text } = await produceHonoRouteIndex({ ...inputs, kind, receivers: selectors }));
      } else if (command === "index-hono-jsx-forms") {
        normalizeSourcePath(output);
        if (!output.endsWith(".json") || [...sources, String(jsxConfig), String(buildConfig), String(renderer)]
          .some((file) => path.relative(path.resolve(root, file.replaceAll("\\", "/")), path.resolve(root, output)) === "")) {
          throw new TypeScriptTemplateFormIndexError("hono_jsx.output_invalid", "JSX output must be a JSON path distinct from every input.", output);
        }
        label = "Hono JSX";
        const produced = await produceHonoJsxFormIndex({
          ...inputs, jsxConfig: String(jsxConfig), buildConfig: String(buildConfig), renderer: String(renderer),
        });
        text = produced.text;
        inputFiles = produced.value.documents.map(document => document.path);
      } else {
        label = "TypeScript";
        ({ text } = await produceTypeScriptTemplateFormIndex({ ...inputs, tags: selectors }));
      }
      if (await outputOverlapsInputs(root, output, inputFiles)) {
        return writeUsageFailure(options, "--out must not replace an indexing input or project contract. Choose a separate artifact path.", json, reportVersion);
      }
      await writeCanonicalArtifactAtomic(root, output, text);
      options.stdout(json ? text : "Wrote " + label + " " + artifact + " to " + output + ".\n");
      return 0;
    } catch (error) {
      if ((routeIndex && error instanceof HonoRouteIndexError) ||
          (!routeIndex && error instanceof TypeScriptTemplateFormIndexError)) {
        const io = ["root_invalid", "source_read_failed", "source_changed"]
          .some(code => error.code === prefix + "." + code);
        writeFailure(options, {
          kind: io ? "filesystem" : "configuration",
          code: error.code,
          message: error.message,
          ...(error.file === undefined ? {} : { file: error.file }),
        }, json, reportVersion);
        return io ? 3 : 2;
      }
      writeFailure(options, {
        kind: "filesystem",
        code: prefix + ".output_write_failed",
        message: "The " + artifact + " could not be written atomically.",
        file: output,
      }, json, reportVersion);
      return 3;
    }
  }
  const checkOptions = {
    root,
    producerVersion: cliVersion,
    ...(config === undefined ? {} : { configFile: config }),
  };
  if (command === "snapshot" || command === "impact-index") {
    const result = command === "snapshot" ? await snapshotProject(checkOptions) : await indexProjectImpact(checkOptions);
    if (!result.ok) {
      writeFailure(options, result.failure, json, reportVersion, config ?? "mensor.project.jsonc");
      return result.failure.kind === "configuration" ? 2 : 3;
    }
    options.stdout(JSON.stringify("index" in result ? result.index : result.snapshot, null, 2) + "\n");
    const status = ("index" in result ? result.index.snapshot : result.snapshot).report.status;
    return status === "passed" ? 0 : status === "failed" ? 1 : 2;
  }
  if (command === "compile" || bundle) {
    const outputValue = parsed.values["out"];
    const output = typeof outputValue === "string"
      ? normalizeRelativeOutput(outputValue)
      : ".mensor/manifest.json";
    if (output === undefined) {
      return writeUsageFailure(
        options,
        "--out must be relative to the selected project root.",
        json,
        reportVersion,
      );
    }
    if ((bundle || features.length) && (output.toLowerCase() === ".mensor/manifest.json" ||
        output.toLowerCase().startsWith(".mensor/manifest.json/") || output.includes(":"))) {
      return writeUsageFailure(options, bundle ? "Choose a separate bundle directory." : "Choose a separate partial output directory.", json, reportVersion);
    }
    const compiled = bundle
      ? await compileDeploymentArtifacts(checkOptions, features.length ? features : undefined)
      : features.length
        ? await compilePartialProject(checkOptions, features)
        : await compileProject(checkOptions);
    if (!compiled.ok) {
      if (compiled.kind === "diagnostics") {
        writeReport(options, compiled.report, json);
        return compiled.report.status === "unverified" ? 2 : 1;
      }
      const exitCode = compiled.failure.kind === "configuration" ? 2 : 3;
      writeFailure(options, compiled.failure, json, reportVersion, config ?? "mensor.project.jsonc");
      return exitCode;
    }
    const manifestText = `${JSON.stringify(compiled.manifest, null, 2)}\n`;
    try {
      if (await outputOverlapsInputs(root, output, compiled.inputFiles)) {
        return writeUsageFailure(options, "--out must not replace a compilation input. Choose a separate artifact path.", json, reportVersion);
      }
      if ("index" in compiled) {
        await writeBundle(root, output, {
          manifest: manifestText,
          impact: JSON.stringify(compiled.index, null, 2) + "\n",
          ...("inclusion" in compiled ? { inclusion: JSON.stringify(compiled.inclusion, null, 2) + "\n" } : {}),
        });
      } else if ("inclusion" in compiled) {
        await writePartialBundle(root, output, manifestText, JSON.stringify(compiled.inclusion, null, 2) + "\n");
      } else {
        await writeManifestAtomic(root, output, manifestText);
      }
    } catch {
      writeFailure(
        options,
        {
          kind: "filesystem",
          code: bundle ? "cli.bundle_write_failed" : "cli.manifest_write_failed",
          message: bundle ? "Bundle output needs a new, unused directory under the project root. Check --out and write permissions."
            : features.length ? "Partial output needs a new, unused directory under the project root. Check --out and write permissions."
            : "The runtime manifest could not be written atomically.",
          file: output,
        },
        json,
        reportVersion,
      );
      return 3;
    }
    const destination = features.length ? output + "/" + deploymentBundleFiles.manifest : output;
    options.stdout(json ? manifestText : bundle ? "Wrote deployment bundle to " + output + ".\n"
      : "Wrote runtime manifest to " + destination + ".\n");
    return 0;
  }
  const incremental = cacheDirectory
    ? await createIncrementalChecker({ cacheDirectory, verify }).check(checkOptions)
    : undefined;
  if (incremental && !json && !sarif) {
    const stats = incremental.stats;
    options.stderr("Incremental " + stats.mode + " (" + stats.storage + "): " +
      stats.reusedActions + " actions, " + stats.reusedModules + " modules and " +
      stats.reusedDocuments + " documents reused" +
      (verify ? stats.verified ? ", full check matched" : ", full result used" : "") + ".\n");
  }
  const result = incremental?.result ?? await checkProject(checkOptions);
  if (!result.ok) {
    const exitCode = result.failure.kind === "configuration" ? 2 : 3;
    writeFailure(options, result.failure, json, reportVersion, config ?? "mensor.project.jsonc");
    return exitCode;
  }

  if (sarif) {
    options.stdout(formatDiagnosticReportSarif(result.report));
  } else if (!json && result.report.diagnostics.length === 0) {
    options.stdout("No contract violations found.\n");
  } else {
    writeReport(options, result.report, json);
  }
  if (result.report.status === "unverified") return 2;
  return result.report.summary.errorCount === 0 ? 0 : 1;
}

function writeReport(
  options: RunCliOptions,
  report: CheckProjectSuccess["report"],
  json: boolean,
): void {
  if (json) {
    options.stdout(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  for (const diagnostic of report.diagnostics) {
    options.stdout(
      `${diagnostic.file}:${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} ${diagnostic.code} ${diagnostic.message}\n`,
    );
    if (diagnostic.code === "form.method_mismatch" || diagnostic.code === "form.action_mismatch") {
      options.stdout("  hint: " + diagnostic.repair.hint + "\n");
      for (const related of diagnostic.related) {
        const { line, character } = related.range.start;
        options.stdout("  " + related.file + ":" + (line + 1) + ":" + (character + 1) + " " + related.message + "\n");
      }
    }
  }
}

async function outputOverlapsInputs(root: string, output: string, inputs: readonly string[]): Promise<boolean> {
  const destination = path.resolve(root, output);
  const inputPaths = inputs.map((input) => path.resolve(root, input.replaceAll("\\", "/")));
  if (inputPaths.some((input) => path.relative(input, destination) === "")) return true;
  const resolvedDestination = await realpath(destination).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (resolvedDestination === undefined) return false;
  const relative = path.relative(await realpath(root), resolvedDestination);
  if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
    if (/^(?:mensor\.project|feature\.mensor)\.jsonc?$/iu.test(path.basename(relative))) return true;
    const info = await stat(resolvedDestination);
    if (info.isFile() && info.size <= 1_048_576) {
      const prior = await readFile(resolvedDestination, "utf8");
      if (parseProjectContractV2(prior).ok || parseProjectContract(prior).ok || parseFeatureContract(prior).ok) return true;
    }
  }
  for (const input of inputPaths) {
    if (path.relative(await realpath(input), resolvedDestination) === "") return true;
  }
  return false;
}

function normalizeRelativeOutput(value: string): string | undefined {
  if (
    value.length === 0 || value.includes(":") || value.includes("\0") ||
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value)
  ) {
    return undefined;
  }
  const normalized = value.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return undefined;
  }
  return normalized;
}

function stringArray(value: unknown): readonly string[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    return undefined;
  }
  return value;
}

function writeUsageFailure(
  options: RunCliOptions,
  message: string,
  json: boolean,
  reportVersion: CliReportVersion,
): number {
  writeFailure(
    options,
    {
      kind: "configuration",
      code: "cli.usage_invalid",
      message,
    },
    json,
    reportVersion,
  );
  return 2;
}

function writeFailure(
  options: RunCliOptions,
  failure: CompilerFailure,
  json: boolean,
  reportVersion: CliReportVersion,
  projectConfig?: string,
): void {
  if (json) {
    const envelope: CliFailureEnvelope = {
      schemaVersion: reportVersion, producer: { name: "mensor", version: cliVersion },
      status: "error", failure: canonicalFailure(failure),
    };
    options.stdout(`${JSON.stringify(envelope, null, 2)}\n`);
    return;
  }
  options.stderr(`mensor: ${failure.code}: ${failure.message}\n`);
  for (const hint of humanFailureHints(failure, projectConfig)) {
    options.stderr(`  hint: ${hint}\n`);
  }
}

function canonicalFailure(failure: CompilerFailure): CompilerFailure {
  if (
    failure.file === undefined ||
    (
      !path.isAbsolute(failure.file) &&
      !path.win32.isAbsolute(failure.file) &&
      /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\).+$/u.test(failure.file)
    )
  ) {
    return failure;
  }
  return {
    kind: failure.kind,
    code: failure.code,
    message: failure.message,
    ...(failure.issues === undefined ? {} : { issues: failure.issues }),
  };
}

function parseReportVersion(value: string | undefined): CliReportVersion | undefined {
  return value === undefined || value === "3" ? 3 : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Invalid command arguments.";
}
