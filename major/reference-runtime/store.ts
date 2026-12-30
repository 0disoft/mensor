import {binding,same,key,envelope,receiptFor,EditInputError} from "./binding.js";
import {checkLedger,lookupReceipt,writerControls,type AllowReceipt} from "./receipts.js";
import { current, type AtomicStore, applyPatch, checkSnapshot, checkPatch, decode, hash, snapshot, patchEnvelope, captureEditQueue,
  type Snapshot, type Patch, type Intent, type Plan } from "@0disoft/typehtml/v4";
import { immutable, type Entry } from "@0disoft/mensor-contract";

export type Binding={owner:string;scope:string;planId:string;generation:number};
export type DocumentState=Binding & {format:"mensor-snapshot/1";revision:number;data:Snapshot;receipts:Receipt[];journal?:{base:Snapshot;patches:Patch[]};paused?:boolean;writerPaused?:boolean;receiptSeal?:string;pending?:{batch:string;digest:string;actor:string};legacy?:{version:string;digest:string;commit:number;used:string[]}};
export type Edit=Binding & {format:"mensor-patch/1";patch:Patch;fields:string[];reads:string[]};
export type Receipt=Binding & {format:"mensor-receipt/1";batch:string;commit:number;actor:string;digest:string;
  documentId:string;epoch:string;fields:string[];reads:string[]};
export interface Store {
  readonly captureHistory?:boolean;
  load(key:string):Promise<DocumentState|undefined>;
  exchange(key:string,expected:{revision:number;generation:number}|null,next:DocumentState):Promise<boolean>;
}
export function memoryStore():Store {
  const states=new Map<string,DocumentState>();
  return {
    async load(key){return states.get(key);},
    async exchange(key,expected,next){
      const current=states.get(key);
      if(expected===null?current!==undefined:current?.revision!==expected.revision||current.generation!==expected.generation) return false;
      states.set(key,immutable(structuredClone(next)));
      return true;
    }
  };
}

export interface Database {
  exec(sql:string):unknown;
  prepare(sql:string):{get(...values:string[]):unknown;run(...values:(string|number)[]):{changes:number|bigint}};
}
// Only snapshots parsed and deeply frozen by the plain SQLite store qualify.
const sqliteLedgers=new WeakMap<DocumentState,boolean>();
export function sqliteTable<T extends DocumentState>(db:Database,reuse=false){
  let last:{text:string;doc:T}|undefined;
  db.exec("CREATE TABLE IF NOT EXISTS mensor_documents_v1 (id TEXT PRIMARY KEY, generation INTEGER NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL)");
  const read=db.prepare("SELECT data FROM mensor_documents_v1 WHERE id=?");
  const insert=db.prepare("INSERT INTO mensor_documents_v1(id,generation,revision,data) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING");
  const change=db.prepare("UPDATE mensor_documents_v1 SET generation=?,revision=?,data=? WHERE id=? AND generation=? AND revision=?");
  return {
    load(key:string):T|undefined{
      const row=read.get(key);
      if(!row) return undefined;
      if(typeof row!=="object"||!("data" in row)||typeof row.data!=="string") throw new Error("Unreadable document.");
      if(last?.text===row.data) return last.doc;
      const doc:T=immutable(JSON.parse(row.data));
      if(reuse&&doc&&typeof doc==="object"&&row.data.length<=512*1024){
        last={text:row.data,doc};
        sqliteLedgers.set(doc,false);
      }
      return doc;
    },
    exchange(key:string,expected:{revision:number;generation:number}|null,next:T){
      const data=JSON.stringify(next);
      const result=expected===null?insert.run(key,next.generation,next.revision,data)
        :change.run(next.generation,next.revision,data,key,expected.generation,expected.revision);
      return Number(result.changes)===1;
    }
  };
}

export function sqliteStore(db:Database):Store {
  const table=sqliteTable<DocumentState>(db,true);
  return {
    async load(address){
      const doc=table.load(address);
      if(doc&&("segments" in doc||doc.journal)) throw new Error("Open this document with sqliteHistory.");
      return doc;
    },
    async exchange(address,expected,next){return table.exchange(address,expected,next);}
  };
}

