import type {Transfer} from "./handoff.js";
import type {Receipt,Edit} from "./store.js";

export interface Checkpoint {
  transfer:Transfer;
  state:"staged"|"active"|"uncertain"|"complete"|"restored";
  offset:number;
  lastCommit:number;
}
export interface QueueStatus {
  state:Checkpoint["state"];
  pending:number;
  offset:number;
  lastCommit:number;
  evidenceExpired:boolean;
  next:readonly ("activate"|"restore"|"sendNext"|"refresh"|"renew-evidence"|"lookup-receipt")[];
}

function expired(item:Transfer){
  return !Number.isSafeInteger(item.expiresAt)||item.expiresAt<=Date.now();
}

function describe({state,transfer,offset,lastCommit}:Checkpoint):QueueStatus{
  const evidenceExpired=expired(transfer);
  const pending=state==="restored"?0:transfer.pending.length-offset;
  const status={state,pending,offset,lastCommit,evidenceExpired};
  switch(state){
    case "staged":
      return {...status,next:[evidenceExpired?"renew-evidence":"activate","restore"]};
    case "active":
      if(evidenceExpired) return {...status,next:["refresh"]};
      return {...status,next:offset===0?["sendNext","restore","refresh"]:["sendNext","refresh"]};
    case "uncertain":
      return {...status,next:["lookup-receipt"]};
    case "complete":
    case "restored":
      return {...status,next:[]};
    default:
      throw new Error("Unknown queue state.");
  }
}

const table="transfers";
export class QueueConflict extends Error {}
function record(value:unknown):value is Record<string,unknown>{
  return typeof value==="object"&&value!==null&&!Array.isArray(value);
}
export function matches(actual:unknown,expected:Receipt):actual is Receipt{
  if(!record(actual)) return false;
  return actual["format"]===expected.format&&actual["batch"]===expected.batch&&actual["actor"]===expected.actor&&
    actual["documentId"]===expected.documentId&&actual["epoch"]===expected.epoch&&actual["owner"]===expected.owner&&
    actual["scope"]===expected.scope&&actual["planId"]===expected.planId&&actual["generation"]===expected.generation&&
    actual["commit"]===expected.commit&&actual["digest"]===expected.digest&&
    JSON.stringify(actual["fields"])===JSON.stringify(expected.fields)&&JSON.stringify(actual["reads"])===JSON.stringify(expected.reads);
}

export async function openQueueJournal(actor:string){
  if(!actor) throw new TypeError("Missing queue actor.");
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open("mensor-offline-v1",1);
    request.onupgradeneeded=()=>request.result.createObjectStore(table);
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  db.onversionchange=()=>db.close();
  function transaction(item:Transfer,change?:(prior:Checkpoint|undefined)=>Checkpoint){
    const transfer=structuredClone(item);
    const {original}=transfer;
    if(actor!==transfer.actor||transfer.format!=="mensor-transfer/1"||!transfer.pending.length)
      throw new TypeError("Wrong queue owner or empty transfer.");
    const key=[actor,original.scope,original.base.documentId,original.base.epoch];
    return new Promise<Checkpoint>((resolve,reject)=>{
      const tx=db.transaction(table,change?"readwrite":"readonly",{durability:"strict"});
      const store=tx.objectStore(table);
      const request:IDBRequest<Checkpoint|undefined>=store.get(key);
      let result:Checkpoint;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error??new Error("Queue checkpoint aborted."));
      request.onsuccess=()=>{
        try{
          const prior=request.result;
          if(!change){
            if(!prior||prior.transfer.id!==transfer.id) throw new QueueConflict("Stale queue.");
            result=prior;
          }else{
            result=change(prior);
            store.put(result,key);
          }
        }catch(error){tx.abort();reject(error);}
      };
    });
  }
  return {
    close:()=>db.close(),
    recover(scope:string,documentId:string,epoch:string){
      return new Promise<Checkpoint|undefined>((resolve,reject)=>{
        const tx=db.transaction(table,"readonly");
        const request:IDBRequest<Checkpoint|undefined>=tx.objectStore(table).get([actor,scope,documentId,epoch]);
        tx.oncomplete=()=>resolve(request.result);
        tx.onabort=()=>reject(tx.error);
      });
    },
    ...queueTransitions(transaction)
  };
}

