import assert from "node:assert/strict";
import {releaseInfo} from "@0disoft/mensor-contract";
import {createHash} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFileSync} from "node:fs";
import {analyzeProject,createProjectAnalyzer} from "@0disoft/mensor-compiler";

const rounds=30;
function fixture(n,shape){
  const wide=shape==="wide";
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
  const actions=project.features.flatMap(f=>f.actions);
  if(["chain","fan","cycle","dense"].includes(shape)){
    const dependencies=[];
    const edge=(i,j)=>dependencies.push({requires:"group"+i,group:"group"+j});
    for(const [i,a] of actions.entries()){
      a.atomicGroup="group"+i;
      if(shape==="dense"){
        for(let k=1;k<=Math.min(16,Math.floor(4096/n));k++) edge(i,(i+k)%n);
      }else if(i) edge(shape==="fan"?0:i-1,i);
    }
    if(shape==="cycle") edge(n-1,0);
    context.providers={schemaVersion:1,bindings:[],dependencies};
  }
  return {project,context,actions};
}
async function sample(n,rate,mode,shape){
  const {project,context,actions}=fixture(n,shape);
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
  for(let sample=0;sample<rounds;sample++){
    for(let i=0;i<n*rate/100;i++) actions[i].fields[0].max=51+sample;
    const start=performance.now();
    const output=await run();
    times.push(performance.now()-start);
    digests.push(createHash("sha256").update(JSON.stringify(output)).digest("hex"));
  }
  return {fullSelections,p95:times.sort((a,b)=>a-b)[Math.ceil(rounds*.95)-1],peakKiB:process.resourceUsage().maxRSS,digests};
}
// Freeze the 3.23 scan here as a timing and equivalence reference only.
function scan(previous,next,links){
  const dirty=new Set();
  for(const [field,value] of next.fields)
    if(previous.fields.get(field)!==value) for(const id of next.reverse.get(field)??[]) dirty.add(id);
  for(const [id,item] of next.units) if(previous.units.get(id)?.key!==item.key) dirty.add(id);
  const groups=new Set();
  for(const [id,item] of previous.units) if(dirty.has(id)||!next.units.has(id)) groups.add(item.group);
  for(const id of dirty) groups.add(next.units.get(id).group);
  for(const group of groups) for(const link of links) if(link.requires===group){
    groups.add(link.group);
    for(const id of next.groups.get(link.group)??[]) dirty.add(id);
  }
  return dirty;
}
async function graphCases(n){
  const {dependencies,invalidate}=await import("./node_modules/@0disoft/mensor-compiler/analysis.js");
  for(const shape of ["chain","fan","wide","cycle","75%","above","dense"]){
    const {project,context,actions}=fixture(n,shape);
    const session=createProjectAnalyzer("auto");
    const previous=dependencies(project,context);
    await session.analyze(project,context);
    const count=shape==="75%"?n*3/4:shape==="above"?n*3/4+1:1;
    for(const action of actions.slice(0,count)) action.fields[0].max++;
    const next=dependencies(project,context,previous.graph);
    const links=context.providers?.dependencies??[];
    const expected=scan(previous,next,links);
    assert.deepEqual(invalidate(previous,next),expected);
    const {result,stats}=await session.analyze(project,context);
    assert.deepEqual(result,await analyzeProject(project));
    assert.equal(stats.fallback,shape==="75%"?null:"high-invalidation");
    assert.equal(expected.size,shape==="75%"||shape==="above"?count:n);
    const row={n,shape,dirty:expected.size,differences:0};
    if(shape==="dense"){
      const times=[[],[]];
      const methods=[()=>scan(previous,next,links),()=>invalidate(previous,next)];
      for(let i=-5;i<rounds;i++) for(const j of (i%2?[0,1]:[1,0])){
        const start=performance.now();
        const dirty=methods[j]();
        const elapsed=performance.now()-start;
        assert.equal(dirty.size,n);
        if(i>=0) times[j].push(elapsed);
      }
      const [scanMs,indexMs]=times.map(t=>t.sort((a,b)=>a-b)[Math.ceil(rounds*.95)-1]);
      Object.assign(row,{scanMs,indexMs,saved:100*(1-indexMs/scanMs)});
      if(row.saved<20) process.exitCode=1;
    }
    console.log(JSON.stringify(row));
  }
}

// Alternate versions within each round so host load affects both samples.
async function paired(n,baseline){
  const {project,context,actions}=fixture(n,"dense");
  const sessions=[baseline.createProjectAnalyzer("auto"),createProjectAnalyzer("auto")];
  const times=[[],[]];
  for(const session of sessions) await session.analyze(project,context);
  for(let i=0;i<rounds;i++){
    for(const action of actions.slice(0,n/100)) action.fields[0].max=51+i;
    const digests=[];
    for(const j of i%2?[0,1]:[1,0]){
      const start=performance.now();
      const {result,stats}=await sessions[j].analyze(project,context);
      times[j].push(performance.now()-start);
      assert.equal(stats.fallback,"high-invalidation");
      digests.push(createHash("sha256").update(JSON.stringify(result)).digest("hex"));
    }
    assert.equal(digests[0],digests[1]);
  }
  const [before,after]=times.map(t=>t.sort((a,b)=>a-b)[Math.ceil(rounds*.95)-1]);
  console.log(JSON.stringify({n,before,after,differences:0}));
  if(after>before*1.05) process.exitCode=1;
}

if(process.argv[2]==="--paired"){
  const {pathToFileURL}=await import("node:url");
  const baseline=await import(pathToFileURL(process.argv[3]).href);
  for(const n of [100,1000]) await paired(n,baseline);
}else if(process.argv[2]==="--invalidation"){
  for(const n of [100,1000]) await graphCases(n);
}else if(process.argv[2]){
  console.log(JSON.stringify(await sample(Number(process.argv[2]),Number(process.argv[3]),process.argv[4],process.argv[5])));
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
