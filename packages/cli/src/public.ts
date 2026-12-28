import { parseArgs } from "node:util";
import path from "node:path";
import { describeInputFailure, checkRecovery, checkRecoveryBatch, packReview, preparePackedReview, composeRevisions, analyzeHistory, checkProject, snapshotProject, indexProjectImpact, buildRevision, prepareReview,
  readArtifact, compareEvidence, traceImpact } from "@0disoft/mensor-compiler";
import { cliVersion, runCli as migration } from "./cli.js";
import { formatDiagnosticReportSarif } from "./sarif.js";
import type { RunCliOptions } from "./types.js";
export { cliVersion, formatDiagnosticReportSarif, type RunCliOptions };

const help = `Mensor ${cliVersion}
  --diagnose   Explain input errors on 2.x checks, builds and reviews. Combine with --json for CI.
  recovery-batch [root] --recovery batch.json [--json]   Check 1–10 candidate step arrays.
  recovery-check [root] --recovery recovery.json [--json]
  pack-review [root] --context review.json --out review.pack
  Use --pack review.pack instead of --context for rollout, retention-check and release-review.
  compose [root] --parts parts.json [--out directory] [--json]
  history [root] --lineage lineage.json [--json]
  check [root] [--config file] [--json | --sarif]
  snapshot|impact-index [root] [--config file] [--json]
  compile|bundle [root] --out directory (--genesis | --parent dir --parent-id digest) [--feature id ...]
  compare|impact [root] --baseline file --current file
  rollout [root] --context review.json [--template | --verify-order file ...]
  --compare-to N   Compare 2–50 rollout orders with the Nth --verify-order (1-based).
  retention-check [root] --context review.json
  release-review [root] --context review.json --verify-order file
  inspect-form | index-hono-routes | index-node-routes | index-ts-forms | index-hono-jsx-forms
  migration-v1 <command>   Isolated 1.x replay only. Never a 2.x release decision.
`;

// Only fixed CLI instructions are safe to show verbatim in diagnostic mode.
class UsageError extends Error {}

function diagnoseCommand(command: string | undefined, error: unknown) {
  if (error instanceof UsageError) return "[options] " + error.message;
  if (command === "pack-review" && error instanceof Error && "code" in error) {
    switch (error.code) {
      case "EEXIST": return "[pack.exists] Keep the existing pack and choose a fresh --out path.";
      case "ENOSPC": return "[pack.space] Free space in the output directory and retry with a fresh --out path.";
      case "EPERM":
      case "EACCES":
      case "ENOTSUP":
      case "EOPNOTSUPP":
        return "[pack.storage] Check read/write permissions and hard link support in the output directory.";
    }
  }
  return describeInputFailure(error);
}

