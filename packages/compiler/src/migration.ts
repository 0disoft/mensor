import {
  actionRegistryKey, parseFeatureContract, parseFormIndex, parseProjectContract, parseRouteIndex,
} from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { compareText, InputFailure } from "./paths.js";
import type { CheckProjectFailure } from "./types.js";

// A plan is deliberately not a project contract. Choosing a deployment and
// attesting the list of registration sources require application knowledge.
export async function planMigration(root: string, configFile = "mensor.project.jsonc"): Promise<
  CheckProjectFailure | { ok: true; plan: {
    project: object;
    decisions: string[];
    registry: { from: string; to: string; contract: string; ambiguous: boolean }[];
    routeFiles: string[];
  } }
> {
  try {
    const base = await assertProjectRoot(root);
    let remaining = 67_108_864;
    async function read(file: string) {
      const text = await readProjectFile(base, file, Math.min(remaining, 1_048_576));
      remaining -= Buffer.byteLength(text);
      return text;
    }
    const parsed = parseProjectContract(await read(configFile));
    if (!parsed.ok) throw new InputFailure("configuration", "migration.project", "Expected a v1 project.", configFile);
    const { $schema, ...project } = parsed.value;
    const registry = [];
    const decisions = ["Choose manifest or external deployment. Review guard and handler keys."];
    const counts = new Map<string, number>();
    if (project.featureContracts.length > 10000) throw new InputFailure("configuration", "migration.limit", "Too many features.");
    for (const contract of [...project.featureContracts].sort(compareText)) {
      const feature = parseFeatureContract(await read(contract));
      if (!feature.ok) throw new InputFailure("configuration", "migration.feature", "Invalid feature.", contract);
      for (const action of feature.value.actions) {
        const to = actionRegistryKey([feature.value.feature.id, action.id]);
        counts.set(action.id, (counts.get(action.id) ?? 0) + 1);
        registry.push({ from: action.id, to, contract });
        if (action.form.documentPath && !action.form.template.endsWith(".html")) {
          decisions.push("Review dynamic page for " + to + " before selecting a deployment.");
        }
      }
    }
    if (project.formIndex) {
      const old = parseFormIndex(await read(project.formIndex));
      if (!old.ok) throw new InputFailure("configuration", "migration.form_index", "Expected canonical v1 FormIndex.", project.formIndex);
      for (const document of old.value.documents) await read(document.path);
      decisions.push("Regenerate the FormIndex from the original templates and verify all evidence paths.");
    }
    const routeFiles: string[] = [];
    if (project.routeIndex) {
      const old = parseRouteIndex(await read(project.routeIndex));
      if (!old.ok) throw new InputFailure("configuration", "migration.index", "Expected canonical v1 RouteIndex.", project.routeIndex);
      for (const file of new Set(old.value.routes.map(r => r.source.file))) {
        await read(file);
        routeFiles.push(file);
      }
      decisions.push("Declare all routeSources including empty files and receivers. Regenerate the v2 index from source.");
    }
    if ([...counts.values()].some(n => n > 1)) decisions.push("Resolve ambiguous registry entries individually. Never copy a guard automatically.");
    return { ok: true, plan: {
      project: { ...project, version: 2 }, decisions, routeFiles: routeFiles.sort(compareText),
      registry: registry.map(row => ({ ...row, ambiguous: counts.get(row.from)! > 1 })),
    } };
  } catch (error) {
    if (error instanceof InputFailure) return { ok: false, failure: {
      kind: error.kind, code: error.code, message: error.message, ...(error.file ? { file: error.file } : {}),
    } };
    return { ok: false, failure: { kind: "internal", code: "migration.failed", message: "Migration review failed." } };
  }
}
