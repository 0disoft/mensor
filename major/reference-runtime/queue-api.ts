import {openQueueJournal,recoverStoredReceipt,type Checkpoint,type ReceiptRecovery} from "./queue.js";
export {openQueueJournal,type Checkpoint,type QueueStatus,type ReceiptRecovery} from "./queue.js";

export async function recoverReceipt(journal:Awaited<ReturnType<typeof openQueueJournal>>,attempt:Checkpoint,
  {url,actor,csrf,signal}:{url:string;actor:string;csrf:string;signal?:AbortSignal}):Promise<ReceiptRecovery>{
  const origin=location.origin;
  const approved=new URL(url,origin);
  if(approved.origin!==origin||!["https:","http:"].includes(approved.protocol)||
    (url!==approved.pathname&&url!==origin+approved.pathname)||approved.pathname.startsWith("//"))
    throw new TypeError("Supply an approved same-origin edit URL without credentials, query or fragment.");
  return recoverStoredReceipt(journal,attempt,actor,csrf,signal,body=>
    fetch(approved.href,{method:"POST",body,mode:"same-origin",credentials:"same-origin",
      cache:"no-store",redirect:"error",...(signal?{signal}:{})}));
}
