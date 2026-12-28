import { isDeepStrictEqual } from "node:util";
import { parseJsonc } from "@0disoft/mensor-contract";
import { bindFields, buildManifest, formProps, type Graph } from "@0disoft/typehtml/v4";

export function strictData(text: string): unknown {
  if (typeof text !== "string" || Buffer.byteLength(text) > 1024 * 1024 || !parseJsonc(text).ok)
    throw new TypeError("Expected unique JSON keys within 1 MiB.");
  try { return JSON.parse(text); }
  catch { throw new TypeError("Expected strict JSON."); }
}

export interface Mapping {
  actionId: string;
  persistentId: string;
}

export function createLink(graph: Graph, build: string, mapping: readonly Mapping[]) {
  const manifest = buildManifest(graph, build);
  if (!Array.isArray(mapping) || mapping.length > 1024 || manifest.actions.length > 1024)
    throw new TypeError("Expected at most 1024 mappings and actions.");
  const reviewed = new Map<string,string>();
  const used = new Set<string>();
  for (const item of mapping) {
    if (!item || Object.keys(item).length !== 2 || typeof item.actionId !== "string" ||
        !Object.hasOwn(graph.plans,item.actionId) || typeof item.persistentId !== "string" ||
        !/^act_[a-z0-9]{8,64}$/u.test(item.persistentId) || reviewed.has(item.actionId) || used.has(item.persistentId))
      throw new TypeError("Expected a unique reviewed persistent ID for each mapped action.");
    reviewed.set(item.actionId,item.persistentId);
    used.add(item.persistentId);
  }
  const actions = manifest.actions.map(({id,digest}) => {
    const plan = graph.plans[id]!;
    const props = formProps(plan);
    const bindings = bindFields(graph,id);
    const reasons = new Set<string>();
    if (!reviewed.has(id)) reasons.add("missing-identity");
    if (plan.documentScope) reasons.add("edit-patch");
    if (plan.multipart) reasons.add("multipart");
    if (plan.action.binding || plan.action.rules || plan.validationVersion) reasons.add("custom-validation");
    const fields = Object.entries(plan.schema).map(([wireName,field]) => {
      if (field.type === "collection") reasons.add("collection");
      else {
        const binding = bindings[field.name];
        if (!binding || !("props" in binding) || typeof binding.props !== "function" ||
            binding.props().name !== wireName) throw new TypeError("Inconsistent field binding.");
        if (field.type !== "integer" && field.type !== "string") reasons.add("unsupported-codec");
      }
      return {wireName,logicalName:field.name,type:field.type,required:"required" in field && !!field.required};
    });
    return {actionId:id, persistentId:reviewed.get(id) ?? null, actionDigest:digest,
      method:"POST", path:props.action, fields, reasons:[...reasons]};
  });
  const link = {format:"mensor-typehtml/1",source:manifest.format,build,formId:manifest.formId,
    contractDigest:manifest.contract,actions};
  if (Buffer.byteLength(JSON.stringify(link)) > 1024 * 1024) throw new RangeError("Link exceeds 1 MiB.");
  return link;
}

export type Link = ReturnType<typeof createLink>;

export function verifyLink(text: string, graph: Graph, build: string, mapping: readonly Mapping[]): Link {
  const supplied = strictData(text);
  const expected = createLink(graph,build,mapping);
  if (!isDeepStrictEqual(supplied,expected)) throw new TypeError("Link differs from the reviewed graph, build or mapping.");
  return expected;
}
