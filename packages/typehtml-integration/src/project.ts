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

import { createProjectAnalyzer, analyzeProject, readArtifact } from "@0disoft/mensor-compiler";
import { doctor } from "@0disoft/typehtml/v4";
import { createHash } from "node:crypto";

export type Request = {root:string; graph:Graph; build:string; mapping:readonly Mapping[]; artifact:string};
export const digest = (data:string) => createHash("sha256").update(data).digest("hex");

type Reports = Map<string,Awaited<ReturnType<typeof doctor>>>;
function validateEnvironment(environment:string) {
  if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(environment)) throw new TypeError("Invalid environment.");
}
export function createInspector(environment:string) {
  validateEnvironment(environment);
  // Only immutable compiled graphs share results in this module instance.
  const cache = new WeakMap<Graph,Reports>();
  const analyze = createProjectAnalyzer();
  return async (request:Request) => {
    const graph = request.graph;
    let entries = cache.get(graph);
    if (!entries) { entries = new Map(); cache.set(graph,entries); }
    return inspect(request,environment,entries,analyze);
  };
}

export function inspectProject(request:Request, environment="local") {
  validateEnvironment(environment);
  return inspect(request,environment,new Map(),root=>analyzeProject({root}));
}

async function inspect(request: Request, environment:string, entries:Reports, analyze:ReturnType<typeof createProjectAnalyzer>) {
  const {root,graph,build,mapping,artifact} = request;
  const link = verifyLink(artifact,graph,build,mapping);
  const analysis = await analyze(root);
  const { report } = analysis;
  const byId = new Map(report.actions.map(row=>[row.persistentId,row]));
  const documents = new Map<string,Awaited<ReturnType<typeof doctor>>>();
  const reasons = new Set<string>();
  for (const item of link.actions) {
    const flag = (reason:string) => reasons.add(item.actionId+":"+reason);
    item.reasons.forEach(flag);
    const row = item.persistentId && byId.get(item.persistentId);
    if (!row) { flag("unmapped"); continue; }
    if (row.path !== item.path) flag("route-mismatch");
    if (row.state !== "verified") flag("unverified-action");
    if (report.deployment === "external" && (!row.registration || !row.call)) flag("unproven-registration");
    const file = row.form.file;
    if (!documents.has(file)) {
      const html = await readArtifact(root,file);
      if ("sha256:"+digest(html) !== row.form.contentDigest) throw new Error("Template changed during inspection.");
      const key = JSON.stringify([root,file,build,link.contractDigest,row.form.contentDigest]);
      let result = entries.get(key);
      if (!result) {
        result = await doctor(graph,html);
        if (entries.size >= 32) entries.clear();
        entries.set(key,result);
      }
      documents.set(file,structuredClone(result));
    }
    if (!documents.get(file)!.actions.includes(item.actionDigest)) flag("missing-form");
  }
  const typehtml = [...documents].map(([file,report])=>({file,report}));
  // Preserve both raw streams. Only collapse identical records within their own source.
  const counts = new Map<string,{record:typeof report.diagnostics[number];count:number}>();
  for (const diagnostic of report.diagnostics) {
    const key = JSON.stringify(["mensor",diagnostic]);
    counts.set(key, {record:diagnostic,count:(counts.get(key)?.count ?? 0) + 1});
  }
  const diagnostics = [...counts.values()];
  // Doctor problem strings carry no location. Keep their occurrence indices distinct.
  const typehtmlDiagnostics = typehtml.flatMap(({file,report})=>[
    ...report.problems.map((code,index)=>({file,stream:"problems",index,code})),
    ...report.findings.map((finding,index)=>({file,stream:"findings",index,...finding})),
  ]);
  const blocked = report.status === "failed" || typehtml.some(d=>d.report.problems.length);
  const status = blocked ? "blocked" : reasons.size || report.status !== "passed" || !typehtml.length ? "manual" : "checked";
  return {format:"mensor-typehtml-check/1",scope:"static-links-only",status,link,
    evidence:{environment,build,scope:"static-links-only",analysisId:report.analysisId,
      contract:graph.digest,documents:typehtml.map(d=>({file:d.file,source:d.report.source,format:d.report.format}))},
    snapshot:analysis.snapshot,impact:analysis.impact,
    reasons:[...reasons],diagnostics,typehtmlDiagnostics,mensor:report,typehtml};
}