export async function runCli(io: RunCliOptions): Promise<number> {
  const [command, ...args] = io.argv;
  if (command === "migration-v1") return migration({ ...io, argv: args });
  if (command && ["inspect-form","index-hono-routes","index-node-routes","index-ts-forms","index-hono-jsx-forms"].includes(command)) {
    return migration(io);
  }
  if (!command || command === "--help" || command === "-h") { io.stdout(help); return 0; }
  if (command === "--version") { io.stdout(cliVersion + "\n"); return 0; }
  function output(value: unknown, code = 0) { io.stdout(JSON.stringify(value, null, 2) + "\n"); return code; }
  const separator = args.indexOf("--");
  const optionArgs = separator < 0 ? args : args.slice(0, separator);
  let diagnose = optionArgs.includes("--diagnose");
  let jsonErrors = optionArgs.includes("--json") && !optionArgs.includes("--sarif");
  try {
    const { values, positionals, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, options: {
      sarif: { type: "boolean" }, diagnose: { type: "boolean" }, recovery: { type: "string" }, pack: { type: "string" }, parts: { type: "string" }, lineage: { type: "string" }, json: { type: "boolean" }, config: { type: "string" }, out: { type: "string" },
      genesis: { type: "boolean" }, parent: { type: "string" }, "parent-id": { type: "string" },
      feature: { type: "string", multiple: true }, context: { type: "string" }, template: { type: "boolean" },
      "compare-to": { type: "string" }, "verify-order": { type: "string", multiple: true }, baseline: { type: "string" }, current: { type: "string" },
    } });
    diagnose = values.diagnose === true;
    jsonErrors = values.json === true && !values.sarif;
    if (values.sarif && (values.json || command !== "check")) {
      io.stderr("--sarif is only available for check and cannot be combined with --json.\n");
      return 2;
    }
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option" || ["verify-order","feature"].includes(token.name)) continue;
      if (seen.has(token.name)) throw new UsageError("Supply each single-value option once.");
      seen.add(token.name);
    }
    const root = path.resolve(io.cwd, positionals[0] ?? ".");
    const options = { root, ...(values.config ? { configFile: values.config } : {}) };
    function only(...allowed: string[]) {
      if (positionals.length > 1 || Object.keys(values).some(k => k !== "json" && k !== "diagnose" && !allowed.includes(k))) {
        throw new UsageError("Invalid command options. Run mensor --help.");
      }
    }
    if (command === "recovery-batch") {
      only("recovery");
      if (!values.recovery) throw new UsageError("Supply --recovery with one observation and 1–10 candidates.");
      const batch = await checkRecoveryBatch(root, values.recovery);
      return output(batch, batch.results.some(r => r.status === "failed") ? 1 :
        batch.results.some(r => r.status !== "passed") ? 2 : 0);
    }
    if (command === "recovery-check") {
      only("recovery");
      if (!values.recovery) throw new UsageError("Supply --recovery with the observed state, target and proposed steps.");
      const report = await checkRecovery(root, values.recovery);
      return output(report, report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2);
    }
    if (command === "pack-review") {
      only("context","out");
      if (!values.context || !values.out) throw new UsageError("Supply --context and a new --out file.");
      return output(await packReview(root, values.context, values.out));
    }
    if (command === "compose") {
      only("parts","out");
      if (!values.parts) throw new UsageError("Supply --parts with a pinned composition file.");
      const report = await composeRevisions(root, values.parts, values.out);
      return output(report, report.status === "complete" ? 0 : report.status === "failed" ? 1 : 2);
    }
    if (command === "history") {
      only("lineage");
      if (!values.lineage) throw new UsageError("Supply --lineage with a pinned ancestry file.");
      const report = await analyzeHistory(root, values.lineage);
      return output(report, report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2);
    }
    if (command === "check") {
      only("config", "sarif");
      const report = await checkProject(options);
      const code = report.status === "passed" ? 0 : report.status === "failed" ? 1 : 2;
      if (!values.sarif) return output(report, code);
      io.stdout(formatDiagnosticReportSarif(report));
      return code;
    }
    if (command === "snapshot" || command === "impact-index") {
      only("config");
      if (command === "impact-index") return output(await indexProjectImpact(options));
      const result = await snapshotProject(options);
      const status = result.report.status;
      return output(result, status === "passed" ? 0 : status === "failed" ? 1 : 2);
    }
    if (command === "compare" || command === "impact") {
      only("baseline","current");
      if (!values.baseline || !values.current) throw new UsageError("Supply both input files.");
      const before = await readArtifact(root, values.baseline), after = await readArtifact(root, values.current);
      if (command === "impact") return output(traceImpact(before, after));
      const result = compareEvidence(before, after);
      return output(result, result.status === "passed" ? 0 : result.status === "regressed" ? 1 : 2);
    }
    if (command === "compile" || command === "bundle") {
      only("out","config","genesis","parent","parent-id","feature");
      const id = values["parent-id"], directory = values.parent;
      if (!values.out || (values.genesis ? directory !== undefined || id !== undefined : !directory || !id)) {
        throw new UsageError("Supply --out and either --genesis or both --parent and --parent-id.");
      }
      return output(await buildRevision({ ...options, output: values.out, parent: directory && id ? { directory, id } : null,
        ...(values.feature ? { features: values.feature } : {}) }));
    }
    if (!["rollout","retention-check","release-review"].includes(command)) {
      throw new UsageError("Unknown command. Run mensor --help for supported commands.");
    }
    if ((values.pack !== undefined) === (values.context !== undefined) ||
        !(values.pack ?? values.context)) {
      throw new UsageError("Use mensor --help. Supply exactly one --context or --pack.");
    }
    only("context","pack", ...(command === "rollout" ? ["template","verify-order","compare-to"] : command === "release-review" ? ["verify-order"] : []));
    const files = values["verify-order"] ?? [];
    if ((values.template && files.length) || (command === "release-review" && files.length !== 1)) {
      throw new UsageError("Choose a template or order verification. Release review requires exactly one order.");
    }
    const selected = values["compare-to"];
    if (selected !== undefined && (!/^[1-9][0-9]*$/u.test(selected) || files.length < 2 ||
        files.length > 50 || Number(selected) > files.length)) {
      throw new UsageError("Use --compare-to N with 2–50 --verify-order files. Number them from 1 in input order.");
    }
    const prepared = values.pack ? await preparePackedReview(root, values.pack) : await prepareReview(root, values.context!);
    if (command === "retention-check") {
      const result = prepared.retention;
      return output(result, result.status === "passed" ? 0 : result.status === "failed" ? 1 : 2);
    }
    if (!files.length) {
      const plan = prepared.summary;
      return output(values.template ? plan.template : plan, plan.status === "planned" ? 0 : plan.status === "blocked" ? 1 : 2);
    }
    const comparison = selected === undefined ? undefined : await prepared.compareFiles(files, Number(selected));
    const results = comparison?.results ?? await prepared.verifyFiles(files);
    return output(comparison ?? (results.length === 1 ? results[0] : results),
      results.some(r => r.status === "io-error") ? 3 : results.some(r => r.status === "failed") ? 1 :
        results.some(r => r.status !== "passed") ? 2 : 0);
  } catch (error) {
    const message = diagnose ? diagnoseCommand(command, error)
      : error instanceof Error && !("code" in error) ? error.message : "Invalid options or unreadable artifact. Check paths and use --help.";
    if (jsonErrors) return output({ schemaVersion: 4, status: "error",
      producer: { name: "mensor", version: cliVersion }, failure: { kind: "configuration", code: "input.invalid", message } }, 2);
    io.stderr(message + "\n");
    return 2;
  }
}
