import {releaseInfo} from "@0disoft/mensor-contract";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {analyzeProject,createProjectAnalyzer} from "@0disoft/mensor-compiler";

const rounds=30;
async function sample(n,rate,mode){
  const project=JSON.parse(readFileSync("order.json","utf8"));
  const action=project.features[0].actions[0];
  const context={environment:"local",parser:"typehtml/"+releaseInfo.typehtml,policy:releaseInfo.policy,version:"1",reads:{}};
  project.features=Array.from({length:n/100},(_,i)=>({id:"feature"+i,version:3,
    actions:Array.from({length:100},(_,j)=>{
      const id=i*100+j,persistentId="act_"+String(id).padStart(8,"0");
      context.reads[persistentId]=["quantity"+id];
      return {...action,persistentId,formId:"form"+id,path:"/orders/"+id,atomicGroup:"group"+i,
        fields:[{...action.fields[0],id:"quantity"+id}]};
    })}));
  const session=createProjectAnalyzer("incremental");
  const run=async()=>mode==="full"?analyzeProject(project):(await session.analyze(project,context)).result;
  await run();
  const times=[],digests=[];
  const actions=project.features.flatMap(f=>f.actions);
  for(let sample=0;sample<rounds;sample++){
    for(let i=0;i<n*rate/100;i++) actions[i].fields[0].max=51+sample;
    const start=performance.now();
    const output=await run();
    times.push(performance.now()-start);
    digests.push(createHash("sha256").update(JSON.stringify(output)).digest("hex"));
  }
  return {p95:times.sort((a,b)=>a-b)[Math.ceil(rounds*.95)-1],peakKiB:process.resourceUsage().maxRSS,digests};
}
if(process.argv[2]){
  console.log(JSON.stringify(await sample(Number(process.argv[2]),Number(process.argv[3]),process.argv[4])));
}else{
  const results=[];
  console.log(process.version,process.platform,process.arch,"static analysis, 30 runs per cell");
  for(const n of [100,1000]) for(const rate of [0,1,10,100]){
    const run=mode=>JSON.parse(execFileSync(process.execPath,["benchmark.mjs",String(n),String(rate),mode],{encoding:"utf8"}));
    const full=run("full"),inc=run("incremental");
    const differences=full.digests.filter((d,i)=>d!==inc.digests[i]).length;
    const row={n,rate,differences,fullMs:full.p95,incrementalMs:inc.p95,
      saved:100*(1-inc.p95/full.p95),fullKiB:full.peakKiB,incKiB:inc.peakKiB,rssChange:100*(inc.peakKiB/full.peakKiB-1)};
    results.push(row);
    console.log(JSON.stringify(row));
  }
  const pass=results.every(r=>!r.differences&&r.rssChange<=10&&(r.rate!==1||r.saved>=30));
  console.log(pass?"PASS":"HOLD");
  if(!pass) process.exitCode=1;
}
