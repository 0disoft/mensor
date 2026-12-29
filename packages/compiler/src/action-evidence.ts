import * as path from "node:path";
import type { ActionEvidence, DiagnosticV3, FeatureContract, FormIndex } from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { resolveImport } from "./module-boundary-rule.js";
import { joinProjectPath } from "./paths.js";
import type { VerifiedRouteIndex } from "./route-index.js";
import type { SourceFactIndex } from "./source-fact-index.js";

export async function collectEvidence(
  feature: FeatureContract, contract: string, documents: ReadonlyMap<string, FormIndex["documents"][number]>, routes: VerifiedRouteIndex | undefined,
  discovered: ReadonlySet<string>, sources: SourceFactIndex, diagnostics: DiagnosticV3[],
  reused?: ReadonlyMap<string, ActionEvidence>,
): Promise<ActionEvidence[]> {
  const root = path.posix.dirname(contract);
  const evidence: ActionEvidence[] = [];
  for (const action of feature.actions) {
    const cached = reused?.get(action.id);
    if (cached) { evidence.push(cached); continue; }
    const template = joinProjectPath(root, action.form.template);
    const document = documents.get(template)!;
    // checkFeatureForms has already established a unique linked form.
    const form = document.forms.find(f => f.identity.state === "known" && f.identity.value === action.form.id)!;
    const file = joinProjectPath(root, action.handler.file);
    const module = await sources.get(file);
    const handler = module.exports.find(e => e.kind === "value" && e.name === action.handler.export);
    const route = routes?.value.routes.find(r => r.method === "POST" && r.path === action.route.path);
    const key = [feature.feature.id, action.id] as const;
    if (route) {
      const target = route.target;
      const resolved = target && resolveImport(route.source.file, target.specifier, discovered);
      if (!target || resolved !== file || target.name !== action.handler.export) {
        const expected = file + "#" + action.handler.export;
        const actual = target ? (resolved ?? target.specifier) + "#" + target.name : "unverified";
        diagnostics.push({
          code: resolved ? "route.target_mismatch" : "route.target_unverified",
          category: "route-contract", severity: "error",
          message: "Expected " + expected + " for " + JSON.stringify(key) + ", observed " + actual + ".",
          facts: { actionId: action.id, actual, expected },
          file: route.source.file, range: target?.range ?? route.source.range,
          related: handler ? [{ file, range: handler.range, role: "handler", message: "Expected export." }] : [],
          repair: {
            strategy: "verify-handler-call",
            hint: "Use one direct named import call in the route callback and regenerate its index.",
            mustPreserve: [action.route.path], mustNot: ["remove the registration from inspection"],
          },
        });
      }
    }
    const reasons = diagnostics.filter(d => "actionId" in d.facts && d.facts.actionId === action.id)
      .map(d => d.code).sort();
    const zero = { line: 0, character: 0 };
    evidence.push({
      key, path: action.route.path,
      form: { file: template, range: form.range, contentDigest: document.contentDigest },
      handler: {
        file, range: handler?.range ?? { start: zero, end: zero },
        contentDigest: createContentDigest(await sources.source(file)),
      },
      registration: route?.source ?? null, call: route?.target?.range ?? null,
      state: reasons.includes("route.target_unverified") ? "unverified" : reasons.length ? "mismatch" : "verified",
      reasons,
    });
  }
  return evidence;
}
