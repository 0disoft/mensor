import {matches,openQueueJournal,QueueConflict,type Checkpoint} from "./queue.js";
export {openQueueJournal,type Checkpoint,type QueueStatus} from "./queue.js";

export type ReceiptRecovery=
  |{status:"confirmed";offset:number;lastCommit:number}
  |{status:"unresolved";reason:"stale"|"mismatch"|"unavailable"|"cancelled"|"http";httpStatus?:number};

export async function recoverReceipt(journal:Awaited<ReturnType<typeof openQueueJournal>>,attempt:Checkpoint,
  {url,actor,csrf,signal}:{url:string;actor:string;csrf:string;signal?:AbortSignal}):Promise<ReceiptRecovery>{
  const origin=location.origin;
  const approved=new URL(url,origin);
  if(approved.origin!==origin||!["https:","http:"].includes(approved.protocol)||
    (url!==approved.pathname&&url!==origin+approved.pathname)||approved.pathname.startsWith("//"))
    throw new TypeError("Supply an approved same-origin edit URL without credentials, query or fragment.");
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
      const response=await fetch(approved.href,{method:"POST",body,mode:"same-origin",credentials:"same-origin",
        cache:"no-store",redirect:"error",...(signal?{signal}:{})});
      if(response.status!==200){
        await response.body?.cancel();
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
