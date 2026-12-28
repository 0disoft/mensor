import type { parseArgs } from "node:util";
import { retentionFlags, retentionUsage } from "./retention.js";

type Values = ReturnType<typeof parseArgs>["values"];

export function outputOptions(values: Values) {
  const explainJson = values["explain-json"] === true;
  const json = values["json"] === true || explainJson;
  const explain = values["explain"] === true;
  const sarif = values["sarif"] === true;
  let conflict;
  if (explainJson && (sarif || values["json"] || explain || values["order-template"])) {
    conflict = { json: true, message: "Use --explain-json without --json, --explain, --sarif or --order-template." };
  } else if (sarif && json) {
    conflict = { json: false, message: "--sarif and --json cannot be combined." };
  } else if (sarif && values["report-version"] !== undefined) {
    conflict = { json: false, message: "--sarif cannot be combined with --report-version." };
  }
  return { explainJson, json, explain, sarif, conflict };
}

export function deploymentOptions(command: string | undefined, values: Values, output: ReturnType<typeof outputOptions>) {
  const { explainJson, explain, json } = output;
  const supportsNotes = command === "compatibility" || command === "rollout";
  if (explainJson && !supportsNotes) {
    return { error: "Use --explain-json with compatibility or rollout." };
  }
  if (command === "retention-check") {
    return { retention: true, conflict: json && explain ? retentionUsage(values) : undefined };
  }
  if (retentionFlags.some(key => values[key] !== undefined)) {
    return { error: "Use --retained, --retained-renames and --full-server only with retention-check or release-review." };
  }
  const mode = rolloutOptions(command, values);
  if (mode.error) return { error: mode.error };
  if (explain && (json || !supportsNotes)) {
    return { error: "Use --explain with compatibility or rollout without --json." };
  }
  return { mode };
}

function rolloutOptions(command: string | undefined, values: Values) {
  const orders = stringArray(values["verify-order"]) ?? [];
  const template = values["order-template"] === true;
  const batch = stringArray(values["verify-orders"]);
  if (batch?.length && (command !== "rollout" || batch.length > 50 || batch.some(file => !file) ||
      orders.length || template || values["config"] !== undefined || values["explain"] || values["explain-json"] || values["sarif"])) {
    return { error: "Use rollout --verify-orders <file> 1 to 50 times with optional --json. Omit --verify-order, --order-template and explanation flags." };
  }
  if (template && (command !== "rollout" || orders.length || values["explain"] === true)) {
    return { error: "Use rollout --order-template alone or with --json. Omit --verify-order and --explain." };
  }
  if (orders.length && (orders.length !== 1 || !orders[0] || command !== "rollout")) {
    return { error: "Use --verify-order once with rollout or release-review and an order path." };
  }
  const left = stringArray(values["baseline-bundle"]) ?? [];
  const right = stringArray(values["current-bundle"]) ?? [];
  if (left.length || right.length) {
    if (command !== "rollout" || left.length !== 1 || right.length !== 1 || !left[0] || !right[0] ||
        ["baseline","current","baseline-index","current-index","config"].some(key => values[key] !== undefined)) {
      return { error: "Use rollout with --baseline-bundle and --current-bundle once each, without individual paths or --config." };
    }
    return { template, batch, order: orders[0], bundles: { baselineBundle: left[0], currentBundle: right[0] } };
  }
  return { template, batch, order: orders[0] };
}

export function stringArray(value: unknown): readonly string[] | undefined {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    return undefined;
  }
  return value;
}
