import { isDeepStrictEqual } from "node:util";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import {
  actionRegistryKey, parseJsonc, parseRuntimeManifestV2, serializeRuntimeManifestV2,
  type ActionKey, type EvidenceSnapshot, type RuntimeManifestV2,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import type { CompileProjectFailure, CompileProjectSuccess, CompileProjectDiagnostics } from "./types.js";

export interface PartialInclusion {
  readonly features: readonly string[];
  readonly analysisId: RuntimeManifestV2["analysisId"];
  readonly manifestDigest: RuntimeManifestV2["analysisId"];
  readonly actions: readonly {
    readonly key: ActionKey;
    readonly reason: "selected" | "shared-page";
    readonly page: string;
    readonly formId: string;
  }[];
}

export type PartialCompileResult = CompileProjectFailure | CompileProjectDiagnostics |
  (CompileProjectSuccess & { readonly inclusion: PartialInclusion });

function reject(code: string, message: string): CompileProjectFailure {
  return { ok: false, kind: "failure", failure: { kind: "configuration", code, message } };
}

export interface PageCause {
  readonly code: "dynamic-page" | "submitter-override" | "form-identity" | "form-method" |
    "form-encoding" | "form-action" | "invalid-page";
  readonly formId: string | null;
  readonly field: string | null;
}

function rejectPage(
  node: DefaultTreeAdapterTypes.Element, code: PageCause["code"], causes?: PageCause[],
): undefined {
  if (!causes) return;
  const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
  let formId = node.tagName === "form" ? attr("id") : attr("form");
  for (let parent = node.parentNode; formId === undefined && parent && "tagName" in parent; parent = parent.parentNode) {
    if (parent.tagName === "form") {
      formId = parent.attrs.find(a => a.name === "id")?.value;
      break;
    }
  }
  const control = ["input", "button", "select", "textarea"].includes(node.tagName);
  causes.push({ code, formId: formId || null, field: control ? attr("name") || null : null });
}

// The ordinary form checker verifies linked forms. Publication must also
// account for unlinked forms and submitters outside the form element.
export function submissions(document: DefaultTreeAdapterTypes.Document, page: string, causes?: PageCause[]) {
  const stack: DefaultTreeAdapterTypes.ChildNode[] = [...document.childNodes];
  const forms = new Map<string, string>();
  while (stack.length) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    if (["script", "base", "template", "noscript", "iframe", "object", "embed"].includes(node.tagName) ||
        node.attrs.some(a => a.name.startsWith("on"))) return rejectPage(node, "dynamic-page", causes);
    if (node.attrs.some(a => ["formaction", "formmethod", "formenctype", "formtarget"].includes(a.name))) {
      return rejectPage(node, "submitter-override", causes);
    }
    for (const child of node.childNodes) stack.push(child);
    if (node.tagName !== "form") continue;
    const attr = (name: string) => node.attrs.find(a => a.name === name)?.value;
    const id = attr("id");
    const route = attr("action") || page;
    if (!id || forms.has(id)) return rejectPage(node, "form-identity", causes);
    if (attr("method")?.toLowerCase() !== "post") return rejectPage(node, "form-method", causes);
    if ((attr("enctype") ?? "application/x-www-form-urlencoded").toLowerCase() !== "application/x-www-form-urlencoded") {
      return rejectPage(node, "form-encoding", causes);
    }
    let url: URL;
    try { url = new URL(route, "https://mensor.invalid"); }
    catch { return rejectPage(node, "form-action", causes); }
    if (url.origin !== "https://mensor.invalid" || url.pathname !== route || route.startsWith("//")) {
      return rejectPage(node, "form-action", causes);
    }
    forms.set(id, route);
  }
  return forms;
}

export function selectActions(manifest: RuntimeManifestV2, snapshot: EvidenceSnapshot, features: readonly string[]):
  CompileProjectFailure | { ok: true; included: Set<string>; emitted: Set<string>; reasons: PartialInclusion["actions"] } {
  return prepareActionSelection(manifest, snapshot).select(features);
}

