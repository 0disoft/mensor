import {projectFieldImpact} from "./field-impact.js";
import {projectImpact,byAction,byEntry} from "./impact.js";
import {analysisSession,analyzeProject,type Analysis,type AnalysisScope,type AnalysisMode} from "./analysis.js";
export {analyzeProject,type Analysis,type AnalysisScope,type AnalysisMode,type InvalidationCause} from "./analysis.js";
import {providerPlan,providerIssues,type ProviderProof} from "./providers.js";
import type {ProviderRegistry} from "@0disoft/mensor-contract";
export {observeProviders,observeProvidersWithin,type ObservationBudget,type ProviderObservation,type ProviderRoute,type ProviderProof} from "./providers.js";
import {successionPlan,reconcileBranches,type Branch,type SuccessionProof} from "./succession.js";
export {reconcileBranches,type Branch,type SuccessionProof} from "./succession.js";
import {index,compareMoves,authorizeMove,type Owner,type Approval} from "./moves.js";
export {ownerMessage,type Owner,type Approval} from "./moves.js";
export {migrateReviewed,preflightMigration,type MigrationInput,type MigrationPreflight} from "./migration.js";
import {verify as verifySignature,createPublicKey} from "node:crypto";
import {decodeStrictJson} from "@0disoft/typehtml/contract";
import {hash,verify,defineForm,type Verification} from "@0disoft/typehtml/v4";
import {releaseInfo,checkReview,compileAction,immutable,type Project,type Entry} from "@0disoft/mensor-contract";

export function parseProject(text:string){
  return decodeStrictJson(text,{integerOnly:true,maxBytes:1048576,maxDepth:32});
}
const {policy,compiler,codec}=releaseInfo;
function route(entry:Entry){
  return {action:entry.action.persistentId,provider:entry.action.provider,group:entry.action.atomicGroup,
    url:entry.transport.action,plan:entry.planId,kind:entry.action.kind};
}
function inventory(project:Project){
  const ids=new Map<string,string>();
  for(const feature of project.features){
    ids.set(feature.id,"feature");
    for(const a of feature.actions){
      ids.set(a.persistentId,"action:"+a.kind);
      if(a.formId) ids.set(a.formId,"form:"+a.persistentId);
      if(a.scope) ids.set(a.scope,"scope:"+a.persistentId);
      for(const f of a.fields) ids.set(f.id,"field:"+a.persistentId);
    }
  }
  return ids;
}
export async function buildRevision(source:unknown,baseline:unknown,registry?:ProviderRegistry){
  return (await prepareRevision(source,baseline,registry)).revision;
}
type Frozen<T>=T extends object?{readonly [K in keyof T]:Frozen<T[K]>}:T;
export type FieldImpact=Frozen<ReturnType<typeof projectFieldImpact>>;
export async function buildFieldImpact(source:unknown,baseline:unknown,registry?:ProviderRegistry):Promise<FieldImpact>{
  const {revision,from,to}=await prepareRevision(source,baseline,registry);
  return projectFieldImpact(revision,from,to);
}