export function documents(entry:Entry,plan:Plan,store:Store){
  const target=binding(entry);
  if(plan.digest!==target.planId||plan.id!==target.owner||plan.documentScope!==target.scope) throw new TypeError("Incorrect edit plan.");
  async function read(id:string){
    const doc=await store.load(key(target.scope,id));
    if(!doc||doc.paused||doc.format!=="mensor-snapshot/1"||!same(target,doc)||doc.data.documentId!==id||
      !Number.isSafeInteger(doc.revision)||doc.revision<0||!Array.isArray(doc.receipts)) throw new EditInputError(409);
    checkSnapshot(plan,doc.data);
    if(!sqliteLedgers.get(doc)){
      await checkLedger(doc);
      if(sqliteLedgers.has(doc)) sqliteLedgers.set(doc,true);
    }
    return doc;
  }
  return {
    read,
    ...writerControls(entry,plan,store,read),
    async lookup(edit:Edit,actor:string,allow:AllowReceipt){
      const request=immutable(structuredClone(edit));
      const doc=await read(request.patch.documentId);
      return lookupReceipt(entry,plan,read,doc,request,actor,allow);
    },
    async initialize(id:string,epoch:string,entries:Snapshot["entries"]){
      const data=snapshot(plan,{documentId:id,epoch},entries);
      const doc:DocumentState={...target,format:"mensor-snapshot/1",revision:0,data,receipts:[]};
      if(!await store.exchange(key(target.scope,id),null,doc)) throw new Error("Document already exists.");
      return immutable(doc);
    },
    async importPaused(legacy:AtomicStore,previous:Plan,id:string,version:string){
      const state=await current(legacy,previous,id);
      if(state.version!==version||state.writer!=="paused"||state.staged||state.deployment||state.segment?.migrating||
        previous.formId!==plan.formId||previous.documentScope!==plan.documentScope||
        await hash(previous.schema)!==await hash(plan.schema))
        throw new TypeError("Expected an unchanged, paused v4 source with matching fields and scope.");
      checkSnapshot(previous,state.snapshot);
      const data={...state.snapshot,contractDigest:plan.digest,actionId:plan.id};
      checkSnapshot(plan,data);
      const used=[...new Set([...state.used,...state.expired,...state.history.map(row=>row.receipt.patch.batchId)])];
      const source={version,digest:await hash(state),used,commit:data.commit};
      const doc:DocumentState={...target,format:"mensor-snapshot/1",revision:0,data,receipts:[],legacy:source};
      if(await hash(await current(legacy,previous,id))!==source.digest||
        !await store.exchange(key(target.scope,id),null,doc)) throw new Error("Changed source or occupied destination.");
      return immutable(doc);
    },
    async fenceForRollback(id:string,sourceDigest:string){
      const doc=await read(id);
      if(doc.pending||!doc.legacy||doc.legacy.digest!==sourceDigest||doc.legacy.commit!==doc.data.commit||doc.receipts.length)
        throw new Error("Reverse migration and receipt reconciliation required.");
      if(!await store.exchange(key(target.scope,id),doc,{...doc,paused:true,revision:doc.revision+1}))
        throw new Error("Concurrent write during rollback.");
    },
    draft(doc:DocumentState,batch:string,intents:readonly Intent[],following:readonly Patch[]=[]){
      if(!same(doc,target)) throw new TypeError("Wrong draft owner.");
      const patch=patchEnvelope(plan,doc.data,batch,intents);
      const queue=captureEditQueue(plan,doc.data,[patch,...following],{scope:target.scope,fields:entry.action.fields.map(f=>f.wire)});
      return immutable({format:"mensor-draft/1",...target,base:doc.data,edit:envelope(entry,patch),
        queue:{format:"mensor-queue/1",...target,cursor:queue.extensions.queue}});
    },
    async commit(edit:Edit,actor:string,authorize:(input:Readonly<Record<string,unknown>>)=>Promise<boolean>,replay?:AllowReceipt){
      if(!actor||edit.format!=="mensor-patch/1") throw new EditInputError(409);
      const request=immutable(structuredClone(edit));
      const patch=request.patch;
      const doc=await read(patch.documentId);
      if(replay&&doc.receipts.some(r=>r.batch===patch.batchId)) return lookupReceipt(entry,plan,read,doc,request,actor,replay);
      if(!same(target,request)) throw new EditInputError(409);
      let digest;
      try {
        checkPatch(plan,patch);
        digest=await hash(request);
        if(digest!==await hash(envelope(entry,patch))) throw new EditInputError(400);
      } catch {throw new EditInputError(400);}
      if(doc.pending||patch.epoch!==doc.data.epoch||patch.baseCommit!==doc.data.commit||
         doc.legacy?.used.includes(patch.batchId)||doc.receipts.some(r=>r.batch===patch.batchId)||doc.data.commit>=Number.MAX_SAFE_INTEGER) return {status:409} as const;
      let next;
      try {next={...applyPatch(plan,doc.data,patch),commit:doc.data.commit+1};}
      catch {return {status:409} as const;}
      const input=decode(plan,next.entries);
      if(input.issues.length) return {status:422} as const;
      const address=key(target.scope,patch.documentId);
      const expected=replay?{...doc,revision:doc.revision+1,pending:{actor,digest,batch:patch.batchId}}:doc;
      if(replay&&!await store.exchange(address,doc,expected)) return {status:409} as const;
      if(!await authorize(immutable(input.value))){
        if(replay&&!await store.exchange(address,expected,{...doc,revision:expected.revision+1})) return {status:409} as const;
        return {status:403} as const;
      }
      const receipt=receiptFor(target,request,actor,digest,patch);
      const receipts=[...doc.receipts,receipt];
      const journal=doc.journal??(store.captureHistory?{base:doc.data,patches:[]}:undefined);
      const saved={...doc,...(journal?{journal:{base:journal.base,patches:[...journal.patches,patch]}}:{}),
        data:next,receipts,receiptSeal:await hash(receipts),revision:expected.revision+1};
      if(!await store.exchange(address,expected,saved)) return {status:409} as const;
      return {status:200,receipt:immutable(receipt)} as const;
    }
  };
}
