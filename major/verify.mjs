import {prepareQueueTransfer} from "@0disoft/mensor-reference-runtime/handoff";
import {createRolloutRuntime} from "@0disoft/mensor-reference-runtime/rollout";
import assert from "node:assert/strict";
import {test} from "node:test";
import {generateKeyPairSync,sign} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {Ajv} from "ajv";
import {selectRouting,ownerMessage,migrateReviewed,collectObservation} from "@0disoft/mensor-compiler";
import {decode,defineForm,memoryStore as legacyStore,initialize,current,snapshot,pauseWrites,resumeWrites} from "@0disoft/typehtml/v4";
import {compileManifest,compileAction} from "@0disoft/mensor-contract";
import {analyzeProject,parseProject,buildRevision,reviewRelease} from "@0disoft/mensor-compiler";
import {createReferenceRuntime,memoryStore,sqliteStore} from "@0disoft/mensor-reference-runtime";
import {hash,reviewEditTransition,collectRecoveryEvidence,applyPatch} from "@0disoft/typehtml/v4";
const order=JSON.parse(readFileSync("order.json","utf8"));
const post=order.features[0].actions[0];
const edit={...post,name:"edit",persistentId:"act_00000002",scope:"saved",kind:"edit",formId:"editForm",
  fields:[{...post.fields[0],id:"amount"}],handler:"edit@1"};
const mixed=structuredClone(order);
mixed.features[0].actions.push(edit);
const origin="https://example.test";
const options={origin,authenticate:()=>({principal:"user",csrf:"test-token"}),guards:{"member@1":()=>true},
  validators:{"stock@1":()=>true},handlers:{"buy@1":ctx=>"/receipt/"+ctx.input.qty,"edit@1":()=>true}};
const entry=async a=>(await compileAction(a,1)).entry;
const make=(url,body)=>new Request(origin+url,{method:"POST",headers:{origin,"content-type":"application/x-www-form-urlencoded"},body});
const submit=(app,path,value)=>app.fetch(make(path,"_bc_csrf=test-token&f17="+value));
const intent=[{opId:"change",reads:["f17"],dependsOn:[],change:{op:"set",name:"f17",values:["4"]}}];
const initial=[{key:"f17",value:"3"}];

test("closed v3 declarations, identity and release boundaries",async()=>{
  assert.throws(()=>parseProject('{"a":1,"a":2}'));
  for(const p of [{...order,version:2},{...order,extra:true},{...order,retired:[post.persistentId]},
    {...order,features:[...order.features,...order.features]}]) await assert.rejects(analyzeProject(p));
  const analysis=await analyzeProject(order);
  assert.equal(analysis.report.status,"passed");
  assert.equal(analysis.report.approved,false);
  const revision=await buildRevision({...order,generation:2},order);
  const ajv=new Ajv({strict:true});
  for(const [name,data] of Object.entries({"project-contract-v3":order,"feature-contract-v3":order.features[0],
    "runtime-manifest-v4":analysis.snapshot.manifest,"check-output-v5":analysis.report,"evidence-snapshot-v3":analysis.snapshot,
    "impact-index-v3":analysis.impact,"release-v2":revision.marker,"review-context-v2":revision.marker.context,
    "rollout-order-v3":revision.marker.order,"recovery-v2":revision.marker.recovery})){
    const schema=JSON.parse(readFileSync("node_modules/@0disoft/mensor-contract/schemas/"+name+".schema.json","utf8"));
    const validate=ajv.compile(schema);
    assert.equal(validate(data),true,name+JSON.stringify(validate.errors));
    assert.equal(validate({...data,extra:true}),false);
  }
  assert.equal(analysis.snapshot.manifest.manifestVersion,4);
  assert.equal(analysis.snapshot.schemaVersion,3);
  assert.equal(analysis.impact.schemaVersion,3);
  const missing=structuredClone(order);
  missing.generation=2;
  missing.features[0].actions[0].fields[0].id="other";
  await assert.rejects(buildRevision(missing,order),/identity/);
  const external=structuredClone(order);
  Object.assign(external.features[0].actions[0],{kind:"external",formId:null,fields:[]});
  assert.equal((await analyzeProject(external)).report.status,"manual");
  const cli="node_modules/@0disoft/mensor-cli/bin.js";
  const run=(...argv)=>spawnSync(process.execPath,[cli,...argv],{encoding:"utf8"});
  const check=run("check","order.json");
  assert.equal(check.status,0,check.stderr+check.stdout);
  assert.deepEqual(JSON.parse(check.stdout),analysis.report);
  writeFileSync("legacy.json",'{"version":2}');
  assert.equal(run("check","legacy.json").status,3);
});