async function prepareRevision(source:unknown,baseline:unknown,registry?:ProviderRegistry){
  const candidate=structuredClone(source),providers=structuredClone(registry);
  const before=await analyzeProject(baseline);
  const after=await analyzeProject(candidate);
  return composeRevision(before,after,providers);
}
function transitionError(message:string){
  return Object.assign(new TypeError(message),{mensorCode:"contract.transition"});
}
async function composeRevision(before:Analysis,after:Analysis,registry?:ProviderRegistry){
  const left=before.snapshot.manifest,right=after.snapshot.manifest;
  if(right.project.generation<=left.project.generation) throw transitionError("Expected a newer writer generation.");
  const previous=inventory(left.project),current=inventory(right.project);
  const retired=new Set(right.project.retired);
  for(const id of left.project.retired) if(!retired.has(id)) throw transitionError("Retired identity omitted: "+id);
  for(const [id,owner] of previous){
    if(current.has(id)?current.get(id)!==owner:!retired.has(id))
      throw transitionError("Unreviewed identity loss or reuse: "+id);
  }
  const start=left.actions.map(route),target=right.actions.map(route);
  const providers=await providerPlan(left,right,registry);
  const forward=providers.policy&&!providers.policy.issues.length?providers.policy.forward:[...new Set(target.map(row=>row.group))].sort();
  const order={schemaVersion:3,forward,rollback:[...forward].reverse()};
  const recovery={schemaVersion:2,start,target,rollback:start};
  const context={schemaVersion:2,policy,baseline:left.buildId,current:right.buildId};
  const marker={...(providers.policy?{providerDigest:providers.policy.digest}:{}),schemaVersion:2,context,order,recovery,compiler,codec,
    baselineDigest:await hash(before),currentDigest:await hash(after)};
  const from=index(left.project),to=index(right.project);
  const succession=await successionPlan(from,to);
  const moves=await compareMoves(from,to);
  const previousEntries=byEntry(left.actions),movesById=new Map(moves.rows.map(row=>[row.id,row]));
  const matrix=right.actions.map(current=>{
    const id=current.action.persistentId;
    const prior=previousEntries.get(id);
    const move=movesById.get(id);
    const compatible=prior&&current.action.kind==="post"&&prior.action.provider===current.action.provider&&
      (prior.planId===current.planId||move?.status==="review");
    const cross=compatible?(prior.planId===current.planId?"direct":"map-by-id"):"reenter";
    return {action:id,group:current.action.atomicGroup,oldUrl:prior?.transport.action??null,newUrl:current.transport.action,
      oldToOld:prior?"direct":"unavailable",oldToNew:cross,newToOld:cross,newToNew:"direct"};
  });
  const manual=[...left.manual,...right.manual];
  const possible=matrix.length>0&&!manual.length&&!moves.created.length&&!moves.retired.length&&
    matrix.every(row=>row.oldToNew!=="reenter");
  const rollout={matrix,manual,
    forward:possible?["baseline","canary","active","settled"]:[],
    rollback:possible?["stop-issuing","drain","restored"]:[]};
  const revision=immutable({releaseId:await hash(marker),marker,before,after,moves,rollout,succession,providers});
  return {revision,from,to,movesById};
}
export type Revision=Awaited<ReturnType<typeof buildRevision>>;
export interface Observation {
  releaseId:string;environment:string;observer:string;issuedAt:number;expiresAt:number;
  order:Revision["marker"]["order"]; recovery:Revision["marker"]["recovery"];
  providers?:ProviderProof;
  succession?:SuccessionProof;
  cross?:{action:string;oldToNew:Outcome;newToOld:Outcome}[];
  results:{action:string;forward:"passed"|"failed"|"manual";rollback:"passed"|"failed"|"manual";
    registration:"passed"|"failed"|"manual";evidenceId:string}[];
}
export interface Review {
  environment:string;
  evidence:Record<string,Verification>;
  observation?:Observation;
  signature?:string;
  approvals?:Approval[];
}
export interface Trust {environment:string;observer:string;publicKey:string;owners?:Owner[];revoked?:string[];providers?:ProviderRegistry}

