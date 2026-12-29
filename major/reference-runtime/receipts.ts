import {hash,checkSnapshot,checkPatch,decode,type Plan} from "@0disoft/typehtml/v4";
import {immutable,verifyManifest,compileAction,type Entry,type Manifest} from "@0disoft/mensor-contract";
import {binding,EditInputError,envelope,key,same} from "./binding.js";
import type {DocumentState,Edit,Store} from "./store.js";

export type AllowReceipt=(input:Readonly<Record<string,unknown>>)=>Promise<boolean>;
const conflict={status:409} as const;

export async function checkLedger(doc:DocumentState){
  const floor=doc.legacy?.commit??0;
  const ids=new Set(doc.legacy?.used);
  if(!Number.isSafeInteger(floor)||floor<0||doc.data.commit!==floor+doc.receipts.length||
    !Number.isSafeInteger(doc.revision)||doc.revision<0||doc.revision>Number.MAX_SAFE_INTEGER-3)
    throw new EditInputError(409);
  let generation=0;
  for(const [index,r] of doc.receipts.entries()){
    if(!r||r.format!=="mensor-receipt/1"||r.commit!==floor+index+1||!r.actor||!r.batch||ids.has(r.batch)||
       r.owner!==doc.owner||r.scope!==doc.scope||r.documentId!==doc.data.documentId||r.epoch!==doc.data.epoch||
       !Number.isSafeInteger(r.generation)||r.generation<1||r.generation<generation||r.generation>doc.generation||
       (r.generation===doc.generation&&r.planId!==doc.planId)||!Array.isArray(r.fields)||!Array.isArray(r.reads)||
       !/^[a-f0-9]{64}$/.test(r.digest)||!/^[a-f0-9]{64}$/.test(r.planId)) throw new EditInputError(409);
    generation=r.generation;
    ids.add(r.batch);
  }
  if(doc.receiptSeal!==undefined&&doc.receiptSeal!==await hash(doc.receipts)) throw new EditInputError(409);
}

export async function lookupReceipt(entry:Entry,plan:Plan,read:(id:string)=>Promise<DocumentState>,
  edit:Edit,actor:string,allow:AllowReceipt){
  const request=immutable(structuredClone(edit));
  const {patch}=request;
  const doc=await read(patch.documentId);
  if(patch.epoch!==doc.data.epoch) return conflict;
  const current=decode(plan,doc.data.entries);
  if(!actor||current.issues.length||await allow(immutable(current.value))!==true) return {status:403} as const;
  const receipt=doc.receipts.find(r=>r.batch===patch.batchId);
  if(!receipt||receipt.actor!==actor||patch.baseCommit+1!==receipt.commit||
     (!same(receipt,request)&&!same(doc,request))||request.planId!==patch.contractDigest) return conflict;
  const normalized={...patch,contractDigest:plan.digest};
  try{
    checkPatch(plan,normalized);
    const expected=envelope(entry,normalized);
    if(await hash({...request,...binding(entry),patch:normalized})!==await hash(expected)||
       await hash([receipt.fields,receipt.reads])!==await hash([expected.fields,expected.reads])) return conflict;
    const original={...expected,generation:receipt.generation,planId:receipt.planId,
      patch:{...normalized,contractDigest:receipt.planId}};
    if(await hash(original)!==receipt.digest) return conflict;
  }catch{return conflict;}
  if((await read(patch.documentId)).revision!==doc.revision) return conflict;
  return {status:200,receipt:immutable(receipt)} as const;
}

export function writerControls(entry:Entry,plan:Plan,store:Store,read:(id:string)=>Promise<DocumentState>){
  const target=binding(entry);
  return {
    async pauseWriter(id:string){
      const address=key(target.scope,id);
      let paused=await store.load(address);
      if(paused?.writerPaused&&paused.paused&&same(paused,target)&&paused.data.documentId===id){
        checkSnapshot(plan,paused.data);
        await checkLedger(paused);
      }else{
        const doc=await read(id);
        paused={...doc,paused:true,writerPaused:true,revision:doc.revision+1};
        if(!await store.exchange(address,doc,paused)) throw new EditInputError(409);
      }
      return immutable({digest:await hash(paused),commit:paused.data.commit,epoch:paused.data.epoch,
        interrupted:paused.pending??null});
    },
    async adoptWriter(id:string,previous:Manifest,checkpoint:string,interruptedDigest?:string):Promise<DocumentState>{
      const prior=(await verifyManifest(previous)).actions.find(e=>e.action.persistentId===target.owner);
      if(!prior||prior.writerGeneration>=target.generation||
        await hash({...prior.action,provider:entry.action.provider})!==await hash(entry.action))
        throw new EditInputError(409);
      const address=key(target.scope,id);
      const doc=await store.load(address);
      if(!doc||doc.format!=="mensor-snapshot/1"||doc.paused!==true||doc.writerPaused!==true||!same(doc,binding(prior))||
        doc.data.documentId!==id||await hash(doc)!==checkpoint||doc.pending?.digest!==interruptedDigest)
        throw new EditInputError(409);
      const old=await compileAction(prior.action,prior.writerGeneration);
      checkSnapshot(old.plan,doc.data);
      await checkLedger(doc);
      const {paused,writerPaused,pending,...rest}=doc;
      const next={...rest,...target,revision:doc.revision+1,receiptSeal:await hash(doc.receipts),
        data:{...doc.data,contractDigest:plan.digest}};
      checkSnapshot(plan,next.data);
      if(!await store.exchange(address,doc,next)) throw new EditInputError(409);
      return immutable(next);
    }
  };
}