test("independent TypeHTML contracts agree with installed POST handlers",async()=>{
  for(const type of ["integer","string"]){
    const project=structuredClone(order);
    project.features[0].actions[0].fields[0].type=type;
    const limits=type==="integer"?{minimum:1,maximum:50}:{minLength:1,maxLength:50};
    const legacy=await defineForm({format:"typehtml-form/5",id:"orderForm",retired:[],
      fields:{f17:{name:"qty",type,required:true,...limits}},
      actions:{buy:{executionVersion:"1",path:"/orders",output:"opaque"}}});
    const manifest=await compileManifest(project);
    const seen=[];
    const app=await createReferenceRuntime({...options,manifest,handlers:{"buy@1":ctx=>{
      seen.push(ctx.input.qty);
      return "/receipt";
    }}});
    for(const value of [null,"","0","1","50","51","-1","3.5","한 글","a".repeat(50),"b".repeat(51)]){
      const expected=decode(legacy.plans.buy,value===null?[]:[{key:"f17",value}]);
      const body="_bc_csrf=test-token"+(value===null?"":"&f17="+encodeURIComponent(value));
      const response=await app.fetch(make(manifest.actions[0].transport.action,body));
      assert.equal(response.status,expected.issues.length?422:303);
      assert.deepEqual(seen.splice(0),expected.issues.length?[]:[expected.value.qty]);
    }
  }
});

test("native POST, rejection, no second execution and receipt",async()=>{
  const manifest=await compileManifest(order);
  const path=manifest.actions[0].transport.action;
  await assert.rejects(createReferenceRuntime({...options,manifest,guards:{}}));
  await assert.rejects(createReferenceRuntime({...options,manifest:{...manifest,actions:[]}}));
  const app=await createReferenceRuntime({...options,manifest});
  const bad=await submit(app,path,"0");
  assert.equal(bad.status,422);
  assert.match(await bad.text(),/value="0"/);
  const ok=await submit(app,path,"3");
  assert.equal(ok.status,303);
  assert.equal(ok.headers.get("location"),"/receipt/3");
  for(const raw of ["3&f17=4","3&unknown=x","%ff"]) assert.equal((await submit(app,path,raw)).status,400);
  assert.equal((await submit(app,path,"1".repeat(17000))).status,413);
  assert.equal((await app.fetch(make(path,"f17=3"))).status,403);
  const denied=await createReferenceRuntime({...options,manifest,guards:{"member@1":()=>false}});
  assert.equal((await submit(denied,path,"3")).status,403);
});

test("one atomic commit, isolated generations, stale writes rejected",async()=>{
  const db=process.versions.bun?new (await import("bun:sqlite")).Database(":memory:"):
    new (await import("node:sqlite")).DatabaseSync(":memory:");
  try{
    for(const store of [memoryStore(),sqliteStore(db)]){
      const app=await createReferenceRuntime({...options,store,manifest:await compileManifest(mixed)});
      const docs=app.documents(edit.persistentId);
      const original=await docs.initialize("doc","epoch",initial);
      const draft=docs.draft(original,"batch",intent);
      assert.deepEqual(draft.edit.fields,["amount"]);
      const body=new URLSearchParams({_bc_csrf:"test-token",_bc_request:"batch",_bc_patch:JSON.stringify(draft.edit)}).toString();
      const path=(await entry(edit)).transport.action;
      const obsolete={...draft.edit,generation:0};
      const wrongOwner=new URLSearchParams({_bc_csrf:"test-token",_bc_request:"batch",_bc_patch:JSON.stringify(obsolete)}).toString();
      assert.equal((await app.fetch(make(path,wrongOwner))).status,409);
      const responses=await Promise.all([app.fetch(make(path,body)),app.fetch(make(path,body))]);
      assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
      const saved=await docs.read("doc");
      assert.equal(saved.data.commit,1);
      assert.equal(saved.receipts.length,1);
      assert.equal(saved.data.entries[0].value,"4");
      assert.equal((await app.fetch(make(path,body))).status,409);
      const next=await createReferenceRuntime({...options,store,manifest:await compileManifest({...mixed,generation:2})});
      await assert.rejects(next.documents(edit.persistentId).read("doc"),/stale edit/);
    }
  }finally{db.close();}
});

