import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {deflateRawSync} from "node:zlib";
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

const worker=process.argv[2]==="segments";
if(!worker){
  let eligible=true;
  for(const count of [1,16,128]){
    const run=size=>JSON.parse(execFileSync(process.execPath,[process.argv[1],"segments",String(size),String(count)],{encoding:"utf8"}));
    const single=run(1),batch=run(32);
    const saved=100*(1-batch.p95/single.p95),rssGrowth=100*(batch.rssKiB/single.rssKiB-1);
    console.log(JSON.stringify({single,batch,saved,rssGrowth}));
    if(count===128) eligible=saved>=20&&rssGrowth<=10;
  }
  console.log(eligible?"Batch eligible":"Keep single reads by default");
}
const db=new DatabaseSync(":memory:");
const rules={validUntil:Date.now()+3600000,complete:true,undo:20,generations:[],
  queues:worker?[]:[{lastCommit:850,reconnectUntil:Date.now()+3600000}]};
const history=sqliteHistory(db,()=>rules);
const writers=[];
for(const [generation,name] of [[1,"shop"],[2,"warehouse"],[3,"shop"]]){
  if(worker&&generation>1) break;
  const manifest=await provider(generation,name);
  const app=await createReferenceRuntime({...options,manifest,store:history.store});
  const {entry,plan}=await compileAction({...edit,provider:name},generation);
  writers.push({manifest,entry,plan,docs:app.documents(edit.persistentId)});
  rules.generations.push({generation,planId:entry.planId,provider:name,state:generation===3?"retained":"released",rollbackUntil:0});
}
const ids=Array.from({length:worker?1:100},(_,i)=>"doc"+i);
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
async function measureSegments(batchSize,count){
  const id=ids[0],{entry}=writers[0],address=JSON.stringify([entry.action.scope,id]);
  const original=await history.store.load(address);
  const archived=structuredClone(original);
  archived.segments=[];
  const insert=db.prepare("INSERT INTO mensor_history_v1(digest,packed) VALUES(?,?)");
  for(let i=0;i<count;i++){
    const width=384/count;
    const raw=Buffer.from(JSON.stringify({receipts:archived.receipts.splice(0,width),
      patches:archived.journal.patches.splice(0,width)}));
    const digest=createHash("sha256").update(raw).digest("hex");
    insert.run(digest,deflateRawSync(raw).toString("base64"));
    archived.segments.push({digest,size:raw.length,count:width});
  }
  const save=db.prepare("UPDATE mensor_documents_v1 SET data=?,revision=?");
  const reset=(doc=archived)=>save.run(JSON.stringify(doc),doc.revision);
  reset();
  let reads=0;
  const measured=sqliteHistory({exec:sql=>db.exec(sql),prepare(sql){
    const stmt=db.prepare(sql);
    if(!sql.startsWith("SELECT")||!sql.includes("mensor_history_v1")) return stmt;
    return {
      get(...args){reads++;return stmt.get(...args);},
      all(...args){
        reads++;
        assert.ok(args.length<=32);
        assert.equal(new Set(args).size,args.length);
        return stmt.all(...args).reverse();
      }
    };
  }},()=>rules,{batchSize});
  const load=()=>measured.store.load(address);
  assert.deepEqual(await load(),original);
  const expected=batchSize===1||count<16?count:Math.ceil(count/32);
  assert.equal(reads,expected);
  const timed=sqliteHistory(db,()=>rules,{batchSize});
  const times=[];
  for(let i=0;i<105;i++){
    const start=performance.now();
    const doc=await timed.store.load(address);
    const elapsed=performance.now()-start;
    if(i>=5) times.push(elapsed);
    assert.equal(doc.journal.patches.length,400);
  }
  const metrics={count,batchSize,reads,samples:times.length,p95:times.sort((a,b)=>a-b)[94],rssKiB:process.resourceUsage().maxRSS};
  const replayed=await measured.replay(entry,id,400);
  assert.deepEqual(replayed,await history.replay(entry,id,400));
  assert.equal(await hash(replayed),await hash(original.data));
  assert.deepEqual(await measured.undoDraft(entry,id,"undo"),await history.undoDraft(entry,id,"undo"));
  const revision=archived.revision;
  const competing=measured.restore(entry,id,revision);
  reset({...archived,revision:revision+1});
  await assert.rejects(competing,/History mismatch/);
  assert.deepEqual(await load(),{...original,revision:revision+1});
  reset();
  assert.equal(await measured.restore(entry,id,revision),revision+1);
  assert.deepEqual(await load(),{...original,revision:revision+1});
  reset();
  if(count===128){
    const repeated=structuredClone(archived);
    repeated.segments.push(repeated.segments[0]);
    reset(repeated);
    reads=0;
    const duplicate=await load();
    assert.equal(reads,batchSize===1?129:4);
    assert.deepEqual(duplicate.receipts.slice(384,387),original.receipts.slice(0,3));
    await assert.rejects(measured.replay(entry,id,400));
    for(const field of ["count","size"]){
      const damaged=structuredClone(repeated);
      damaged.segments.at(-1)[field]++;
      reset(damaged);
      await assert.rejects(load(),/History mismatch/);
    }
    reset();
    const key=archived.segments[64].digest;
    db.prepare("UPDATE mensor_history_v1 SET packed=? WHERE digest=?").run(
      deflateRawSync(Buffer.alloc(archived.segments[64].size)).toString("base64"),key);
    await assert.rejects(load(),/History mismatch/);
    db.prepare("DELETE FROM mensor_history_v1 WHERE digest=?").run(key);
    await assert.rejects(load(),/History mismatch/);
  }
  return metrics;
}

if(worker){
  console.log(JSON.stringify(await measureSegments(Number(process.argv[3]),Number(process.argv[4]))));
}else await storageBenchmark();
db.close();

async function storageBenchmark(){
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
}
