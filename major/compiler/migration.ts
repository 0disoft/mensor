import { defineForm,formProps,hash,type Definition } from "@0disoft/typehtml/v4";
import {compileManifest,validateProject,type Action,type Field} from "@0disoft/mensor-contract";

export interface MigrationInput {
  definition:Definition;
  link:{format:string;contractDigest:string;build:string;formId:string;
    actions:readonly {actionId:string;persistentId:string|null;actionDigest:string;path:string;method:string;reasons:readonly string[]}[]};
  report:{schemaVersion:number;status:string;analysisId:string;
    actions:readonly {persistentId:string;path:string;state:string}[]};
  reviewed:{build:string;analysisId:string;feature:string;generation:number;retired:string[];
    bindings:ReadonlyArray<Pick<Action,"persistentId"|"guard"|"handler"|"validator"|"atomicGroup"|"provider"> &
      {actionId:string;fieldIds:Record<string,string>}>};
}

// Input comes from the verified legacy exporter. This produces an unsigned draft, never release evidence.
export async function migrateReviewed({definition,link,report,reviewed}:MigrationInput){
  const graph=await defineForm(definition);
  const bindings=reviewed.bindings;
  if(link.format!=="mensor-typehtml/1"||link.formId!==definition.id||link.contractDigest!==graph.digest||
      link.build!==reviewed.build||report.schemaVersion!==4||report.status!=="passed"||!report.analysisId||
      report.analysisId!==reviewed.analysisId||bindings.length!==Object.keys(graph.plans).length||
      link.actions.length!==bindings.length||new Set(bindings.map(b=>b.actionId)).size!==bindings.length)
    throw new TypeError("Expected matching reviewed builds, verified report and complete mappings.");
  if(bindings.length!==1) throw new TypeError("Shared legacy forms require an explicit ownership review.");
  const actions:Action[]=[];
  for(const {actionId,fieldIds,...binding} of bindings){
    const plan=graph.plans[actionId];
    const old=link.actions.find(row=>row.actionId===actionId);
    const proof=report.actions.filter(row=>row.persistentId===binding.persistentId);
    if(!plan||!old||old.persistentId!==binding.persistentId||old.actionDigest!==plan.digest||
      old.method!=="POST"||old.path!==formProps(plan).action||proof.length!==1||
      proof[0]!.path!==old.path||proof[0]!.state!=="verified"||old.reasons.some(reason=>reason!=="edit-patch")||
      plan.multipart||plan.validationVersion||plan.action.binding||plan.action.rules||plan.action.from||
      (!plan.documentScope&&plan.action.requestKey)) throw new TypeError("Unverified, mismatched or unsupported action.");
    const fields:Field[]=[];
    if(Object.keys(fieldIds).length!==Object.keys(plan.schema).length) throw new TypeError("Review every field ID.");
    for(const [wire,node] of Object.entries(plan.schema)){
      const id=fieldIds[wire];
      if(!id||!Object.hasOwn(fieldIds,wire)||!(node.type==="integer"||node.type==="string")||
         Object.keys(node).some(k=>!["name","type","required","minimum","maximum","minLength","maxLength"].includes(k)))
        throw new TypeError("Review field binding and decoding rules.");
      const min=node.type==="integer"?node.minimum:node.minLength;
      const max=node.type==="integer"?node.maximum:node.maxLength;
      fields.push({id,name:node.name,wire,type:node.type,required:!!node.required,
        ...(min===undefined?{}:{min}),...(max===undefined?{}:{max})});
    }
    actions.push({...binding,name:actionId,kind:plan.documentScope?"edit":"post",formId:link.formId,
      scope:plan.documentScope??null,fields,path:plan.action.path,maxBytes:plan.limits.maxBytes,predecessors:[]});
  }
  const project=validateProject({version:3,generation:reviewed.generation,retired:reviewed.retired,
    features:[{version:3,id:reviewed.feature,actions}]});
  const manifest=await compileManifest(project);
  return {status:"manual",approved:false,project,source:await hash([link,report.analysisId,reviewed]),
    routes:manifest.actions.map(({action,transport})=>({persistentId:action.persistentId,
      previous:link.actions.find(a=>a.persistentId===action.persistentId)!.path,next:transport.action})),
    required:["compare-wire-bytes","review-ownership","verify-deployment-and-rollback"]};
}
