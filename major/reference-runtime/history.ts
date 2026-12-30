import {createHash} from "node:crypto";
import {deflateRawSync,inflateRawSync} from "node:zlib";
import {applyPatch,checkSnapshot,hash,patchEnvelope,type Patch,type Plan,type Snapshot} from "@0disoft/typehtml/v4";
import {compileAction,immutable,type Entry} from "@0disoft/mensor-contract";
import {binding,envelope,key,same} from "./binding.js";
import {checkLedger} from "./receipts.js";
import {sqliteTable,type Database,type DocumentState,type Store,type Receipt} from "./store.js";

export interface Retention {
  complete:boolean;
  validUntil:number;
  undo:number;
  generations:{generation:number;planId:string;provider:string;state:"retained"|"released"|"unknown";rollbackUntil:number|null}[];
  queues:{lastCommit:number;reconnectUntil:number|null}[];
}
type Head=Pick<Snapshot,"documentId"|"epoch"|"commit"|"documentScope">;
type Segment={digest:string;count:number;size:number};
type Stored=DocumentState & {segments?:Segment[]};
type Part={receipts:Receipt[];patches:Patch[]};
const digest=(text:string)=>createHash("sha256").update(text).digest("hex");
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
const mismatch=()=>new Error("History mismatch. Retain the original document and reconcile.");
const time=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
const limit=64*1024*1024;

function boundary(doc:DocumentState,policy:Retention,now:number){
  if(!policy||policy.complete!==true||!time(policy.validUntil)||policy.validUntil<=now||!time(policy.undo)||
    !Array.isArray(policy.generations)||!Array.isArray(policy.queues)||doc.pending||doc.paused||!doc.journal)
    return null;
  const {generations,queues}=policy;
  const versions=new Map(generations.map(g=>[g.generation,g]));
  if(versions.size!==generations.length||generations.some(g=>!time(g.generation)||!g.generation||typeof g.provider!=="string"||!g.provider||
    !time(g.rollbackUntil)||!["released","retained"].includes(g.state))||
    versions.get(doc.generation)?.planId!==doc.planId) return null;
  let through=Math.max(0,doc.data.commit-policy.undo);
  for(const q of queues){
    if(!time(q.lastCommit)||q.lastCommit>doc.data.commit||!time(q.reconnectUntil)) return null;
    if(q.reconnectUntil>now) through=Math.min(through,q.lastCommit);
  }
  for(const receipt of doc.receipts){
    const g=versions.get(receipt.generation);
    if(!g||g.planId!==receipt.planId||g.rollbackUntil===null) return null;
    if(g.state==="retained"||g.rollbackUntil>now) through=Math.min(through,receipt.commit-1);
  }
  return through;
}

function inverse(plan:Plan,head:Snapshot,previous:Snapshot,patches:Patch[],batch:string){
  const names=[...new Set(patches.flatMap(p=>p.changes.map(op=>op.change.name)))];
  return patchEnvelope(plan,head,batch,names.map((name,i)=>{
    const values=previous.entries.filter(e=>e.key===name).map(e=>e.value);
    return {opId:"undo"+i,reads:[name],dependsOn:[],change:values.length?
      {op:"set" as const,name,values}:{op:"unset" as const,name}};
  }));
}
function replay(plan:Plan,doc:DocumentState,through:number):Snapshot{
  const log=doc.journal;
  if(!log||!time(through)||through<log.base.commit||through>doc.data.commit||
     log.base.documentId!==doc.data.documentId||log.base.epoch!==doc.data.epoch||
     log.base.commit+log.patches.length!==doc.data.commit) throw mismatch();
  let state={...log.base,contractDigest:plan.digest};
  checkSnapshot(plan,state);
  for(const patch of log.patches){
    if(state.commit===through) break;
    state={...applyPatch(plan,state,{...patch,contractDigest:plan.digest}),commit:state.commit+1};
  }
  return immutable(state);
}

