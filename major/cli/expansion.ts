import {createPublicKey,verify,type KeyObject} from "node:crypto";
import {hash} from "@0disoft/typehtml/v4";
import {validExternalRun,type ConsumerRegistry,type ExternalRun,type Scenario} from "@0disoft/mensor-contract";
import type {Revision} from "@0disoft/mensor-compiler";

const decisions:Record<Scenario,ExternalRun["payload"]["expected"]>={
  normal:"checks-passed",hold:"hold",block:"blocked",recovery:"restored"
};
const requiredConsumers=2,runsPerScenario=3;
const scenarioCount=Object.keys(decisions).length;
const required=requiredConsumers*scenarioCount*runsPerScenario;
const header="consumer,scenario,run,release_id,environment,expected,observed,first_failing_stage,affected_forms,lost_edits,duplicate_confirmations,false_approvals,provider_evidence,restore_evidence";
type Payload=ExternalRun["payload"];
function csvRow(p:Payload){
  return [p.consumer,p.scenario,p.runId,p.releaseId,p.environment,p.expected,p.observed,p.firstFailingStage,
    p.affectedForms.join("|"),p.lostEdits,p.duplicateConfirmations,p.falseApprovals,p.providerEvidence,
    p.restoreEvidence.receipt].join(",");
}
function publicKey(pem:string){
  if(!/^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----$/.test(pem.trim())) return;
  try{
    const key=createPublicKey(pem);
    return key.asymmetricKeyType==="ed25519"?key:undefined;
  }catch{return;}
}

function trackCoverage(consumerIds:Iterable<string>,plan?:ConsumerRegistry){
  const counts=new Map<string,Record<Scenario,number>>();
  for(const id of consumerIds) counts.set(id,{normal:0,hold:0,block:0,recovery:0});
  const cells=plan?.consumers.flatMap(({id,scenarios})=>scenarios.map(({scenario})=>({
    consumer:id,scenario,expires:[] as number[]
  })));
  let credited=0;
  return {
    accept(consumer:string,scenario:Scenario,expiresAt:number){
      const row=counts.get(consumer);
      if(!row) throw new Error("Missing coverage for a verified consumer.");
      const count=++row[scenario];
      const credit=Math.min(count,runsPerScenario);
      if(count===credit) credited++;
      if(!cells) return;
      const cell=cells.find(c=>c.consumer===consumer&&c.scenario===scenario);
      if(!cell) throw new Error("Missing coverage for a verified scenario.");
      // Surplus runs can postpone the next loss, but cannot increase credit.
      cell.expires.push(expiresAt);
      cell.expires.sort((a,b)=>b-a);
      cell.expires.length=credit;
    },
    get credited(){return credited;},
    report(){return Array.from(counts,([consumer,counts])=>({consumer,counts}));},
    forecast(){
      if(!cells) return {deficits:null,nextLoss:null};
      const deficits=cells.flatMap(({consumer,scenario,expires})=>expires.length<runsPerScenario?
        [{consumer,scenario,credited:expires.length,missing:runsPerScenario-expires.length}]:[]);
      const at=Math.min(...cells.flatMap(c=>c.expires));
      if(!Number.isFinite(at)) return {deficits,nextLoss:null};
      const affected=cells.flatMap(({consumer,scenario,expires})=>{
        const lost=expires.filter(t=>t===at).length;
        return lost?[{consumer,scenario,lost}]:[];
      });
      const remaining=credited-affected.reduce((total,row)=>total+row.lost,0);
      return {deficits,nextLoss:{at,remaining,affected}};
    }
  };
}

