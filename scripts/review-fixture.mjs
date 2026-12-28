import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { createPerformanceProject } from "./lib/performance-projects.mjs";

const [base, installation, shape] = process.argv.slice(2);
const {compiler} = await installed(installation);
const [layout, count] = shape.split("-");
const forms = Number(count);
const root = path.join(base,shape);
await mkdir(root,{recursive:true});
await createPerformanceProject(root,{features:1,actions:1,modules:1});
const prefix = path.join(root,"src/features/feature000");
const feature = path.join(prefix,"feature.mensor.jsonc");
const source = JSON.parse(await readFile(feature,"utf8"));
source.version = 2;
const example = source.actions[0];
const width = layout === "shared" ? 1 : forms;
source.actions = Array.from({length:width},(_,i)=>({...example,id:"create"+i,persistentId:"act_"+String(i).padStart(8,"0"),
  route:{method:"POST",path:"/create"+i}, form:{...example.form,id:"f"+i,documentPath:"/tasks"}}));
const refs = [];
let parent = null;
for(let n=0;n<12;n++){
  const directory = "r"+n;
  const salt = n<5 ? n : 5;
  const html = "<!--page"+salt+"-->"+Array.from({length:forms},(_,i)=>
    '<form id="f'+i+'" method="post" action="/create'+(i%width)+'"><input name="title" type="'+
    (i%3===2?'text':'hidden')+'" value="x"><input type="hidden" name="count" value="'+
    (i%3===0?2:1)+'"><input name="done" type="checkbox" value="on"></form>').join("");
  await writeFile(path.join(prefix,"views/create0.html"),html);
  await writeFile(path.join(prefix,"server/create0.ts"),"export function create0(input) { return input; } // revision "+n+"\n");
  example.input.schema.properties.count.maximum = n===11 ? 1 : 2;
  await writeFile(feature,JSON.stringify(source));
  const result = await compiler.buildRevision({root,output:directory,parent});
  parent = {directory,id:result.id};
  refs.push(parent);
  if(n===0) console.log(shape,(await stat(path.join(root,directory,"manifest.json"))).size);
}
for(const size of [1,5]) for(let repeats=0;repeats<=size;repeats++){
  const active = [...refs.slice(0,size-repeats),...refs.slice(5,5+repeats)];
  const file = size+"-"+repeats+".json";
  await writeFile(path.join(root,file),JSON.stringify({schemaVersion:1,policy:compiler.rules,baseline:refs[10],current:refs[11],
    scope:"tasks",atomic:[],history:{known:true,reason:"test",active}}));
}
console.log(shape,"ready");