type Outcome=Observation["results"][number]["forward"];
type Stage="registration"|"forward"|"rollback";
export async function collectObservation(revision:Revision,environment:string,observer:string,
  evidence:Review["evidence"],ttlMs:number,
  probe:(stage:Stage,entry:Entry,buildId:string)=>Promise<Outcome>,
  crossProbe?:(issuer:Entry,receiver:Entry, intent?:string)=>Promise<Outcome>,
  branches?:Branch[]):Promise<Observation>{
  if(!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>86400000) throw new TypeError("Invalid observation lifetime.");
  const {marker,after,before,releaseId}=revision;
  const issuedAt=Date.now();
  const inputs=structuredClone(evidence);
  const transitions:SuccessionProof={branches:structuredClone(branches??[]),edges:[]};
  const results:Observation["results"]=[];
  for(const entry of after.snapshot.manifest.actions){
    const action=entry.action.persistentId;
    if(!Object.hasOwn(inputs,action)) throw new TypeError("Missing evidence for "+action);
    results.push({action,evidenceId:await hash(inputs[action]),forward:"manual",rollback:"manual",registration:"manual"});
  }
  const {succession}=revision;
  const resultsById=byAction(results),priorEntries=byEntry(before.snapshot.manifest.actions);
  const rollback=new Map<string,Outcome>();
  for(const stage of ["registration","forward","rollback"] as const){
    const manifest=(stage==="rollback"?before:after).snapshot.manifest;
    for(const group of stage==="rollback"?marker.order.rollback:marker.order.forward){
      for(const entry of manifest.actions){
        if(entry.action.atomicGroup!==group) continue;
        const row=resultsById.get(entry.action.persistentId);
        if(!row&&stage==="rollback"&&succession.sources.includes(entry.action.persistentId)){
          rollback.set(entry.action.persistentId,await probe(stage,entry,manifest.buildId));
          continue;
        }
        if(!row) throw new TypeError("Action coverage changed during review.");
        row[stage]=await probe(stage,entry,manifest.buildId);
      }
    }
  }
  const history=reconcileBranches(succession.sources,transitions.branches);
  if(succession.complete){
    const targets=byEntry(after.snapshot.manifest.actions);
    for(const edge of succession.edges){
      const issuer=priorEntries.get(edge.source);
      const receiver=targets.get(edge.id);
      const delivery=history==="passed"&&crossProbe&&issuer&&receiver?
        await crossProbe(issuer,receiver,edge.intent):"manual";
      transitions.edges.push({moveId:edge.moveId,delivery,rollback:rollback.get(edge.source)??"manual"});
    }
    for(const row of results){
      const states=succession.edges.filter(e=>e.id===row.action).map(e=>rollback.get(e.source));
      if(states.length) row.rollback=states.includes("failed")?"failed":states.every(v=>v==="passed")?"passed":"manual";
    }
  }
  const cross=[];
  if(crossProbe){
    const matrix=byAction(revision.rollout.matrix);
    for(const current of after.snapshot.manifest.actions){
      const action=current.action.persistentId;
      const old=priorEntries.get(action);
      if(!old||matrix.get(action)?.oldToNew==="reenter") continue;
      cross.push({action,oldToNew:await crossProbe(old,current),newToOld:await crossProbe(current,old)});
    }
  }
  return immutable({...(succession.edges.length?{succession:transitions}:{}),...(crossProbe?{cross}:{}),releaseId,environment,observer,issuedAt,expiresAt:issuedAt+ttlMs,order:marker.order,
    recovery:marker.recovery,results});
}

export function assertReview(value:unknown):asserts value is Review {
  checkReview(value);
}
export async function reviewRelease(source:unknown,baseline:unknown,input:Review,trust:Trust){
  return (await selectRouting(source,baseline,input,trust)).review;
}

export function selectRouting(source:unknown,baseline:unknown,input:Review,trust:Trust){
  return assess(source,baseline,input,trust,false);
}
export async function reviewDeployment(source:unknown,baseline:unknown,input:Review,trust:Trust){
  return deploymentReport((await assess(source,baseline,input,trust,true)).review);
}
async function deploymentReport(review:Awaited<ReturnType<typeof assess>>["review"]){
  const {routing,reviewId,...report}=review;
  const selections=report.deployment?.routes.filter(row=>row.side===(
    report.status==="checks-passed"&&report.deployment?.forward.includes(row.group)?"current":"baseline"))??[];
  const body={...report,routing:selections};
  return immutable({...body,reviewId:await hash(body)});
}
type TemplateProof={digest:string;plan:string;proof:Awaited<ReturnType<typeof verify>>};
interface Reuse {
  revision:Revision;unchanged:Set<string>;previous:Map<string,TemplateProof>;
  next:Map<string,TemplateProof>;hits:string[];
}
export async function buildImpact(source:unknown,baseline:unknown,options:{providers?:ProviderRegistry}|{input:Review;trust:Trust}={}){
  const settings=structuredClone(options);
  if("input" in settings) assertReview(settings.input);
  const prepared=await prepareRevision(source,baseline,"input" in settings?settings.trust.providers:settings.providers);
  const review="input" in settings?(await assessRevision(prepared.revision,settings.input,settings.trust,false)).review:undefined;
  return projectImpact(prepared,review);
}

