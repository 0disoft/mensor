import {releaseInfo,compilerPolicies,readableCompilers,readablePolicies} from "./version.js";
const token={type:"string",pattern:"^[A-Za-z][A-Za-z0-9_]{0,63}$"};
const ref={type:"string",pattern:"^[A-Za-z][A-Za-z0-9_.-]{0,63}@[1-9][0-9]{0,8}$"};
const actionId={type:"string",pattern:"^act_[a-z0-9]{8,64}$"};
const ids=(items:object)=>({type:"array",items,maxItems:4096,uniqueItems:true});
function record(properties:Record<string,object>,required=Object.keys(properties)){
  return {type:"object",additionalProperties:false,properties,required};
}
const field=record({id:token,name:token,wire:token,type:{enum:["string","integer"]},
  required:{type:"boolean"},min:{type:"integer"},max:{type:"integer"}},["id","name","wire","type","required"]);
const actionProperties={
  persistentId:actionId,name:token,kind:{enum:["post","edit","external"]},
  path:{type:"string",pattern:"^/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$",maxLength:256},
  formId:{anyOf:[token,{type:"null"}]},scope:{anyOf:[token,{type:"null"}]},
  fields:{type:"array",items:field,maxItems:128},handler:ref,guard:ref,validator:ref,
  provider:token,atomicGroup:token,predecessors:ids(actionId),
  maxBytes:{type:"integer",minimum:1024,maximum:1048576}
};
const inheritance=ids(record({from:actionId,intent:token,fields:ids(record({from:token,to:token}))}));
const action=record({...actionProperties,inheritance},Object.keys(actionProperties));
export const featureSchema=record({version:{const:3},id:token,
  actions:{type:"array",items:action,minItems:1,maxItems:256}});
export const projectSchema=record({version:{const:3},generation:{type:"integer",minimum:1,maximum:2147483647},
  retired:ids({type:"string",pattern:"^[a-zA-Z][a-zA-Z0-9_]{0,67}$"}),
  features:{type:"array",items:featureSchema,minItems:1,maxItems:256}});

const digest={type:"string",pattern:"^[a-f0-9]{64}$"};
const text={type:"string",minLength:1,maxLength:1024};
const list=(items:object)=>({type:"array",items,maxItems:4096});
const transport=record({method:{const:"post"},action:text,enctype:{const:"application/x-www-form-urlencoded"},
  limits:record(Object.fromEntries(["maxBytes","maxEntries","maxKeyBytes","maxValueBytes","readTimeoutMs"]
    .map(key=>[key,{type:"integer",minimum:1}]))),
  codec:{const:releaseInfo.codec},unknownFields:{const:"reject"},duplicates:{const:"reject"},
  missing:{const:"required-per-field"},whitespace:{const:"preserve"}});
const manifest=record({manifestVersion:{const:4},producer:{const:releaseInfo.producer},project:projectSchema,buildId:digest,
  actions:list(record({action,transport,planId:digest,graphId:digest,writerGeneration:{type:"integer",minimum:1},
    acceptedPlans:ids(digest),dependencies:ids(token)})),manual:list(text)});
const report=record({schemaVersion:{const:5},scope:{const:"static"},target:digest,approved:{const:false},
  status:{enum:["passed","manual","failed"]},diagnostics:list(record({action:actionId,source:text,code:text})),manual:list(text)});
const snapshot=record({schemaVersion:{const:3},report,manifest,templates:{type:"object",additionalProperties:{type:"string"}}});
const impact=record({schemaVersion:{const:3},buildId:digest,
  actions:list(record({id:actionId,planId:digest,dependencies:ids(token),handler:ref,guard:ref,validator:ref,provider:token,atomicGroup:token}))});
const routes=list(record({action:actionId,provider:token,group:token,url:text,plan:digest,kind:{enum:["post","edit"]}}));
const context=record({schemaVersion:{const:2},policy:{enum:readablePolicies},baseline:digest,current:digest});
const recovery=record({schemaVersion:{const:2},start:routes,target:routes,rollback:routes});
const order=record({schemaVersion:{const:3},forward:ids(token),rollback:ids(token)});
const releaseFields={schemaVersion:{const:2},context,order,recovery,compiler:{enum:readableCompilers},codec:{const:releaseInfo.codec},
  baselineDigest:digest,currentDigest:digest};