test("trusted forward and rollback observations, edit replay and negative gates",async()=>{
  const keys=generateKeyPairSync("ed25519");
  const trust={environment:"ci",observer:"runner",publicKey:keys.publicKey.export({format:"pem",type:"spki"})};
  const multi=structuredClone(mixed);
  multi.features[0].actions[1].fields.push({id:"note",name:"note",wire:"f18",type:"string",required:false});
  for(const baseline of [order,mixed,multi]){
    const source={...baseline,generation:2};
    const revision=await buildRevision(source,baseline);
    const {marker,after}=revision;
    const {context}=marker;
    const build=context.current,environment="ci",evidence={};
    const app=await createReferenceRuntime({...options,store:memoryStore(),manifest:after.snapshot.manifest});
    for(const {action:a} of after.snapshot.manifest.actions){
      const {graph,plan}=await compileAction(a,2);
      const action=a.persistentId;
      const common={format:"typehtml-evidence/3",build,environment,contract:graph.digest,action,actionDigest:plan.digest,extensions:{}};
      const config={format:"typehtml-verify/8",build,environment,drafts:[],extensions:{}};
      if(a.kind==="post"){
        evidence[action]={...config,evidence:[{...common,kind:"template",html:after.snapshot.templates[action]}]};
      }else{
        const docs=app.documents(action);
        const state=await docs.initialize("doc","epoch",initial);
        const base=state.data,patch=docs.draft(state,"batch",intent).edit.patch;
        const approval=await reviewEditTransition({build:context.baseline,graph},{build,graph},action);
        const policy={baseline:{build:context.baseline,definition:graph.definition},retention:2,fixtures:[{base,patch,approval}]};
        const observed=await collectRecoveryEvidence(graph,{build,environment,policy});
        evidence[action]={...config,evidence:[{...common,kind:"commit",receipt:{format:"typehtml-receipt/4",commit:1,patch},
          floor:0,base,saved:{...applyPatch(plan,base,patch),commit:1}}],recovery:{mode:"required",policy,evidence:observed}};
      }
    }
    const previousApp=await createReferenceRuntime({...options,store:memoryStore(),manifest:revision.before.snapshot.manifest});
    const observation=await collectObservation(revision,environment,"runner",evidence,60000,async(stage,target,buildId)=>{
      const instance=stage==="rollback"?previousApp:app;
      assert.equal(instance.manifest.buildId,buildId);
      const path=target.transport.action;
      if(target.action.kind==="post"){
        const res=stage==="registration"?await instance.fetch(new Request(origin+path)):await submit(instance,path,"3");
        return res.status===(stage==="registration"?200:303)?"passed":"failed";
      }
      const docs=instance.documents(target.action.persistentId);
      const doc=await docs.initialize("probe_"+stage,"epoch",initial);
      const draft=docs.draft(doc,"batch",intent);
      const body=new URLSearchParams({_bc_csrf:"test-token",_bc_request:"batch",_bc_patch:JSON.stringify(draft.edit)});
      const response=await instance.fetch(make(path,body.toString()));
      return response.status===200&&(await response.json()).commit===1?"passed":"failed";
    });
    const {results}=observation;
    const signed=async o=>({environment,evidence,observation:o,signature:sign(null,Buffer.from(await hash(o)),keys.privateKey).toString("base64")});
    const check=async o=>reviewRelease(source,baseline,await signed(o),trust);
    const pass=await check(observation);
    if(baseline===order){
      mkdirSync("project",{recursive:true});
      writeFileSync("observer.pem",trust.publicKey);
      for(const [name,value] of Object.entries({source,baseline,review:await signed(observation)}))
        writeFileSync("project/"+name+".json",JSON.stringify(value));
      const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","review",
        "project/source.json","project/baseline.json","project/review.json"],{encoding:"utf8",env:{...process.env,
          MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:trust.observer,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/observer.pem"}});
      assert.equal(cli.status,0,cli.stdout+cli.stderr);
      assert.equal(JSON.parse(cli.stdout).reviewId,pass.reviewId);
      const dual=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","rollout",
        "project/source.json","project/baseline.json","project/review.json"],{encoding:"utf8",env:{...process.env,
          MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:trust.observer,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/observer.pem"}});
      assert.equal(dual.status,2,dual.stdout+dual.stderr);
      assert.equal(JSON.parse(dual.stdout).status,"hold");
    }
    assert.equal(pass.status,"checks-passed",JSON.stringify(pass.reasons));
    assert.equal((await check({...observation,expiresAt:Date.now()-1})).status,"hold");
    assert.equal((await reviewRelease(source,baseline,{environment,evidence},trust)).status,"hold");
    await assert.rejects(reviewRelease(source,baseline,{...await signed(observation),signature:"invalid"},trust));
    assert.equal((await check({...observation,results:results.map(r=>({...r,rollback:"failed"}))})).status,"blocked");
    if(baseline===multi){
      const oldDocs=previousApp.documents(edit.persistentId),newDocs=app.documents(edit.persistentId);
      const base=await oldDocs.initialize("multiple","epoch",initial);
      const doc=await newDocs.initialize("multiple","epoch",initial);
      const note=oldDocs.draft(base,"noteBatch",[{opId:"writeNote",reads:["f18"],dependsOn:[],
        change:{op:"set",name:"f18",values:["memo"]}}]);
      const draft=oldDocs.draft(base,"amountBatch",intent,[note.edit.patch]);
      const proof=await signed(observation);
      const transfer=await prepareQueueTransfer(source,baseline,proof,trust,draft,doc,"user");
      assert.equal(transfer.status,"ready",transfer.reason);
      assert.deepEqual(transfer.pending.map(p=>p.edit.patch.baseCommit),[0,1]);
      const first=await newDocs.commit(transfer.pending[0].edit,"user",async()=>true);
      assert.equal(first.status,200);
      const saved=await newDocs.read("multiple");
      const refreshed=await prepareQueueTransfer(source,baseline,proof,trust,draft,saved,"user",1);
      assert.equal(refreshed.id,transfer.id);
      assert.equal(refreshed.verifiedOffset,1);
      const wrong=await prepareQueueTransfer(source,baseline,proof,trust,draft,saved,"other",1);
      assert.equal(wrong.reason,"unverified-prefix");
      const last=await newDocs.commit(refreshed.pending[1].edit,"user",async()=>true);
      assert.equal(last.status,200);
      assert.deepEqual(structuredClone((await newDocs.read("multiple")).data.entries),[{key:"f17",value:"4"},{key:"f18",value:"memo"}]);
      writeFileSync("multi.json",JSON.stringify({transfer,refreshed,first:first.receipt,last:last.receipt}));
    }
    if(baseline===mixed){
      const oldDocs=previousApp.documents(edit.persistentId),newDocs=app.documents(edit.persistentId);
      const from=await oldDocs.initialize("offline","epoch",initial);
      const target=await newDocs.initialize("offline","epoch",initial);
      const draft=oldDocs.draft(from,"unsent",intent);
      const original=JSON.stringify(draft);
      const proof=await signed(observation);
      const prepare=(item,doc=target)=>prepareQueueTransfer(source,baseline,proof,trust,item,doc,"user");
      const transfer=await prepare(draft);
      assert.equal(transfer.status,"ready",transfer.reason);
      assert.equal(JSON.stringify(draft),original);
      assert.equal(JSON.stringify(transfer.original),original);
      assert.equal(transfer.pending[0].edit.generation,2);
      assert.deepEqual(transfer.pending[0].edit.patch.changes,structuredClone(draft.edit.patch.changes));
      assert.deepEqual(transfer.pending[0].edit.reads,["amount"]);
      assert.equal(transfer.url,after.snapshot.manifest.actions.find(a=>a.action.kind==="edit").transport.action);
      const unknown=structuredClone(draft);
      unknown.queue.cursor.attempt=unknown.edit.patch;
      assert.equal((await prepare(unknown)).reason,"unknown-attempt");
      const stale=structuredClone(target);
      stale.data.epoch="replacement";
      assert.equal((await prepare(draft,stale)).reason,"stale-document");
      const changed=structuredClone(target);
      changed.data.entries[0].value="9";
      assert.equal((await prepare(draft,changed)).status,"hold");
      const row=structuredClone(target);
      row.data.rows["items{one}"]="newEpoch";
      assert.equal((await prepare(draft,row)).status,"hold");
      const advanced=structuredClone(draft);
      advanced.queue.cursor.confirmed=1;
      advanced.queue.cursor.lastCommit=1;
      assert.equal((await prepare(advanced)).reason,"behind-confirmation");
      const current=structuredClone(target);
      current.data.commit=1;
      const remaining=await prepare(advanced,current);
      assert.equal(remaining.status,"ready",remaining.reason);
      assert.equal(remaining.confirmed,1);
      assert.equal(remaining.pending.length,1);
      assert.equal(remaining.pending[0].edit.patch.baseCommit,1);
      const second=oldDocs.draft(from,"next",[{...intent[0],opId:"second"}]);
      const collision=oldDocs.draft(from,"first",intent,[second.edit.patch]);
      assert.equal((await prepare(collision)).status,"hold");
      const denied=await prepareQueueTransfer(source,baseline,{environment,evidence},trust,draft,target,"user");
      assert.equal(denied.reason,"unapproved-destination");
      const response=await app.fetch(make(transfer.url,new URLSearchParams({_bc_csrf:"test-token",_bc_request:"unsent",
        _bc_patch:JSON.stringify(transfer.pending[0].edit)})));
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),transfer.pending[0].receipt);
      assert.equal((await prepare(draft,await newDocs.read("offline"))).reason,"receipt-reconciliation-required");
      writeFileSync("offline.json",JSON.stringify({transfer,manifest:after.snapshot.manifest}));
      const config=evidence[edit.persistentId];
      config.recovery.evidence[0].commits=999;
      assert.equal((await check(observation)).status,"blocked");
    }
  }
});