async function assess(source:unknown,baseline:unknown,input:Review,trust:Trust,partial:boolean,cache?:Reuse){
  const supplied=structuredClone(input);
  assertReview(supplied);
  const settings=cache?trust:structuredClone(trust);
  const revision=cache?.revision??await buildRevision(source,baseline,settings.providers);
  return assessRevision(revision,supplied,settings,partial,cache);
}
async function assessRevision(revision:Revision,supplied:Review,trust:Trust,partial:boolean,cache?:Reuse){
  const {releaseId,marker,before,after}=revision;
  const {environment,evidence,observation,signature}=supplied;
  const reasons=new Set<string>();
  let blocked=false;
  if(!trust.environment||!trust.observer||!environment||!evidence||typeof evidence!=="object"||Array.isArray(evidence))
    throw new TypeError("Invalid review input.");
  if(environment!==trust.environment) reasons.add("foreign-environment");
  for(const analysis of [before,after]){
    if(analysis.report.status==="failed") blocked=true;
    if(analysis.report.status!=="passed") reasons.add("static-"+analysis.report.status);
  }
  const active=after.snapshot.manifest.actions;
  const old=before.snapshot.manifest.actions;
  const ids=new Set(active.map(e=>e.action.persistentId));
  const {succession}=revision;
  if(!active.length||(old.length!==active.length&&!succession.complete)) reasons.add("unsupported-transition");
  if(Object.keys(evidence).some(id=>!ids.has(id))) throw new TypeError("Unknown evidence target.");
  const now=Date.now();
  let observationId:string|null=null;
  if(!observation||!signature) reasons.add("missing-trusted-observation");
  else {
    observationId=await hash(observation);
    let key;
    try{key=createPublicKey(trust.publicKey);}
    catch(error){
      if(error instanceof Error) Object.assign(error,{mensorCode:"trust.key"});
      throw error;
    }
    if(key.asymmetricKeyType!=="ed25519"||!verifySignature(null,Buffer.from(observationId),key,Buffer.from(signature,"base64")))
      throw Object.assign(new TypeError("Invalid observation signature."),{mensorCode:key.asymmetricKeyType==="ed25519"?"observation.signature":"trust.key"});
    if(observation.environment!==trust.environment||observation.observer!==trust.observer||observation.releaseId!==releaseId||
       await hash(observation.order)!==await hash(marker.order)||await hash(observation.recovery)!==await hash(marker.recovery))
      reasons.add("foreign-observation");
    if(!Number.isSafeInteger(observation.issuedAt)||!Number.isSafeInteger(observation.expiresAt)||
       observation.issuedAt>now||observation.expiresAt<=now||observation.expiresAt-observation.issuedAt>86400000)
      reasons.add("stale-observation");
    if(!Array.isArray(observation.results)||new Set(observation.results.map(r=>r.action)).size!==observation.results.length||
      observation.results.some(r=>!ids.has(r.action))) throw new TypeError("Invalid observation coverage.");
    for(const row of observation.results){
      for(const name of ["registration","forward","rollback"] as const){
        if(row[name]==="failed") blocked=true;
        if(row[name]!=="passed") reasons.add(row.action+":"+name);
      }
    }
  }
  const {created,retired}=revision.moves;
  const rows=[...revision.moves.rows,...succession.edges];
  if((created.length||retired.length)&&!succession.complete) reasons.add("unsupported-transition");
  for(const issue of succession.issues) reasons.add(issue);
  if(succession.complete){
    const proof=observation?.succession;
    const history=reconcileBranches(succession.sources,proof?.branches??[]);
    if(history!=="passed") reasons.add("unverified-branch-receipts");
    if(history==="failed") blocked=true;
    if(proof?.edges.length!==succession.edges.length) reasons.add("incomplete-succession");
    for(const edge of succession.edges){
      const check=proof?.edges.find(e=>e.moveId===edge.moveId);
      if(check?.delivery!=="passed"||check.rollback!=="passed") reasons.add(edge.id+":unverified-delivery");
      if(check?.delivery==="failed"||check?.rollback==="failed") blocked=true;
    }
  }
  const approvals=supplied.approvals??[];
  if(approvals.some(a=>!rows.some(row=>row.moveId===a.moveId))) throw new TypeError("Unknown move.");
  const transfers=[];
  for(const row of rows){
    const decision=await authorizeMove(row,releaseId,environment,trust.owners??[],approvals,trust.revoked??[]);
    transfers.push(decision);
    if(decision.status!=="approved") reasons.add(row.id+":move-"+decision.status);
    if(["conflict","invalid","revoked"].includes(decision.status)) blocked=true;
  }
  const priorById=byEntry(old),observations=byAction(observation?.results??[]);
  const proofs=[];
  for(const entry of active){
    const {action:a}=entry,id=a.persistentId;
    const prior=priorById.get(id);
    const inherited=succession.complete&&succession.targets.includes(id);
    if(!inherited&&(!prior||(prior.planId!==entry.planId&&!transfers.some(t=>t.action===id&&t.status==="approved"))||
      prior.action.scope!==a.scope)) reasons.add(id+":unsupported-transition");
    const config=evidence[id];
    if(!config||!Object.hasOwn(evidence,id)||!config.evidence?.length){reasons.add(id+":missing-evidence");continue;}
    if(config.environment!==environment||config.build!==marker.context.current){reasons.add(id+":foreign-build");continue;}
    const row=observations.get(id);
    const digest=await hash(config);
    if(!row||row.evidenceId!==digest) reasons.add(id+":unobserved");
    const reusable=cache&&a.kind==="post"&&config.recovery===undefined&&Array.isArray(config.drafts)&&
      !config.drafts.length&&config.evidence.every(e=>e.kind==="template"&&e.html===after.snapshot.templates[id]);
    const priorProof=reusable&&cache.unchanged.has(id)?cache.previous.get(id):undefined;
    let proof:TemplateProof["proof"];
    if(priorProof&&priorProof.digest===digest&&priorProof.plan===entry.planId){
      proof=priorProof.proof;
      cache?.hits.push(id);
    }else{
      const {graph}=await compileAction(a,entry.writerGeneration);
      proof=await verify(graph,config);
    }
    if(reusable) cache.next.set(id,{digest,plan:entry.planId,proof});
    proofs.push({id,proof});
    if(a.kind==="edit"){
      const check=config.recovery;
      if(proof.recovery.gate==="block") blocked=true;
      if(check?.mode!=="required"||proof.recovery.gate!=="pass"||!proof.recovery.checked)
        reasons.add(id+":edit-"+proof.recovery.gate);
      else if(check.policy.baseline.build!==marker.context.baseline||
          (await defineForm(check.policy.baseline.definition)).digest!==prior?.graphId)
        reasons.add(id+":foreign-edit-baseline");
    } else {
      if(config.recovery!==undefined) reasons.add(id+":unexpected-recovery");
      if(config.evidence.some(e=>e.kind!=="template"||e.html!==after.snapshot.templates[id]))
        reasons.add(id+":foreign-template");
    }
  }
  if(observation && observation.expiresAt<=Date.now()) reasons.add("stale-observation");
  const {deployment,rollout,routing,status,reasons:reviewReasons}=
    assessRouting(revision,observation,ids,partial,{blocked,reasons});
  const body={schemaVersion:2,deployment,rollout,transfers,succession,routing:{buildId:routing.buildId,generation:routing.project.generation},releaseId,context:marker.context,environment,observer:trust.observer,
    observationId,expiresAt:observation?.expiresAt??null,policy,scope:partial?"provider-deployment":"deployment-and-recovery",
    status,reasons:reviewReasons,proofs};
  return immutable({review:{...body,reviewId:await hash(body)},manifest:routing,baseline:before.snapshot.manifest});
}

