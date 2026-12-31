import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {reviewDeployment,selectRouting,type Review,type Trust,type ProviderRoute} from "@0disoft/mensor-compiler";
import {compileAction,compileManifest,immutable,type Manifest,type Entry} from "@0disoft/mensor-contract";
import {applyPatch,hash,type Intent,type Snapshot} from "@0disoft/typehtml/v4";
import {createReferenceRuntime,type Edit,type Receipt,type Options} from "./index.js";
import {createProviderDeployment} from "./providers.js";
import {sqliteHistory} from "./history.js";
import {prepareQueueTransfer} from "./handoff.js";
import {queueTransitions,recoverStoredReceipt,type Checkpoint} from "./queue.js";
import {envelope,key} from "./binding.js";

export interface RecoveryFixture {
  post:string;
  fields:Record<string,string>;
  edit:string;
  initial:Snapshot["entries"];
  history:Intent[][];
  delayed:Intent[];
  offline:Intent[];
}
type Stage="review"|"submit"|"disconnect"|"partial"|"late-response"|"compact"|"rollback"|"reconnect";
const origin="https://rehearsal.invalid",actor="local",id="document";
function assertStep(ok:unknown):asserts ok {
  if(!ok) throw new Error("Rehearsal invariant failed.");
}
function request(entry:Entry,fields:Record<string,string>){
  return new Request(origin+entry.transport.action,{method:"POST",headers:{origin,
    "content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({...fields,_bc_csrf:"local"})});
}

export type RecoveryScenario="normal"|"lost-reply"|"missing-segment"|"rollback-drift"|"concurrent-edit";
const expectations:Record<Stage,string>={
  review:"signed-partition-verified",submit:"post-and-edit-committed",
  disconnect:"offline-draft-captured",partial:"candidate-queue-active",
  "late-response":"one-matching-receipt",compact:"history-replayed",
  rollback:"baseline-restored-and-candidate-fenced",reconnect:"draft-confirmed-once"
};
type Step={stage:Stage;expected:string;observed:string;forms:string[]};
export async function rehearseRecovery(source:unknown,baseline:unknown,full:Review,partial:Review,
  trust:Trust,fixture:RecoveryFixture){
  const detail=await rehearseRecoveryDetailed(source,baseline,full,partial,trust,fixture);
  return detail.summary;
}

export async function rehearseRecoveryDetailed(source:unknown,baseline:unknown,full:Review,partial:Review,
  trust:Trust,fixture:RecoveryFixture,scenario:RecoveryScenario="normal"){
  const result=await simulate(source,baseline,full,partial,trust,fixture,scenario);
  if(!("summary" in result)) throw new Error("Unexpected recovery continuation.");
  return result;
}

export type RecoveryFollowUp="confirmed"|"provider-uncertain";
type RecoveryStep="detect"|"receipt"|"replay"|"pause"|"providers"|"adopt"|"verify";

function outcome(scenario:RecoveryFollowUp,status:"hold"|"blocked"|"stopped"|"recovered",
  stage:RecoveryStep,reason:string,steps:RecoveryStep[],confirmedCommit:number|null=null,finalCommit:number|null=null){
  return immutable({schemaVersion:1 as const,mode:"shadow" as const,approved:false as const,
    scenario,status,stage,reason,steps,confirmedCommit,finalCommit});
}

export async function rehearseRecoveryFollowUp(source:unknown,baseline:unknown,full:Review,partial:Review,
  trust:Trust,fixture:RecoveryFixture,scenario:RecoveryFollowUp="confirmed"){
  if(scenario!=="confirmed"&&scenario!=="provider-uncertain") throw new TypeError("Unknown recovery follow-up.");
  const result=await simulate(source,baseline,full,partial,trust,fixture,"lost-reply",scenario);
  if(!("summary" in result)) return result;
  return outcome(scenario,result.summary.status==="hold"?"hold":"blocked","detect",
    result.firstFailure?.code??"missing-lost-reply",[]);
}

async function simulate(source:unknown,baseline:unknown,full:Review,partial:Review,
  trust:Trust,fixture:RecoveryFixture,scenario:RecoveryScenario,follow?:RecoveryFollowUp){
  if(!["normal","lost-reply","missing-segment","rollback-drift","concurrent-edit"].includes(scenario))
    throw new TypeError("Unknown recovery scenario.");
  let stage:Stage="review";
  let forms:string[]=[];
  let releaseId:string|null=null,fingerprint:string|null=null;
  let failure="invalid-rehearsal-input";
  const steps:Step[]=[];
  function record(observed:string,affected=forms){
    steps.push({stage,expected:expectations[stage],observed,forms:[...affected]});
  }
  function enter(next:Stage,code:string,affected=forms){
    record(expectations[stage],affected);
    stage=next;
    failure=code;
  }
  function report(status:"hold"|"blocked"|"replayed",reason:string,code=reason){
    const firstFailure=status==="replayed"?null:{stage,code,forms:[...forms]};
    record(firstFailure?.code??expectations[stage]);
    const summary=immutable({status,reason,releaseId,stage,forms,approved:false as const,mode:"shadow" as const});
    return immutable({schemaVersion:1 as const,mode:summary.mode,approved:summary.approved,scenario,
      fingerprint,firstFailure,steps,summary});
  }
  let db:DatabaseSync|undefined;
  try{
    [source,baseline,full,partial,trust,fixture]=structuredClone([source,baseline,full,partial,trust,fixture] as const);
    // Bind the private replay inputs without copying them into the trace.
    try{
      fingerprint=createHash("sha256").update(JSON.stringify(["mensor-rehearsal/1",scenario,
        source,baseline,full,partial,trust,fixture])).digest("hex");
    }catch{fingerprint=null;}
    failure="full-review-invalid";
    const {review,baseline:old,manifest:next}=await selectRouting(source,baseline,full,trust);
    releaseId=review.releaseId;
    forms=old.actions.map(e=>e.action.formId!);
    failure="partial-review-invalid";
    const selection=await reviewDeployment(source,baseline,partial,trust);
    const incomplete=[...review.reasons,...selection.reasons].some(reason=>
      reason==="missing-provider-observation"||reason==="invalid-observation-order"||
      /^(missing-role|mismatched-provider|duplicate-owner):/.test(reason));
    if(review.status==="blocked"||selection.status==="blocked")
      return report("blocked","review-blocked",incomplete?"provider-observation-invalid":"review-blocked");
    const deployment=selection.deployment;
    if(review.status!=="checks-passed"||selection.status!=="checks-passed"||!deployment||
       !review.expiresAt||!selection.expiresAt) return report("hold","missing-observation",incomplete?"provider-observation-incomplete":"missing-observation");
    failure="release-or-provider-mismatch";
    assertStep(selection.releaseId===review.releaseId&&deployment.providerDigest===review.deployment?.providerDigest);
    const until=Math.min(review.expiresAt,selection.expiresAt);
    const find=(m:Manifest,action:string)=>m.actions.find(e=>e.action.persistentId===action);
    failure="fixture-action-mismatch";
    const post=find(old,fixture.post),edit=find(old,fixture.edit),candidate=find(next,fixture.edit);
    assertStep(post?.action.kind==="post"&&edit?.action.kind==="edit"&&candidate?.action.kind==="edit");
    const both=[post.action.formId!,edit.action.formId!];
    forms=both;
    const from=old.project.generation,to=next.project.generation;
    if(from<2||to<=from||to>=2147483647||edit.planId!==candidate.planId||
       !deployment.forward.includes(edit.action.atomicGroup)||
       !deployment.routes.some(r=>!deployment.forward.includes(r.group)))
      return report("hold","unsupported-writer-or-partition");
    const routes=new Map<string,readonly ProviderRoute[]>();
    for(const row of deployment.routes) if(row.side==="baseline")
      routes.set(row.group,[...routes.get(row.group)??[],row]);
    const original=await hash([...routes]);
    const priorWriter=routes.get(edit.action.atomicGroup)?.find(r=>r.action===fixture.edit&&r.role==="writer");
    failure="provider-setup-failed";
    const controller=await createProviderDeployment(source,baseline,partial,trust,{
      async inspect(group){return routes.get(group)??[];},
      async replace(group,expected,target){
        assertStep(await hash(routes.get(group))===await hash(expected));
        routes.set(group,target);
      }
    });
    const retired=await compileManifest({...old.project,generation:from-1});
    const rollback=await compileManifest({...old.project,generation:to+1});
    const generations=[retired,old,next,rollback].map(m=>{
      const e=find(m,fixture.edit)!;
      return {generation:e.writerGeneration,planId:e.planId,provider:e.action.provider,
        state:m===retired?"released" as const:"retained" as const,rollbackUntil:m===retired?0:until};
    });
    failure="history-setup-failed";
    db=new DatabaseSync(":memory:");
    const history=sqliteHistory(db,()=>({complete:true,validUntil:until,undo:1,generations,
      queues:[{lastCommit:fixture.history.length+1,reconnectUntil:until}]}));
    let posts=0,writes=0;
    async function host(manifest:Manifest){
      const handlers:Options["handlers"]={},guards:Options["guards"]={},validators:Options["validators"]={};
      for(const {action} of manifest.actions){
        guards[action.guard]=validators[action.validator]=()=>true;
        handlers[action.handler]=ctx=>{
          if(ctx.action===fixture.post){posts++;return "/receipt";}
          assertStep(ctx.action===fixture.edit);
          writes++;
          return true;
        };
      }
      const app=await createReferenceRuntime({manifest,origin,guards,validators,handlers,store:history.store,
        authenticate:()=>({principal:actor,csrf:"local"}),receipts:{mode:"replay",authorize:()=>true}});
      const docs=app.documents(fixture.edit);
      const entry=find(manifest,fixture.edit)!;
      return {app,docs,entry,async send(change:Edit){
        const response=await app.fetch(request(entry,{_bc_request:change.patch.batchId,_bc_patch:JSON.stringify(change)}));
        assertStep(response.status===200);
        return response;
      }};
    }
    enter("submit","post-not-confirmed");
    forms=[post.action.formId!];
    const previous=await host(old);
    assertStep((await previous.app.fetch(request(post,fixture.fields))).status===303&&posts===1);
    forms=[edit.action.formId!];
    failure="history-seed-failed";
    const seed=await host(retired);
    let head=await seed.docs.initialize(id,"epoch",fixture.initial);
    for(const intents of fixture.history){
      const draft=seed.docs.draft(head,"seed"+head.data.commit,intents);
      await seed.send(draft.edit);
      head=await seed.docs.read(id);
    }
    const rotate=async(a:typeof seed,b:typeof seed)=>{
      const checkpoint=await a.docs.pauseWriter(id);
      return b.docs.adoptWriter(id,a.app.manifest,checkpoint.digest);
    };
    failure="writer-adoption-failed";
    head=await rotate(seed,previous);
    failure="delayed-edit-failed";
    const delayed=previous.docs.draft(head,"late",fixture.delayed);
    const response=await previous.send(delayed.edit);
    enter("disconnect","offline-draft-invalid",both);
    head=await previous.docs.read(id);
    const queued=previous.docs.draft(head,"offline",fixture.offline);
    const saved=JSON.stringify(queued);
    const {plan}=await compileAction(edit.action,from);
    // Use the browser state machine with a private, structured-clone checkpoint.
    let checkpoint:Checkpoint|undefined;
    const journal=queueTransitions(async(item,change)=>{
      assertStep(item.actor===actor&&item.original.base.documentId===id);
      if(change) checkpoint=structuredClone(change(structuredClone(checkpoint)));
      assertStep(checkpoint?.transfer.id===item.id);
      return structuredClone(checkpoint);
    });
    enter("partial","provider-activation-failed");
    const groupForms=next.actions.filter(e=>deployment.forward.includes(e.action.atomicGroup)).map(e=>e.action.formId!);
    forms=groupForms;
    await controller.activate();
    const writer=routes.get(edit.action.atomicGroup)?.find(r=>r.action===fixture.edit&&r.role==="writer");
    assertStep(writer?.side==="current"&&writer.build===next.buildId&&priorWriter?.build===old.buildId);
    if(writer.provider===priorWriter.provider) return report("hold","unchanged-writer-provider");
    failure="candidate-writer-not-fenced";
    const current=await host(next);
    head=await rotate(previous,current);
    const stale=async(a:typeof seed,change:Edit)=>{
      const res=await a.app.fetch(request(a.entry,{_bc_request:change.patch.batchId,_bc_patch:JSON.stringify(change)}));
      assertStep(res.status===409);
    };
    await stale(previous,queued.edit);
    forms=[edit.action.formId!];
    failure="queue-transfer-failed";
    const transfer=await prepareQueueTransfer(source,baseline,full,trust,queued,head,actor);
    if(transfer.status!=="ready") return report(transfer.reason==="invalid-destination-values"?"blocked":"hold",transfer.reason);
    await journal.stage(transfer);
    await journal.activate(transfer);
    enter("late-response","delayed-receipt-mismatch",groupForms);
    if(scenario==="lost-reply"){
      const lost=new Error("Reply discarded in shadow rehearsal.");
      try{
        await journal.sendNext(transfer,async(_url,change)=>{
          await current.send(change);
          throw lost;
        });
      }catch(error){
        if(error!==lost) throw error;
        const status=await journal.status(transfer);
        assertStep(status.state==="uncertain"&&status.next[0]==="lookup-receipt");
        if(!follow) return report("hold","receipt-required","queue-response-uncertain");
        const expected={...applyPatch(plan,head.data,transfer.pending[0]!.edit.patch),commit:head.data.commit+1};
        return await resume(follow,{
          journal,attempt:await journal.read(transfer),current,history,controller,expected,until,
          restored:()=>host(rollback),counts:()=>({posts,writes}),
          drift:()=>routes.delete(edit.action.atomicGroup),
          isBaseline:async()=>await hash([...routes])===original
        });
      }
    }
    const receipt:Receipt=await response.json();
    const retry=await current.send(delayed.edit);
    assertStep(await hash(await retry.json())===await hash(receipt)&&writes===head.data.commit);
    enter("compact","history-preview-failed");
    const preview=await history.preview(candidate,id);
    if(preview.status==="hold") return report("hold",preview.reason);
    assertStep(preview.through===fixture.history.length);
    failure="history-publish-failed";
    await history.publish(candidate,id,preview.ticket);
    failure="history-mismatch";
    if(scenario==="missing-segment") db.exec("DELETE FROM mensor_history_v1");
    assertStep(await hash(await history.replay(candidate,id,head.data.commit))===await hash(head.data));
    enter("rollback","queue-restore-failed");
    const restoredQueue=await journal.restore(transfer);
    assertStep(restoredQueue.state==="restored"&&restoredQueue.offset===0);
    forms=groupForms;
    failure="provider-rollback-mismatch";
    if(scenario==="rollback-drift") routes.delete(edit.action.atomicGroup);
    await controller.rollback();
    assertStep(await hash([...routes])===original);
    forms=[edit.action.formId!];
    failure="rollback-writer-not-fenced";
    const restored=await host(rollback);
    head=await rotate(current,restored);
    await stale(current,transfer.pending[0]!.edit);
    assertStep(await hash(await (await restored.send(delayed.edit)).json())===await hash(receipt));
    enter("reconnect","draft-checkpoint-mismatch",groupForms);
    if(scenario==="concurrent-edit"){
      await restored.send(restored.docs.draft(head,"concurrent",fixture.offline).edit);
      head=await restored.docs.read(id);
    }
    const originalDraft=(await journal.read(transfer)).transfer.original;
    assertStep(saved===JSON.stringify(originalDraft)&&originalDraft.base.commit===head.data.commit);
    failure="reconnected-edit-mismatch";
    const expected={...applyPatch(plan,originalDraft.base,originalDraft.edit.patch),commit:head.data.commit+1};
    const recovered=envelope(restored.entry,originalDraft.edit.patch);
    const confirmed=await (await restored.send(recovered)).json();
    const duplicate=await (await restored.send(recovered)).json();
    failure="duplicate-or-replay-mismatch";
    const final=await restored.docs.read(id);
    assertStep(await hash(confirmed)===await hash(duplicate)&&confirmed.digest===await hash(recovered)&&
      await hash(final.data)===await hash(expected)&&
      final.data.commit===fixture.history.length+2&&writes===final.data.commit&&posts===1&&
      await hash(final.data)===await hash(await history.replay(restored.entry,id,final.data.commit)));
    forms=both;
    return Date.now()>=until?report("hold","expired"):report("replayed","local-only");
  }catch(error){
    if(error instanceof Error&&"mensorCode" in error&&error.mensorCode==="observation.signature") failure="observation-signature-invalid";
    return report("blocked","failed-"+stage,failure);
  }finally{db?.close();}
}

type LocalApp=Awaited<ReturnType<typeof createReferenceRuntime>>;
type LocalWriter={app:LocalApp;entry:Entry;docs:ReturnType<LocalApp["documents"]>};
interface Continuation {
  journal:ReturnType<typeof queueTransitions>;
  attempt:Checkpoint;
  current:LocalWriter;
  restored:()=>Promise<LocalWriter>;
  history:ReturnType<typeof sqliteHistory>;
  controller:Awaited<ReturnType<typeof createProviderDeployment>>;
  expected:Snapshot;
  until:number;
  counts:()=>{posts:number;writes:number};
  drift:()=>void;
  isBaseline:()=>Promise<boolean>;
}

async function resume(scenario:RecoveryFollowUp,local:Continuation){
  const {journal,attempt,current,history,controller,expected,until}=local;
  const steps:RecoveryStep[]=["detect"];
  let stage:RecoveryStep="receipt",confirmed:number|null=null;
  function advance(next:RecoveryStep){steps.push(stage);stage=next;}
  try{
    const pending=attempt.transfer.pending[attempt.offset]!;
    const receipt=await recoverStoredReceipt(journal,attempt,actor,"local",undefined,async body=>{
      assertStep(body.get("_bc_receipt")==="lookup");
      return current.app.fetch(new Request(origin+current.entry.transport.action,{method:"POST",headers:{origin},body}));
    });
    assertStep(receipt.status==="confirmed"&&receipt.offset===attempt.offset+1&&receipt.lastCommit===expected.commit);
    const checkpoint=await journal.read(attempt.transfer);
    assertStep(checkpoint.state==="complete"&&checkpoint.lastCommit===expected.commit);
    confirmed=receipt.lastCommit;
    advance("replay");
    const preview=await history.preview(current.entry,id);
    if(preview.status==="hold") return outcome(scenario,"hold",stage,preview.reason,steps,confirmed);
    await history.publish(current.entry,id,preview.ticket);
    const verify=async(writer:LocalWriter)=>{
      const head=await writer.docs.read(id);
      const actual=head.receipts.at(-1);
      const replayed=await history.replay(writer.entry,id,expected.commit);
      const {posts,writes}=local.counts();
      assertStep(posts===1&&writes===expected.commit&&!head.pending&&actual?.commit===confirmed&&
        await hash(actual)===await hash(pending.receipt)&&await hash(head.data)===await hash(expected)&&
        await hash(replayed)===await hash(head.data));
      return head.data.commit;
    };
    await verify(current);
    advance("pause");
    const paused=await current.docs.pauseWriter(id);
    assertStep(!paused.interrupted&&paused.commit===confirmed);
    advance("providers");
    if(scenario==="provider-uncertain") local.drift();
    try{
      await controller.rollback();
    }catch(error){
      if(!controller.snapshot().stopped) throw error;
      const fenced=await history.store.load(key(current.entry.action.scope!,id));
      assertStep(fenced?.writerPaused&&fenced.paused&&!fenced.pending&&fenced.data.commit===confirmed&&
        await hash(fenced)===paused.digest);
      return outcome(scenario,"stopped",stage,"provider-recovery-unverified",steps,confirmed);
    }
    assertStep(scenario==="confirmed"&&!controller.snapshot().stopped&&await local.isBaseline());
    advance("adopt");
    if(Date.now()>=until) return outcome(scenario,"hold",stage,"expired",steps,confirmed);
    const restored=await local.restored();
    const adopted=await restored.docs.adoptWriter(id,current.app.manifest,paused.digest);
    assertStep(adopted.generation===restored.entry.writerGeneration&&adopted.generation>current.entry.writerGeneration);
    advance("verify");
    const final=await verify(restored);
    if(Date.now()>=until) return outcome(scenario,"hold",stage,"expired",steps,confirmed);
    steps.push(stage);
    return outcome(scenario,"recovered",stage,"local-only",steps,confirmed,final);
  }catch{
    return outcome(scenario,"blocked",stage,"failed-"+stage,steps,confirmed);
  }
}