export function sqliteHistory(db:Database,protect:(head:Head)=>Retention,{batchSize=1}:{batchSize?:1|32}={}){
  if(batchSize!==1&&batchSize!==32) throw new RangeError("History batch size must be 1 or 32.");
  const table=sqliteTable<Stored>(db);
  // Keep the original read path for SQLite builds without JSON functions.
  let metadata:ReturnType<Database["prepare"]>|undefined;
  try{
    metadata=db.prepare("SELECT json_extract(data,'$.revision','$.generation','$.segments') AS meta FROM mensor_documents_v1 WHERE id=?");
  }catch(error){
    if(!(error instanceof Error&&/no such function: json_extract/i.test(error.message))) throw error;
  }
  function readMetadata(address:string){
    if(!metadata) return table.load(address);
    const row=metadata.get(address);
    if(!row) return undefined;
    if(typeof row!=="object"||!("meta" in row)||typeof row.meta!=="string") throw mismatch();
    const [revision,generation,segments]:[number,number,Segment[]|null]=JSON.parse(row.meta);
    return {revision,generation,segments};
  }
  db.exec("CREATE TABLE IF NOT EXISTS mensor_history_v1 (digest TEXT PRIMARY KEY, packed TEXT NOT NULL)");
  const insert=db.prepare("INSERT INTO mensor_history_v1(digest,packed) VALUES(?,?) ON CONFLICT(digest) DO NOTHING");
  const select=db.prepare("SELECT packed FROM mensor_history_v1 WHERE digest=?");
  // Bound retained history by serialized bytes as well as the number of segments.
  const cacheLimit=1024*1024;
  const decoded=new Map<string,{packed:string;size:number;part:Part}>();
  let cachedBytes=0;
  function unpack(segment:Segment,encoded?:string):Part{
    const row=encoded===undefined?select.get(segment.digest):{packed:encoded};
    if(!row||typeof row!=="object"||!("packed" in row)||typeof row.packed!=="string"||
       !time(segment.size)||segment.size>limit||!time(segment.count)||!segment.count) throw mismatch();
    const cached=decoded.get(segment.digest);
    if(cached&&cached.packed===row.packed){
      if(cached.size!==segment.size||cached.part.receipts.length!==segment.count) throw mismatch();
      return cached.part;
    }
    const raw=inflateRawSync(Buffer.from(row.packed,"base64"),{maxOutputLength:segment.size});
    const text=raw.toString("utf8");
    if(raw.length!==segment.size||digest(text)!==segment.digest) throw mismatch();
    const part:Part=JSON.parse(text);
    if(part.receipts.length!==segment.count||part.patches.length!==segment.count) throw mismatch();
    const cost=segment.size+row.packed.length;
    if(!cached&&cost<=cacheLimit){
      if(decoded.size>=256||cachedBytes+cost>cacheLimit){
        decoded.clear();
        cachedBytes=0;
      }
      decoded.set(segment.digest,{packed:row.packed,size:segment.size,part:immutable(part)});
      cachedBytes+=cost;
    }
    return part;
  }
  const statements=new Map<number,ReturnType<Database["prepare"]>>();
  function readParts(segments:Segment[]){
    if(batchSize===1||segments.length<16) return segments.map(segment=>unpack(segment));
    const remaining=new Map<string,number>();
    for(const {digest:id} of segments) remaining.set(id,(remaining.get(id)??0)+1);
    const ids=[...remaining.keys()],packed=new Map<string,string>();
    let cursor=0;
    return segments.map(segment=>{
      const id=segment.digest;
      if(!packed.has(id)){
        const keys=ids.slice(cursor,cursor+batchSize);
        cursor+=keys.length;
        let stmt=statements.get(keys.length);
        if(!stmt){
          const slots=keys.map(()=>"?").join(",");
          stmt=db.prepare("SELECT digest,packed FROM mensor_history_v1 WHERE digest IN ("+slots+")");
          statements.set(keys.length,stmt);
        }
        if(!("all" in stmt)||typeof stmt.all!=="function")
          throw new TypeError("Batched history reads require SQLite statement.all().");
        const rows:unknown=stmt.all(...keys);
        if(!Array.isArray(rows)||rows.length!==keys.length) throw mismatch();
        for(const row of rows){
          if(typeof row?.digest!=="string"||typeof row.packed!=="string") throw mismatch();
          packed.set(row.digest,row.packed);
        }
      }
      const encoded=packed.get(id);
      if(encoded===undefined) throw mismatch();
      const count=remaining.get(id)!-1;
      if(!count) packed.delete(id);
      remaining.set(id,count);
      return unpack(segment,encoded);
    });
  }
  function expand(raw:Stored):DocumentState{
    const {segments,...doc}=raw;
    if(!segments) return immutable(doc);
    if(!doc.journal) throw mismatch();
    const parts=readParts(segments);
    const receipts=parts.flatMap(p=>p.receipts).concat(doc.receipts);
    const patches=parts.flatMap(p=>p.patches).concat(doc.journal.patches);
    return immutable({...doc,receipts,journal:{...doc.journal,patches}});
  }
  function shrink(doc:DocumentState,segments:Segment[]):Stored{
    if(!doc.journal) throw mismatch();
    const offset=doc.journal.base.commit-(doc.legacy?.commit??0);
    if(offset!==0) throw mismatch();
    let start=0;
    for(const segment of segments){
      const end=start+segment.count;
      if(digest(JSON.stringify({receipts:doc.receipts.slice(start,end),patches:doc.journal.patches.slice(start,end)}))!==segment.digest)
        throw mismatch();
      start=end;
    }
    return {...doc,receipts:doc.receipts.slice(start),journal:{...doc.journal,patches:doc.journal.patches.slice(start)},segments};
  }
  const store:Store={
    captureHistory:true,
    async load(address){const raw=table.load(address);return raw&&expand(raw);},
    async exchange(address,expected,next){
      const raw=readMetadata(address);
      if(raw&&(raw.revision!==expected?.revision||raw.generation!==expected.generation)) return false;
      return table.exchange(address,expected,raw?.segments?shrink(next,raw.segments):next);
    }
  };
  async function inspect(entry:Entry,id:string){
    const address=key(binding(entry).scope,id);
    const raw=table.load(address);
    if(!raw||!same(raw,binding(entry))||raw.data.documentId!==id) throw mismatch();
    const doc=expand(raw);
    const {plan}=await compileAction(entry.action,entry.writerGeneration);
    if(plan.digest!==entry.planId) throw mismatch();
    checkSnapshot(plan,doc.data);
    await checkLedger(doc);
    const log=doc.journal;
    if(log){
      const offset=log.base.commit-(doc.legacy?.commit??0);
      if(offset<0||log.base.commit+log.patches.length!==doc.data.commit) throw mismatch();
      const patches=log.patches;
      for(const [i,patch] of patches.entries()){
        const receipt=doc.receipts[offset+i];
        if(!receipt) throw mismatch();
        const edit={...envelope(entry,patch),generation:receipt.generation,planId:receipt.planId};
        if(receipt.batch!==patch.batchId||patch.contractDigest!==receipt.planId||
          patch.baseCommit!==log.base.commit+i||await hash(edit)!==receipt.digest) throw mismatch();
      }
    }
    return {address,doc,raw,plan};
  }
  function policy(doc:DocumentState){
    const {documentId,epoch,commit,documentScope}=doc.data;
    return structuredClone(protect({documentId,epoch,commit,documentScope}));
  }
  async function prepare(entry:Entry,id:string){
    const info=await inspect(entry,id);
    const {raw,doc}=info;
    const rules=policy(doc);
    const through=boundary(doc,rules,Date.now());
    const start=raw.segments?.reduce((n,s)=>n+s.count,0)??0;
    const floor=doc.legacy?.commit??0;
    const hold=(reason:string)=>({status:"hold" as const,reason});
    if(through===null||!doc.journal||doc.journal.base.commit!==floor) return hold("unverified-retention-or-history");
    for(const g of rules.generations){
      const prior=await compileAction({...entry.action,provider:g.provider},g.generation);
      if(prior.plan.digest!==g.planId) return hold("unverified-provider");
    }
    const end=through-floor;
    if(end<=start) return hold("protected-history");
    const text=JSON.stringify({receipts:doc.receipts.slice(start,end),patches:doc.journal.patches.slice(start,end)});
    const size=Buffer.byteLength(text);
    if(size>limit) return hold("segment-too-large");
    const segment={digest:digest(text),size,count:end-start};
    const packed=deflateRawSync(text).toString("base64");
    const next=shrink({...doc,revision:doc.revision+1},[...raw.segments??[],segment]);
    const before=bytes(raw),after=bytes(next)+Buffer.byteLength(packed)+segment.digest.length;
    if(after*4>before*3) return hold("below-savings-target");
    const ticket=digest(JSON.stringify([doc.revision,doc.data,segment,rules]));
    const report={status:"ready" as const,from:floor+start+1,through,before,after,ticket};
    return {status:"ready" as const,info,report,rules,next,segment,packed};
  }
  return {
    store,
    async preview(entry:Entry,id:string){
      const result=await prepare(entry,id);
      return result.status==="ready"?result.report:result;
    },
    async publish(entry:Entry,id:string,ticket:string){
      const task=await prepare(entry,id);
      if(task.status!=="ready"||task.report.ticket!==ticket) throw new Error("Refresh the history preview.");
      const {segment,packed,next,info:{address,doc,plan},report}=task;
      const copy=unpack(segment,packed);
      const log=doc.journal!;
      const start=report.through-log.base.commit-segment.count;
      const patches=[...log.patches];
      for(const [i,patch] of copy.patches.entries()) patches[start+i]=patch;
      if(await hash(replay(plan,{...doc,journal:{...log,patches}},doc.data.commit))!==await hash(doc.data)) throw mismatch();
      db.exec("SAVEPOINT mensor_pack");
      try{
        insert.run(segment.digest,packed);
        const restored=expand(next);
        if(JSON.stringify(restored)!==JSON.stringify({...doc,revision:next.revision})) throw mismatch();
        const latest=policy(doc);
        if(JSON.stringify(latest)!==JSON.stringify(task.rules)||boundary(doc,latest,Date.now())!==report.through||
          !table.exchange(address,doc,next)) throw new Error("History or protection changed.");
        db.exec("RELEASE mensor_pack");
        return {revision:next.revision,through:report.through};
      }catch(error){
        try{
          db.exec("ROLLBACK TO mensor_pack");
          db.exec("RELEASE mensor_pack");
        }catch(cleanup){
          throw new AggregateError([error,cleanup],"History publication failed. Check the transaction state before retrying.",{cause:error});
        }
        throw error;
      }
    },
    async restore(entry:Entry,id:string,revision:number){
      const {doc,address,raw,plan}=await inspect(entry,id);
      if(doc.paused||!raw.segments?.length||doc.revision!==revision||doc.pending||
        await hash(replay(plan,doc,doc.data.commit))!==await hash(doc.data)||
        !table.exchange(address,doc,{...doc,revision:revision+1})) throw mismatch();
      return revision+1;
    },
    async replay(entry:Entry,id:string,commit:number){
      const {plan,doc}=await inspect(entry,id);
      return replay(plan,doc,commit);
    },
    async undoDraft(entry:Entry,id:string,batch:string,count=1){
      const {doc,plan}=await inspect(entry,id);
      const rules=policy(doc);
      if(boundary(doc,rules,Date.now())===null||!time(count)||count<1||rules.undo<count||
        !doc.journal||count>doc.journal.patches.length||await hash(replay(plan,doc,doc.data.commit))!==await hash(doc.data)) throw mismatch();
      const before=replay(plan,doc,doc.data.commit-count);
      const patch=inverse(plan,doc.data,before,doc.journal.patches.slice(-count),batch);
      return envelope(entry,patch);
    }
  };
}