function assessRouting(revision:Revision,observation:Observation|undefined,ids:ReadonlySet<string>,partial:boolean,
  checks:{blocked:boolean;reasons:ReadonlySet<string>}){
  let blocked=checks.blocked;
  const reasons=new Set(checks.reasons);
  const cross=observation?.cross??[];
  if(new Set(cross.map(r=>r.action)).size!==cross.length||cross.some(r=>!ids.has(r.action)))
    throw new TypeError("Invalid cross-generation observation coverage.");
  const crossById=byAction(cross);
  const gaps:string[]=[];
  for(const row of revision.rollout.matrix){
    if(row.oldToNew==="reenter"){gaps.push(row.action+":reenter");continue;}
    const observed=crossById.get(row.action);
    for(const direction of ["oldToNew","newToOld"] as const){
      if(observed?.[direction]!=="passed") gaps.push(row.action+":"+direction);
      if(observed?.[direction]==="failed"){blocked=true;reasons.add(row.action+":"+direction);}
    }
  }
  const bindings=revision.providers.policy;
  const proof=observation?.providers;
  const issues=providerIssues(revision.providers,proof);
  if(partial&&!bindings) issues.push("missing-trusted-registry");
  for(const issue of issues){
    reasons.add(issue);
    if(!issue.startsWith("missing-")) blocked=true;
  }
  if(bindings&&proof){
    for(const row of revision.rollout.matrix){
      if(row.oldUrl&&row.oldUrl!==row.newUrl&&
        gaps.some(g=>g.startsWith(row.action+":"))) reasons.add(row.action+":missing-retained-route");
    }
  }
  const status=()=>blocked?"blocked":reasons.size?"hold":"checks-passed";
  const fullStatus=status();
  if(!partial&&bindings&&proof&&proof.forward.length!==bindings.forward.length) reasons.add("use-partial-deployment");
  const deployment=bindings&&proof?{fullStatus,providerDigest:bindings.digest,dependencies:bindings.dependencies,
    routes:bindings.routes,forward:proof.forward,rollback:proof.rollback}:null;
  const finalStatus=status();
  const approved=finalStatus==="checks-passed";
  const rollout={...revision.rollout,gaps,ready:approved&&!gaps.length};
  const routing=(approved?revision.after:revision.before).snapshot.manifest;
  return {deployment,rollout,routing,status:finalStatus,reasons:[...reasons]};
}