// Share only immutable lookups and parsed page facts across independent selections.
export function prepareActionSelection(manifest: RuntimeManifestV2, snapshot: EvidenceSnapshot) {
  const available = new Map<string, RuntimeManifestV2["actions"][number][]>();
  for (const action of manifest.actions) {
    const group = available.get(action.key[0]);
    if (group) group.push(action);
    else available.set(action.key[0], [action]);
  }
  const targets = new Map(snapshot.targets.map(t => [actionRegistryKey(t.key), t]));
  const evidence = new Map(snapshot.report.actions.map(a => [actionRegistryKey(a.key), a]));
  const routes = new Map(manifest.actions.map(a => [a.path, a]));
  const pages = new Map(manifest.pages.map(p => [p.path, p]));
  const inspected = new Map<string, { digest: string; forms: ReturnType<typeof submissions> }>();
  function inspect(page: RuntimeManifestV2["pages"][number]) {
    const known = inspected.get(page.path);
    if (known) return known;
    let forms;
    try { forms = submissions(parse(page.html), page.path); }
    catch { forms = undefined; }
    const result = { digest: createContentDigest(page.html), forms };
    inspected.set(page.path, result);
    return result;
  }

  function select(features: readonly string[]): ReturnType<typeof selectActions> {
    const selected = new Set(features);
    if (!selected.size || selected.size !== features.length || features.some(id => !available.has(id))) {
      return reject("partial.selection_invalid", "Select distinct feature IDs with at least one verified action each.");
    }
    const single = features.length === 1 && features[0] !== undefined ? available.get(features[0]) : undefined;
    const pending = single ? [...single] : manifest.actions.filter(a => selected.has(a.key[0]));
    const included = new Set<string>();
    const emitted = new Set<string>();
    const proven = new Set<string>();
    const reasons: PartialInclusion["actions"][number][] = [];
    for (const action of pending) {
      if (included.has(action.id)) continue;
      const target = targets.get(action.id);
      const page = target?.page && target.documentPath ? pages.get(target.documentPath) : undefined;
      if (!target || !page) {
        return reject("partial.page_missing", "No emitted static page for " + action.id + ".");
      }
      included.add(action.id);
      reasons.push({
        key: action.key, reason: selected.has(action.key[0]) ? "selected" : "shared-page",
        page: page.path, formId: target.formId,
      });
      if (emitted.has(page.path)) continue;
      emitted.add(page.path);
      const { digest, forms } = inspect(page);
      if (!forms?.size) return reject("partial.page_unverified", "Cannot prove static submissions on " + page.path + ".");
      for (const [id, path] of forms) {
        const link = routes.get(path);
        const linked = link && targets.get(link.id);
        const source = link && evidence.get(link.id);
        if (!link || !linked || linked.formId !== id || linked.documentPath !== page.path ||
            source?.state !== "verified" || source.form.contentDigest !== digest) {
          return reject("partial.form_unverified", "No verified POST for form " + JSON.stringify(id) + " on " + page.path + ".");
        }
        proven.add(link.id);
        pending.push(link);
      }
    }
    if (proven.size !== included.size || [...included].some(id => !proven.has(id))) {
      return reject("partial.coverage", "Each included action must have a verified form on an emitted page.");
    }
    return { ok: true, included, emitted, reasons };
  }
  return { select, features: [...available.keys()] };
}

export function inclusionIssue(text: string, manifestText: string, manifest: RuntimeManifestV2,
  snapshot: EvidenceSnapshot): string | undefined {
  const parsed = parseJsonc(text);
  if (!parsed.ok) return "Expected JSON with unique keys.";
  try { JSON.parse(text); }
  catch { return "Expected strict JSON without comments."; }
  const record = parsed.value;
  if (!record || typeof record !== "object" || !("features" in record)) return "Expected a partial inclusion record.";
  if (record["analysisId"] !== manifest.analysisId) return "Analysis ID does not match the manifest.";
  if (record["manifestDigest"] !== createContentDigest(manifestText)) return "Manifest digest does not match.";
  const features = record["features"];
  if (!Array.isArray(features) || !features.every((id): id is string => typeof id === "string")) {
    return "Expected an array of selected feature IDs.";
  }
  const selection = selectActions(manifest, snapshot, features);
  if (!selection.ok) return selection.failure.message;
  const selected = new Set(features);
  if (selection.included.size !== manifest.actions.length || selection.emitted.size !== manifest.pages.length ||
      snapshot.report.actions.some(a => selected.has(a.key[0]) && !selection.included.has(actionRegistryKey(a.key)))) {
    return "The manifest does not cover exactly the selected features and shared pages.";
  }
  const expected: PartialInclusion = {
    analysisId: manifest.analysisId, manifestDigest: record["manifestDigest"],
    features: [...selected].sort(), actions: selection.reasons,
  };
  if (!isDeepStrictEqual(record, expected)) return "Check feature order, action keys, reasons, pages and form IDs.";
  return undefined;
}

export function selectManifest(
  full: CompileProjectSuccess, snapshot: EvidenceSnapshot, features: readonly string[],
): PartialCompileResult {
  const { manifest } = full;
  const selection = selectActions(manifest, snapshot, features);
  if (!selection.ok) return selection;
  const { included, emitted, reasons } = selection;
  const text = serializeRuntimeManifestV2({
    ...manifest, pages: manifest.pages.filter(p => emitted.has(p.path)),
    actions: manifest.actions.filter(a => included.has(a.id)),
  });
  const parsed = parseRuntimeManifestV2(text);
  if (!parsed.ok) return reject("partial.invalid", "Partial manifest validation failed.");
  return {
    ...full, manifest: parsed.value,
    inclusion: {
      analysisId: manifest.analysisId, manifestDigest: createContentDigest(text),
      features: [...features].sort(), actions: reasons,
    },
  };
}