test("legacy import requires reviewed identities, paused writes and a rollback fence",async()=>{
  const definition={format:"typehtml-form/5",id:"editForm",retired:[],
    fields:{f17:{name:"qty",type:"integer",minimum:1,maximum:50,required:true}},
    actions:{save:{executionVersion:"1",path:"/orders",output:"opaque",patch:true,requestKey:true,documentScope:"saved"}}};
  const graph=await defineForm(definition);
  const plan=graph.plans.save;
  const {persistentId,guard,handler,validator,atomicGroup,provider}=edit;
  const build="before",analysisId="analyzed";
  const link={format:"mensor-typehtml/1",formId:definition.id,build,contractDigest:graph.digest,
    actions:[{actionId:"save",persistentId,actionDigest:plan.digest,path:plan.url,method:"POST",reasons:["edit-patch"]}]};
  const report={schemaVersion:4,status:"passed",analysisId,actions:[{persistentId,path:plan.url,state:"verified"}]};
  const reviewed={build,analysisId,generation:1,feature:"orders",retired:[],
    bindings:[{persistentId,guard,handler,validator,atomicGroup,provider,actionId:"save",fieldIds:{f17:"amount"}}]};
  const migration=await migrateReviewed({link,report,definition,reviewed});
  assert.equal(migration.approved,false);
  assert.equal(migration.routes[0].persistentId,persistentId);
  assert.notEqual(migration.routes[0].previous,migration.routes[0].next);
  await assert.rejects(migrateReviewed({link,report,definition,reviewed:{...reviewed,bindings:[]}}));
  const old=legacyStore();
  const app=await createReferenceRuntime({...options,manifest:await compileManifest(migration.project),store:memoryStore()});
  const docs=app.documents(persistentId);
  for(const id of ["unchanged","changed"]){
    await initialize(old,plan,snapshot(plan,{documentId:id,epoch:"epoch"},initial));
    await assert.rejects(docs.importPaused(old,plan,id,(await current(old,plan,id)).version));
    await pauseWrites(old,plan,id);
    const paused=await current(old,plan,id);
    const saved=await docs.importPaused(old,plan,id,paused.version);
    assert.deepEqual(saved.data.entries,paused.snapshot.entries);
    if(id==="unchanged"){
      await docs.fenceForRollback(id,saved.legacy.digest);
      await assert.rejects(docs.read(id));
      await resumeWrites(old,plan,id);
      assert.equal((await current(old,plan,id)).writer,"v4");
    }else{
      const change=docs.draft(saved,"batch",intent);
      assert.equal((await docs.commit(change.edit,"user",async()=>true)).status,200);
      await assert.rejects(docs.fenceForRollback(id,saved.legacy.digest),/reconciliation/);
      assert.equal((await current(old,plan,id)).writer,"paused");
    }
  }
});

