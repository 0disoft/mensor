import { cp, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defineForm } from "@0disoft/typehtml/v4";
import { createLink } from "../dist/index.js";
export async function fixture(t,edit=false) {
  const root=await mkdtemp(join(tmpdir(),"mensor-link-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await cp(new URL("../../../examples/dogfood-tasks/",import.meta.url),root,{recursive:true});
  const definition={format:"typehtml-form/5",id:"tasks",retired:[],
    fields:{title:{name:"title",type:"string",required:true,minLength:1,maxLength:120}},
    actions:{save:{path:"/tasks",executionVersion:"1",output:"opaque"}}};
  if (edit) Object.assign(definition.actions.save,{patch:true,documentScope:"tasks",requestKey:true});
  const mixed=edit==="mixed";
  if (mixed) definition.actions.preview={path:"/preview",executionVersion:"1",output:"opaque"};
  const graph=await defineForm(definition);
  const mapping=[{persistentId:"act_00000001",actionId:"save"}];
  const write=(file,v)=>writeFile(join(root,file),typeof v==="string"?v:JSON.stringify(v));
  const f="src/features/tasks/feature.mensor.jsonc";
  const source=JSON.parse(await readFile(join(root,f),"utf8"));
  source.version=2;
  source.actions[0].persistentId=mapping[0].persistentId;
  source.actions[0].route.path=graph.plans.save.url;
  source.actions[0].form.documentPath="/";
  const input=source.actions[0].input;
  input.schema.properties.csrf={kind:"string"};
  input.schema.required.push("csrf");
  input.formCodec.bindings.push({name:"_bc_csrf",path:["csrf"],decode:{kind:"text",trim:false,empty:"reject"}});
  if (mixed) {
    mapping.push({persistentId:"act_00000002",actionId:"preview"});
    const preview=structuredClone(source.actions[0]);
    preview.id="tasks.preview";
    preview.form.id="preview-task";
    preview.route.path=graph.plans.preview.url;
    preview.persistentId=mapping[1].persistentId;
    source.actions.push(preview);
  }
  if (edit) {
    const names=["csrf","request","patch"];
    input.schema.properties=Object.fromEntries(names.map(n=>[n,{kind:"string"}]));
    input.schema.required=names;
    input.formCodec.bindings=names.map(n=>({name:"_bc_"+n,path:[n],decode:{kind:"text",trim:false,empty:"reject"}}));
  }
  await write(f,source);
  let html=edit ? '<form id="create-task" method="post" action="'+graph.plans.save.url+'">'+
    input.formCodec.bindings.map(({name})=>'<input type="hidden" name="'+name+'" value="fixture">').join("")+'</form>' :
    '<form id="create-task" method="post" action="'+graph.plans.save.url+'"><input name="title" required maxlength="120"><input name="_bc_csrf" type="hidden"></form>';
  if (mixed) html+='<form id="preview-task" method="post" action="'+graph.plans.preview.url+'">'+
    '<input name="title" required maxlength="120"><input name="_bc_csrf" type="hidden"></form>';
  const file="src/features/tasks/views/index.html";
  await write(file,html);
  await write("input.json",{format:"mensor-typehtml-input/1",definition,mapping,build:"test"});
  return {definition,root,graph,mapping,build:"test",artifact:JSON.stringify(createLink(graph,"test",mapping)),file,html,write};
}
