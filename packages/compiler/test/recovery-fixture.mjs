import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildRevision, checkRecoveryBatch, checkRecovery, rules } from "@0disoft/mensor-compiler";
import { runCli } from "../../cli/dist/src/public.js";
import { createPerformanceProject } from "../../../scripts/lib/performance-projects.mjs";

export async function recoveryFixture(t, build = buildRevision) {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-recovery-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await createPerformanceProject(root,{features:1,actions:2,modules:1});
  const write = (file,data)=>writeFile(path.join(root,file),typeof data==="string"?data:JSON.stringify(data));
  const prefix = "src/features/feature000/";
  const feature = prefix+"feature.mensor.jsonc";
  const source = JSON.parse(await readFile(path.join(root,feature),"utf8"));
  source.version=2;
  const revisions=[];
  async function release(directory, offered, limits) {
    const forms=[];
    for (const [i,a] of source.actions.entries()) {
      a.persistentId = "act_0000000"+i;
      a.form.documentPath="/shared";
      a.input.schema.properties.count.maximum=limits[i];
      forms.push('<form id="'+a.form.id+'" action="'+a.route.path+'" method="post">'+
        '<input type="hidden" name="title" value="private-value"><input type="hidden" name="count" value="'+offered+'">'+
        '<input type="checkbox" name="done" value="on"></form>');
    }
    for(const a of source.actions) await write(prefix+a.form.template,forms.join("")+"<!--"+directory+"-->");
    await write(feature,source);
    const {id}=await build({root,output:directory,parent:revisions.at(-1)??null});
    revisions.push({directory,id});
    return id;
  }
  const d=await release("rollback",2,[2,2]);
  const a=await release("page",1,[1,1]);
  const b=await release("post0",1,[1,2]);
  const c=await release("post1",1,[2,1]);
  const routes=["GET /shared",...source.actions.map(x=>"POST "+x.route.path)];
  const state=ids=>ids.map((provider,i)=>({route:routes[i],provider,action:i?source.actions[i-1].persistentId:null}));
  const input={schemaVersion:1,scope:"shared",policy:rules,revisions,start:state([a,b,c]),target:state([d,d,d]),
    absent:{start:[],target:[]},history:{known:true,reason:"Active page inventory",active:[]},atomic:[],
    steps:[[routes[1]],[routes[2]],[routes[0]]]};
  const run=async doc=>{
    await write("recovery.json",doc);
    return checkRecovery(root,"recovery.json");
  };
  const batch=async ({steps,...observation},candidates)=>{
    await write("batch.json",{...observation,candidates});
    return checkRecoveryBatch(root,"batch.json");
  };
  const cli=async (...extra)=>{
    let stdout="";
    const code=await runCli({cwd:root,argv:["recovery-check",".","--recovery","recovery.json","--json",...extra],
      stdout:text=>{stdout+=text;},stderr:text=>{throw new Error(text);}});
    return {code,report:JSON.parse(stdout)};
  };
  return {a,b,c,d,routes,state,input,run,batch,cli,root,write,release,source};
}