test("one-to-one moves require both owners, real probes and a non-revoked decision",async()=>{
  const source=structuredClone(order);
  source.generation=2;
  source.retired=["orders","orderForm"];
  source.features[0].id="checkout";
  const action=source.features[0].actions[0],id=action.persistentId;
  Object.assign(action,{formId:"checkoutForm",path:"/checkout",name:"pay"});
  Object.assign(action.fields[0],{name:"amount",wire:"f18"});
  const revision=await buildRevision(source,order);
  const {releaseId,moves,before,after}=revision;
  assert.equal(moves.rows.length,1);
  const move=moves.rows[0];
  assert.deepEqual(move.fields,[{id:"quantity",logicalName:{from:"qty",to:"amount"},wire:{from:"f17",to:"f18"}}]);
  assert.equal(move.from.path,"/orders");
  assert.equal(move.to.path,"/checkout");
  const build=after.snapshot.manifest.buildId,environment="ci";
  const {graph,plan}=await compileAction(action,2);
  const evidence={[id]:{format:"typehtml-verify/8",build,environment,drafts:[],extensions:{},
    evidence:[{format:"typehtml-evidence/3",build,environment,contract:graph.digest,action:id,actionDigest:plan.digest,
      extensions:{},kind:"template",html:after.snapshot.templates[id]}]}};
  const keys=generateKeyPairSync("ed25519");
  const pem=pair=>pair.publicKey.export({format:"pem",type:"spki"});
  const owners=[],approvals=[];
  for(const feature of ["orders","checkout"]){
    const pair=generateKeyPairSync("ed25519"),owner=feature+"Lead";
    owners.push({feature,provider:"shop",owner,publicKey:pem(pair)});
    const message=await ownerMessage(releaseId,environment,move.moveId,owner);
    approvals.push({owner,moveId:move.moveId,signature:sign(null,Buffer.from(message),pair.privateKey).toString("base64")});
  }
  const trust={environment,observer:"runner",publicKey:pem(keys),owners};
  const observation=await collectObservation(revision,environment,"runner",evidence,60000,async(stage,entry)=>{
    const rollback=stage==="rollback";
    const manifest=(rollback?before:after).snapshot.manifest;
    const app=await createReferenceRuntime({...options,manifest,handlers:{"buy@1":ctx=>"/receipt/"+(rollback?ctx.input.qty:ctx.input.amount)}});
    const url=entry.transport.action;
    if(stage==="registration") assert.match(await (await app.fetch(new Request(origin+url))).text(),/name="f18"/);
    else {
      const res=await app.fetch(make(url,"_bc_csrf=test-token&"+(rollback?"f17":"f18")+"=3"));
      assert.equal(res.status,303);
      assert.equal(res.headers.get("location"),"/receipt/3");
    }
    return "passed";
  },async(issuer,receiver)=>{
    const {plan}=await compileAction(issuer.action,issuer.writerGeneration);
    const field=issuer.action.fields[0];
    const parsed=decode(plan,[{key:field.wire,value:"3"}]);
    assert.deepEqual(parsed.issues,[]);
    const dest=receiver.action.fields.find(f=>f.id===field.id);
    const manifest=(receiver.writerGeneration===1?before:after).snapshot.manifest;
    const app=await createReferenceRuntime({...options,manifest,handlers:{"buy@1":ctx=>"/receipt/"+ctx.input[dest.name]}});
    const res=await app.fetch(make(receiver.transport.action,"_bc_csrf=test-token&"+dest.wire+"="+parsed.value[field.name]));
    assert.equal(res.status,303);
    assert.equal(res.headers.get("location"),"/receipt/3");
    return "passed";
  });
  const input={environment,evidence,observation,approvals,
    signature:sign(null,Buffer.from(await hash(observation)),keys.privateKey).toString("base64")};
  const review=(patch={},config={})=>reviewRelease(source,order,{...input,...patch},{...trust,...config});
  for(const revoked of [[],[move.moveId]]){
    const {manifest}=await selectRouting(source,order,input,{...trust,revoked});
    const active=await createReferenceRuntime({...options,manifest});
    const oldUrl=origin+before.snapshot.manifest.actions[0].transport.action;
    const newUrl=origin+after.snapshot.manifest.actions[0].transport.action;
    assert.equal((await active.fetch(new Request(oldUrl))).status,revoked.length?200:404);
    assert.equal((await active.fetch(new Request(newUrl))).status,revoked.length?404:200);
  }
  const pass=await review();
  assert.equal(pass.rollout.ready,true);
  assert.equal(pass.rollout.matrix[0].oldToNew,"map-by-id");
  assert.equal(pass.rollout.matrix[0].newToOld,"map-by-id");
  const oldPath=before.snapshot.manifest.actions[0].transport.action;
  const newPath=after.snapshot.manifest.actions[0].transport.action;
  let permitted=true,csrf="test-token",useNew=false;
  const calls=[];
  const registrations=(generation,name)=>({
    guards:{"member@1":ctx=>permitted&&ctx.principal==="live"&&Object.hasOwn(ctx.input,name)},
    validators:{"stock@1":ctx=>ctx.input[name]!==2},
    handlers:{"buy@1":ctx=>{calls.push([generation,ctx.input[name]]);return "/receipt/"+ctx.input[name];}}
  });
  const settings={origin,authenticate:()=>({principal:"live",csrf}),canary:()=>useNew,
    previous:registrations(1,"qty"),current:registrations(2,"amount")};
  const start=(proof=input)=>createRolloutRuntime(source,order,proof,trust,settings);
  for(const cross of [[],[{action:id,oldToNew:"failed",newToOld:"passed"}],[{action:id,oldToNew:"passed",newToOld:"manual"}]]){
    const obs={...observation,cross};
    const patch={observation:obs,signature:sign(null,Buffer.from(await hash(obs)),keys.privateKey).toString("base64")};
    const decision=await review(patch);
    assert.equal(decision.rollout.ready,false);
    if(cross[0]?.oldToNew==="failed") assert.equal(decision.status,"blocked");
    await assert.rejects(start({...input,...patch}),/verified POST matrix/);
  }
  await assert.rejects(start({...input,approvals:[]}),/verified POST matrix/);
  const live=await start();
  const get=path=>live.fetch(new Request(origin+path));
  const send=(path,wire,value)=>live.fetch(make(path,"_bc_csrf=test-token&"+wire+"="+value));
  assert.equal((await get(oldPath)).status,200);
  assert.equal((await get(newPath)).status,409);
  assert.throws(()=>live.advance("active"));
  live.advance("canary");
  for(const receiver of [1,2]){
    useNew=receiver===2;
    for(const [path,wire] of [[oldPath,"f17"],[newPath,"f18"]]){
      const response=await send(path,wire,"12");
      assert.equal(response.status,303);
      assert.deepEqual(calls.splice(0),[[receiver,12]]);
    }
  }
  live.advance("active");
  assert.equal((await get(oldPath)).status,409);
  assert.equal((await get(newPath)).status,200);
  permitted=false;
  assert.equal((await send(oldPath,"f17","3")).status,403);
  permitted=true;
  csrf="rotated";
  assert.equal((await send(oldPath,"f17","3")).status,403);
  csrf="test-token";
  assert.equal((await send(oldPath,"f18","3")).status,400);
  const invalid=await send(oldPath,"f17","2");
  assert.equal(invalid.status,422);
  assert.match(await invalid.text(),/name="f17" value="2"/);
  assert.deepEqual(calls,[]);
  live.advance("stop-issuing");
  assert.equal((await get(newPath)).status,409);
  assert.equal((await get(oldPath)).status,200);
  live.advance("drain");
  const flight=send(newPath,"f18","5");
  assert.throws(()=>live.advance("restored"),/busy/);
  assert.equal((await flight).status,303);
  assert.deepEqual(calls.splice(0),[[1,5]]);
  live.advance("restored");
  assert.equal((await send(newPath,"f18","5")).status,409);
  const settled=await start();
  for(const phase of ["canary","active","settled"]) settled.advance(phase);
  assert.equal((await submit(settled,oldPath,"3")).status,409);
  assert.deepEqual(calls,[]);
  writeFileSync("rollout.json",JSON.stringify({source,order,input,trust,oldPath,newPath}));
  assert.equal(pass.status,"checks-passed",JSON.stringify(pass.reasons));
  assert.equal(pass.routing.generation,2);
  assert.deepEqual(pass.transfers[0].owners,["ordersLead","checkoutLead"]);
  for(const [result,status] of [
    [await review({approvals:approvals.slice(1)}),"hold"],
    [await review({approvals:[...approvals,approvals[0]]}),"blocked"],
    [await review({approvals:[approvals[0],{...approvals[1],signature:approvals[0].signature}]}),"blocked"],
    [await review({},{revoked:[move.moveId]}),"blocked"],
    [await review({},{owners:[...owners,owners[0]]}),"blocked"],
    [await review({evidence:{}}),"hold"]
  ]){
    assert.equal(result.status,status);
    assert.equal(result.routing.buildId,before.snapshot.manifest.buildId);
  }
  mkdirSync("move",{recursive:true});
  for(const [name,value] of Object.entries({source,order,input})) writeFileSync("move/"+name+".json",JSON.stringify(value));
  writeFileSync("move.pem",trust.publicKey);
  for(const revoked of [[],[move.moveId]]){
    writeFileSync("owners.json",JSON.stringify({owners,revoked}));
    for(const command of ["review","rollout"]){
      const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js",command,
        "move/source.json","move/order.json","move/input.json"],{encoding:"utf8",env:{...process.env,
        MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:"runner",MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/move.pem",
        MENSOR_OWNERS_FILE:process.cwd()+"/owners.json"}});
      assert.equal(cli.status,revoked.length?1:0,cli.stdout+cli.stderr);
      if(command==="review") assert.equal(JSON.parse(cli.stdout).routing.generation,revoked.length?1:2);
      else assert.equal(JSON.parse(cli.stdout).rollout.ready,!revoked.length);
    }
  }
});

