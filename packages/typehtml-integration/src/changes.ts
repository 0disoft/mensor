import { analyzeHistory, traceImpact, compareEvidence, readArtifact } from "@0disoft/mensor-compiler";
import { parseImpactIndexV2 } from "@0disoft/mensor-contract";
import { compareForms, reviewEditTransition } from "@0disoft/typehtml/v4";
import { digest, verifyLink, type Link, type Request } from "./project.js";

export type Side = Omit<Request,"root">;
export type Pin = {directory:string;id:string};

export async function pinnedImpact(root:string, pin:Pin) {
  const marker = await readArtifact(root,pin.directory+"/release.json");
  const text = await readArtifact(root,pin.directory+"/impact.json");
  const result = parseImpactIndexV2(text);
  if (!result.ok || "sha256:"+digest(marker)!==pin.id ||
      JSON.parse(marker).files["impact.json"]!=="sha256:"+digest(text)) throw new Error("Unbound revision evidence.");
  return {text,snapshot:result.value.snapshot};
}

type Fields = Link["actions"][number]["fields"];
function fieldDelta(before: Fields, after: Fields) {
  const prior = new Map(before.map(field=>[field.wireName,field.logicalName]));
  const next = new Map(after.map(field=>[field.wireName,field.logicalName]));
  return {before,after,
    renamed:after.filter(f=>prior.has(f.wireName) && prior.get(f.wireName)!==f.logicalName)
      .map(f=>({wireName:f.wireName,from:prior.get(f.wireName)!,to:f.logicalName})),
    removed:before.filter(f=>!next.has(f.wireName)).map(f=>f.wireName),
    added:after.filter(f=>!prior.has(f.wireName)).map(f=>f.wireName)};
}

export async function changes(before:Side, after:Side, history?:{root:string;file:string;baseline:Pin;current:Pin}) {
  const left = verifyLink(before.artifact,before.graph,before.build,before.mapping);
  const right = verifyLink(after.artifact,after.graph,after.build,after.mapping);
  const prior = new Map(left.actions.filter(a=>a.persistentId).map(a=>[a.persistentId,a]));
  const rows = right.actions.map(action=>{
    const old = prior.get(action.persistentId);
    const previousName = left.actions.find(a=>a.actionId===action.actionId);
    return {persistentId:action.persistentId, actionId:action.actionId,
      kind:!action.persistentId ? "unmapped" : previousName && previousName.persistentId!==action.persistentId ?
        "name-reuse" : !old ? "new" : old.actionId!==action.actionId ? "renamed" : "retained",
      routeChanged:old ? old.path!==action.path : null,
      digestChanged:old ? old.actionDigest!==action.actionDigest : null,
      fieldChanges:old ? fieldDelta(old.fields,action.fields) : null};
  });
  const retired = left.actions.filter(old=>old.persistentId && !right.actions.some(a=>a.persistentId===old.persistentId));
  const forms = compareForms(before.graph,after.graph);
  const drafts = [];
  for (const row of rows) {
    if (row.kind==="retained" && before.graph.plans[row.actionId]?.documentScope &&
        after.graph.plans[row.actionId]?.documentScope) {
      try { drafts.push({id:row.actionId,review:await reviewEditTransition(before,after,row.actionId)}); }
      catch { drafts.push({id:row.actionId,review:null}); }
    }
  }
  const result = {rows,retired,forms,drafts,formChanged:left.formId!==right.formId};
  if (!history) return {...result,status:"manual",reason:"missing-history"};
  const {root,file,baseline,current} = history;
  const lineage = await analyzeHistory(root,file);
  if (lineage.ancestor!==baseline.id || lineage.candidate!==current.id) throw new Error("History endpoints differ.");
  if (lineage.status!=="passed") return {...result,status:lineage.status,lineage};
  const a = await pinnedImpact(root,baseline), b = await pinnedImpact(root,current);
  const bound = [a,b].every(({snapshot},i)=>snapshot.report.status==="passed" && (i===0?left:right).actions.every(item=>
    !item.reasons.length && snapshot.report.actions.some(r=>r.state==="verified" && r.persistentId===item.persistentId && r.path===item.path)));
  const encode = (value:unknown)=>JSON.stringify(value,null,2)+"\n";
  const handlers = rows.flatMap(({persistentId})=>{
    if (!persistentId) return [];
    const previous = a.snapshot.report.actions.find(r=>r.persistentId===persistentId)?.handler;
    const current = b.snapshot.report.actions.find(r=>r.persistentId===persistentId)?.handler;
    return previous && current ? [{persistentId,previous,current,
      fileChanged:previous.file!==current.file,contentChanged:previous.contentDigest!==current.contentDigest}] : [];
  });
  return {...result,handlers,status:bound && !result.formChanged && !rows.some(r=>r.kind==="name-reuse") ? "linked" : "manual",lineage,
    evidence:compareEvidence(encode(a.snapshot),encode(b.snapshot)),impact:traceImpact(a.text,b.text)};
}
