import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import zlib,{deflateRawSync} from "node:zlib";
import {syncBuiltinESMExports} from "node:module";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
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
  for(const runtime of [process.versions.bun?"node":process.execPath,"bun"]) for(const storage of ["memory","disk"]){
    for(const count of [1,16,128]){
      const run=size=>{
        // Bun on Windows may retain statement handles until the worker exits.
        const dir=storage==="disk"?mkdtempSync(join(tmpdir(),"mensor-reads-")):null;
        try{
          return JSON.parse(execFileSync(runtime,[process.argv[1],"segments",String(size),String(count),storage,
            dir?join(dir,"history.db"):":memory:"],{encoding:"utf8"}));
        }finally{if(dir) rmSync(dir,{recursive:true,force:true});}
      };
      const [single,batch]=process.argv.includes("--reverse")?[run(32),run(1)].reverse():[run(1),run(32)];
      const saved=100*(1-batch.first.p95/single.first.p95);
      const repeatGrowth=100*(batch.repeat.p95/single.repeat.p95-1);
      const rssGrowth=100*(batch.rssKiB/single.rssKiB-1);
      console.log(JSON.stringify({single,batch,saved,repeatGrowth,rssGrowth}));
      if(count===128&&!(saved>=20&&rssGrowth<=10&&repeatGrowth<=5)) eligible=false;
    }
  }
  console.log(eligible?"Repeat in reverse order to confirm crossover":"Keep single reads by default");
}
if(worker||!process.argv.includes("--reads")){
  const file=worker&&process.argv[5]==="disk"?process.argv[6]:":memory:";
  const db=process.versions.bun?new (await import("bun:sqlite")).Database(file):
    new (await import("node:sqlite")).DatabaseSync(file);
  try{await benchmark(db);}finally{db.close();}
}

async function benchmark(db){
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
  const ids=Array.from({length:worker?4:100},(_,i)=>"doc"+i);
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
    const insert=db.prepare("INSERT INTO mensor_history_v1(digest,packed) VALUES(?,?)");
    const save=db.prepare("UPDATE mensor_documents_v1 SET data=?,revision=? WHERE id=?");
    const addresses=ids.map(key=>JSON.stringify([entry.action.scope,key]));
    const documents=[];
    let cost=0;
    for(const key of addresses){
      const doc=structuredClone(await history.store.load(key));
      doc.segments=[];
      for(let i=0;i<count;i++){
        const width=384/count;
        const raw=Buffer.from(JSON.stringify({receipts:doc.receipts.splice(0,width),
          patches:doc.journal.patches.splice(0,width)}));
        const digest=createHash("sha256").update(raw).digest("hex");
        const packed=deflateRawSync(raw).toString("base64");
        insert.run(digest,packed);
        cost+=raw.length+packed.length;
        doc.segments.push({digest,size:raw.length,count:width});
      }
      documents.push(doc);
      save.run(JSON.stringify(doc),doc.revision,key);
    }
    assert.ok(cost>1024*1024);
    const archived=documents[0];
    const reset=(doc=archived)=>save.run(JSON.stringify(doc),doc.revision,address);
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
    const metrics={runtime:process.versions.bun?"bun":"node",version:process.versions.bun??process.version,
      storage:process.argv[5]??"memory",count,batchSize,reads,samples:100,phaseSamples:20};
    const scenarios=["first","repeat","rotation"];
    const p95=values=>values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
    async function sample(database,scenario,rounds,profile){
      const times=[],phases={sqlite:[],inflate:[],parse:[]};
      const shared=sqliteHistory(database,()=>rules,{batchSize});
      for(let i=0;i<rounds+5;i++){
        const reader=scenario==="first"?sqliteHistory(database,()=>rules,{batchSize}):shared;
        const index=scenario==="rotation"?i%addresses.length:0;
        if(profile) Object.assign(profile,{sqlite:0,inflate:0,parse:0,inflations:0});
        const start=performance.now();
        const doc=await reader.store.load(addresses[index]);
        const elapsed=performance.now()-start;
        assert.equal(doc.data.documentId,ids[index]);
        assert.equal(doc.journal.patches.length,400);
        if(i<5) continue;
        times.push(elapsed);
        if(profile){
          assert.equal(profile.inflations,scenario==="repeat"?0:count);
          for(const key of Object.keys(phases)) phases[key].push(profile[key]);
        }
      }
      return profile?Object.fromEntries(Object.entries(phases).map(([k,v])=>[k,p95(v)])):{p95:p95(times)};
    }
    for(const scenario of scenarios) metrics[scenario]=await sample(db,scenario,100);
    metrics.rssKiB=process.resourceUsage().maxRSS;
    // Separate instrumentation pass in this isolated worker, outside end-to-end timings.
    const profile={},inflate=zlib.inflateRawSync,parse=JSON.parse;
    const timed=(key,fn)=>(...args)=>{
      const start=performance.now();
      try{return fn(...args);}finally{profile[key]+=performance.now()-start;}
    };
    const traced={exec:sql=>db.exec(sql),prepare(sql){
      const stmt=db.prepare(sql);
      if(!sql.startsWith("SELECT")) return stmt;
      return {get:timed("sqlite",stmt.get.bind(stmt)),all:timed("sqlite",stmt.all.bind(stmt))};
    }};
    try{
      zlib.inflateRawSync=timed("inflate",(...args)=>{profile.inflations++;return inflate(...args);});
      syncBuiltinESMExports();
      JSON.parse=timed("parse",parse);
      for(const scenario of scenarios) metrics[scenario].phaseP95=await sample(traced,scenario,20,profile);
    }finally{
      JSON.parse=parse;
      zlib.inflateRawSync=inflate;
      syncBuiltinESMExports();
    }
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
}