test("names never revive retired identities or authorize a wire collision",async()=>{
  const source=structuredClone(order);
  source.generation=2;
  const a=source.features[0].actions[0];
  a.fields[0].name="amount";
  const renamed=await buildRevision(source,order);
  assert.equal(renamed.moves.rows[0].fields[0].wire,null);
  assert.equal(renamed.moves.rows[0].status,"review");
  const external=structuredClone(order);
  Object.assign(external.features[0].actions[0],{kind:"external",formId:null,fields:[]});
  const held=await buildRevision({...external,generation:2},external);
  assert.deepEqual(held.rollout.forward,[]);
  assert.ok(held.rollout.manual.length);
  const externalReview=await reviewRelease({...external,generation:2},external,{environment:"ci",evidence:{}},
    {environment:"ci",observer:"runner",publicKey:"unused"});
  assert.equal(externalReview.status,"hold");
  assert.equal(externalReview.rollout.ready,false);
  const renamedEdit=structuredClone(mixed);
  renamedEdit.generation=2;
  renamedEdit.features[0].actions[1].fields[0].name="amount";
  assert.equal((await buildRevision(renamedEdit,mixed)).moves.rows[0].status,"manual");
  assert.deepEqual(renamed.moves.created,[]);
  source.retired=[post.persistentId,post.formId,"quantity"];
  a.persistentId="act_00000003";
  a.formId="replacement";
  a.fields[0].id="count";
  const replaced=await buildRevision(source,order);
  assert.deepEqual(replaced.moves,{created:[a.persistentId],retired:[post.persistentId],rows:[]});
  await assert.rejects(buildRevision({...order,generation:3},source),/Retired identity/);
  const base=structuredClone(order);
  base.features[0].actions[0].fields.push({...post.fields[0],id:"extra",name:"extraQty",wire:"f18"});
  const swapped=structuredClone(base);
  swapped.generation=2;
  const fields=swapped.features[0].actions[0].fields;
  fields[0].wire="f18";
  fields[1].wire="f17";
  assert.equal((await buildRevision(swapped,base)).moves.rows[0].status,"conflict");
});