const release={
  ...record({...releaseFields,providerDigest:digest},Object.keys(releaseFields)),
  allOf:compilerPolicies.map(({policy,compilers})=>({
    if:{properties:{compiler:{enum:compilers}}},
    then:{properties:{context:{type:"object",properties:{policy:{const:policy}}}}}
  }))
};
const binding={side:{enum:["baseline","current"]},action:actionId,role:{enum:["get","post","writer","validator"]},
  provider:token,authority:digest,recovery:digest,storage:{anyOf:[token,{type:"null"}]}};
const bindings=(items:object)=>({type:"array",items,maxItems:8192});
export const providerSchema=record({schemaVersion:{const:1},bindings:bindings(record(binding)),
  dependencies:ids(record({group:token,requires:token}))});
const observed=record({...binding,group:token,feature:token,build:digest,plan:digest,url:text,registration:text});
const providerProof=record({forward:ids(token),rollback:ids(token),routes:bindings(observed)});
const result={enum:["passed","failed","manual"]};
const observation=record({releaseId:digest,environment:text,observer:text,issuedAt:{type:"integer"},expiresAt:{type:"integer"},
  providers:providerProof,
  succession:record({edges:list(record({moveId:digest,delivery:result,rollback:result})),
    branches:list(record({action:actionId,receipts:list(record({operation:digest,digest}))}))}),
  cross:list(record({action:actionId,oldToNew:result,newToOld:result})),
  order,recovery,results:list(record({action:actionId,forward:result,rollback:result,registration:result,evidenceId:digest}))},["releaseId","environment","observer","issuedAt","expiresAt","order","recovery","results"]);
export const reviewSchema=record({environment:text,evidence:{type:"object",maxProperties:1024,propertyNames:actionId,
  additionalProperties:{type:"object"}},observation,signature:text,approvals:list(record({moveId:digest,owner:text,signature:text}))},["environment","evidence"]);
export const registrySchema=record({owners:list(record({feature:token,provider:token,owner:text,publicKey:text})),revoked:ids(digest)});
const runToken={type:"string",pattern:"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$"};
const scenario={enum:["normal","hold","block","recovery"]};
const decision={enum:["checks-passed","hold","blocked","restored"]};
const forms={type:"array",items:token,minItems:1,maxItems:1024,uniqueItems:true};
const stage={anyOf:[runToken,{type:"null"}]};
const count={type:"integer",minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const consumer=record({id:token,workloadId:digest,environment:runToken,publicKey:text,
  scenarios:{type:"array",minItems:scenario.enum.length,maxItems:scenario.enum.length,items:record({scenario,firstFailingStage:stage,affectedForms:forms})}});
export const consumerRegistrySchema=record({schemaVersion:{const:1},releaseId:digest,
  consumers:{type:"array",items:consumer,minItems:2,maxItems:2}});
export const externalRunSchema=record({payload:record({schemaVersion:{const:1},mode:{const:"external"},
  consumer:token,workloadId:digest,environment:runToken,releaseId:digest,runId:runToken,scenario,
  expected:decision,observed:decision,firstFailingStage:stage,affectedForms:forms,
  issuedAt:count,expiresAt:count,lostEdits:count,duplicateConfirmations:count,falseApprovals:count,
  providerEvidence:digest,restoreEvidence:record({receipt:digest,before:digest,after:digest})}),
  signature:{type:"string",pattern:"^[A-Za-z0-9+/]{86}==$"}});
export const schemas={
  "external-run-v1":externalRunSchema,"consumer-registry-v1":consumerRegistrySchema,
  "provider-registry-v1":providerSchema,
  "owner-registry-v1":registrySchema,
  "feature-contract-v3":featureSchema,"project-contract-v3":projectSchema,"runtime-manifest-v4":manifest,
  "check-output-v5":report,"evidence-snapshot-v3":snapshot,"impact-index-v3":impact,"release-v2":release,
  "review-context-v2":context,"recovery-v2":recovery,"rollout-order-v3":order,"review-input-v2":reviewSchema
};