export function createProjectAnalyzer(mode:AnalysisMode="shadow"){
  if(mode!=="shadow"&&mode!=="incremental"&&mode!=="auto") throw new TypeError("Invalid analysis mode.");
  const standalone=analysisSession(mode),current=analysisSession(mode),previous=analysisSession(mode);
  let templates=new Map<string,TemplateProof>(),busy=false,disabled=false;
  let reviewGeneration=0;
  function clearReview(){
    current.clear();previous.clear();templates.clear();
  }
  function clear(){
    reviewGeneration++;
    standalone.clear();clearReview();
  }
  async function check(source:unknown,baseline:unknown,input:Review,trust:Trust,context:AnalysisScope,partial:boolean){
    if(busy) throw new Error("Review already in progress.");
    busy=true;
    const started=reviewGeneration;
    try{
      const settings=structuredClone(trust);
      const scope=structuredClone(context);
      if(scope.environment!==settings.environment||disabled) scope.reads={};
      delete scope.providers;
      if(settings.providers) scope.providers=settings.providers;
      const candidate=structuredClone(source),base=structuredClone(baseline),proof=structuredClone(input);
      const before=await previous.run(base,scope);
      const after=await current.run(candidate,scope);
      const {revision}=await composeRevision(before.result,after.result,settings.providers);
      const cache:Reuse={revision,previous:templates,next:new Map(),hits:[],
        unchanged:new Set(!before.stats.fallback?after.stats.reused:[])};
      const [candidateResult,reference]=await Promise.all([
        assess(candidate,base,proof,settings,partial,cache),
        mode==="shadow"?assess(candidate,base,proof,settings,partial):undefined
      ]);
      const equivalent=reference?reference.review.reviewId===candidateResult.review.reviewId:null;
      if(equivalent===false){
        clear();
        disabled=true;
      }else templates=cache.next;
      const review=equivalent===false?(await assess(candidate,base,proof,settings,partial)).review:
        (reference??candidateResult).review;
      return immutable({review,stats:{before:before.stats,after:after.stats,templateHits:cache.hits,equivalent}});
    }catch(error){clear();throw error;}
    finally{
      if(started!==reviewGeneration) clearReview();
      busy=false;
    }
  }
  return {
    analyze:standalone.run,clear,
    review:(source:unknown,baseline:unknown,input:Review,trust:Trust,context:AnalysisScope)=>
      check(source,baseline,input,trust,context,false),
    async reviewDeployment(source:unknown,baseline:unknown,input:Review,trust:Trust,context:AnalysisScope){
      const {review,stats}=await check(source,baseline,input,trust,context,true);
      return {review:await deploymentReport(review),stats};
    }
  };
}
