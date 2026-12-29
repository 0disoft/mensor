import {applyPatch,checkSnapshot,decode,hash,openEditQueue,type Patch} from "@0disoft/typehtml/v4";
import {compileAction,immutable} from "@0disoft/mensor-contract";
import {selectRouting,type Review,type Trust} from "@0disoft/mensor-compiler";
import {binding,envelope,same} from "./binding.js";
import type {documents,DocumentState,Receipt} from "./store.js";

export type OfflineDraft=ReturnType<ReturnType<typeof documents>["draft"]>;
export type Transfer=Extract<Awaited<ReturnType<typeof prepareQueueTransfer>>,{status:"ready"}>;

export async function prepareQueueTransfer(source:unknown,baseline:unknown,input:Review,trust:Trust,
  original:OfflineDraft,destination:DocumentState,actor:string,verifiedOffset=0){
  const draft=structuredClone(original),target=structuredClone(destination);
  const hold=(reason:string)=>({status:"hold" as const,reason});
  const {baseline:previous,manifest,review}=await selectRouting(source,baseline,input,trust);
  if(review.status!=="checks-passed"||!review.expiresAt) return hold("unapproved-destination");
  const from=previous.actions.find(e=>e.action.persistentId===draft.owner);
  const to=manifest.actions.find(e=>e.action.persistentId===draft.owner);
  if(!from||!to||from.action.kind!=="edit"||to.action.kind!=="edit"||
    from.action.provider!==to.action.provider||from.action.scope!==to.action.scope||
    !review.rollout.matrix.some(r=>r.action===draft.owner&&r.newUrl===to.transport.action))
    return hold("owner-or-route-changed");
  const before=binding(from),after=binding(to);
  if(!actor||draft.format!=="mensor-draft/1"||draft.queue.format!=="mensor-queue/1"||
     !same(draft,before)||!same(draft.queue,before)||!same(target,after)||target.paused||target.pending||
     target.format!=="mensor-snapshot/1"||target.data.documentId!==draft.base.documentId||
     target.data.epoch!==draft.base.epoch) return hold("stale-document");
  const {plan:old}=await compileAction(from.action,before.generation);
  const {plan:next}=await compileAction(to.action,after.generation);
  const cursor=draft.queue.cursor;
  const {patch}=draft.edit;
  if(cursor.attempt!==undefined) return hold("unknown-attempt");
  if(!Number.isSafeInteger(verifiedOffset)||verifiedOffset<0||verifiedOffset>cursor.following.length)
    return hold("invalid-checkpoint");
  const startCommit=target.data.commit-verifiedOffset;
  if(cursor.lastCommit>startCommit) return hold("behind-confirmation");
  if(await hash(draft.edit)!==await hash(envelope(from,patch))) return hold("invalid-binding");
  const pending=[];
  let base=target.data;
  try{
    checkSnapshot(next,base);
    openEditQueue(old,{format:"typehtml-draft/2",base:draft.base,patch,extensions:{queue:cursor}},
      {scope:before.scope,fields:from.action.fields.map(f=>f.wire)},()=>{throw new Error("Read only.");}).stop();
    const wires=new Map(from.action.fields.map(f=>[f.wire,to.action.fields.find(t=>t.id===f.id)?.wire]));
    const wire=(key:string)=>{
      const name=wires.get(key);
      if(!name) throw new TypeError("Unmapped field.");
      return name;
    };
    for(const prior of [patch,...cursor.following]){
      const index=pending.length;
      const recorded=target.receipts.find(r=>r.batch===prior.batchId);
      if((index>=verifiedOffset&&recorded)||target.legacy?.used.includes(prior.batchId))
        return hold("receipt-reconciliation-required");
      if(!Number.isSafeInteger(base.commit+1)) return hold("commit-limit");
      const converted:Patch={...prior,formId:next.formId,actionId:next.id,contractDigest:next.digest,
        baseCommit:startCommit+index,changes:prior.changes.map(op=>({...op,
          change:{...op.change,name:wire(op.change.name)},
          reads:Object.fromEntries(Object.entries(op.reads).map(([k,v])=>[wire(k),v]))}))};
      if(index>=verifiedOffset){
        base={...applyPatch(next,base,converted),commit:base.commit+1};
        if(decode(next,base.entries).issues.length) return hold("invalid-destination-values");
      }
      const edit=envelope(to,converted);
      const receipt:Receipt={...after,format:"mensor-receipt/1",batch:converted.batchId,actor,
        commit:startCommit+index+1,digest:await hash(edit),epoch:base.epoch,documentId:base.documentId,
        fields:edit.fields,reads:edit.reads};
      if(index<verifiedOffset&&(!recorded||await hash(recorded)!==await hash(receipt))) return hold("unverified-prefix");
      pending.push({edit,receipt});
    }
  }catch(error){
    if(error instanceof Error) return hold("conflicting-reads-rows-or-queue");
    throw error;
  }
  const payload={format:"mensor-transfer/1" as const,releaseId:review.releaseId,actor,original:draft,
    destination:manifest.buildId,url:to.transport.action,confirmed:cursor.confirmed,
    lastCommit:startCommit,pending};
  return immutable({...payload,verifiedOffset,status:"ready" as const,id:await hash(payload),expiresAt:review.expiresAt});
}
