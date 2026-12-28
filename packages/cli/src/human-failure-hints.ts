import type { CompilerFailure } from "@0disoft/mensor-compiler/migration-v1";

const enumSchema = "#/$defs/enumDecoder/";
const decoderPath = /^\/actions\/[0-9]+\/input\/formCodec\/bindings\/[0-9]+\/decode$/u;

export function humanFailureHints(failure: CompilerFailure, projectConfig?: string): readonly string[] {
  if (failure.kind === "filesystem" && failure.code === "path.missing" &&
      failure.file !== undefined && projectConfig !== undefined &&
      (failure.file === projectConfig || projectConfig.startsWith(`${failure.file}/`))) {
    return [
      `Project contract ${JSON.stringify(projectConfig)} was not found under the selected project root. ` +
      `Run from the directory containing it, select the correct root or --config path, ` +
      `or create the project contract and its referenced feature contracts. ` +
      `Installing Mensor does not create contract files.`,
      "For static HTML, replace views/task.html with your file and run mensor inspect-form . --source views/task.html.",
    ];
  }
  if (failure.kind !== "configuration" || failure.code !== "contract.invalid") {
    return [];
  }

  const enumIssues = (failure.issues ?? []).filter((issue) =>
    issue.code === "schema.violation" && issue.schemaPath?.startsWith(enumSchema));
  const candidates = new Set(enumIssues.flatMap((issue) =>
    issue.keyword === "additionalProperties" &&
    issue.schemaPath === `${enumSchema}additionalProperties` &&
    issue.instancePath !== undefined && decoderPath.test(issue.instancePath)
      ? [issue.instancePath]
      : []));

  // oneOf reports every decoder candidate; only an otherwise-valid enum is actionable.
  return [...candidates].sort().filter((candidate) => !enumIssues.some((issue) =>
    (issue.instancePath === candidate || issue.instancePath?.startsWith(`${candidate}/`)) &&
    !(issue.instancePath === candidate && issue.keyword === "additionalProperties" &&
      issue.schemaPath === `${enumSchema}additionalProperties`)))
    .slice(0, 3)
    .map((candidate) =>
      `${candidate}: enum decoders accept only "kind" and "values"; ` +
      `"trim" and "empty" are text-decoder options.`);
}
