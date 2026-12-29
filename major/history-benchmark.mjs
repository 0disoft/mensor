import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {compileAction,compileManifest} from "@0disoft/mensor-contract";
import {applyPatch,hash,patchEnvelope} from "@0disoft/typehtml/v4";
import {createReferenceRuntime} from "@0disoft/mensor-reference-runtime";
import {sqliteHistory} from "@0disoft/mensor-reference-runtime/history";
const order=JSON.parse(readFileSync("order.json","utf8"));
const post=order.features[0].actions[0];
const edit={...post,name:"edit",persistentId:"act_00000002",scope:"saved",kind:"edit",formId:"editForm",
  fields:[{...post.fields[0],id:"amount"}],handler:"edit@1"};
const mixed=structuredClone(order);
mixed.features[0].actions.push(edit);
const origin="https://example.test";
const options={origin,authenticate:()=>({principal:"user",csrf:"test-token"}),guards:{"member@1":()=>true},
  validators:{"stock@1":()=>true},handlers:{"buy@1":ctx=>"/receipt/"+ctx.input.qty,"edit@1":()=>true}};
const provider=async(generation,name)=>{
  const project=structuredClone(mixed);
  project.generation=generation;
  project.features[0].actions[1].provider=name;
  return compileManifest(project);
};

const db=new DatabaseSync(":memory:");
const rules={validUntil:Date.now()+3600000,complete:true,undo:20,generations:[],
  queues:[{lastCommit:850,reconnectUntil:Date.now()+3600000}]};
const history=sqliteHistory(db,()=>rules);
const writers=[];
for(const [generation,name] of [[1,"shop"],[2,"warehouse"],[3,"shop"]]){
  const manifest=await provider(generation,name);
  const app=await createReferenceRuntime({...options,manifest,store:history.store});
  const {entry,plan}=await compileAction({...edit,provider:name},generation);
  writers.push({manifest,entry,plan,docs:app.documents(edit.persistentId)});
  rules.generations.push({generation,planId:entry.planId,provider:name,state:generation===3?"retained":"released",rollbackUntil:0});
}
const ids=Array.from({length:100},(_,i)=>"doc"+i);
for(const id of ids){
  let doc;
  for(const [i,{docs,plan}] of writers.entries()){
    if(i===0) doc=await docs.initialize(id,"epoch",[{key:"f17",value:"1"}]);
    else{
      const prior=writers[i-1];
      const paused=await prior.docs.pauseWriter(id);
      doc=await docs.adoptWriter(id,prior.manifest,paused.digest);
    }
    // Batch fixture writes per writer. Keep the wire format and receipt digests real.
    const receipts=[...doc.receipts],patches=[...doc.journal?.patches??[]];
    const {owner,scope,generation,planId}=doc;
    let data=doc.data;
    for(let commit=data.commit+1;commit<=[400,800,1000][i];commit++){
      const batch="b"+commit;
      const patch=patchEnvelope(plan,data,batch,[{opId:"op"+commit,dependsOn:[],reads:["f17"],
        change:{op:"set",name:"f17",values:[String(commit%50+1)]}}]);
      const binding={owner,scope,generation,planId,fields:["amount"],reads:["amount"]};
      const digest=await hash({...binding,format:"mensor-patch/1",patch});
      data={...applyPatch(plan,data,patch),commit};
      patches.push(patch);
      receipts.push({...binding,format:"mensor-receipt/1",actor:"user",batch,commit,documentId:id,epoch:"epoch",digest});
    }
    assert.ok(await history.store.exchange(JSON.stringify([scope,id]),doc,{...doc,data,receipts,receiptSeal:await hash(receipts),
      journal:{base:doc.journal?.base??doc.data,patches},revision:doc.revision+1}));
  }
}
const size=()=>db.prepare("SELECT (SELECT sum(length(CAST(data AS BLOB))) FROM mensor_documents_v1)+coalesce((SELECT sum(length(packed)+length(digest)) FROM mensor_history_v1),0) AS bytes, (page_count-freelist_count)*page_size AS live FROM pragma_page_count,pragma_freelist_count,pragma_page_size").get();
const before=size();
console.log({before});
const {entry,docs}=writers[2];
for(const id of ids){
  const report=await history.preview(entry,id);
  assert.equal(report.through,800);
  await history.publish(entry,id,report.ticket);
}
const after=size();
console.log({after});
assert.ok(after.bytes*4<=before.bytes*3&&after.live*4<=before.live*3);
for(const id of ids){
  const head=await history.replay(entry,id,1000);
  assert.equal(head.entries[0].value,"1");
  const undo=await history.undoDraft(entry,id,"undo");
  assert.equal((await docs.commit(undo,"user",async()=>true)).status,200);
  assert.equal((await docs.read(id)).data.entries[0].value,"50");
}
console.log({edits:100000,generations:3,replayed:ids.length,undone:ids.length});
db.close();