export async function expansion(revision:Revision,registry:ConsumerRegistry|undefined,
  files:string[],read:(file:string)=>Promise<unknown>,csv:boolean,planning=false){
  const {releaseId,before,after}=revision;
  const forms=new Set([before,after].flatMap(a=>a.snapshot.manifest.actions.map(e=>e.action.formId)));
  const keys=new Map<string,KeyObject>(),workloads=new Set<string>(),signers=new Set<string>();
  const issues=new Set<string>();
  let invalidRegistry=false;
  function rejectRegistry(reason:string){
    invalidRegistry=true;
    issues.add(reason);
  }
  const rejected:{file:number;reason:string}[]=[];
  const rows=[header];
  if(!registry) issues.add("missing-consumer-registry");
  if(registry&&registry.releaseId!==releaseId) rejectRegistry("registry-release-mismatch");
  if([before,after].some(a=>a.report.status!=="passed")||revision.succession.issues.length||
    revision.providers.policy?.issues.length) issues.add("release-unverified");
  for(const c of registry?.consumers??[]){
    const key=publicKey(c.publicKey);
    if(!key){rejectRegistry("invalid-consumer-key");continue;}
    const signer=key.export({type:"spki",format:"der"}).toString("base64");
    if(keys.has(c.id)||workloads.has(c.workloadId)||signers.has(signer)) rejectRegistry("consumers-not-independent");
    if(new Set(c.scenarios.map(s=>s.scenario)).size!==scenarioCount||c.scenarios.some(s=>
      (s.firstFailingStage!==null)!==(s.scenario==="block"||s.scenario==="hold")||
      s.affectedForms.some(id=>!forms.has(id)))) rejectRegistry("invalid-scenario-scope");
    keys.set(c.id,key);
    workloads.add(c.workloadId);
    signers.add(signer);
  }
  const runs=new Set<string>(),artifacts=new Set<string>();
  const candidates:{file:number;consumer:string;scenario:Scenario;expiresAt:number;runId:string;provider:string;receipt:string;line:string}[]=[];
  let incidents=false;
  async function inspect(file:number,value:unknown){
    if(!validExternalRun(value)) return "invalid-external-run";
    const {payload:p,signature}=value;
    const consumer=registry?.consumers.find(c=>c.id===p.consumer);
    const key=keys.get(p.consumer);
    if(!key||!consumer||p.environment!==consumer.environment||p.workloadId!==consumer.workloadId)
      return "consumer-binding-mismatch";
    if(p.releaseId!==releaseId) return "foreign-release";
    const message=await hash(["mensor-external-run/1",p]);
    const bytes=Buffer.from(signature,"base64");
    if(bytes.toString("base64")!==signature||!verify(null,Buffer.from(message),key,bytes)) return "invalid-signature";
    if(p.issuedAt>Date.now()||p.expiresAt<=p.issuedAt) return "invalid-lifetime";
    if(p.lostEdits||p.duplicateConfirmations||p.falseApprovals){
      incidents=true;
      return "safety-incident";
    }
    const scope=consumer.scenarios.find(s=>s.scenario===p.scenario);
    if(!scope||scope.firstFailingStage!==p.firstFailingStage||
      scope.affectedForms.length!==p.affectedForms.length||
      scope.affectedForms.some(id=>!p.affectedForms.includes(id))) return "scope-mismatch";
    if(p.expected!==decisions[p.scenario]||p.observed!==p.expected) return "unexpected-decision";
    const restore=p.restoreEvidence;
    if(restore.before!==restore.after) return "restore-mismatch";
    candidates.push({file,consumer:p.consumer,scenario:p.scenario,expiresAt:p.expiresAt,
      runId:p.runId,provider:p.providerEvidence,receipt:restore.receipt,line:csv?csvRow(p):""});
    return;
  }
  if(!issues.size){
    for(const [i,path] of files.entries()){
      let value:unknown;
      try{value=await read(path);}
      catch{rejected.push({file:i+1,reason:"unreadable-or-invalid-json"});continue;}
      const reason=await inspect(i+1,value);
      if(reason) rejected.push({file:i+1,reason});
    }
  }
  const coverage=trackCoverage(keys.keys(),planning&&!issues.size?registry:undefined);
  const now=Date.now();
  for(const run of candidates){
    if(run.expiresAt<=now){rejected.push({file:run.file,reason:"expired"});continue;}
    if(runs.has(run.runId)||artifacts.has(run.provider)||artifacts.has(run.receipt)||run.provider===run.receipt){
      rejected.push({file:run.file,reason:"duplicate-run-or-evidence"});
      continue;
    }
    runs.add(run.runId);
    artifacts.add(run.provider);
    artifacts.add(run.receipt);
    coverage.accept(run.consumer,run.scenario,run.expiresAt);
    if(csv) rows.push(run.line);
  }
  const {credited}=coverage;
  if(credited<required) issues.add("incomplete-coverage");
  if(rejected.length) issues.add("rejected-evidence");
  const status=incidents?"blocked":issues.size?"hold":"eligible";
  const report={schemaVersion:1,scope:"expansion",releaseId,approved:false,status,credited,required,
    submitted:files.length,coverage:coverage.report(),
    issues:[...issues],rejected:rejected.sort((a,b)=>a.file-b.file)};
  const priority=!registry||invalidRegistry?"registry":incidents?"incident":issues.has("release-unverified")?"release":
    rejected.length?"rejected":credited<required?"collect":"monitor";
  const schedule=planning?{schemaVersion:1,scope:"expansion-plan",releaseId,approved:false,status,priority,
    credited,required,submitted:files.length,issues:report.issues,rejected:report.rejected,
    ...coverage.forecast()}:undefined;
  return {report,schedule,invalidRegistry,csv:rows.join("\r\n")+"\r\n"};
}
