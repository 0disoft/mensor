import {releaseInfo} from "@0disoft/mensor-contract";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFileSync} from "node:fs";
import {analyzeProject,createProjectAnalyzer} from "@0disoft/mensor-compiler";

const rounds=30;
async function sample(n,rate,mode,wide){
  const project=JSON.parse(readFileSync("order.json","utf8"));
  const action=project.features[0].actions[0];
  const context={environment:"local",parser:"typehtml/"+releaseInfo.typehtml,policy:releaseInfo.policy,version:"1",reads:{}};
  project.features=Array.from({length:n/100},(_,i)=>({id:"feature"+i,version:3,
    actions:Array.from({length:100},(_,j)=>{
      const id=i*100+j,persistentId="act_"+String(id).padStart(8,"0");
      context.reads[persistentId]=wide&&id?["quantity"+id,"quantity0"]:["quantity"+id];
      return {...action,persistentId,formId:"form"+id,path:"/orders/"+id,atomicGroup:"group"+i,
        fields:[{...action.fields[0],id:"quantity"+id}]};
    })}));
  const session=mode==="full"?null:createProjectAnalyzer(mode);
  let fullSelections=0;
  const run=async()=>{
    if(!session) return analyzeProject(project);
    const {result,stats}=await session.analyze(project,context);
    if(stats.fallback==="high-invalidation") fullSelections++;
    return result;
  };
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
  return {fullSelections,p95:times.sort((a,b)=>a-b)[Math.ceil(rounds*.95)-1],peakKiB:process.resourceUsage().maxRSS,digests};
}
if(process.argv[2]){
  console.log(JSON.stringify(await sample(Number(process.argv[2]),Number(process.argv[3]),process.argv[4],process.argv[5]==="wide")));
}else{
  const results=[];
  console.log(process.version,process.platform,process.arch,"static analysis, 30 runs per cell");
  const execute=promisify(execFile);
  for(const n of [100,1000]) for(const rate of [0,1,10,25,50,75,100,"wide"]){
    const wide=rate==="wide",changed=wide?1:rate;
    // Independent heaps for peak RSS. Each mode receives the same sequence of projects.
    const run=async mode=>JSON.parse((await execute(process.execPath,["benchmark.mjs",String(n),
      String(changed),mode,wide?"wide":"direct"])).stdout);
    const [full,inc,auto]=await Promise.all(["full","incremental","auto"].map(run));
    const compare=sample=>({
      differences:full.digests.filter((d,i)=>d!==sample.digests[i]).length,
      saved:100*(1-sample.p95/full.p95),rssChange:100*(sample.peakKiB/full.peakKiB-1)
    });
    const previous=compare(inc),selected=compare(auto);
    const expectedFull=wide||rate===100?rounds:0;
    const pass=auto.fullSelections===expectedFull&&!previous.differences&&!selected.differences&&previous.rssChange<=10&&selected.rssChange<=10&&
      (rate!==1||previous.saved>=30&&selected.saved>=30)&&
      (rate!==100&&!wide||selected.saved>=-5);
    const row={n,rate,...previous,fullMs:full.p95,incrementalMs:inc.p95,autoMs:auto.p95,
      fullKiB:full.peakKiB,incKiB:inc.peakKiB,autoKiB:auto.peakKiB,selected,
      fullSelections:auto.fullSelections,pass};
    results.push(row);
    console.log(JSON.stringify(row));
  }
  const pass=results.every(row=>row.pass);
  console.log(pass?"PASS":"HOLD");
  if(!pass) process.exitCode=1;
}