export function queueTransitions(transaction:(item:Transfer,change?:(prior:Checkpoint|undefined)=>Checkpoint)=>Promise<Checkpoint>){
  function update(item:Transfer,change:(current:Checkpoint)=>Checkpoint){
    const id=item.id;
    return transaction(item,current=>{
      if(!current||current.transfer.id!==id) throw new QueueConflict("Stale queue.");
      return change(current);
    });
  }
  function fresh(item:Transfer){
    if(expired(item)) throw new Error("Refresh transfer evidence.");
  }
  function reconcile(item:Transfer,receipt:Receipt){
    const confirmation=structuredClone(receipt);
    return update(item,current=>{
      const expected=current.transfer.pending[current.offset]?.receipt;
      if(current.state!=="uncertain"||!expected||!matches(confirmation,expected))
        throw new QueueConflict("No matching confirmed receipt.");
      const offset=current.offset+1;
      return {...current,offset,lastCommit:expected.commit,state:offset===current.transfer.pending.length?"complete":"active"};
    });
  }
  return {
    read:(item:Transfer)=>transaction(item),
    async status(item:Transfer){return describe(await transaction(item));},
    stage(item:Transfer){
      const copy=structuredClone(item);
      return transaction(copy,prior=>{
        fresh(copy);
        if(copy.verifiedOffset!==0) throw new Error("Resume the existing queue.");
        if(prior&&((prior.state!=="complete"&&prior.state!=="restored")||prior.lastCommit>copy.lastCommit||prior.transfer.id===copy.id))
          throw new Error("A queue already owns this document.");
        return {transfer:copy,state:"staged",offset:0,lastCommit:copy.lastCommit};
      });
    },
    activate(item:Transfer){
      const copy=structuredClone(item);
      return update(copy,current=>{
        fresh(copy);
        if(copy.verifiedOffset!==0||current.state!=="staged"||current.lastCommit!==copy.lastCommit) throw new Error("Queue is not staged.");
        return {...current,state:"active",transfer:{...current.transfer,expiresAt:copy.expiresAt}};
      });
    },
    refresh(item:Transfer){
      const copy=structuredClone(item);
      return update(copy,current=>{
        fresh(copy);
        if(current.state!=="active"||current.offset!==copy.verifiedOffset||current.lastCommit!==copy.lastCommit+current.offset)
          throw new Error("Changed queue checkpoint.");
        return {...current,transfer:{...current.transfer,expiresAt:copy.expiresAt,verifiedOffset:copy.verifiedOffset}};
      });
    },
    restore(item:Transfer){
      const copy=structuredClone(item);
      return update(copy,current=>{
        if(current.state!=="staged"){
          fresh(copy);
          if(current.state!=="active"||current.offset||current.lastCommit!==copy.lastCommit)
            throw new Error("Reconcile destination commits before restoring.");
        }
        return {...current,state:"restored"};
      });
    },
    reconcile,
    async sendNext(item:Transfer,send:(url:string,edit:Edit)=>Promise<Receipt>){
      const claimed=await update(item,current=>{
        fresh(current.transfer);
        if(current.state!=="active") throw new Error("Queue not active. Check the last attempt.");
        return {...current,state:"uncertain"};
      });
      const pending=claimed.transfer.pending[claimed.offset]!;
      const receipt=await send(claimed.transfer.url,pending.edit);
      return reconcile(claimed.transfer,receipt);
    }
  };
}

export type ReceiptRecovery=
  |{status:"confirmed";offset:number;lastCommit:number}
  |{status:"unresolved";reason:"stale"|"mismatch"|"unavailable"|"cancelled"|"http";httpStatus?:number};

export async function recoverStoredReceipt(journal:Pick<ReturnType<typeof queueTransitions>,"read"|"reconcile">,
  attempt:Checkpoint,actor:string,csrf:string,signal:AbortSignal|undefined,
  lookup:(body:URLSearchParams)=>Promise<Response>):Promise<ReceiptRecovery>{
  if(!actor||actor!==attempt.transfer.actor||typeof csrf!=="string"||!csrf)
    throw new TypeError("Supply current credentials for the queue owner.");

  const {transfer,offset,state}=structuredClone(attempt);
  const stale={status:"unresolved",reason:"stale"} as const;
  const cancelled={status:"unresolved",reason:"cancelled"} as const;
  if(state!=="uncertain") return stale;
  if(signal?.aborted) return cancelled;
  try{
    const saved=await journal.read(transfer);
    const pending=saved.transfer.pending[offset];
    if(saved.state!=="uncertain"||saved.offset!==offset||saved.transfer.id!==transfer.id||
      saved.transfer.actor!==actor||!pending||pending.receipt.actor!==actor||
      pending.receipt.batch!==pending.edit.patch.batchId||pending.receipt.commit!==saved.lastCommit+1||
      JSON.stringify(pending.edit)!==JSON.stringify(transfer.pending[offset]?.edit)) return stale;
    if(signal?.aborted) return cancelled;
    const {edit,receipt}=pending;
    const body=new URLSearchParams({_bc_csrf:csrf,_bc_receipt:"lookup",
      _bc_request:edit.patch.batchId,_bc_patch:JSON.stringify(edit)});
    let confirmation:unknown;
    try{
      const response=await lookup(body);
      if(response.status!==200){
        // A failed or stalled body cancellation must not obscure the HTTP status.
        void response.body?.cancel().catch(()=>{});
        return {status:"unresolved",reason:"http",httpStatus:response.status};
      }
      confirmation=await response.json();
    }catch{
      return signal?.aborted?cancelled:{status:"unresolved",reason:"unavailable"};
    }
    if(signal?.aborted) return cancelled;
    if(!matches(confirmation,receipt)) return {status:"unresolved",reason:"mismatch"};
    // Reconcile checks the current transfer and the pending receipt again in a single write transaction.
    const next=await journal.reconcile(saved.transfer,confirmation);
    return {status:"confirmed",offset:next.offset,lastCommit:next.lastCommit};
  }catch(error){
    if(error instanceof QueueConflict) return stale;
    throw error;
  }
}
