import {rehearseRecovery,rehearseRecoveryDetailed,rehearseRecoveryFollowUp} from "@0disoft/mensor-reference-runtime/rehearsal";
import {sqliteHistory} from "@0disoft/mensor-reference-runtime/history";
import {runCli} from "@0disoft/mensor-cli";
import {buildFieldImpact,createProjectAnalyzer} from "@0disoft/mensor-compiler";
import {createProviderDeployment} from "@0disoft/mensor-reference-runtime/providers";
import {observeProviders,observeProvidersWithin,reviewDeployment} from "@0disoft/mensor-compiler";
import {branchReceipts,createSuccessionRuntime,operationId,sqliteClaims} from "@0disoft/mensor-reference-runtime";
import {prepareQueueTransfer} from "@0disoft/mensor-reference-runtime/handoff";
import {createRolloutRuntime} from "@0disoft/mensor-reference-runtime/rollout";
import assert from "node:assert/strict";
import {test} from "node:test";
import {deflateRawSync} from "node:zlib";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,readdirSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {Ajv} from "ajv";
import {reconcileBranches,selectRouting,ownerMessage,preflightMigration,migrateReviewed,collectObservation,collectObservationWithin} from "@0disoft/mensor-compiler";
import {decode,defineForm,memoryStore as legacyStore,initialize,current,snapshot,pauseWrites,resumeWrites} from "@0disoft/typehtml/v4";
import {releaseInfo,compileManifest,compileAction,renderForm} from "@0disoft/mensor-contract";
import {analyzeProject,parseProject,buildRevision,buildImpact,reviewRelease} from "@0disoft/mensor-compiler";
import {createReferenceRuntime,memoryStore,sqliteStore} from "@0disoft/mensor-reference-runtime";
import {hash,reviewEditTransition,collectRecoveryEvidence,applyPatch} from "@0disoft/typehtml/v4";
const legacy=JSON.parse(readFileSync("release-3.9.fixture.json","utf8"));
const published319=JSON.parse(readFileSync("release-3.19.fixture.json","utf8"));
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
  for(const name of ["cli","compiler","contract","reference-runtime"]){
    const pkg=JSON.parse(readFileSync("node_modules/@0disoft/mensor-"+name+"/package.json","utf8"));
    assert.equal(pkg.version,revision.marker.compiler);
    assert.deepEqual(pkg.mensor,releaseInfo);
  }
  assert.equal(revision.marker.compiler,releaseInfo.compiler);
  assert.equal(revision.marker.context.policy,releaseInfo.policy);
  assert.equal(revision.marker.codec,releaseInfo.codec);
  assert.equal(analysis.snapshot.manifest.producer,releaseInfo.producer);
  assert.equal(analysis.snapshot.manifest.actions[0].transport.codec,releaseInfo.codec);
  assert.equal(JSON.parse(readFileSync("node_modules/@0disoft/typehtml/package.json","utf8")).version,releaseInfo.typehtml);
});

const installedCli="node_modules/@0disoft/mensor-cli/bin.js";
test("installed CLI version matches its release marker",async()=>{
  const revision=await buildRevision({...order,generation:2},order);
  const version=spawnSync(process.execPath,[installedCli,"--version"],{encoding:"utf8"});
  assert.equal(version.status,0,version.stderr);
  assert.equal(version.stdout.trim(),revision.marker.compiler);
});

test("installed CLI reports missing review trust",()=>{
  const missingTrust=spawnSync(process.execPath,[installedCli,"review","order.json","order.json","legacy.json"],
    {encoding:"utf8",env:{...process.env,MENSOR_OBSERVER:"",MENSOR_PROVIDERS_FILE:""}});
  assert.equal(missingTrust.status,3);
  assert.match(JSON.parse(missingTrust.stdout).detail,/MENSOR_OBSERVER/);
});

test("installed CLI accepts current input and rejects legacy input",async()=>{
  const analysis=await analyzeProject(order);
  const run=(...argv)=>spawnSync(process.execPath,[installedCli,...argv],{encoding:"utf8"});
  const check=run("check","order.json");
  assert.equal(check.status,0,check.stderr+check.stdout);
  assert.deepEqual(JSON.parse(check.stdout),analysis.report);
  writeFileSync("legacy.json",'{"version":2}');
  assert.equal(run("check","legacy.json").status,3);
});

test("CLI output failures propagate once without a second input diagnostic",async()=>{
  const failure=new Error("output unavailable");
  const candidate="output-candidate.json";
  writeFileSync(candidate,JSON.stringify({...order,generation:order.generation+1}));
  for(const args of [["check","order.json"],["explain","check","order.json"],
    ["expansion",candidate,"order.json","--csv"]]){
    const writes=[];
    await assert.rejects(runCli(args,text=>{
      writes.push(text);
      if(writes.length===1) throw failure;
    },assert.fail),error=>error===failure);
    assert.equal(writes.length,1);
    if(args.includes("--csv")) assert.match(writes[0],/^consumer,/);
    else assert.equal(JSON.parse(writes[0]).status,"passed");
  }
  await assert.rejects(runCli(["check","order.json"],async()=>{throw failure;},assert.fail),error=>error===failure);
});

test("explain separates input, contract and trust failures without echoing sensitive inputs",async()=>{
  const token="private_form_value_9204";
  const path="private-file-9204.json";
  const write=value=>writeFileSync(path,value);
  async function invoke(...args){
    let stdout="",stderr="";
    const status=await runCli(args,text=>{stdout+=text;},text=>{stderr+=text;});
    assert.equal(stderr,"");
    return {status,stdout,body:JSON.parse(stdout)};
  }
  async function explain(command,args,status,code,location){
    const result=await invoke("explain",command,...args);
    assert.equal(result.status,status);
    assert.equal(result.body.exitCode,status);
    assert.equal(result.body.approved,false);
    assert.equal(result.body.status,["passed","blocked","hold","error"][status]);
    assert.equal(result.body.code,code);
    assert.equal(result.body.location,location);
    assert.match(result.body.next,/^mensor /);
    assert.ok(result.body.detail.length>10);
    for(const secret of [token,path,process.cwd(),JSON.stringify(process.cwd()).slice(1,-1)])
      assert.ok(!result.stdout.includes(secret));
  }
  assert.deepEqual((await invoke("diagnose","compile","order.json")).body.actions,[]);
  const legacyError=detail=>JSON.stringify({schemaVersion:5,status:"error",approved:false,code:"input.invalid",detail},null,2)+"\n";
  write('{"value":"'+token+'"');
  const malformed=await invoke("diagnose","review",path,"missing.json","secret.json");
  assert.equal(malformed.status,3);
  assert.deepEqual(malformed.body.actions.map(a=>[a.code,a.location]),[["input.json","PROJECT"]]);
  for(const secret of [path,token,"missing.json","secret.json"]) assert.ok(!malformed.stdout.includes(secret));
  await explain("check",[path],3,"input.json","PROJECT");
  assert.equal((await invoke("check",path)).stdout,legacyError("Check v3 schema, input files, owner and provider registries, trusted observation and proof bindings."));
  write(" ".repeat(1048577));
  await explain("compile",[path],3,"input.size","PROJECT");
  assert.equal((await invoke("compile",path)).stdout,legacyError("Input exceeds the 1 MiB CLI limit. Use the compiler API for larger reviews."));
  const valid=JSON.stringify(order);
  write(valid.padEnd(1048576));
  await explain("check",[path],0,"checks.passed","PROJECT");
  write(JSON.stringify({version:2,secret:token}));
  await explain("release",["order.json",path],3,"contract.invalid","BASELINE");
  await explain("check",["does-not-exist.json"],3,"input.unreadable","PROJECT");
  const invalid=structuredClone(order);
  const field=invalid.features[0].actions[0].fields[0];
  delete field.wire;
  write(JSON.stringify(invalid));
  const missing=await invoke("explain","check",path);
  assert.equal(missing.body.pointer,"/features/0/actions/0/fields/0/wire");
  assert.equal((await invoke("check",path)).stdout,legacyError("Invalid Mensor project v3 at /features/0/actions/0/fields/0"));
  field[token]=token;
  write(JSON.stringify(invalid));
  await explain("check",[path],3,"contract.invalid","PROJECT");
  const external=structuredClone(order);
  Object.assign(external.features[0].actions[0],{kind:"external",formId:null,fields:[]});
  write(JSON.stringify(external));
  await explain("check",[path],2,"contract.manual","PROJECT");
  const bin=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","explain","check",path],{encoding:"utf8"});
  assert.equal(bin.status,2,bin.stderr);
  assert.deepEqual(JSON.parse(bin.stdout),(await invoke("explain","check",path)).body);
  assert.equal((await invoke("check",path)).stdout,JSON.stringify((await analyzeProject(external)).report,null,2)+"\n");
  await explain("compile",["order.json"],0,"checks.passed","PROJECT");
  const manual=structuredClone(mixed);
  for(const action of manual.features[0].actions.reverse())
    Object.assign(action,{kind:"external",scope:null,formId:null,fields:[]});
  write(JSON.stringify(manual));
  const grouped=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","diagnose","check",path],{encoding:"utf8"});
  assert.equal(grouped.status,2,grouped.stdout+grouped.stderr);
  assert.equal(grouped.stderr,"");
  assert.deepEqual(JSON.parse(grouped.stdout).actions.map(a=>[a.code,a.actionIds]),[
    ["contract.manual",[post.persistentId,edit.persistentId]]
  ]);
});

async function diagnosticRun(mode,args,env,expected){
  const settings={MENSOR_PROVIDERS_FILE:"",MENSOR_OWNERS_FILE:"",...env};
  const previous=Object.keys(settings).map(key=>[key,process.env[key]]);
  const proc={stdout:"",stderr:""};
  try{
    Object.assign(process.env,settings);
    proc.status=await runCli([mode,...args],s=>{proc.stdout+=s;},s=>{proc.stderr+=s;});
  }finally{
    for(const [key,value] of previous){
      if(value===undefined) delete process.env[key];
      else process.env[key]=value;
    }
  }
  assert.equal(proc.status,expected,proc.stderr+proc.stdout);
  assert.equal(proc.stderr,"");
  const body=JSON.parse(proc.stdout);
  assert.equal(body.exitCode,expected);
  assert.equal(body.approved,false);
  for(const secret of [JSON.stringify(process.cwd()).slice(1,-1),"BEGIN PUBLIC KEY","private-file-9204","invalid-key-value","orderForm"])
    assert.ok(!proc.stdout.includes(secret));
  return body;
}

async function explainReview(args,env,expected,code,location){
  const body=await diagnosticRun("explain",args,env,expected);
  assert.equal(body.code,code);
  assert.equal(body.location,location);
  assert.equal(body.next,"mensor "+args[0]+" PROJECT BASELINE EVIDENCE");
}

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

test("prototype-named wire keys render only submitted values in static, GET and 422 forms",async()=>{
  for(const wire of ["toString","valueOf","hasOwnProperty"]){
    const project=structuredClone(order);
    project.features[0].actions[0].fields[0].wire=wire;
    const {report,snapshot}=await analyzeProject(project);
    assert.equal(report.status,"passed");
    const empty='name="'+wire+'" value=""';
    assert.ok(snapshot.templates[post.persistentId].includes(empty));
    const app=await createReferenceRuntime({...options,manifest:snapshot.manifest});
    const path=app.manifest.actions[0].transport.action;
    const page=await app.fetch(new Request(origin+path));
    assert.equal(page.status,200);
    assert.ok((await page.text()).includes(empty));
    const send=suffix=>app.fetch(make(path,"_bc_csrf=test-token"+suffix));
    const missing=await send("");
    assert.equal(missing.status,422);
    assert.ok((await missing.text()).includes(empty));
    const invalid=await send("&"+wire+"=0");
    assert.equal(invalid.status,422);
    assert.ok((await invalid.text()).includes('name="'+wire+'" value="0"'));
    assert.equal((await send("&"+wire+"=4")).status,303);
  }
});

test("concurrent POSTs keep each authenticated principal and CSRF token together",async()=>{
  const manifest=await compileManifest(order);
  const path=manifest.actions[0].transport.action;
  const session={principal:"",csrf:""};
  const app=await createReferenceRuntime({...options,manifest,authenticate:request=>{
    session.principal=request.headers.get("x-test-user");
    session.csrf="token-"+session.principal;
    return session;
  },handlers:{"buy@1":ctx=>"/receipt/"+ctx.principal}});
  const send=user=>{
    const request=make(path,"_bc_csrf=token-"+user+"&f17=4");
    request.headers.set("x-test-user",user);
    return app.fetch(request);
  };
  const responses=await Promise.all([send("alice"),send("bob")]);
  assert.deepEqual(responses.map(r=>[r.status,r.headers.get("location")]),[[303,"/receipt/alice"],[303,"/receipt/bob"]]);
});

test("local Unicode receipt paths survive the 303 response",async()=>{
  const manifest=await compileManifest(order);
  const path=manifest.actions[0].transport.action;
  const location="/영수증/%2F?name=café#완료";
  const app=await createReferenceRuntime({...options,manifest,handlers:{"buy@1":()=>location}});
  const response=await submit(app,path,"4");
  assert.equal(response.status,303);
  assert.equal(response.headers.get("location"),new URL(location,origin).href.slice(origin.length));
});

test("cancelled requests stop before authentication or abandon a stalled session",async()=>{
  const manifest=await compileManifest(order),path=manifest.actions[0].transport.action;
  for(const method of ["GET","POST"]){
    let calls=0,writes=0,finish;
    const app=await createReferenceRuntime({...options,manifest,
      authenticate:()=>{calls++;return new Promise(resolve=>{finish=resolve;});},
      handlers:{"buy@1":()=>{writes++;return "/receipt";}}});
    const controller=new AbortController(),reason=new Error("disconnected");
    const request=()=>new Request(method==="GET"?origin+path:make(path,"_bc_csrf=test-token&f17=3"),
      {signal:controller.signal});
    const pending=app.fetch(request());
    assert.equal(calls,1);
    controller.abort(reason);
    await assert.rejects(pending,error=>error===reason);
    await assert.rejects(app.fetch(request()),error=>error===reason);
    assert.equal(calls,1);
    finish({principal:"user",csrf:"test-token"});
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(writes,0);
  }
});

test("fragmented POSTs preserve split UTF-8 and enforce the byte limit before dispatch",async()=>{
  const project=structuredClone(order);
  const action=project.features[0].actions[0];
  action.maxBytes=1024;
  action.fields[0]={...action.fields[0],type:"string",max:1024};
  const manifest=await compileManifest(project);
  const path=manifest.actions[0].transport.action;
  const seen=[];
  const app=await createReferenceRuntime({...options,manifest,
    handlers:{"buy@1":ctx=>{seen.push(ctx.input.qty);return "/done";}}});
  const prefix="_bc_csrf=test-token&f17=";
  const encoder=new TextEncoder();
  const value="한"+"x".repeat(action.maxBytes-encoder.encode(prefix+"한").length);
  const bytes=encoder.encode(prefix+value);
  assert.equal(bytes.length,action.maxBytes);
  for(const extra of [false,true]){
    const body=new ReadableStream({start(controller){
      let start=0;
      for(const end of [1,prefix.length+1,38,61,127,260,530,bytes.length]){
        controller.enqueue(bytes.subarray(start,end));
        start=end;
      }
      if(extra) controller.enqueue(encoder.encode("!"));
      controller.close();
    }});
    const request=new Request(origin+path,{method:"POST",headers:make(path,"").headers,body,duplex:"half"});
    assert.equal((await app.fetch(request)).status,extra?413:303);
    assert.equal(request.body.locked,false);
    assert.deepEqual(seen,[value]);
  }
});

test("aborting a stalled POST cancels the reader before dispatch",async()=>{
  const manifest=await compileManifest(order);
  const path=manifest.actions[0].transport.action;
  let guards=0,cancelled=false;
  const app=await createReferenceRuntime({...options,manifest,guards:{"member@1":()=>{guards++;return true;}}});
  const controller=new AbortController();
  const body=new ReadableStream({
    pull(){controller.abort();},
    cancel(){cancelled=true;}
  },{highWaterMark:0});
  const request=new Request(origin+path,{method:"POST",headers:make(path,"").headers,
    body,duplex:"half",signal:controller.signal});
  await assert.rejects(app.fetch(request),{name:"AbortError"});
  assert.equal(cancelled,true);
  assert.equal(request.body.locked,false);
  assert.equal(guards,0);
});

test("compiled form and plan keep the same action when the caller reuses its input",async()=>{
  const action=structuredClone(post);
  const first=compileAction(action,1);
  action.path="/new";
  action.fields[0].wire="f18";
  const second=compileAction(action,1);
  const [original,updated]=await Promise.all([first,second]);
  assert.deepEqual(original.entry,await entry(post));
  assert.deepEqual(updated.entry,await entry(action));
  action.fields[0].wire="f19";
  for(const [compiled,wire] of [[original,"f17"],[updated,"f18"]]){
    assert.match(renderForm(compiled.entry,"csrf"),new RegExp('name="'+wire+'"'));
    assert.equal(decode(compiled.plan,[{key:wire,value:"3"}]).value.qty,3);
    assert.equal((await compileAction(compiled.entry.action,1)).plan.digest,compiled.plan.digest);
  }
});

test("concurrent runtime initialization isolates reused registrations",async()=>{
  const manifest=await compileManifest(order);
  const path=manifest.actions[0].transport.action;
  const config={...options,manifest,guards:{...options.guards},validators:{...options.validators},
    handlers:{"buy@1":()=>"/first"}};
  const first=createReferenceRuntime(config);
  config.handlers["buy@1"]=()=>"/second";
  const second=createReferenceRuntime(config);
  config.validators["stock@1"]=()=>false;
  const invalid=createReferenceRuntime(config);
  config.guards["member@1"]=()=>false;
  const denied=createReferenceRuntime(config);
  config.authenticate=()=>null;
  const responses=await Promise.all([first,second,invalid,denied].map(async app=>submit(await app,path,"3")));
  assert.deepEqual(responses.map(r=>[r.status,r.headers.get("location")]),
    [[303,"/first"],[303,"/second"],[422,null],[403,null]]);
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

async function recoveryProof(revision){
  const {marker,after}=revision;
  const {context}=marker;
  const build=context.current,environment="ci",evidence={};
  const app=await createReferenceRuntime({...options,store:memoryStore(),manifest:after.snapshot.manifest});
  for(const {action:a} of after.snapshot.manifest.actions){
    const {graph,plan}=await compileAction(a,after.snapshot.manifest.project.generation);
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
  const observation=await collectObservation(revision,environment,"runner",evidence,120000,async(stage,target,buildId)=>{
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
  return {observation,environment,evidence,app,previousApp};
}

test("3.9 release bytes stay readable while the current compiler binds a new release",async()=>{
  const {marker,releaseId}=await buildRevision({...order,generation:2},order);
  const schema=JSON.parse(readFileSync("node_modules/@0disoft/mensor-contract/schemas/release-v2.schema.json","utf8"));
  const validate=new Ajv({strict:true}).compile(schema);
  assert.equal(validate(legacy.marker),true);
  assert.equal(validate(published319.marker),true);
  assert.equal(published319.marker.compiler,"3.19.0");
  assert.equal(published319.releaseId,await hash(published319.marker));
  assert.deepEqual(marker,{...published319.marker,compiler:releaseInfo.compiler});
  assert.notEqual(releaseId,published319.releaseId);
  assert.equal(validate(marker),true);
  const compilers=schema.properties.compiler.enum;
  assert.equal(new Set(compilers).size,compilers.length);
  const supported=Array.from({length:30},(_,minor)=>"3."+minor+".0");
  supported.push("3.29.1");
  assert.deepEqual(compilers,supported);
  for(const compiler of supported){
    const minor=Number(compiler.split(".")[1]);
    for(let policy=0;policy<=9;policy++){
      const context={...marker.context,policy:"mensor-3."+policy+".0"};
      assert.equal(validate({...marker,compiler,context}),policy===Math.min(minor,9),compiler+" / "+context.policy);
    }
  }
  assert.equal(validate({...marker,compiler:"3.19.1"}),false);
  assert.equal(validate({...marker,compiler:"3.29.2"}),false);
  assert.equal(legacy.releaseId,await hash(legacy.marker));
  assert.deepEqual(marker,{...legacy.marker,compiler:releaseInfo.compiler});
  assert.notEqual(releaseId,legacy.releaseId);
  assert.equal(releaseId,await hash(marker));
  assert.equal(validate({...marker,compiler:"3.12.0"}),true);
  assert.equal(validate({...marker,compiler:"3.13.0"}),true);
  assert.equal(validate({...marker,compiler:"3.14.0"}),true);
  assert.equal(validate({...marker,compiler:"3.15.0"}),true);
  assert.equal(validate({...marker,compiler:"3.16.0"}),true);
  assert.equal(validate({...marker,compiler:"3.17.0"}),true);
  assert.equal(validate({...marker,compiler:"3.18.0"}),true);
  assert.equal(validate({...marker,compiler:"3.11.0"}),true);
  assert.equal(validate({...marker,compiler:"3.10.0"}),true);
  assert.equal(validate({...marker,compiler:"3.10.0",context:{...marker.context,policy:"mensor-3.8.0"}}),false);
  assert.equal(validate({...marker,compiler:"3.999.0"}),false);
  assert.equal(validate({...marker,context:{...marker.context,policy:"mensor-3.8.0"}}),false);
  assert.equal(validate({...marker,context:{...marker.context,policy:"mensor-"+marker.compiler}}),false);
  assert.equal(validate({...marker,codec:"typehtml-transport/999"}),false);
});

test("observation collection and signed review share the inclusive 24-hour limit",async()=>{
  const source={...order,generation:2};
  const revision=await buildRevision(source,order);
  const {environment,evidence}=await recoveryProof(revision);
  const keys=generateKeyPairSync("ed25519");
  const trust={environment,observer:"runner",publicKey:keys.publicKey.export({format:"pem",type:"spki"})};
  const day=24*60*60*1000;
  const stages=[];
  const observation=await collectObservation(revision,environment,"runner",evidence,day,async stage=>{
    stages.push(stage);
    return "passed";
  });
  assert.deepEqual(stages,["registration","forward","rollback"]);
  assert.equal(observation.expiresAt-observation.issuedAt,day);
  for(const ttl of [0,day+1]){
    await assert.rejects(collectObservation(revision,environment,"runner",evidence,ttl,assert.fail),/Invalid observation lifetime/);
  }
  const review=async record=>reviewRelease(source,order,{environment,evidence,observation:record,
    signature:sign(null,Buffer.from(await hash(record)),keys.privateKey).toString("base64")},trust);
  assert.equal((await review(observation)).status,"checks-passed");
  const stale=await review({...observation,expiresAt:observation.expiresAt+1});
  assert.equal(stale.status,"hold");
  assert.deepEqual(stale.reasons,["stale-observation"]);
});

test("trusted forward and rollback observations, edit replay and negative gates",async()=>{
  const keys=generateKeyPairSync("ed25519");
  const trust={environment:"ci",observer:"runner",publicKey:keys.publicKey.export({format:"pem",type:"spki"})};
  const multi=structuredClone(mixed);
  multi.features[0].actions[1].fields.push({id:"note",name:"note",wire:"f18",type:"string",required:false});
  for(const baseline of [order,mixed,multi]){
    const source={...baseline,generation:2};
    const revision=await buildRevision(source,baseline);
    const {after}=revision;
    const {observation,environment,evidence,app,previousApp}=await recoveryProof(revision);
    const {results}=observation;
    const signed=async o=>({environment,evidence,observation:o,signature:sign(null,Buffer.from(await hash(o)),keys.privateKey).toString("base64")});
    const check=async o=>reviewRelease(source,baseline,await signed(o),trust);
    const pass=await check(observation);
    if(baseline===order){
      const prior=await signed({...observation,releaseId:legacy.releaseId});
      for(const historical of [prior,await signed({...observation,releaseId:published319.releaseId})]){
        const rejected=await reviewRelease(source,baseline,historical,trust);
        assert.equal(rejected.status,"hold");
        assert.ok(rejected.reasons.includes("foreign-observation"));
        await assert.rejects(reviewRelease(source,baseline,{...historical,observation},trust),/signature/);
      }
      const scope=scopeFor(order);
      const cached=createProjectAnalyzer("incremental");
      const approved=await signed(observation);
      const shadow=createProjectAnalyzer();
      await shadow.review(source,baseline,approved,trust,scope);
      const compared=await shadow.review(source,baseline,approved,trust,scope);
      assert.equal(compared.stats.equivalent,true);
      assert.deepEqual(compared.stats.templateHits,[post.persistentId]);
      assert.deepEqual(compared.review,pass);
      const foreign=await shadow.review(source,baseline,approved,trust,{...scope,environment:"other"});
      assert.equal(foreign.stats.after.reused.length,0);
      assert.deepEqual(foreign.stats.templateHits,[]);
      assert.deepEqual((await cached.review(source,baseline,approved,trust,scope)).review,pass);
      const warm=await cached.review(source,baseline,approved,trust,scope);
      assert.deepEqual(warm.review,pass);
      assert.deepEqual(warm.stats.templateHits,[post.persistentId]);
      const failed=await signed({...observation,results:results.map(row=>({...row,registration:"failed"}))});
      const blocked=await cached.review(source,baseline,failed,trust,scope);
      assert.deepEqual(blocked.review,await reviewRelease(source,baseline,failed,trust));
      assert.equal(blocked.review.status,"blocked");
      assert.deepEqual(blocked.stats.templateHits,[post.persistentId]);
      const expired=await signed({...observation,expiresAt:Date.now()-1});
      assert.equal((await cached.review(source,baseline,expired,trust,scope)).review.status,"hold");
      const forged=structuredClone(approved);
      forged.observation.results[0].registration="manual";
      await assert.rejects(cached.review(source,baseline,forged,trust,scope),/signature/);
      const auto=createProjectAnalyzer("auto");
      await auto.review(source,baseline,approved,trust,scope);
      const underway=auto.review(source,baseline,approved,trust,scope);
      auto.clear();
      await underway;
      const fresh=await auto.review(source,baseline,approved,trust,scope);
      assert.equal(fresh.stats.before.fallback,"cold");
      assert.equal(fresh.stats.after.fallback,"cold");
      assert.deepEqual(fresh.stats.templateHits,[]);
      const hit=await auto.review(source,baseline,approved,trust,scope);
      assert.deepEqual(hit.review,pass);
      assert.deepEqual(hit.stats.templateHits,[post.persistentId]);
      await assert.rejects(auto.review(source,baseline,forged,trust,scope),/signature/);
      assert.equal((await auto.review(source,baseline,approved,trust,scope)).stats.after.fallback,"cold");
      assert.equal((await cached.review(source,baseline,approved,trust,scope)).stats.after.fallback,"cold");
      const different=structuredClone(approved);
      different.evidence[post.persistentId].evidence[0].html="<form></form>";
      await assert.rejects(cached.review(source,baseline,different,trust,scope),/template/);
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
      const args=["review","project/source.json","project/baseline.json","project/review.json"];
      const env={MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:trust.observer,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/observer.pem"};
      await explainReview(args,env,0,"checks.passed","PROJECT");
      const combined=await signed({...observation,expiresAt:Date.now()-1});
      combined.evidence={};
      writeFileSync("project/variant.json",JSON.stringify(combined));
      const variants=["providers",args[1],args[2],"project/variant.json"];
      await explainReview(variants,env,2,"observation.stale","EVIDENCE");
      const diagnosis=await diagnosticRun("diagnose",variants,env,2);
      assert.deepEqual(diagnosis.actions.map(a=>[a.code,a.location,a.actionIds]),[
        ["observation.stale","EVIDENCE",[]],
        ["trust.providerMissing","MENSOR_PROVIDERS_FILE",[]],
        ["observation.coverage","EVIDENCE",[post.persistentId]]
      ]);
      for(const action of diagnosis.actions){
        assert.equal(action.next,"mensor providers PROJECT BASELINE EVIDENCE");
        assert.ok(action.detail.length>10);
      }
      assert.ok(!JSON.stringify(diagnosis).includes(combined.signature));
      const unset=await diagnosticRun("diagnose",args,{MENSOR_OBSERVER:"",MENSOR_ENVIRONMENT:"",MENSOR_PUBLIC_KEY_FILE:""},3);
      assert.deepEqual(unset.actions.map(a=>a.location),["MENSOR_OBSERVER","MENSOR_ENVIRONMENT","MENSOR_PUBLIC_KEY_FILE"]);
      await explainReview(args,{...env,MENSOR_OBSERVER:""},3,"trust.missing","MENSOR_OBSERVER");
      await explainReview(args,{...env,MENSOR_PUBLIC_KEY_FILE:"observer.pem"},3,"trust.absolute","MENSOR_PUBLIC_KEY_FILE");
      writeFileSync("project/key.pem",trust.publicKey);
      await explainReview(args,{...env,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/project/key.pem"},3,"trust.internal","MENSOR_PUBLIC_KEY_FILE");
      writeFileSync("invalid.pem","invalid-key-value");
      await explainReview(args,{...env,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/invalid.pem"},3,"trust.key","MENSOR_PUBLIC_KEY_FILE");
      writeFileSync("invalid-registry.json","{}");
      for(const [name,code] of [["MENSOR_PROVIDERS_FILE","trust.providers"],["MENSOR_OWNERS_FILE","trust.owners"]])
        await explainReview(args,{...env,[name]:process.cwd()+"/invalid-registry.json"},3,code,name);
      await explainReview(["rollout",...args.slice(1)],env,2,"rollout.gap","EVIDENCE");
      await explainReview(["providers",...args.slice(1)],env,2,"trust.providerMissing","MENSOR_PROVIDERS_FILE");
      const changes=[
        [prior,2,"observation.foreign"],
        [{...prior,observation},3,"observation.signature"],
        [await signed({...observation,expiresAt:Date.now()-1}),2,"observation.stale"],
        [await signed({...observation,results:results.map(r=>({...r,rollback:"failed"}))}),1,"review.blocked"]
      ];
      for(const [review,status,code] of changes){
        writeFileSync("project/variant.json",JSON.stringify(review));
        await explainReview([...args.slice(0,3),"project/variant.json"],env,status,code,"EVIDENCE");
      }

    }
    assert.equal(pass.status,"checks-passed",JSON.stringify(pass.reasons));
    const preview=await buildImpact(source,baseline,{input:await signed(observation),trust});
    assert.equal(preview.reviewId,pass.reviewId);
    assert.equal(preview.status,"hold");
    if(baseline!==order){
      const draft=preview.features[0].groups[0].actions[1];
      assert.equal(draft.editDraft,"recovery-checked");
      assert.equal(draft.rollbackDraft,"unverified");
    }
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
      for(const [index,receipt] of [first.receipt,last.receipt].entries()){
        const pending=transfer.pending[index];
        assert.deepEqual(receipt,pending.receipt);
        assert.deepEqual(receipt,refreshed.pending[index].receipt);
        assert.equal(receipt.commit,index+1);
        assert.equal(receipt.digest,await hash(pending.edit));
        assert.equal(receipt.documentId,"multiple");
        assert.equal(receipt.epoch,"epoch");
      }
      assert.deepEqual(structuredClone((await newDocs.read("multiple")).data.entries),[{key:"f17",value:"4"},{key:"f18",value:"memo"}]);
      writeFileSync("multi.json",JSON.stringify({manifest:after.snapshot.manifest,transfer,refreshed,first:first.receipt,last:last.receipt}));
    }
    if(baseline===mixed){
      const providers=await registryFor(revision);
      const registered=await buildRevision(source,baseline,providers);
      assert.equal(registered.providers.policy.routes.filter(r=>r.role==="writer").length,2);
      const observed=await observeProviders(registered.providers,["orders"],async row=>[row]);
      const trustedProviders={...trust,providers};
      const payload=await signed({...observation,releaseId:registered.releaseId,providers:observed});
      const decision=await reviewDeployment(source,baseline,payload,trustedProviders);
      assert.equal(decision.status,"checks-passed",decision.reasons.join(","));
      const separateWriters=structuredClone(providers);
      separateWriters.bindings.find(b=>b.role==="writer"&&b.side==="current").storage="separate";
      const incompatible=await buildRevision(source,baseline,separateWriters);
      assert.ok(incompatible.providers.policy.issues.includes("unshared-writer-boundary"));
      assert.notEqual(incompatible.releaseId,registered.releaseId);
      assert.notEqual((await reviewDeployment(source,baseline,payload,{...trust,providers:separateWriters})).status,"checks-passed");
      const oldDocs=previousApp.documents(edit.persistentId),newDocs=app.documents(edit.persistentId);
      for(const binding of separateWriters.bindings) if(binding.role==="writer") binding.provider="sameWriter";
      const splitStore=await buildRevision(source,baseline,separateWriters);
      assert.ok(splitStore.providers.policy.issues.includes("unshared-writer-boundary"));
      const from=await oldDocs.initialize("offline","epoch",initial);
      const target=await newDocs.initialize("offline","epoch",initial);
      const draft=oldDocs.draft(from,"unsent",intent);
      const original=JSON.stringify(draft);
      const proof=await signed(observation);
      const prepare=(item,doc=target)=>prepareQueueTransfer(source,baseline,proof,trust,item,doc,"user");
      const invalid=oldDocs.draft(from,"invalid",[{...intent[0],change:{...intent[0].change,values:["51"]}}]);
      assert.deepEqual(await prepare(invalid),{status:"hold",reason:"invalid-destination-values"});
      assert.equal((await newDocs.read("offline")).data.commit,0);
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
      writeFileSync("offline.json",JSON.stringify({transfer,replacement:await prepare(second),manifest:after.snapshot.manifest}));
      const editSession=createProjectAnalyzer("incremental");
      await editSession.review(source,baseline,await signed(observation),trust,scopeFor(mixed));
      const config=evidence[edit.persistentId];
      config.recovery.evidence[0].commits=999;
      assert.equal((await check(observation)).status,"blocked");
      const replay=await editSession.review(source,baseline,await signed(observation),trust,scopeFor(mixed));
      assert.equal(replay.review.status,"blocked");
      assert.deepEqual(replay.stats.templateHits,[post.persistentId]);
    }
  }
});

async function legacyInput(definition){
  const graph=await defineForm(definition);
  const build="before",analysisId="analyzed";
  const plans=Object.values(graph.plans);
  const actions=plans.map((plan,i)=>({actionId:plan.id,persistentId:"act_0000000"+(i+1),
    actionDigest:plan.digest,path:plan.url,method:"POST",reasons:plan.documentScope?["edit-patch"]:[]}));
  const {guard,handler,validator,atomicGroup,provider}=post;
  return {definition,
    link:{format:"mensor-typehtml/1",formId:definition.id,build,contractDigest:graph.digest,actions},
    report:{schemaVersion:4,status:"passed",analysisId,actions:actions.map(({persistentId,path})=>({persistentId,path,state:"verified"}))},
    reviewed:{build,analysisId,generation:1,feature:"orders",retired:[],
      bindings:actions.map(({persistentId,actionId})=>({persistentId,guard,handler,validator,atomicGroup,provider,actionId,
        fieldIds:{f17:"quantity"}}))}};
}
const singlePost={format:"typehtml-form/5",id:"orderForm",retired:[],
  fields:{f17:{name:"qty",type:"integer",minimum:1,maximum:50,required:true}},
  actions:{save:{executionVersion:"1",path:"/orders",output:"opaque"}}};
const singleEdit={...singlePost,actions:{save:{...singlePost.actions.save,patch:true,requestKey:true,documentScope:"saved"}}};

test("migrate-check matches API reports without issuing routes or changing files",async()=>{
  const shared=await legacyInput({...singlePost,actions:{save:singlePost.actions.save,
    preview:{...singlePost.actions.save,path:"/preview"}}});
  const missing=await legacyInput(singleEdit);
  missing.reviewed.bindings[0].fieldIds={};
  const stale=await legacyInput(singlePost);
  stale.link.actions[0].actionDigest="stale";
  stale.link.build="older";
  const unsupported=await legacyInput({...singlePost,actions:{save:{...singlePost.actions.save,requestKey:true}}});
  const dir=mkdtempSync("migration-check-");
  const file=dir+"/input.json";
  for(const [input,exit] of [[await legacyInput(singlePost),0],[await legacyInput(singleEdit),0],
    [shared,2],[missing,2],[stale,2],[unsupported,1]]){
    const json=JSON.stringify(input);
    writeFileSync(file,json);
    const expected=await preflightMigration(input);
    let stdout="",stderr="";
    const status=await runCli(["migrate-check",file],s=>stdout+=s,s=>stderr+=s);
    assert.equal(status,exit,stdout+stderr);
    assert.equal(stderr,"");
    assert.deepEqual(JSON.parse(stdout),expected);
    assert.equal(expected.approved,false);
    assert.ok(!("project" in expected)&&!("routes" in expected));
    if(input===shared){
      assert.equal(expected.ownership.length,2);
      const bin=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","migrate-check",file],{encoding:"utf8"});
      assert.equal(bin.status,2,bin.stderr);
      assert.equal(bin.stdout,stdout);
      const summary=await diagnosticRun("diagnose",["migrate-check",file],{},2);
      assert.deepEqual(summary.actions.map(a=>[a.code,a.location,a.actionIds,a.next]),[
        ["migration.review","INPUT",["act_00000001","act_00000002"],"mensor migrate-check INPUT"]
      ]);
    }
    assert.equal(readFileSync(file,"utf8"),json);
    assert.deepEqual(readdirSync(dir),["input.json"]);
  }
});

test("migrate-check rejects malformed input before a decision and keeps input values private",async()=>{
  const input=await legacyInput(singlePost);
  const file="migration-private.json";
  input.reviewed.bindings[0].provider={private:"hidden-value"};
  for(const [raw,code] of [
    [JSON.stringify(input),"migration.invalid"],[JSON.stringify({...input,report:null}),"migration.invalid"],
    ['{"definition":1,"definition":2}',"input.json"],[" ".repeat(1048577),"input.size"]
  ]){
    writeFileSync(file,raw);
    const result=await diagnosticRun("explain",["migrate-check",file],{},3);
    assert.equal(result.code,code);
    assert.equal(result.location,"INPUT");
    assert.equal(result.next,"mensor migrate-check INPUT");
    let stdout="",stderr="";
    assert.equal(await runCli(["migrate-check",file],s=>stdout+=s,s=>stderr+=s),3);
    assert.equal(stderr,"");
    const error=JSON.parse(stdout);
    assert.equal(error.approved,false);
    assert.equal(error.code,"input.invalid");
    assert.ok(!JSON.stringify([result,error]).includes("hidden-value"));
  }
});

test("preflight preserves 3.11 POST and edit outputs without returning a draft",async()=>{
  for(const [def,kind,digest] of [
    [singlePost,"post","25ce26a2ca0acd67514256a14a1307f2d30820da046c92bce734f743d0722749"],
    [singleEdit,"edit","577322c29b9d4ccfb517c04af053a15dedf0d6fe348bf48a199a3a5e53a79476"]
  ]){
    const input=await legacyInput(def);
    const original=structuredClone(input);
    const report=await preflightMigration(input);
    assert.equal(report.status,"eligible");
    assert.equal(report.approved,false);
    assert.equal(report.actions[0].kind,kind);
    assert.equal(report.actions[0].status,"eligible");
    assert.equal(report.actions[0].fields[0].status,"eligible");
    assert.equal(report.actions[0].fields[0].fieldId,"quantity");
    assert.deepEqual(report.ownership,[]);
    assert.ok(Object.isFrozen(report.actions[0].fields));
    assert.equal(Object.isFrozen(input.reviewed.bindings),false);
    assert.deepEqual(input,original);
    assert.ok(!("project" in report)&&!("routes" in report));
    const draft=await migrateReviewed(input);
    assert.equal(draft.status,"manual");
    assert.equal(draft.approved,false);
    assert.equal(await hash(draft),digest);
  }
});

async function refused(input,status){
  const report=await preflightMigration(input);
  assert.equal(report.status,status);
  assert.equal(report.approved,false);
  assert.ok(!("project" in report)&&!("routes" in report));
  await assert.rejects(migrateReviewed(input),TypeError);
  return report;
}

test("migration requires real build and analysis identifiers and reads a single input snapshot",async()=>{
  for(const blank of ["","  ",undefined]){
    const input=await legacyInput(singlePost);
    input.link.build=input.reviewed.build=blank;
    input.report.analysisId=input.reviewed.analysisId=blank;
    const report=await refused(input,"review-required");
    assert.deepEqual(report.review,["build-mismatch","report-mismatch"]);
  }
  const input=await legacyInput(singleEdit);
  const draft=migrateReviewed(input),preview=preflightMigration(input);
  input.link.actions[0].path="/changed";
  input.reviewed.bindings[0].provider="different";
  assert.equal((await preview).status,"eligible");
  assert.deepEqual(await draft,await migrateReviewed(await legacyInput(singleEdit)));
});

test("TypeHTML export metadata must agree with the compiled form before migration",async()=>{
  for(const definition of [singlePost,singleEdit]){
    const input=await legacyInput(definition);
    const row=input.link.actions[0];
    input.link.source="typehtml-manifest/3";
    row.fields=[{wireName:"f17",logicalName:"qty",type:"integer",required:true}];
    assert.equal((await preflightMigration(input)).status,"eligible");
    row.fields[0].required=false;
    assert.ok((await refused(input,"review-required")).actions[0].review.includes("link-fields-mismatch"));
    const staleFields=row.fields;
    row.fields=Array(1);
    assert.ok((await refused(input,"review-required")).actions[0].review.includes("link-fields-mismatch"));
    row.fields=staleFields;
    row.fields[0].required=true;
    row.reasons=definition===singlePost?["edit-patch"]:[];
    assert.ok((await refused(input,"review-required")).actions[0].review.includes("link-mismatch"));
  }
  const stale=await legacyInput(singlePost);
  stale.link.source="typehtml-manifest/2";
  assert.ok((await refused(stale,"review-required")).review.includes("manifest-mismatch"));
});

test("preflight lists every shared action and awaits ownership without splitting",async()=>{
  const input=await legacyInput({...singlePost,actions:{save:singlePost.actions.save,
    preview:{...singlePost.actions.save,path:"/preview"}}});
  const report=await refused(input,"review-required");
  assert.deepEqual(report.review,["shared-ownership"]);
  assert.deepEqual(report.ownership.map(row=>row.actionId).sort(),["preview","save"]);
  for(const row of report.ownership){
    const binding=input.reviewed.bindings.find(b=>b.actionId===row.actionId);
    assert.deepEqual(row,{actionId:binding.actionId,persistentId:binding.persistentId,
      feature:"orders",provider:binding.provider,atomicGroup:binding.atomicGroup});
  }
  assert.ok(report.actions.every(row=>row.review.includes("shared-ownership")));
  const removed=input.reviewed.bindings.pop();
  const partial=await refused(input,"review-required");
  const missing=partial.actions.find(row=>row.actionId===removed.actionId);
  assert.ok(missing.review.includes("missing-binding"));
  assert.equal(missing.persistentId,null);
  assert.equal(partial.ownership.length,2);
  input.reviewed.bindings.push({...input.reviewed.bindings[0]});
  const ambiguous=await refused(input,"review-required");
  assert.ok(ambiguous.actions.some(a=>a.review.includes("duplicate-binding")));
  assert.ok(ambiguous.ownership.every(row=>row.provider===null));
});

test("preflight retains independent blockers across the form, actions and fields",async()=>{
  const input=await legacyInput({...singlePost,fields:{...singlePost.fields,
    file:{name:"upload",type:"file",required:true}},
    actions:{save:{...singlePost.actions.save,multipart:{}}}});
  input.reviewed.build="different";
  input.report.actions[0].state="manual";
  const report=await refused(input,"unsupported");
  assert.deepEqual(report.review,["build-mismatch"]);
  const row=report.actions[0];
  assert.ok(row.unsupported.includes("multipart"));
  assert.ok(row.review.includes("unverified-action"));
  assert.equal(row.fields.find(f=>f.wire==="f17").status,"eligible");
  const file=row.fields.find(f=>f.wire==="file");
  assert.equal(file.status,"unsupported");
  assert.ok(file.unsupported.includes("field-type"));
  assert.deepEqual(file.review,["missing-field-id"]);
});

test("preflight rejects stale links, missing IDs, ambiguous proofs and invalid target identities",async()=>{
  const input=await legacyInput(singleEdit);
  const binding=input.reviewed.bindings[0];
  binding.fieldIds={other:"quantity"};
  const row=(await refused(input,"review-required")).actions[0];
  assert.deepEqual(row.fields[0].review,["missing-field-id"]);
  assert.deepEqual(row.extraMappings,["other"]);
  assert.equal(row.fields[0].fieldId,null);
  binding.fieldIds={f17:"quantity"};
  input.reviewed.build="another";
  assert.ok((await refused(input,"review-required")).review.includes("build-mismatch"));
  input.reviewed.build=input.link.build;
  input.report.actions.push({...input.report.actions[0]});
  assert.ok((await refused(input,"review-required")).actions[0].review.includes("unverified-action"));
  input.report.actions.pop();
  binding.fieldIds.f17=input.reviewed.feature;
  const invalidTarget=await refused(input,"review-required");
  assert.ok(invalidTarget.review.includes("target-validation"));
  assert.equal(invalidTarget.actions[0].status,"review-required");
  binding.fieldIds.f17="quantity";
  input.link.actions[0].method="GET";
  assert.ok((await refused(input,"review-required")).actions[0].review.includes("link-mismatch"));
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
  for(const id of ["unchanged","changed","uncertain"]){
    await initialize(old,plan,snapshot(plan,{documentId:id,epoch:"epoch"},initial));
    await assert.rejects(docs.importPaused(old,plan,id,(await current(old,plan,id)).version));
    await pauseWrites(old,plan,id);
    const paused=await current(old,plan,id);
    const saved=await docs.importPaused(old,plan,id,paused.version);
    assert.deepEqual(saved.data.entries,paused.snapshot.entries);
    if(id==="uncertain"){
      const pending=docs.draft(saved,"interrupted",intent);
      await assert.rejects(docs.commit(pending.edit,"user",async()=>{throw new Error("lost");},async()=>true),/lost/);
      assert.ok((await docs.read(id)).pending);
      await assert.rejects(docs.fenceForRollback(id,saved.legacy.digest),/reconciliation/);
      assert.equal((await current(old,plan,id)).writer,"paused");
    }else if(id==="unchanged"){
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
  const cachedMove=createProjectAnalyzer("incremental");
  const moveScope=scopeFor(source);
  assert.deepEqual((await cachedMove.review(source,order,input,trust,moveScope)).review,pass);
  const revoked=await cachedMove.review(source,order,input,{...trust,revoked:[move.moveId]},moveScope);
  assert.equal(revoked.review.status,"blocked");
  assert.deepEqual(revoked.stats.templateHits,[id]);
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
  const stalled=await createRolloutRuntime(source,order,input,trust,{...settings,authenticate:()=>new Promise(()=>{})});
  const disconnect=new AbortController();
  const waiting=stalled.fetch(new Request(origin+oldPath,{signal:disconnect.signal}));
  assert.throws(()=>stalled.advance("canary"),/busy/);
  disconnect.abort();
  await assert.rejects(waiting,{name:"AbortError"});
  stalled.advance("canary");
  assert.equal(stalled.phase,"canary");
  for(const cross of [[],[{action:id,oldToNew:"failed",newToOld:"passed"}],[{action:id,oldToNew:"passed",newToOld:"manual"}]]){
    const obs={...observation,cross};
    const patch={observation:obs,signature:sign(null,Buffer.from(await hash(obs)),keys.privateKey).toString("base64")};
    const decision=await review(patch);
    assert.equal(decision.rollout.ready,false);
    const impact=await buildImpact(source,order,{input:{...input,...patch},trust});
    assert.deepEqual(impact.gaps,decision.rollout.gaps);
    assert.equal(impact.features[0].groups[0].actions[0].rollbackPost,"unverified");
    assert.equal(impact.status,decision.status==="blocked"?"blocked":"hold");
    if(cross[0]?.oldToNew==="failed") assert.equal(decision.status,"blocked");
    await assert.rejects(start({...input,...patch}),/verified POST matrix/);
  }
  await assert.rejects(start({...input,approvals:[]}),/verified POST matrix/);
  const startup=start();
  const previousHandlers=settings.previous.handlers;
  settings.previous.handlers={};
  const live=await startup;
  settings.previous.handlers=previousHandlers;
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
    for(const command of ["review","rollout","impact"]){
      const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js",command,
        "move/source.json","move/order.json","move/input.json"],{encoding:"utf8",env:{...process.env,
        MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:"runner",MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/move.pem",
        MENSOR_OWNERS_FILE:process.cwd()+"/owners.json"}});
      assert.equal(cli.status,revoked.length?1:0,cli.stdout+cli.stderr);
      if(command==="review") assert.equal(JSON.parse(cli.stdout).routing.generation,revoked.length?1:2);
      else if(command==="impact"){
        const report=JSON.parse(cli.stdout),row=report.features[0].groups[0].actions[0];
        assert.equal(report.approved,false);
        assert.equal("routing" in report,false);
        assert.equal(row.move.moveId,move.moveId);
        assert.equal(row.existingTabPost,revoked.length?"unverified":"map-by-id");
        assert.equal(row.rollbackPost,row.existingTabPost);
        if(!revoked.length) assert.equal(report.reviewId,pass.reviewId);
      }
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
  const retired=Array.from({length:4096-source.retired.length},(_,i)=>"retired"+i);
  const previous={...order,retired};
  const candidate={...source,retired:[...retired].reverse().concat(source.retired)};
  const full=await buildRevision(candidate,previous);
  assert.deepEqual(full.moves,replaced.moves);
  assert.deepEqual(full.after.snapshot.manifest.project.retired,candidate.retired);
  await assert.rejects(buildRevision({...candidate,retired:candidate.retired.slice(1)},previous),
    new RegExp("Retired identity omitted: "+retired.at(-1)+"$"));
  await assert.rejects(buildRevision({...candidate,retired:candidate.retired.slice(0,-1)},previous),
    /Unreviewed identity loss or reuse: quantity$/);
  await assert.rejects(buildRevision({...order,generation:3},source),/Retired identity/);
  const base=structuredClone(order);
  base.features[0].actions[0].fields.push({...post.fields[0],id:"extra",name:"extraQty",wire:"f18"});
  const swapped=structuredClone(base);
  swapped.generation=2;
  const fields=swapped.features[0].actions[0].fields;
  fields[0].wire="f18";
  fields[1].wire="f17";
  assert.equal((await buildRevision(swapped,base)).moves.rows[0].status,"conflict");
  writeFileSync("swapped.json",JSON.stringify(swapped));
  writeFileSync("original.json",JSON.stringify(base));
  const diagnostic=await diagnosticRun("diagnose",["impact","swapped.json","original.json"],{},2);
  assert.deepEqual(diagnostic.actions.map(a=>[a.code,a.actionIds]),[
    ["impact.unverified",[]],["contract.conflict",[post.persistentId]]
  ]);
});

const postEdit=(request,lookup=false)=>new URLSearchParams({_bc_csrf:"test-token",_bc_request:request.patch.batchId,
  _bc_patch:JSON.stringify(request),...(lookup?{_bc_receipt:"lookup"}:{})}).toString();
const provider=async(generation,name)=>{
  const project=structuredClone(mixed);
  project.generation=generation;
  project.features[0].actions[1].provider=name;
  return compileManifest(project);
};
const actionPath=manifest=>manifest.actions.find(e=>e.action.persistentId===edit.persistentId).transport.action;
const database=async file=>process.versions.bun?new (await import("bun:sqlite")).Database(file):
  new (await import("node:sqlite")).DatabaseSync(file);

test("cancelled guards stop POST validation and receipt authorization",async()=>{
  const manifest=await compileManifest(mixed);
  const store=memoryStore();
  const docs=(await createReferenceRuntime({...options,manifest,store})).documents(edit.persistentId);
  const head=await docs.initialize("cancel","epoch",initial);
  const change=docs.draft(head,"once",intent).edit;
  assert.equal((await docs.commit(change,"user",async()=>true)).status,200);
  const calls=[];
  for(const request of [make(manifest.actions.find(e=>e.action.kind==="post").transport.action,"_bc_csrf=test-token&f17=3"),
    make(actionPath(manifest),postEdit(change,true)),make(actionPath(manifest),postEdit(change))]){
    const controller=new AbortController(),reason=new Error("disconnected");
    const app=await createReferenceRuntime({...options,manifest,store,
      guards:{"member@1":async()=>{controller.abort(reason);return true;}},
      validators:{"stock@1":()=>{calls.push("validator");return true;}},
      receipts:{mode:"replay",authorize:()=>{calls.push("authorize");return true;}}});
    await assert.rejects(app.fetch(new Request(request,{signal:controller.signal})),error=>error===reason);
  }
  assert.deepEqual(calls,[]);
});

test("late edit completion and cleanup cannot overwrite a replacement writer",async()=>{
  const db=await database(":memory:");
  try{
    const prior=await provider(1,"shop"),next=await provider(2,"warehouse");
    for(const store of [memoryStore(),sqliteStore(db)]){
      const start=manifest=>createReferenceRuntime({...options,manifest,store});
      const old=(await start(prior)).documents(edit.persistentId);
      const current=(await start(next)).documents(edit.persistentId);
      for(const accepted of [true,false]){
        const id=accepted?"lateSave":"lateCleanup";
        const head=await old.initialize(id,"epoch",initial);
        const stale=old.draft(head,"stale",intent).edit;
        let saved;
        const result=await old.commit(stale,"user",async()=>{
          const paused=await old.pauseWriter(id);
          assert.deepEqual(paused.interrupted,{actor:"user",batch:"stale",digest:await hash(stale)});
          const adopted=await current.adoptWriter(id,prior,paused.digest,paused.interrupted.digest);
          const fresh=current.draft(adopted,"fresh",[{...intent[0],change:{...intent[0].change,values:["7"]}}]).edit;
          assert.equal((await current.commit(fresh,"user",async()=>true)).status,200);
          saved=await current.read(id);
          return accepted;
        },async()=>true);
        assert.equal(result.status,409);
        const final=await current.read(id);
        assert.deepEqual(final,saved);
        assert.equal(final.generation,2);
        assert.equal(final.data.commit,1);
        assert.equal(final.data.entries[0].value,"7");
        assert.deepEqual(final.receipts.map(r=>r.batch),["fresh"]);
        assert.equal(final.pending,undefined);
      }
    }
  }finally{db.close();}
});

test("preflight failure reports a reservation cleanup conflict without undoing a writer pause",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await provider(1,"shop");
    for(const store of [memoryStore(),sqliteStore(db)]){
      const failure=new Error("guard unavailable");
      let paused,writes=0;
      const app=await createReferenceRuntime({...options,manifest,store,receipts:{mode:"replay",authorize:()=>true},
        guards:{"member@1":async()=>{paused=await docs.pauseWriter("ticket");throw failure;}},
        handlers:{...options.handlers,"edit@1":()=>{writes++;return true;}}});
      const docs=app.documents(edit.persistentId);
      const head=await docs.initialize("ticket","epoch",initial);
      const change=docs.draft(head,"once",intent).edit;
      const send=()=>app.fetch(make(actionPath(manifest),postEdit(change)));
      await assert.rejects(send(),error=>{
        assert.ok(error instanceof AggregateError);
        assert.equal(error.cause,failure);
        assert.equal(error.errors.length,2);
        assert.equal(error.errors[0],failure);
        assert.match(error.errors[1].message,/reservation cleanup conflict/i);
        return true;
      });
      assert.deepEqual(paused.interrupted,{actor:"user",batch:"once",digest:await hash(change)});
      assert.equal((await send()).status,409);
      assert.deepEqual(await docs.pauseWriter("ticket"),paused);
      assert.equal(writes,0);
    }
  }finally{db.close();}
});

test("SQLite reservation cleanup failure preserves both causes and blocks replay",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await provider(1,"shop"),store=sqliteStore(db);
    const failure=new Error("guard unavailable");
    let checks=0,writes=0;
    const app=await createReferenceRuntime({...options,manifest,store,receipts:{mode:"replay",authorize:()=>true},
      guards:{"member@1":async()=>{if(++checks===1) throw failure;return true;}},
      handlers:{...options.handlers,"edit@1":()=>{writes++;return true;}}});
    const docs=app.documents(edit.persistentId);
    await docs.initialize("ticket","epoch",initial);
    const head=await docs.read("ticket");
    const change=docs.draft(head,"once",intent).edit;
    const send=()=>app.fetch(make(actionPath(manifest),postEdit(change)));
    db.exec("CREATE TRIGGER fail_cleanup BEFORE UPDATE ON mensor_documents_v1 WHEN OLD.revision=1 BEGIN SELECT RAISE(ABORT,'cleanup unavailable'); END");
    await assert.rejects(send(),error=>{
      assert.ok(error instanceof AggregateError);
      assert.equal(error.cause,failure);
      assert.equal(error.errors.length,2);
      assert.equal(error.errors[0],failure);
      assert.match(error.errors[1].message,/cleanup unavailable/);
      return true;
    });
    db.exec("DROP TRIGGER fail_cleanup");
    const reserved=await docs.read("ticket");
    assert.deepEqual(reserved.pending,{actor:"user",batch:"once",digest:await hash(change)});
    assert.deepEqual(reserved.data,head.data);
    assert.deepEqual(reserved.receipts,[]);
    assert.equal((await send()).status,409);
    assert.equal(checks,1);
    assert.equal(writes,0);
    assert.deepEqual(await docs.read("ticket"),reserved);
  }finally{db.close();}
});

test("replay releases failed checks but fences uncertain handler executions",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await provider(1,"shop");
    for(const store of [memoryStore(),sqliteStore(db)]){
      for(const stage of ["guard","validator","abort","handler"]){
        const failure=new Error(stage);
        const controller=new AbortController();
        let offline=true,writes=0;
        const app=await createReferenceRuntime({...options,manifest,store,receipts:{mode:"replay",authorize:()=>true},
          guards:{"member@1":async()=>{
            if(offline&&stage==="guard") throw failure;
            if(offline&&stage==="abort") controller.abort(failure);
            return true;
          }},
          validators:{"stock@1":async()=>{if(offline&&stage==="validator") throw failure;return true;}},
          handlers:{...options.handlers,"edit@1":()=>{writes++;if(offline) throw failure;return true;}}});
        const docs=app.documents(edit.persistentId);
        const head=await docs.initialize(stage,"epoch",initial);
        const change=docs.draft(head,"once",intent).edit;
        const send=()=>app.fetch(new Request(make(actionPath(manifest),postEdit(change)),
          offline?{signal:controller.signal}:{}));
        await assert.rejects(send(),error=>error===failure);
        const saved=await docs.read(stage);
        assert.equal(saved.data.commit,0);
        assert.deepEqual(saved.receipts,[]);
        assert.equal(!!saved.pending,stage==="handler");
        assert.equal(writes,stage==="handler"?1:0);
        offline=false;
        assert.equal((await send()).status,stage==="handler"?409:200);
        assert.equal(writes,1);
        assert.equal((await docs.read(stage)).data.commit,stage==="handler"?0:1);
      }
    }
  }finally{db.close();}
});

test("receipt conflicts isolate caller metadata across documents and runtimes",async()=>{
  const manifest=await compileManifest(mixed);
  const open=async id=>{
    const app=await createReferenceRuntime({...options,manifest,store:memoryStore()});
    const docs=app.documents(edit.persistentId);
    const base=await docs.initialize(id,"epoch",initial);
    const change=docs.draft(base,"once",intent).edit;
    return ()=>docs.lookup(change,"user",async()=>true);
  };
  const left=await open("first"),right=await open("second");
  const first=await left();
  assert.deepEqual(first,{status:409});
  Object.assign(first,{requestId:"first"});
  const second=await right();
  assert.deepEqual(second,{status:409});
});

test("SQLite reuses frozen receipt snapshots but rechecks changed bytes after authorization",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await provider(1,"shop"),store=sqliteStore(db);
    const app=await createReferenceRuntime({...options,manifest,store});
    const docs=app.documents(edit.persistentId);
    const head=await docs.initialize("ticket","epoch",initial);
    const change=docs.draft(head,"once",intent).edit;
    assert.equal((await docs.commit(change,"user",async()=>true)).status,200);
    const saved=await docs.read("ticket");
    assert.equal(await docs.read("ticket"),saved);
    assert.ok(Object.isFrozen(saved.receipts[0].fields));
    assert.equal((await docs.lookup(change,"user",async()=>false)).status,403);
    const corrupted=structuredClone(saved);
    corrupted.receipts[0].actor="other";
    const update=db.prepare("UPDATE mensor_documents_v1 SET data=? WHERE id=?");
    const address=JSON.stringify(["saved","ticket"]);
    await assert.rejects(docs.lookup(change,"user",async()=>{
      update.run(JSON.stringify(corrupted),address);
      return true;
    }),error=>error.status===409);
    await assert.rejects(docs.read("ticket"),error=>error.status===409);
    update.run(JSON.stringify(saved),address);
    assert.deepEqual((await docs.lookup(change,"user",async()=>true)).receipt,saved.receipts[0]);
  }finally{db.close();}
});

test("read-only receipt access, replay, revocation and writer A to B to A",async()=>{
  const db=await database(":memory:");
  try{
    for(const backing of [memoryStore(),sqliteStore(db)]){
      let actor="user",allowed=true,canRead=true,executions=0,loads=0;
      const store={...backing,load(key){loads++;return backing.load(key);}};
      const start=(manifest,mode="replay")=>createReferenceRuntime({...options,manifest,store,
        authenticate:()=>({principal:actor,csrf:"test-token"}),guards:{"member@1":()=>allowed},
        receipts:{mode,authorize:ctx=>canRead&&ctx.documentId==="ticket"&&ctx.epoch==="epoch"},
        handlers:{...options.handlers,"edit@1":()=>{executions++;return true;}}});
      const a=await start(await provider(1,"shop"));
      const docs=a.documents(edit.persistentId);
      const base=await docs.initialize("ticket","epoch",initial);
      const change=docs.draft(base,"once",intent).edit;
      const submit=(app,payload=change,lookup=false)=>app.fetch(make(actionPath(app.manifest),postEdit(payload,lookup)));
      const readOnly=await start(a.manifest,"lookup");
      assert.equal((await submit(readOnly,change,true)).status,409);
      assert.equal((await docs.read("ticket")).revision,0);
      const raced=await Promise.all([submit(a),submit(a)]);
      assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
      const receipt=await raced.find(r=>r.status===200).json();
      assert.equal(executions,1);
      loads=0;
      assert.deepEqual(await (await submit(a)).json(),receipt);
      assert.equal(loads,2,"replay reads the document once and rechecks its revision after authorization");
      assert.equal(executions,1);
      assert.deepEqual(await (await submit(readOnly,change,true)).json(),receipt);
      assert.equal((await submit(readOnly)).status,409);
      const altered=structuredClone(change);
      altered.patch.changes[0].change.values=["5"];
      assert.equal((await submit(a,altered)).status,409);
      const wrongEpoch=structuredClone(change);
      wrongEpoch.patch.epoch="replacement";
      assert.equal((await submit(a,wrongEpoch)).status,409);
      actor="other";
      assert.equal((await submit(a)).status,409);
      actor="user";
      for(const lookup of [false,true]){
        allowed=false;
        const denied=await submit(a,change,lookup);
        assert.equal(denied.status,403);
        assert.equal(await denied.text(),"");
        allowed=true;
        canRead=false;
        assert.equal((await submit(a,change,lookup)).status,403);
        canRead=true;
      }
      let old=a;
      for(const [generation,name] of [[2,"warehouse"],[3,"shop"]]){
        const prior=old.documents(edit.persistentId);
        const paused=await prior.pauseWriter("ticket");
        assert.deepEqual(await prior.pauseWriter("ticket"),paused);
        const snapshot=await store.load(JSON.stringify(["saved","ticket"]));
        const branch=await branchReceipts(edit.persistentId,[snapshot]);
        assert.deepEqual(branch.receipts,[{operation:await operationId("user","once"),digest:receipt.digest}]);
        assert.equal(reconcileBranches([branch.action],[branch]),"passed");
        await assert.rejects(branchReceipts(edit.persistentId,[{...snapshot,pending:{digest:receipt.digest}}]));
        assert.equal((await submit(old)).status,409);
        const next=await start(await provider(generation,name));
        const writer=next.documents(edit.persistentId);
        await assert.rejects(writer.adoptWriter("ticket",old.manifest,"wrong"));
        const adopted=await writer.adoptWriter("ticket",old.manifest,paused.digest);
        assert.equal(adopted.generation,generation);
        assert.equal((await submit(old)).status,409);
        assert.deepEqual(await (await submit(next)).json(),receipt);
        const wrapped={...change,generation,planId:adopted.planId,patch:{...change.patch,contractDigest:adopted.planId}};
        assert.deepEqual(await (await submit(next,wrapped,true)).json(),receipt);
        assert.equal((await submit(next,altered)).status,409);
        assert.equal((await writer.read("ticket")).data.commit,1);
        assert.equal(executions,1);
        old=next;
      }
      const latest=old.documents(edit.persistentId);
      const doc=await latest.read("ticket");
      const next=latest.draft(doc,"two",[{...intent[0],opId:"new"}]).edit;
      assert.equal((await submit(old,next)).status,200);
      assert.deepEqual(await (await submit(old)).json(),receipt);
      assert.equal(executions,2);
      const saved=await latest.read("ticket");
      assert.equal(saved.receipts.length,2);
      const corrupted=structuredClone(saved);
      corrupted.receipts[0].actor="other";
      assert.equal(await store.exchange(JSON.stringify(["saved","ticket"]),saved,corrupted),true);
      actor="other";
      assert.equal((await submit(old)).status,409);
    }
  }finally{db.close();}
});

for(const point of ["before-save","after-save","before-response","after-response"]){
  test("SQLite process exit never repeats a confirmed edit: "+point,async()=>{
    const manifest=await provider(1,"shop"),path=actionPath(manifest);
    const file=(process.versions.bun?"bun":"node")+"-"+point+".sqlite";
    const initialDb=await database(file);
    const initialApp=await createReferenceRuntime({...options,manifest,store:sqliteStore(initialDb)});
    const docs=initialApp.documents(edit.persistentId);
    const state=await docs.initialize("ticket","epoch",initial);
    const request=docs.draft(state,"lost",intent).edit;
    const body=postEdit(request);
    initialDb.close();
    writeFileSync(file+".json",JSON.stringify({manifest,path,body}));
    const child=spawnSync(process.execPath,["crash.mjs",file,point],{encoding:"utf8",timeout:20000});
    assert.equal(child.status,71,point+child.stderr);
    const db=await database(file);
    try{
      let executions=0;
      const start=manifest=>createReferenceRuntime({...options,manifest,store:sqliteStore(db),
        receipts:{mode:"replay",authorize:()=>true},handlers:{...options.handlers,"edit@1":()=>{executions++;return true;}}});
      const app=await start(manifest);
      const writer=app.documents(edit.persistentId);
      const res=await app.fetch(make(path,body));
      assert.equal(executions,0);
      if(point==="before-save"){
        assert.equal(res.status,409);
        assert.equal((await writer.read("ticket")).data.commit,0);
        const paused=await writer.pauseWriter("ticket");
        const next=await start(await provider(2,"shop"));
        const other=next.documents(edit.persistentId);
        await assert.rejects(other.adoptWriter("ticket",manifest,paused.digest));
        const restored=await other.adoptWriter("ticket",manifest,paused.digest,paused.interrupted.digest);
        assert.equal(restored.data.commit,0);
        assert.equal((await next.fetch(make(path,body))).status,409);
      }else{
        assert.equal(res.status,200);
        const saved=await writer.read("ticket");
        assert.equal(saved.data.commit,1);
        assert.equal(saved.receipts.length,1);
        assert.deepEqual(await res.json(),saved.receipts[0]);
      }
    }finally{db.close();}
  });
}

function successor(id,wire,name,sources){
  return {...post,persistentId:id,name,formId:name+"Form",path:"/"+name,handler:name+"@1",
    fields:[{...post.fields[0],id:name+"Field",wire,name}],
    predecessors:sources.map(([a])=>a.persistentId),
    inheritance:sources.map(([a,intent])=>({from:a.persistentId,intent,fields:[{from:a.fields[0].id,to:name+"Field"}]}))};
}
function replaceActions(base,actions){
  const retired=[...base.retired,...base.features[0].actions.flatMap(a=>[a.persistentId,a.formId,...a.fields.map(f=>f.id)])];
  return {...base,generation:base.generation+1,retired,features:[{...base.features[0],actions}]};
}
const save=successor("act_00000021","f21","save",[[post,"draft"]]);
const final=successor("act_00000022","f22","final",[[post,"publish"]]);
const split=replaceActions(order,[save,final]);
const joined=successor("act_00000023","f23","purchase",[[save,"continue"],[final,"continue"]]);
const merge=replaceActions(split,[joined]);

test("field impact isolates numeric and length ranges in each direction without authorizing drafts",async()=>{
  const baseline=structuredClone(mixed);
  const draft=baseline.features[0].actions[1].fields[0];
  Object.assign(draft,{type:"string",required:false,min:1,max:8});
  const current=structuredClone(baseline);
  current.generation++;
  const [buy,editAction]=current.features[0].actions;
  buy.fields[0].max=20;
  Object.assign(editAction.fields[0],{required:true,min:3,max:10});
  const original=JSON.stringify([current,baseline]);
  const impact=await buildImpact(current,baseline);
  const report=await buildFieldImpact(current,baseline);
  assert.equal(report.releaseId,impact.releaseId);
  assert.equal(report.approved,false);
  assert.ok(Object.isFrozen(report.actions[0].fields[0].forward.excluded));
  const [qty,text]=report.actions.map(a=>a.fields[0]);
  assert.deepEqual(qty.changes,["max"]);
  assert.deepEqual(qty.forward,{reasons:["range"],excluded:[{min:21,max:50}]});
  assert.deepEqual(qty.rollback,{reasons:[],excluded:[]});
  assert.deepEqual(text.changes,["required","min","max"]);
  assert.deepEqual(text.forward,{reasons:["required","range"],excluded:[{min:1,max:2}]});
  assert.deepEqual(text.rollback,{reasons:["range"],excluded:[{min:9,max:10}]});
  assert.equal(JSON.stringify([current,baseline]),original);
  assert.deepEqual(await buildImpact(current,baseline),impact);
  assert.equal(impact.features[0].groups[0].actions[1].editDraft,"unverified");
  buy.fields[0].min=20;
  const point=(await buildFieldImpact(current,baseline)).actions[0].fields[0];
  assert.deepEqual(point.forward.excluded,[{min:1,max:19},{min:21,max:50}]);
  Object.assign(buy.fields[0],{min:51,max:60});
  const disjoint=(await buildFieldImpact(current,baseline)).actions[0].fields[0];
  assert.deepEqual(disjoint.forward.excluded,[{min:1,max:50}]);
  assert.deepEqual(disjoint.rollback.excluded,[{min:51,max:60}]);
});

test("field impact never infers identity from reused names or swapped wires",async()=>{
  const baseline=structuredClone(order);
  baseline.features[0].actions[0].fields.push({...post.fields[0],id:"other",name:"extra",wire:"f18"});
  const current=structuredClone(baseline);
  current.generation++;
  const [one,two]=current.features[0].actions[0].fields;
  one.wire="f18";
  two.wire="f17";
  one.name="newQty";
  two.type="string";
  const swapped=(await buildFieldImpact(current,baseline)).actions[0].fields;
  assert.deepEqual(swapped.map(row=>row.changes),[["name","wire"],["wire","type"]]);
  for(const row of swapped){
    assert.equal(row.before.id,row.after.id);
    for(const direction of [row.forward,row.rollback]){
      assert.ok(direction.reasons.includes("wire-conflict"));
      assert.deepEqual(direction.excluded,[]);
    }
  }
  for(const direction of [swapped[1].forward,swapped[1].rollback]) assert.ok(direction.reasons.includes("type"));
  const replacement=structuredClone(order);
  replacement.generation++;
  replacement.features[0].actions[0].fields[0].id="newQuantity";
  await assert.rejects(buildFieldImpact(replacement,order),/Unreviewed identity/);
  replacement.retired=["quantity"];
  const [removed,added]=(await buildFieldImpact(replacement,order)).actions[0].fields;
  assert.equal(removed.after,null);
  assert.equal(added.before,null);
  assert.deepEqual(removed.forward.reasons,["removed","wire-conflict"]);
  assert.deepEqual(added.rollback.reasons,["removed","wire-conflict"]);
  assert.deepEqual(removed.rollback.reasons,["required"]);
  assert.deepEqual(added.forward.reasons,["required"]);
});

test("field impact follows only explicit split and merge bindings in either direction",async()=>{
  for(const [current,baseline] of [[split,order],[merge,split]]){
    const report=await buildFieldImpact(current,baseline);
    const {succession}=await buildRevision(current,baseline);
    assert.equal(report.actions.length,2);
    assert.equal(report.approved,false);
    for(const edge of succession.edges){
      const action=report.actions.find(a=>a.before===edge.source&&a.after===edge.id);
      assert.equal(action.mapping,"declared");
      assert.equal(action.intent,edge.intent);
      assert.deepEqual(action.fields.map(f=>({from:f.before.id,to:f.after.id})),edge.fields);
      assert.deepEqual(action.fields[0].forward.reasons,["name","wire"]);
      assert.deepEqual(action.fields[0].rollback.reasons,["name","wire"]);
    }
    const unknown=structuredClone(current);
    delete unknown.features[0].actions[0].inheritance;
    const unresolved=(await buildFieldImpact(unknown,baseline)).actions[0];
    assert.equal(unresolved.mapping,"unverified");
    for(const field of unresolved.fields){
      assert.ok(!field.before||!field.after);
      assert.deepEqual(field.changes,["unmapped"]);
      assert.deepEqual(field.forward.reasons,["unverified"]);
      assert.deepEqual(field.rollback.reasons,["unverified"]);
    }
  }
});

test("impact traces split, merge, deletion and incompatible POST without treating static plans as proof",async()=>{
  for(const [source,base] of [[split,order],[merge,split]]){
    const original=JSON.stringify([source,base]);
    const revision=await buildRevision(source,base);
    const report=await buildImpact(source,base);
    assert.equal(report.releaseId,revision.releaseId);
    assert.equal(report.approved,false);
    assert.equal(report.status,"hold");
    assert.equal(report.dualRollback,"unavailable");
    const rows=report.features[0].groups[0].actions;
    assert.equal(rows.length,3);
    assert.ok(rows.some(r=>r.change===(source===split?"split":"merge")));
    for(const edge of revision.succession.edges){
      const from=rows.find(r=>r.action===edge.source),to=rows.find(r=>r.action===edge.id);
      assert.equal(from.existingTabPost,"unverified");
      assert.equal(to.rollbackPost,"unverified");
      assert.ok(from.targets.some(t=>t.moveId===edge.moveId&&t.intent===edge.intent));
      assert.ok(to.sources.some(t=>t.moveId===edge.moveId&&t.source===edge.source));
      assert.deepEqual(to.matrix,revision.rollout.matrix.find(r=>r.action===edge.id));
    }
    assert.equal(JSON.stringify([source,base]),original);
  }
  const removed=structuredClone(split);
  removed.generation++;
  removed.features[0].actions.pop();
  removed.retired.push(final.persistentId,final.formId,final.fields[0].id);
  const deletion=await buildImpact(removed,split);
  const retired=deletion.features[0].groups[0].actions.find(a=>a.action===final.persistentId);
  assert.equal(retired.change,"deleted");
  assert.equal(retired.existingTabPost,"unavailable");
  assert.equal(retired.before.form,final.formId);
  assert.equal(retired.after,null);
  const changed=structuredClone(mixed);
  changed.generation++;
  changed.features[0].actions[0].fields[0].max++;
  writeFileSync("impact-current.json",JSON.stringify(changed));
  writeFileSync("impact-base.json",JSON.stringify(mixed));
  for(const prefix of [[],["explain"]]){
    let output="";
    assert.equal(await runCli([...prefix,"impact","impact-current.json","impact-base.json"],s=>output+=s,assert.fail),2);
    const body=JSON.parse(output);
    assert.equal(body.approved,false);
    if(prefix.length){
      assert.equal(body.code,"impact.unverified");
      assert.equal(body.next,"mensor impact PROJECT BASELINE EVIDENCE");
      continue;
    }
    const [tab,draft]=body.features[0].groups[0].actions;
    assert.equal(tab.existingTabPost,"reenter");
    assert.equal(tab.rollbackPost,"reenter");
    assert.equal(draft.existingTabPost,"not-applicable");
    assert.equal(draft.editDraft,"unverified");
    assert.equal(body.reviewId,null);
  }
});

test("succession rejects cycles, reused identities and ambiguous field ownership before execution",async()=>{
  const duplicate=structuredClone(split);
  duplicate.features[0].actions[1].inheritance[0].intent="draft";
  const ambiguous=await buildRevision(duplicate,order);
  assert.equal(ambiguous.succession.complete,false);
  assert.ok(ambiguous.succession.issues.some(reason=>reason.endsWith("ambiguous-intent")));
  const stolen=structuredClone(split);
  stolen.features[0].actions[0].inheritance[0].fields[0].from="unowned";
  assert.equal((await buildRevision(stolen,order)).succession.complete,false);
  const reused=structuredClone(merge);
  reused.features[0].actions[0].persistentId=post.persistentId;
  await assert.rejects(buildRevision(reused,split),/retired/);
  const cycle=structuredClone(split);
  for(const [i,a] of cycle.features[0].actions.entries()){
    const parent=cycle.features[0].actions[1-i].persistentId;
    a.predecessors=[parent];a.inheritance[0].from=parent;
  }
  await assert.rejects(buildRevision(cycle,order),/cyclic/);
  const unrelated=structuredClone(merge);
  unrelated.features[0].actions[0].predecessors=[];
  delete unrelated.features[0].actions[0].inheritance;
  assert.equal((await buildRevision(unrelated,split)).succession.complete,false);
});

test("signed split and rejoin deliver once, reconcile both histories and preserve the original routes",async()=>{
  const keys=generateKeyPairSync("ed25519"),owner=generateKeyPairSync("ed25519");
  const pem=pair=>pair.publicKey.export({format:"pem",type:"spki"});
  const environment="ci",observer="runner";
  const trust={environment,observer,publicKey:pem(keys),
    owners:[{feature:"orders",provider:"shop",owner:"lead",publicKey:pem(owner)}]};
  const db=await database(":memory:");
  try{
    const claim=sqliteClaims(db);
    const calls=[];
    let decision,allowed=true;
    const regs=project=>({guards:{"member@1":()=>true},validators:{"stock@1":()=>true},
      handlers:Object.fromEntries(project.features[0].actions.map(a=>[a.handler,ctx=>{
        assert.equal(ctx.action,a.persistentId);
        calls.push([ctx.action,ctx.input[a.fields[0].name]]);
        return "/receipt/"+ctx.input[a.fields[0].name];
      }]))});
    for(const [baseline,source] of [[order,split],[split,merge]]){
      const rev=await buildRevision(source,baseline);
      assert.equal(rev.succession.complete,true);
      assert.equal(rev.succession.edges.length,2);
      const before=rev.before.snapshot.manifest,after=rev.after.snapshot.manifest;
      const previous=regs(baseline),current=regs(source);
      current.guards["member@1"]=()=>allowed;
      const config={origin,authenticate:options.authenticate,previous,current,claim,identify:()=>decision};
      const old=await createReferenceRuntime({...options,...previous,manifest:before});
      const next=await createReferenceRuntime({...options,...current,manifest:after});
      const evidence={},build=after.buildId;
      for(const entry of after.actions){
        const {action:a,graphId:contract,planId:actionDigest}=entry,action=a.persistentId;
        evidence[action]={format:"typehtml-verify/8",build,environment,drafts:[],extensions:{},
          evidence:[{format:"typehtml-evidence/3",build,environment,action,contract,actionDigest,
            extensions:{},kind:"template",html:rev.after.snapshot.templates[action]}]};
      }
      const send=(app,e)=>app.fetch(make(e.transport.action,"_bc_csrf=test-token&"+e.action.fields[0].wire+"=7"));
      const receipts=db.prepare("SELECT operation,digest FROM mensor_claims_v1").all();
      const branches=rev.succession.sources.map(action=>({action,receipts:structuredClone(receipts)}));
      const captured=structuredClone(evidence),ledger=structuredClone(branches);
      const collecting=collectObservation(rev,environment,observer,captured,120000,
        async()=>"passed",async()=>"passed",ledger);
      captured[after.actions.at(-1).action.persistentId].environment="other";
      ledger.length=0;
      const frozen=await collecting;
      assert.deepEqual(frozen.succession.branches,branches);
      const bounded=await collectObservationWithin(rev,environment,observer,evidence,120000,async()=>"passed",
        {timeoutMs:2000},async()=>"passed",branches);
      assert.equal(bounded.status,"complete");
      assert.deepEqual(bounded.observation.succession,frozen.succession);
      assert.deepEqual(bounded.observation.results,frozen.results);
      assert.equal(frozen.results.at(-1).evidenceId,await hash(evidence[after.actions.at(-1).action.persistentId]));
      assert.ok(frozen.succession.edges.every(edge=>edge.delivery==="passed"));
      const observation=await collectObservation(rev,environment,observer,evidence,120000,async(stage,e)=>{
        const app=stage==="rollback"?old:next;
        const response=stage==="registration"?await app.fetch(new Request(origin+e.transport.action)):await send(app,e);
        return response.status===(stage==="registration"?200:303)?"passed":"failed";
      },async(issuer,target,intent)=>{
        assert.ok(rev.succession.edges.some(e=>e.intent===intent&&e.source===issuer.action.persistentId&&e.id===target.action.persistentId));
        const response=await send(next,target);
        assert.equal(response.headers.get("location"),"/receipt/7");
        return "passed";
      },branches);
      const approvals=[];
      for(const edge of rev.succession.edges){
        const msg=await ownerMessage(rev.releaseId,environment,edge.moveId,"lead");
        approvals.push({moveId:edge.moveId,owner:"lead",signature:sign(null,Buffer.from(msg),owner.privateKey).toString("base64")});
      }
      const signed=async obs=>({environment,evidence,approvals,observation:obs,
        signature:sign(null,Buffer.from(await hash(obs)),keys.privateKey).toString("base64")});
      const input=await signed(observation);
      const registry=await registryFor(rev);
      const scoped=await buildRevision(source,baseline,registry);
      const scopedTrust={...trust,providers:registry};
      const observedRoutes=await observeProviders(scoped.providers,scoped.marker.order.forward,async e=>[e]);
      const scopedInput=await signed({...observation,releaseId:scoped.releaseId,providers:observedRoutes});
      assert.equal((await reviewDeployment(source,baseline,scopedInput,scopedTrust)).status,"blocked");
      scopedInput.approvals=await Promise.all(scoped.succession.edges.map(async edge=>{
        const msg=await ownerMessage(scoped.releaseId,environment,edge.moveId,"lead");
        return {moveId:edge.moveId,owner:"lead",signature:sign(null,Buffer.from(msg),owner.privateKey).toString("base64")};
      }));
      const providerDecision=await reviewDeployment(source,baseline,scopedInput,scopedTrust);
      assert.equal(providerDecision.status,"checks-passed",providerDecision.reasons.join(","));
      assert.deepEqual([...new Set(providerDecision.routing.map(row=>row.action))],rev.succession.targets);
      if(source===split) writeFileSync("split.json",JSON.stringify({source,baseline,input,trust}));
      const review=await reviewRelease(source,baseline,input,trust);
      assert.equal(review.status,"checks-passed",review.reasons.join(","));
      assert.equal(review.rollout.ready,false);
      const impact=await buildImpact(source,baseline,{input,trust});
      assert.equal(impact.dualRollback,"unavailable");
      assert.equal(impact.status,"hold");
      assert.equal(impact.reviewId,review.reviewId);
      assert.equal(impact.features[0].groups[0].actions[0].sources[0].decision,"approved");
      const missing=structuredClone(observation);
      missing.succession.branches.pop();
      assert.equal((await reviewRelease(source,baseline,await signed(missing),trust)).status,"hold");
      const failed=structuredClone(observation);
      failed.succession.edges[0].rollback="failed";
      assert.equal((await reviewRelease(source,baseline,await signed(failed),trust)).status,"blocked");
      await assert.rejects(createSuccessionRuntime(source,baseline,{...input,approvals:approvals.slice(1)},trust,config));
      const incomplete={...input,approvals:approvals.slice(1)};
      const pending=createSuccessionRuntime(source,baseline,incomplete,trust,config);
      incomplete.approvals.unshift(approvals[0]);
      await assert.rejects(pending,/verified succession/);
      if(source===merge){
        const conflict=structuredClone(observation);
        conflict.succession.branches[1].receipts[0].digest=await hash("different");
        assert.equal((await reviewRelease(source,baseline,await signed(conflict),trust)).status,"blocked");
      }
      calls.length=0;
      const submitted=structuredClone({source,baseline,input,trust});
      const startup=createSuccessionRuntime(submitted.source,submitted.baseline,submitted.input,submitted.trust,config);
      submitted.source.generation++;
      submitted.baseline.generation++;
      submitted.input.approvals.length=0;
      submitted.trust.environment="changed";
      const currentHandlers=config.current.handlers;
      config.current.handlers={};
      const app=await startup;
      config.current.handlers=currentHandlers;
      decision=null;
      assert.equal((await send(app,before.actions[0])).status,409);
      if(source===split){
        const isolated=await database(":memory:");
        try{
          for(const stage of ["identify","guard"]){
            const controller=new AbortController(),reason=new Error("disconnected");
            const steps=[];
            const cancelled=await createSuccessionRuntime(source,baseline,input,trust,{
              ...config,claim:assert.fail,identify:async()=>{
                if(stage==="identify") controller.abort(reason);
                return {intent:"draft",batch:"cancelled"};
              },
              current:{...current,guards:{"member@1":async()=>{steps.push("guard");controller.abort(reason);return true;}},
                validators:{"stock@1":()=>{steps.push("validator");return true;}}}
            });
            const e=before.actions[0];
            const req=make(e.transport.action,"_bc_csrf=test-token&"+e.action.fields[0].wire+"=7");
            await assert.rejects(cancelled.fetch(new Request(req,{signal:controller.signal})),error=>error===reason);
            assert.deepEqual(steps,stage==="identify"?[]:["guard"]);
          }
          const shared={intent:"draft",batch:"original"};
          let original;
          const guarded=await createSuccessionRuntime(source,baseline,input,trust,{
            ...config,claim:sqliteClaims(isolated),identify:ctx=>{original=ctx;return shared;},
            current:{...current,guards:{"member@1":async()=>{
              shared.batch="later";
              shared.intent="publish";
              return true;
            }}}
          });
          assert.equal((await send(guarded,before.actions[0])).status,303);
          const receipt=isolated.prepare("SELECT operation,digest FROM mensor_claims_v1").get();
          assert.equal(receipt.operation,await operationId("user","original"));
          assert.equal(receipt.digest,await hash([original.action,"draft",original.input]));
          assert.equal((await send(guarded,before.actions[0])).status,303);
          shared.intent="draft";
          shared.batch="original";
          assert.equal((await send(guarded,before.actions[0])).status,409);
          assert.deepEqual(calls,[[save.persistentId,7],[final.persistentId,7]]);
          calls.length=0;
        }finally{isolated.close();}
        decision={intent:"draft",batch:"first"};
        assert.equal((await send(app,after.actions[1])).status,409);
        allowed=false;
        assert.equal((await send(app,before.actions[0])).status,403);
        allowed=true;
        assert.equal(calls.length,0);
        assert.equal((await send(app,before.actions[0])).status,303);
        decision={intent:"publish",batch:"first"};
        assert.equal((await send(app,before.actions[0])).status,409);
        decision={intent:"publish",batch:"second"};
        assert.equal((await send(app,before.actions[0])).status,303);
        assert.deepEqual(calls,[[save.persistentId,7],[final.persistentId,7]]);
      }else{
        const independent=await database(":memory:");
        try{
          const fresh=await createSuccessionRuntime(source,baseline,input,trust,{...config,claim:sqliteClaims(independent)});
          decision={intent:"continue",batch:"first"};
          assert.equal((await send(fresh,before.actions[0])).status,409);
          assert.equal(calls.length,0);
        }finally{independent.close();}
        decision={intent:"continue",batch:"merged"};
        const responses=await Promise.all(before.actions.map(e=>send(app,e)));
        assert.deepEqual(responses.map(r=>r.status).sort(),[303,409]);
        assert.deepEqual(calls,[[joined.persistentId,7]]);
      }
      const count=calls.length;
      const recoveryDb=await database(":memory:");
      try{
        const target=source===split?save:joined;
        const identity={intent:source===split?"draft":"continue",batch:"interrupted"};
        const failure=new Error("Handler lost its reply");
        let executions=0;
        const recovering=await createSuccessionRuntime(source,baseline,input,trust,{
          ...config,claim:sqliteClaims(recoveryDb),identify:()=>identity,
          current:{...current,handlers:{...current.handlers,[target.handler]:async ctx=>{
            assert.equal(++executions,1);
            assert.equal(ctx.action,target.persistentId);
            assert.throws(()=>recovering.rollback(),/Drain submissions/);
            const duplicate=await send(recovering,before.actions.at(-1));
            assert.equal(duplicate.status,409);
            assert.throws(()=>recovering.rollback(),/Drain submissions/);
            throw failure;
          }}}
        });
        await assert.rejects(send(recovering,before.actions[0]),error=>error===failure);
        recovering.rollback();
        assert.equal((await send(recovering,after.actions[0])).status,404);
        assert.equal((await send(recovering,before.actions[0])).status,409);
        assert.equal(executions,1);
        assert.equal(calls.length,count);
      }finally{recoveryDb.close();}
      app.rollback();
      assert.equal((await send(app,before.actions[0])).status,409);
      assert.equal(calls.length,count);
      assert.equal((await send(app,after.actions[0])).status,404);
      decision={intent:"restore",batch:"restored"+source.generation};
      assert.equal((await send(app,before.actions[0])).status,303);
      assert.deepEqual(calls.at(-1),[before.actions[0].action.persistentId,7]);
    }
  }finally{db.close();}
});

async function registryFor(revision,dependencies=[]){
  const bindings=[];
  for(const {side,action,role} of revision.providers.slots){
    bindings.push({side,action,role,provider:side+"_"+role,authority:await hash([action,side,role]),
      recovery:await hash([action,side,role,"backup"]),storage:role==="writer"?"ordersDb":null});
  }
  return {schemaVersion:1,bindings,dependencies};
}

test("diagnose identifies manual actions and missing registry slots without exposing trust inputs",async()=>{
  const dir=mkdtempSync("diagnose-provider-");
  const project=dir+"/current.json",base=dir+"/base.json",input=dir+"/evidence.json";
  const write=(path,data)=>writeFileSync(path,JSON.stringify(data));
  const manual=structuredClone(order);
  Object.assign(manual.features[0].actions[0],{kind:"external",formId:null,fields:[]});
  write(project,{...manual,generation:2});
  write(base,manual);
  const report=await diagnosticRun("diagnose",["impact",project,base],{},2);
  assert.deepEqual(report.actions.filter(a=>a.code==="contract.manual").map(a=>[a.location,a.actionIds]),
    [["PROJECT",[post.persistentId]],["BASELINE",[post.persistentId]]]);

  const mixed=structuredClone(order);
  const other="act_00000002";
  mixed.features[0].actions.push({...manual.features[0].actions[0],persistentId:other,name:"other",path:"/other"});
  const pending=structuredClone(mixed);
  pending.features[0].actions[0].predecessors=["act_00000003"];
  for(const [before,after,oldIds,newIds] of [
    [mixed,pending,[other],[post.persistentId,other]],
    [pending,mixed,[post.persistentId,other],[other]]
  ]){
    write(base,before);
    write(project,{...after,generation:2});
    for(const command of ["release","impact"]){
      const result=await diagnosticRun("diagnose",[command,project,base],{},2);
      assert.deepEqual(result.actions.filter(a=>a.code==="contract.manual").map(a=>[a.location,a.actionIds]),
        [["PROJECT",newIds],["BASELINE",oldIds]]);
    }
  }

  const source={...order,generation:2};
  write(project,source);
  write(base,order);
  const registry=await registryFor(await buildRevision(source,order));
  registry.bindings.pop();
  write("incomplete-providers.json",registry);
  const env={MENSOR_PROVIDERS_FILE:process.cwd()+"/incomplete-providers.json"};
  for(const command of ["release","impact"]){
    const result=await diagnosticRun("diagnose",[command,project,base],env,2);
    assert.deepEqual(result.actions[0].actionIds,[post.persistentId]);
    assert.equal(result.actions[0].location,"MENSOR_PROVIDERS_FILE");
  }
  const {publicKey}=generateKeyPairSync("ed25519");
  writeFileSync("registry-test.pem",publicKey.export({format:"pem",type:"spki"}));
  write(input,{environment:"ci",evidence:{}});
  const signed=await diagnosticRun("diagnose",["providers",project,base,input],{
    ...env,MENSOR_OBSERVER:"runner",MENSOR_ENVIRONMENT:"ci",MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/registry-test.pem"
  },2);
  assert.deepEqual(signed.actions.find(a=>a.code==="trust.providers")?.actionIds,[post.persistentId]);
  assert.ok(signed.actions.some(a=>a.code==="observation.coverage"));

  const trust={MENSOR_OBSERVER:"runner",MENSOR_ENVIRONMENT:"ci",MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/registry-test.pem"};
  const pendingPost=structuredClone(order);
  pendingPost.features[0].actions[0].predecessors=["act_00000003"];
  for(const [before,after,location] of [[pendingPost,order,"BASELINE"],[order,pendingPost,"PROJECT"]]){
    write(base,before);
    write(project,{...after,generation:2});
    for(const command of ["review","rollout","providers","impact"]){
      const result=await diagnosticRun("diagnose",[command,project,base,input],trust,2);
      assert.deepEqual(result.actions.filter(a=>a.code==="contract.manual").map(a=>[a.location,a.actionIds]),
        [[location,[post.persistentId]]]);
    }
  }
});

test("observations freeze nested routes and order even under shallow-frozen markers",async()=>{
  const original=await buildRevision({...order,generation:2},order);
  for(const bounded of [false,true]){
    const revision=structuredClone(original);
    const {order:sequence,recovery}=revision.marker;
    Object.freeze(sequence);
    Object.freeze(recovery.target);
    const args=[revision,"ci","runner",{[post.persistentId]:{environment:"ci"}},120000,async()=>"passed"];
    const observation=bounded?(await collectObservationWithin(...args,{timeoutMs:5000})).observation:
      await collectObservation(...args);
    assert.ok(Object.isFrozen(observation.order.forward));
    assert.ok(Object.isFrozen(observation.recovery.target[0]));
    assert.throws(()=>observation.order.forward.push("changed"),TypeError);
    assert.deepEqual(observation.order,original.marker.order);
    assert.deepEqual(observation.recovery,original.marker.recovery);
  }
});

test("one form deadline covers every probe and never promotes a late answer",async()=>{
  const revision=await buildRevision({...order,generation:2},order);
  const args=[revision,"ci","runner",{[post.persistentId]:{environment:"ci"}},120000];
  const pending={group:post.atomicGroup,action:post.persistentId};
  const run=(probe,budget,cross)=>collectObservationWithin(...args,probe,budget,cross);
  for(const timeoutMs of [0,-1,0.25,Infinity,2147483648])
    await assert.rejects(run(assert.fail,{timeoutMs}),RangeError);
  const pre=new AbortController();
  pre.abort();
  let calls=0,child,late;
  assert.deepEqual(await run(()=>{calls++;},{timeoutMs:1000,signal:pre.signal}),{
    status:"cancelled",diagnostic:{stage:"prepare",completed:0,group:null,action:null}});
  assert.equal(calls,0);
  const timeout=await run((stage,entry,build,signal)=>{
    calls++;
    child=signal;
    return new Promise(resolve=>{late=resolve;});
  },{timeoutMs:150});
  assert.deepEqual(timeout,{status:"timeout",diagnostic:{...pending,stage:"registration",completed:0}});
  assert.equal(child.aborted,true);
  late("passed");
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(calls,1);

  const parent=new AbortController();
  const stages=[];
  const cancelled=await run(async(stage,entry,build,signal)=>{
    stages.push(stage);
    if(stage==="forward"){
      child=signal;
      parent.abort();
      return new Promise(()=>{});
    }
    return "passed";
  },{timeoutMs:2000,signal:parent.signal});
  assert.deepEqual(cancelled,{status:"cancelled",diagnostic:{...pending,stage:"forward",completed:1}});
  assert.equal(child.aborted,true);
  assert.deepEqual(stages,["registration","forward"]);
  const failed=await run(async()=>"passed",{timeoutMs:2000},(from,to,intent,signal)=>{
    calls++;
    child=signal;
    throw new Error("private failure");
  });
  assert.deepEqual(failed,{status:"probe-failed",diagnostic:{...pending,stage:"oldToNew",completed:3}});
  assert.equal(child.aborted,true);
  assert.equal(calls,2);
  const invalid=await run(async()=>"not-an-outcome",{timeoutMs:2000});
  assert.deepEqual(invalid,{status:"probe-failed",diagnostic:{...pending,stage:"registration",completed:0}});
  await assert.rejects(collectObservationWithin(revision,"ci","runner",{},1000,assert.fail,{timeoutMs:2000}),/Missing evidence/);
});

test("bounded form observations preserve ordering, TTL and failed outcomes, and release timers and listeners",async()=>{
  const revision=await buildRevision({...order,generation:2},order);
  const args=[revision,"ci","runner",{[post.persistentId]:{}},120000];
  const now=Date.now,fixed=now();
  const clock=Object.getOwnPropertyDescriptor(performance,"now");
  const schedule=globalThis.setTimeout,clear=globalThis.clearTimeout;
  const timers=new Set(),listeners=new Set();
  const {signal}=new AbortController();
  const add=signal.addEventListener.bind(signal),remove=signal.removeEventListener.bind(signal);
  signal.addEventListener=(event,fn,opts)=>{listeners.add(fn);add(event,fn,opts);};
  signal.removeEventListener=(event,fn,opts)=>{listeners.delete(fn);remove(event,fn,opts);};
  let elapsed=0;
  try{
    Date.now=()=>fixed;
    Object.defineProperty(performance,"now",{configurable:true,value:()=>elapsed});
    globalThis.setTimeout=(fn,ms,...rest)=>{
      const timer=schedule(fn,ms,...rest);
      if(ms===2000) timers.add(timer);
      return timer;
    };
    globalThis.clearTimeout=timer=>{timers.delete(timer);clear(timer);};
    const expected=await collectObservation(...args,async()=>"passed",async()=>"failed");
    for(const end of [1999,2000,2001]){
      elapsed=0;
      const steps=[];
      let child;
      const received=await collectObservationWithin(...args,async(stage,entry,build,abort)=>{
        assert.equal(abort.aborted,false);
        child=abort;
        steps.push(stage);
        elapsed+=400;
        return "passed";
      },{timeoutMs:2000,signal},async(from,to,intent,abort)=>{
        assert.equal(abort,child);
        steps.push(from.writerGeneration);
        elapsed=steps.length===4?1600:end;
        return "failed";
      });
      assert.deepEqual(steps,["registration","forward","rollback",1,2]);
      if(end<2000){
        assert.deepEqual(received,{status:"complete",observation:expected});
        assert.equal(received.observation.expiresAt,fixed+120000);
      }else{
        assert.deepEqual(received,{status:"timeout",diagnostic:{stage:"newToOld",completed:4,
          group:post.atomicGroup,action:post.persistentId}});
      }
      assert.equal(child.aborted,end>=2000);
      assert.equal(timers.size,0);
      assert.equal(listeners.size,0);
    }
    const rejected=await collectObservationWithin(...args,async()=>{throw Error("probe");},{timeoutMs:2000,signal});
    assert.equal(rejected.status,"probe-failed");
    assert.equal(timers.size,0);
    assert.equal(listeners.size,0);
  }finally{
    globalThis.setTimeout=schedule;
    globalThis.clearTimeout=clear;
    Date.now=now;
    if(clock) Object.defineProperty(performance,"now",clock);
    else delete performance.now;
  }
});

test("bounded provider reads separate timeouts, late replies, cancellation and invalid ownership from proofs",async()=>{
  const source={...order,generation:2};
  const registry=await registryFor(await buildRevision(source,order));
  const {providers}=await buildRevision(source,order,registry);
  const groups=providers.policy.forward;
  const run=(probe,options={timeoutMs:2000})=>observeProvidersWithin(providers,groups,probe,options);
  for(const timeoutMs of [0,-1,0.5,Infinity,2147483648])
    await assert.rejects(run(assert.fail,{timeoutMs}),RangeError);
  const pre=new AbortController();
  pre.abort();
  const cancelled=await run(assert.fail,{timeoutMs:2000,signal:pre.signal});
  assert.equal(cancelled.status,"cancelled");
  assert.equal(cancelled.diagnostic.completed,0);
  let calls=0,late,child;
  const timed=await run((row,signal)=>{
    calls++;
    child=signal;
    return new Promise(resolve=>{late=()=>resolve([row]);});
  },{timeoutMs:100});
  assert.equal(timed.status,"timeout");
  assert.equal(child.aborted,true);
  assert.equal(timed.diagnostic.completed,0);
  late();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(calls,1);
  const controller=new AbortController();
  calls=0;
  const stopped=await run(async(row,signal)=>{
    if(++calls===1) return [row];
    queueMicrotask(()=>controller.abort());
    child=signal;
    return new Promise(()=>{});
  },{signal:controller.signal,timeoutMs:2000});
  assert.equal(stopped.status,"cancelled");
  assert.equal(child.aborted,true);
  assert.equal(stopped.diagnostic.completed,1);
  assert.equal(calls,2);
  for(const failed of [cancelled,timed,stopped]){
    assert.equal("proof" in failed,false);
    assert.equal("routes" in failed.diagnostic,false);
  }
  for(const [probe,expected] of [
    [async row=>[row,row],"duplicate-owner"],
    [async()=>[],"missing-role"],
    [async()=>[providers.policy.routes.find(r=>r.side==="baseline")],"mismatched-provider"]
  ]){
    const result=await run(probe);
    assert.equal(result.status,"invalid");
    assert.deepEqual(result.diagnostic.issues,[expected]);
    assert.equal("proof" in result,false);
  }
  const failed=await run(async()=>{throw new Error("private detail");});
  assert.equal(failed.status,"probe-failed");
  assert.equal(JSON.stringify(failed).includes("private detail"),false);
  const duplicate=structuredClone(registry);
  duplicate.bindings.push(duplicate.bindings[0]);
  const invalid=await buildRevision(source,order,duplicate);
  await assert.rejects(observeProvidersWithin(invalid.providers,groups,assert.fail,{timeoutMs:1000}),/ownership/);
});

test("form probes follow provider order and each manifest's own order within a group",async()=>{
  const actions=["stock","billing","stock"].map((atomicGroup,i)=>({...post,atomicGroup,
    persistentId:"act_0000000"+i,formId:"form"+i,path:"/form/"+i,fields:[{...post.fields[0],id:"qty"+i}]}));
  const baseline={...order,features:[{...order.features[0],actions}]};
  const source={...order,generation:2,features:[{...order.features[0],actions:[...actions].reverse()}]};
  const registry=await registryFor(await buildRevision(source,baseline),[{group:"billing",requires:"stock"}]);
  const revision=await buildRevision(source,baseline,registry);
  const evidence=Object.fromEntries(actions.map(a=>[a.persistentId,{environment:"ci"}]));
  const args=[revision,"ci","runner",evidence,120000];
  for(const bounded of [false,true]){
    const calls=[];
    const probe=async(stage,entry,build)=>{
      calls.push([stage,entry.action.persistentId,build]);
      return "passed";
    };
    if(bounded) assert.equal((await collectObservationWithin(...args,probe,{timeoutMs:5000})).status,"complete");
    else await collectObservation(...args,probe);
    const {current,baseline:prior}=revision.marker.context;
    assert.deepEqual(calls,[
      ...[2,0,1].map(i=>["registration",actions[i].persistentId,current]),
      ...[2,0,1].map(i=>["forward",actions[i].persistentId,current]),
      ...[1,0,2].map(i=>["rollback",actions[i].persistentId,prior])
    ]);
  }
});

test("partial providers require signed full coverage and reverse dependent groups only",async()=>{
  const baseline={...order,features:["stock","billing","search","tracking"].map((id,i)=>({version:3,id,
    actions:[{...post,persistentId:"act_0000003"+i,formId:id+"Form",path:"/"+id,atomicGroup:id,
      fields:[{...post.fields[0],id:id+"Value"}]}]}))};
  const source={...baseline,generation:2},environment="ci",observer="runner";
  const initial=await buildRevision(source,baseline);
  const providers=await registryFor(initial,[{group:"billing",requires:"stock"}]);
  const keys=generateKeyPairSync("ed25519");
  const trust={observer,environment,providers,publicKey:keys.publicKey.export({format:"pem",type:"spki"})};
  const revision=await buildRevision(source,baseline,providers);
  assert.deepEqual(revision.marker.order.forward,["search","stock","billing","tracking"]);
  const ordered=async dependencies=>(await buildRevision(source,baseline,{...providers,dependencies})).providers.policy;
  const chain=[{group:"billing",requires:"search"},{group:"billing",requires:"stock"},
    {group:"search",requires:"tracking"},{group:"stock",requires:"tracking"}];
  const sorted=await ordered(chain);
  assert.deepEqual(sorted.forward,["tracking","search","stock","billing"]);
  assert.deepEqual(sorted.issues,[]);
  const partialOrder=await ordered([...chain.slice(0,2),{group:"stock",requires:"billing"},
    {group:"search",requires:"absent"}]);
  assert.deepEqual(partialOrder.forward,["search","tracking"]);
  assert.deepEqual(partialOrder.issues,["unknown-dependency","cyclic-dependency"]);
  const {before,after}=revision;
  assert.equal(after.snapshot.manifest.buildId,initial.after.snapshot.manifest.buildId);
  assert.notEqual(revision.releaseId,initial.releaseId);
  const previous=await createReferenceRuntime({...options,manifest:before.snapshot.manifest});
  const next=await createReferenceRuntime({...options,manifest:after.snapshot.manifest});
  const build=next.manifest.buildId,evidence={};
  for(const entry of next.manifest.actions){
    const action=entry.action.persistentId;
    evidence[action]={format:"typehtml-verify/8",build,environment,drafts:[],extensions:{},
      evidence:[{format:"typehtml-evidence/3",build,environment,action,contract:entry.graphId,actionDigest:entry.planId,
        extensions:{},kind:"template",html:after.snapshot.templates[action]}]};
  }
  const observation=await collectObservation(revision,environment,observer,evidence,120000,async(stage,entry)=>{
    const app=stage==="rollback"?previous:next;
    const res=stage==="registration"?await app.fetch(new Request(origin+entry.transport.action)):await submit(app,entry.transport.action,"3");
    return res.status===(stage==="registration"?200:303)?"passed":"failed";
  });
  const signed=async o=>({environment,evidence,observation:o,
    signature:sign(null,Buffer.from(await hash(o)),keys.privateKey).toString("base64")});
  const routes=revision.providers.policy.routes;
  const probe=async slot=>routes.filter(row=>row.action===slot.action&&row.role===slot.role&&row.side===slot.side);
  const full=await observeProviders(revision.providers,revision.marker.order.forward,probe);
  const fullProof=await signed({...observation,providers:full});
  assert.equal((await reviewRelease(source,baseline,fullProof,trust)).status,"checks-passed");
  const candidate=structuredClone(source),settings=structuredClone(trust);
  const building=buildRevision(candidate,baseline,settings.providers);
  const inspecting=buildImpact(candidate,baseline,{input:fullProof,trust:settings});
  const reviewing=reviewRelease(candidate,baseline,fullProof,settings);
  const deploying=reviewDeployment(candidate,baseline,fullProof,settings);
  candidate.generation++;
  candidate.features[0].actions[0].path="/later";
  settings.environment="later";
  settings.providers.dependencies.push({group:"stock",requires:"billing"});
  assert.deepEqual(await building,revision);
  assert.deepEqual(await inspecting,await buildImpact(source,baseline,{input:fullProof,trust}));
  assert.deepEqual(await reviewing,await reviewRelease(source,baseline,fullProof,trust));
  assert.deepEqual(await deploying,await reviewDeployment(source,baseline,fullProof,trust));
  assert.notEqual((await buildRevision(candidate,baseline,settings.providers)).releaseId,revision.releaseId);
  const subset=await observeProviders(revision.providers,["search","stock","billing"],probe);
  const selected=[...subset.forward];
  const running=observeProviders(revision.providers,selected,probe);
  selected.push("tracking");
  const captured=await running;
  assert.deepEqual(captured,subset);
  const selection=await reviewDeployment(source,baseline,await signed({...observation,providers:captured}),trust);
  assert.equal(selection.status,"checks-passed");
  assert.deepEqual(selection.deployment.forward,subset.forward);
  assert.ok(selection.routing.some(r=>r.group==="tracking"&&r.side==="baseline"));
  const orderOfReads=[];
  const bounded=await observeProvidersWithin(revision.providers,subset.forward,async(row,signal)=>{
    assert.equal(signal.aborted,false);
    orderOfReads.push(row);
    return probe(row);
  },{timeoutMs:5000});
  assert.equal(bounded.status,"complete");
  const expected=["current","baseline"].flatMap(side=>
    revision.marker.order[side==="current"?"forward":"rollback"].flatMap(group=>
      routes.filter(r=>r.group===group&&r.side===side)));
  assert.deepEqual(orderOfReads,expected);
  assert.equal(JSON.stringify(bounded.proof),JSON.stringify(subset));
  const invalidOrder=await observeProvidersWithin(revision.providers,[...subset.forward].reverse(),probe,{timeoutMs:5000});
  assert.equal(invalidOrder.status,"invalid");
  assert.ok(invalidOrder.diagnostic.issues.includes("invalid-provider-order"));
  const partial=await signed({...observation,providers:subset});
  const assess=async proof=>reviewDeployment(source,baseline,proof,trust);
  const decision=await assess(partial);
  assert.deepEqual(await assess(await signed({...observation,providers:bounded.proof})),decision);
  const absent=await signed(observation);
  assert.equal((await assess(absent)).status,"hold");
  await assert.rejects(createProviderDeployment(source,baseline,absent,trust,{}),/complete signed coverage/);
  await assert.rejects(assess(await signed({...observation,providers:invalidOrder.diagnostic})),TypeError);
  const session=createProjectAnalyzer("incremental");
  const incremental=(input,config=trust)=>session.reviewDeployment(source,baseline,input,config,scopeFor(source));
  const automatic=createProjectAnalyzer("auto");
  const automaticReview=input=>automatic.reviewDeployment(source,baseline,input,trust,scopeFor(source));
  assert.deepEqual((await automaticReview(partial)).review,decision);
  assert.deepEqual((await incremental(partial)).review,decision);
  assert.equal((await incremental(partial)).stats.templateHits.length,4);
  const lost=structuredClone(subset);
  lost.routes.pop();
  const degraded=await signed({...observation,providers:lost});
  assert.deepEqual((await automaticReview(degraded)).review,await assess(degraded));
  assert.deepEqual((await incremental(degraded)).review,await assess(degraded));
  assert.equal((await incremental(degraded)).review.status,"hold");
  assert.equal(decision.status,"checks-passed",decision.reasons.join(","));
  assert.equal(decision.deployment.fullStatus,"checks-passed");
  assert.equal(decision.routing.length,12);
  for(const row of decision.routing) assert.equal(row.side,row.group==="tracking"?"baseline":"current");
  assert.equal((await reviewRelease(source,baseline,partial,trust)).status,"hold");
  const heldRouting=await selectRouting(source,baseline,partial,trust);
  assert.equal(heldRouting.review.deployment.fullStatus,"checks-passed");
  assert.ok(heldRouting.review.reasons.includes("use-partial-deployment"));
  assert.equal(heldRouting.review.rollout.ready,false);
  assert.deepEqual(heldRouting.manifest,heldRouting.baseline);
  assert.equal((await assess(await signed(observation))).status,"hold");
  for(const [change,status] of [
    [p=>p.routes.pop(),"hold"],
    [p=>p.routes.push(p.routes[0]),"blocked"],
    [p=>p.routes[0].provider="other","blocked"],
    [p=>p.routes[1].authority="0".repeat(64),"blocked"],
    [p=>p.routes.at(-1).recovery="1".repeat(64),"blocked"],
    [p=>p.routes[0].url="/wrong","blocked"],
    [p=>p.routes.reverse(),"blocked"],
    [p=>p.forward.reverse(),"blocked"],
    [p=>p.rollback.reverse(),"blocked"],
    [p=>{p.forward=["billing"];p.rollback=["billing"];},"hold"]
  ]){
    const modified=structuredClone(subset);
    change(modified);
    const result=await assess(await signed({...observation,providers:modified}));
    assert.equal(result.status,status,result.reasons.join(","));
    assert.ok(result.routing.every(row=>row.side==="baseline"));
  }
  const noRegistration=structuredClone(observation);
  noRegistration.results.at(-1).registration="failed";
  assert.equal((await assess(await signed({...noRegistration,providers:subset}))).status,"blocked");
  const stale=structuredClone(providers);
  stale.bindings[0].authority=await hash("other grant");
  const reassessed=await incremental(partial,{...trust,providers:stale});
  assert.notEqual(reassessed.review.status,"checks-passed");
  assert.deepEqual(reassessed.stats.after.checked,baseline.features.slice(0,2).map(f=>f.actions[0].persistentId));
  assert.notEqual((await reviewDeployment(source,baseline,partial,{...trust,providers:stale})).status,"checks-passed");
  const cycle=structuredClone(providers);
  cycle.dependencies.push({group:"stock",requires:"billing"});
  assert.ok((await buildRevision(source,baseline,cycle)).providers.policy.issues.includes("cyclic-dependency"));
  const cyclic=await buildImpact(source,baseline,{providers:cycle});
  assert.ok(cyclic.providerIssues.includes("cyclic-dependency"));
  assert.equal(cyclic.status,"hold");
  assert.deepEqual(cyclic.providerDependencies,cycle.dependencies);
  for(const feature of cyclic.features) for(const group of feature.groups) for(const row of group.actions){
    assert.equal(row.existingTabPost,"unverified");
    for(const route of row.providerRoutes) assert.equal(cycle.bindings[route.row].action,row.action);
  }
  const live=new Map(revision.marker.order.forward.map(group=>[group,routes.filter(r=>r.group===group&&r.side==="baseline")]));
  let fail=false,failRestore=false;
  const events=[];
  const adapter={inspect:async group=>live.get(group),replace:async(group,expected,target)=>{
    assert.deepEqual(live.get(group),expected);
    const side=target[0].side;
    events.push(group+"-"+side);
    live.set(group,target);
    if(fail&&group==="billing"&&side==="current") throw new Error("lost acknowledgement");
    if(failRestore&&side==="baseline") throw new Error("rollback interrupted");
  }};
  const start=()=>createProviderDeployment(source,baseline,partial,trust,adapter);
  const controller=await start();
  const original=live.get("tracking");
  live.set("tracking",original.slice(1));
  await assert.rejects(controller.activate(),/Unexpected provider state/);
  assert.deepEqual(events,[]);
  live.set("tracking",original);
  const loading=controller.activate();
  await assert.rejects(controller.activate(),/busy/);
  assert.deepEqual((await loading).active,subset.forward);
  assert.equal(live.get("tracking")[0].side,"baseline");
  assert.deepEqual((await controller.rollback("stock")).active,["search"]);
  assert.deepEqual(events.slice(-2),["billing-baseline","stock-baseline"]);
  await controller.rollback();
  fail=true;
  await assert.rejects(controller.activate(),/restored/);
  assert.deepEqual(controller.snapshot(),{active:[],stopped:false});
  assert.ok([...live.values()].flat().every(row=>row.side==="baseline"));
  failRestore=true;
  await assert.rejects(controller.activate(),error=>{
    assert.match(error.message,/Recovery unverified/);
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map(e=>e.message),["lost acknowledgement","rollback interrupted"]);
    assert.equal(error.cause,error.errors[1]);
    return true;
  });
  assert.equal(controller.snapshot().stopped,true);
  await assert.rejects(controller.activate(),/stopped/);
  mkdirSync("providers",{recursive:true});
  writeFileSync("registry.json",JSON.stringify(providers));
  writeFileSync("providers.pem",trust.publicKey);
  for(const [name,value] of Object.entries({source,baseline,partial})) writeFileSync("providers/"+name+".json",JSON.stringify(value));
  const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","providers",
    "providers/source.json","providers/baseline.json","providers/partial.json"],{encoding:"utf8",env:{...process.env,
      MENSOR_ENVIRONMENT:environment,MENSOR_OBSERVER:observer,MENSOR_PUBLIC_KEY_FILE:process.cwd()+"/providers.pem",
      MENSOR_PROVIDERS_FILE:process.cwd()+"/registry.json"}});
  assert.equal(cli.status,0,cli.stdout+cli.stderr);
  assert.equal(JSON.parse(cli.stdout).reviewId,decision.reviewId);
});

function scopeFor(project){
  return {environment:"ci",parser:"typehtml/"+releaseInfo.typehtml,version:"implementation-1",policy:"strict",
    reads:Object.fromEntries(project.features.flatMap(f=>f.actions.map(a=>[a.persistentId,a.fields.map(field=>field.id)])))};
}

test("optional invalidation traces retain first causes across moves, readers, cycles and registry changes",async()=>{
  const project=structuredClone(order);
  const actions=project.features[0].actions=[0,1,2,3,4,0].map((group,i)=>({
    ...post,persistentId:"act_0000000"+i,formId:"form"+i,path:"/orders/"+i,atomicGroup:"group"+group,
    fields:[{...post.fields[0],id:"quantity"+i}]
  }));
  const ids=actions.map(a=>a.persistentId);
  const scope=scopeFor(project);
  scope.reads[ids[1]].push("quantity0");
  scope.providers={schemaVersion:1,bindings:[],dependencies:[
    {requires:"group0",group:"group2"},{requires:"group1",group:"group2"},
    {requires:"group2",group:"group0"},{requires:"group2",group:"group3"},
    {requires:"newGroup",group:"group4"}
  ]};
  const analyzer=createProjectAnalyzer();
  const cold=await analyzer.analyze(project,scope);
  assert.equal(cold.stats.mode,"shadow");
  assert.ok(!("causes" in cold.stats));
  scope.traceInvalidation=true;
  actions[0].fields[0].max++;
  const {stats,result}=await analyzer.analyze(project,scope);
  assert.deepEqual(result,await analyzeProject(project));
  assert.equal(stats.fallback,null);
  assert.deepEqual(stats.reused,[ids[4]]);
  assert.deepEqual(stats.causes,[
    {action:ids[0],reason:"direct"},
    {action:ids[1],reason:"read",field:"quantity0"},
    {action:ids[2],reason:"provider",previousGroup:"group0",group:"group2"},
    {action:ids[5],reason:"provider",previousGroup:"group2",group:"group0"},
    {action:ids[3],reason:"provider",previousGroup:"group2",group:"group3"}
  ]);
  assert.ok(Object.isFrozen(stats.causes[0]));
  actions[0].atomicGroup="newGroup";
  const moved=await analyzer.analyze(project,scope);
  assert.equal(moved.stats.fallback,null);
  assert.deepEqual(moved.stats.causes[0],{action:ids[0],reason:"group-move",previousGroup:"group0",group:"newGroup"});
  assert.deepEqual(moved.stats.causes.map(c=>c.action),[ids[0],ids[2],ids[4],ids[5],ids[3]]);
  assert.deepEqual(moved.result,await analyzeProject(project));
  const auto=createProjectAnalyzer("auto");
  await auto.analyze(project,scope);
  assert.deepEqual((await auto.analyze(project,scope)).stats.causes,[]);
  scope.providers.dependencies.push({requires:"newGroup",group:"group2"});
  assert.equal((await auto.analyze(project,scope)).stats.fallback,"context-changed");
  actions[0].validator="changed@2";
  const propagated=await auto.analyze(project,scope);
  assert.equal(propagated.stats.fallback,"high-invalidation");
  assert.equal(propagated.stats.causes.length,5);
  assert.deepEqual(propagated.result,await analyzeProject(project));
  scope.providers.dependencies.push({...scope.providers.dependencies[0]});
  assert.equal((await auto.analyze(project,scope)).stats.fallback,"unknown-reads-or-context");
  scope.providers.dependencies.pop();
  assert.equal((await auto.analyze(project,scope)).stats.fallback,"cold");
});

test("auto selects by the affected set and refreshes its cache after a full pass",async()=>{
  assert.throws(()=>createProjectAnalyzer("adaptive"),/Invalid analysis mode/);
  const project=structuredClone(order);
  const actions=project.features[0].actions=Array.from({length:8},(_,i)=>({
    ...post,persistentId:"act_0000000"+i,formId:"form"+i,path:"/orders/"+i,atomicGroup:"group"+i,
    fields:[{...post.fields[0],id:"quantity"+i}]
  }));
  const ids=actions.map(a=>a.persistentId);
  const scope=scopeFor(project);
  const session=createProjectAnalyzer("auto");
  const sample=async()=>{
    const {result,stats}=await session.analyze(project,scope);
    assert.deepEqual(result,await analyzeProject(project));
    return stats;
  };
  const cold=await session.analyze(project,scope);
  assert.equal(cold.stats.fallback,"cold");
  assert.deepEqual(cold.result,await analyzeProject(project));
  const pending=createProjectAnalyzer("auto");
  const inflight=pending.analyze(project,scope);
  pending.clear();
  await inflight;
  assert.equal((await pending.analyze(project,scope)).stats.fallback,"cold");
  const unchanged=await session.analyze(structuredClone(project),scope);
  assert.equal(unchanged.result,cold.result);
  assert.deepEqual(unchanged.stats.reused,ids);
  project.generation++;
  assert.deepEqual((await sample()).reused,ids);
  actions.reverse();
  assert.deepEqual((await sample()).reused,[...ids].reverse());
  actions.reverse();
  for(const count of [6,7,8,1]){
    for(const action of actions.slice(0,count)) action.fields[0].max++;
    const stats=await sample();
    assert.equal(stats.fallback,count>6?"high-invalidation":null);
    assert.deepEqual(stats.checked,count>6?ids:ids.slice(0,count));
    assert.deepEqual(stats.reused,count>6?[]:ids.slice(count));
  }
  for(const id of ids.slice(1)) scope.reads[id].push("quantity0");
  await sample();
  actions[0].fields[0].max++;
  assert.equal((await sample()).fallback,"high-invalidation");
  assert.deepEqual((await sample()).reused,ids);
  const providers={schemaVersion:1,bindings:[],dependencies:ids.slice(1).map((_,i)=>({
    requires:"group"+i,group:"group"+(i+1)
  }))};
  const chained={...scopeFor(project),providers};
  await session.analyze(project,chained);
  actions[0].validator="replace@2";
  const dependent=await session.analyze(project,chained);
  assert.equal(dependent.stats.fallback,"high-invalidation");
  assert.deepEqual(dependent.result,await analyzeProject(project));
  const direct=createProjectAnalyzer("incremental");
  await direct.analyze(project,chained);
  actions[0].fields[0].max++;
  const fixed=await direct.analyze(project,chained);
  assert.equal(fixed.stats.fallback,null);
  assert.deepEqual(fixed.stats.checked,ids);
  assert.deepEqual(fixed.result,await analyzeProject(project));
});

test("auto keeps manual and edit actions separate from static POST checks",async()=>{
  const project=structuredClone(mixed);
  const external={...post,persistentId:"act_00000099",name:"external",kind:"external",formId:null,fields:[],path:"/external"};
  project.features[0].actions.push(external);
  const analyzer=createProjectAnalyzer("auto"),scope=scopeFor(project);
  const cold=await analyzer.analyze(project,scope);
  assert.deepEqual(cold.result,await analyzeProject(project));
  assert.equal(cold.result.report.status,"manual");
  assert.deepEqual(Object.keys(cold.result.snapshot.templates),[post.persistentId]);
  const changed=structuredClone(project);
  for(const action of changed.features[0].actions) action.handler="updated@2";
  const full=await analyzer.analyze(changed,scope);
  assert.equal(full.stats.fallback,"high-invalidation");
  assert.deepEqual(full.result,await analyzeProject(changed));
  assert.deepEqual(full.stats.reused,[]);
  assert.deepEqual(full.stats.checked,[post.persistentId,edit.persistentId]);
});

test("static verification tracks custom reads, invalidation and independent cache lifetimes",async()=>{
  const other={...post,persistentId:"act_00000041",formId:"noteForm",path:"/note",
    fields:[{...post.fields[0],id:"notes"}],validator:"notes@1"};
  const unrelated={...post,persistentId:"act_00000042",formId:"thirdForm",path:"/third",
    fields:[{...post.fields[0],id:"third"}]};
  const project=structuredClone(order);
  project.features[0].actions.push(other,unrelated);
  const scope=scopeFor(project);
  scope.reads[other.persistentId].push("quantity");
  for(const mode of ["shadow","incremental","auto"]){
    const session=mode==="shadow"?createProjectAnalyzer():createProjectAnalyzer(mode);
    const sample=async(p=project,context=scope)=>{
      const {result,stats}=await session.analyze(p,context);
      assert.deepEqual(result,await analyzeProject(p));
      assert.equal(stats.mode,mode);
      return stats;
    };
    assert.equal((await sample()).fallback,"cold");
    assert.equal((await sample()).reused.length,3);
    project.features[0].actions[0].fields[0].max++;
    const delta=await sample();
    assert.deepEqual(delta.checked,[post.persistentId,other.persistentId]);
    assert.deepEqual(delta.reused,[unrelated.persistentId]);
    assert.deepEqual((await sample({...project,generation:2})).checked,[]);
    for(const field of ["guard","handler","validator","maxBytes"]){
      const changed=structuredClone(project);
      changed.features[0].actions[0][field]=field==="maxBytes"?2048:"replace@2";
      assert.ok((await sample(changed)).checked.includes(post.persistentId));
      await sample();
    }
    for(const key of ["environment","parser","version","policy"]){
      assert.equal((await sample(project,{...scope,[key]:"different"})).fallback,"context-changed");
      assert.equal((await sample()).checked.length,3);
    }
    for(const reads of [{},{...scope.reads,[other.persistentId]:Array(1)},{...scope.reads,[other.persistentId]:null},{...scope.reads,[other.persistentId]:["unknown"]}]){
      const fallback=await sample(project,{...scope,reads});
      assert.equal(fallback.fallback,"unknown-reads-or-context");
      assert.equal(fallback.reused.length,0);
      assert.equal((await sample()).fallback,"cold");
    }
    await assert.rejects(session.analyze({...project,retired:["quantity"]},scope));
    assert.equal((await sample()).fallback,"cold");
    session.clear();
    assert.equal((await sample()).fallback,"cold");
  }
});

test("history respects independent retention fences, CAS, archive recovery and duplicate receipts",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await compileManifest(mixed);
    const target=manifest.actions.find(a=>a.action.persistentId===edit.persistentId);
    const until=Date.now()+3600000;
    const generation={provider:"shop",generation:1,planId:target.planId,state:"released",rollbackUntil:0};
    const rules={complete:true,validUntil:until,undo:3,generations:[generation],queues:[]};
    const history=sqliteHistory(db,()=>rules);
    const docs=(await createReferenceRuntime({...options,store:history.store,manifest})).documents(edit.persistentId);
    const id="privateDoc",allow=async()=>true;
    let head=await docs.initialize(id,"epoch",initial);
    let first;
    for(let i=1;i<=24;i++){
      const request=docs.draft(head,"batch"+i,[{...intent[0],change:{op:"set",name:"f17",values:[String(i)]}}]).edit;
      first??=request;
      assert.equal((await docs.commit(request,"user",allow)).status,200);
      head=await docs.read(id);
    }
    const preview=()=>history.preview(target,id);
    // Split the first 16 real commits into independently validated SQLite fragments.
    db.exec("SAVEPOINT split_history");
    try{
      const raw=structuredClone(head);
      raw.segments=[];
      const insert=db.prepare("INSERT INTO mensor_history_v1(digest,packed) VALUES(?,?)");
      for(let i=0;i<16;i++){
        const bytes=Buffer.from(JSON.stringify({receipts:raw.receipts.splice(0,1),patches:raw.journal.patches.splice(0,1)}));
        const digest=createHash("sha256").update(bytes).digest("hex");
        insert.run(digest,deflateRawSync(bytes).toString("base64"));
        raw.segments.push({digest,count:1,size:bytes.length});
      }
      db.prepare("UPDATE mensor_documents_v1 SET data=?").run(JSON.stringify(raw));
      const batched=sqliteHistory(db,()=>rules,{batchSize:32});
      assert.deepEqual(await batched.replay(target,id,15),await history.replay(target,id,15));
      assert.deepEqual(await batched.undoDraft(target,id,"test"),await history.undoDraft(target,id,"test"));
      assert.equal(await batched.restore(target,id,head.revision),head.revision+1);
      assert.deepEqual(await docs.read(id),{...head,revision:head.revision+1});
    }finally{
      db.exec("ROLLBACK TO split_history");
      db.exec("RELEASE split_history");
    }
    const held=async()=>assert.equal((await preview()).status,"hold");
    for(const patch of [{complete:false},{validUntil:0},{undo:24},{queues:[{lastCommit:0,reconnectUntil:null}]},
      {queues:[{lastCommit:0,reconnectUntil:until}]},{generations:[]},
      ...[{rollbackUntil:null},{rollbackUntil:until},{state:"unknown"},{state:"retained"},{provider:"other"}]
        .map(change=>({generations:[{...generation,...change}]}))]){
      const save={...rules};
      Object.assign(rules,patch);
      await held();
      Object.assign(rules,save);
    }
    rules.undo=23;
    assert.equal((await preview()).reason,"below-savings-target");
    rules.undo=3;
    const row=db.prepare("SELECT data FROM mensor_documents_v1").get().data;
    const corrupt=JSON.parse(row);
    corrupt.journal.patches.at(-1).batchId="otherBatch";
    const replace=db.prepare("UPDATE mensor_documents_v1 SET data=?");
    replace.run(JSON.stringify(corrupt));
    await assert.rejects(history.replay(target,id,24),/History mismatch/);
    await assert.rejects(history.undoDraft(target,id,"bad"),/History mismatch/);
    replace.run(row);
    const report=await preview();
    assert.equal(report.through,21);
    assert.ok(!JSON.stringify(report).includes(id));
    const count=()=>db.prepare("SELECT count(*) AS n FROM mensor_history_v1").get().n;
    assert.equal(count(),0);
    rules.queues=[{lastCommit:16,reconnectUntil:until}];
    assert.equal((await preview()).through,16);
    await assert.rejects(history.publish(target,id,report.ticket));
    rules.queues=[];
    db.exec("CREATE TRIGGER fail_pack BEFORE UPDATE ON mensor_documents_v1 BEGIN SELECT RAISE(ABORT,'stop'); END");
    await assert.rejects(history.publish(target,id,report.ticket),/stop/);
    assert.equal(count(),0);
    assert.deepEqual(await docs.read(id),head);
    db.exec("DROP TRIGGER fail_pack");
    db.exec("CREATE TRIGGER rollback_pack BEFORE UPDATE ON mensor_documents_v1 BEGIN SELECT RAISE(ROLLBACK,'write stopped'); END");
    await assert.rejects(history.publish(target,id,report.ticket),error=>{
      assert.ok(error instanceof AggregateError);
      assert.equal(error.cause,error.errors[0]);
      assert.match(error.cause.message,/write stopped/);
      assert.match(error.errors[1].message,/no such savepoint: mensor_pack/);
      return true;
    });
    assert.equal(count(),0);
    assert.deepEqual(await docs.read(id),head);
    db.exec("DROP TRIGGER rollback_pack");
    const published=await history.publish(target,id,report.ticket);
    const archived=await docs.read(id);
    const reread=await docs.read(id);
    assert.equal(reread.journal.patches[0],archived.journal.patches[0]);
    assert.ok(Object.isFrozen(reread.journal.patches[0].changes[0].change.values));
    assert.deepEqual(reread.receipts,head.receipts);
    db.exec("SAVEPOINT changed_segment");
    try{
      db.exec("UPDATE mensor_documents_v1 SET data=json_set(data,'$.segments[0].count',1)");
      await assert.rejects(docs.read(id),/History mismatch/);
    }finally{
      db.exec("ROLLBACK TO changed_segment");
      db.exec("RELEASE changed_segment");
    }
    assert.equal(count(),1);
    await assert.rejects(history.publish(target,id,report.ticket));
    assert.deepEqual((await docs.lookup(first,"user",allow)).receipt,head.receipts[0]);
    assert.equal((await docs.commit(first,"user",allow)).status,409);
    assert.equal((await history.replay(target,id,5)).entries[0].value,"5");
    await assert.rejects(history.undoDraft(target,id,"over",4));
    const undo=await history.undoDraft(target,id,"back",3);
    for(const json of [true,false]){
      db.exec("SAVEPOINT replay_cost");
      try{
        let fullReads=0;
        const measured=sqliteHistory({exec:sql=>db.exec(sql),prepare(sql){
          if(!json&&sql.includes("json_extract")) throw new Error("no such function: json_extract");
          const stmt=db.prepare(sql);
          if(!sql.startsWith("SELECT")||!sql.includes("mensor_documents_v1")) return stmt;
          return {get(...args){
            const row=stmt.get(...args);
            if(row?.data) fullReads++;
            return row;
          }};
        }},()=>rules);
        const writer=(await createReferenceRuntime({...options,manifest,store:measured.store})).documents(edit.persistentId);
        assert.equal((await writer.commit(undo,"user",allow,allow)).status,200);
        assert.equal(fullReads,json?1:3);
        const saved=await writer.read(id);
        assert.equal(saved.data.commit,25);
        assert.equal(saved.data.entries[0].value,"21");
        assert.deepEqual(saved.receipts.slice(0,24),head.receipts);
        assert.equal(saved.receipts[24].batch,"back");
      }finally{
        db.exec("ROLLBACK TO replay_cost");
        db.exec("RELEASE replay_cost");
      }
    }
    assert.equal((await docs.commit(undo,"user",async()=>false)).status,403);
    assert.equal((await docs.commit(undo,"user",allow)).status,200);
    await assert.rejects(history.restore(target,id,published.revision));
    const latest=await docs.read(id);
    assert.equal(latest.data.entries[0].value,"21");
    await history.restore(target,id,latest.revision);
    assert.deepEqual(await docs.read(id),{...latest,revision:latest.revision+1});
    assert.equal(count(),1);
    await history.publish(target,id,(await preview()).ticket);
    rules.undo=0;
    const more=await preview();
    assert.equal(more.from,23);
    await history.publish(target,id,more.ticket);
    assert.deepEqual((await docs.read(id)).receipts,latest.receipts);
    assert.equal((await history.replay(target,id,25)).entries[0].value,"21");
    db.exec("UPDATE mensor_history_v1 SET packed='broken'");
    await assert.rejects(docs.read(id));
  }finally{db.close();}
});

test("history cannot reconstruct pre-journal commits from receipts",async()=>{
  const db=await database(":memory:");
  try{
    const manifest=await compileManifest(mixed);
    const target=manifest.actions.find(a=>a.action.persistentId===edit.persistentId);
    const open=async store=>(await createReferenceRuntime({...options,manifest,store})).documents(edit.persistentId);
    const old=await open(sqliteStore(db));
    const base=await old.initialize("prior","epoch",initial);
    const first=old.draft(base,"old",intent).edit;
    const allow=async()=>true;
    assert.equal((await old.commit(first,"user",allow)).status,200);
    const history=sqliteHistory(db,()=>({complete:true,undo:1,validUntil:Date.now()+60000,queues:[],
      generations:[{generation:1,provider:"shop",planId:target.planId,state:"released",rollbackUntil:0}]}));
    const docs=await open(history.store);
    const change=docs.draft(await docs.read("prior"),"new",intent).edit;
    assert.equal((await docs.commit(change,"user",allow)).status,200);
    assert.equal((await docs.lookup(first,"user",allow)).status,200);
    assert.equal((await history.preview(target,"prior")).status,"hold");
    await assert.rejects(history.replay(target,"prior",0));
    await assert.rejects(old.read("prior"),/sqliteHistory/);
  }finally{db.close();}
});

async function rehearsalInputs(){
  const baseline={...mixed,generation:2,features:[...mixed.features,{version:3,id:"other",actions:[
    {...post,persistentId:"act_00000007",formId:"otherForm",path:"/other",atomicGroup:"other",
      fields:[{...post.fields[0],id:"otherValue"}]}]}]};
  const source={...baseline,generation:3};
  const providers=await registryFor(await buildRevision(source,baseline));
  const revision=await buildRevision(source,baseline,providers);
  const {observation,environment,evidence}=await recoveryProof(revision);
  const keys=generateKeyPairSync("ed25519");
  const trust={environment,observer:"runner",publicKey:keys.publicKey.export({format:"pem",type:"spki"}),providers};
  const signed=async groups=>{
    const o={...observation,providers:await observeProviders(revision.providers,groups,async row=>[row])};
    return {environment,evidence,observation:o,signature:sign(null,Buffer.from(await hash(o)),keys.privateKey).toString("base64")};
  };
  const full=await signed(revision.marker.order.forward),partial=await signed(["orders"]);
  const change=n=>[{...intent[0],change:{...intent[0].change,values:[String(n)]}}];
  const fixture={edit:edit.persistentId,post:post.persistentId,initial,fields:{f17:"4"},
    history:Array.from({length:10},(_,i)=>change(i+1)),delayed:change(12),offline:change(13)};
  const missing={environment,evidence,observation,
    signature:sign(null,Buffer.from(await hash(observation)),keys.privateKey).toString("base64")};
  return {source,baseline,full,partial,trust,fixture,change,missing,environment,evidence};
}

for(const scenario of ["confirmed","provider-uncertain"]) test("lost reply follow-up: "+scenario,async()=>{
  const {source,baseline,full,partial,trust,fixture}=await rehearsalInputs();
  const inputs=structuredClone([source,baseline,full,partial,trust,fixture]);
  const original=structuredClone(inputs);
  const result=await rehearseRecoveryFollowUp(...inputs,scenario);
  const recovered=scenario==="confirmed";
  const commit=fixture.history.length+2;
  assert.deepEqual(result,{
    schemaVersion:1,mode:"shadow",approved:false,scenario,
    status:recovered?"recovered":"stopped",stage:recovered?"verify":"providers",
    reason:recovered?"local-only":"provider-recovery-unverified",
    steps:["detect","receipt","replay","pause",...(recovered?["providers","adopt","verify"]:[])],
    confirmedCommit:commit,finalCommit:recovered?commit:null
  });
  assert.deepEqual(inputs,original);
  assert.ok(Object.isFrozen(result.steps));
  const text=JSON.stringify(result);
  for(const secret of [trust.publicKey,full.signature,partial.signature,"f17","_bc_csrf","orderForm","editForm","batchId"])
    assert.ok(!text.includes(secret));
});

test("recovery follow-up never bypasses the original review or leaks failed inputs",async()=>{
  const {source,baseline,full,partial,trust,fixture,missing}=await rehearsalInputs();
  const run=(review,f=fixture,scenario)=>rehearseRecoveryFollowUp(source,baseline,full,review,trust,f,scenario);
  await assert.rejects(run(partial,fixture,"lost-reply"),/Unknown recovery follow-up/);
  for(const [result,status,reason] of [
    [await run(missing),"hold","provider-observation-incomplete"],
    [await run({...partial,signature:"invalid"}),"blocked","observation-signature-invalid"],
    [await run(partial,{...fixture,fields:{f17:"private-invalid-value"}}),"blocked","post-not-confirmed"]
  ]){
    assert.deepEqual(result,{schemaVersion:1,mode:"shadow",approved:false,scenario:"confirmed",
      status,stage:"detect",reason,steps:[],confirmedCommit:null,finalCommit:null});
  }
});

test("shadow rehearsal fences the rollback writer and never approves external deployment",async()=>{
  const {source,baseline,full,partial,trust,fixture,change,environment,evidence}=await rehearsalInputs();
  const run=(f=fixture,p=partial)=>rehearseRecovery(source,baseline,full,p,trust,f);
  for(let trial=0;trial<3;trial++){
    const result=await run();
    assert.equal(result.status,"replayed",JSON.stringify(result));
    assert.equal(result.stage,"reconnect");
    assert.equal(result.approved,false);
    assert.deepEqual(result.forms,[post.formId,edit.formId]);
    assert.equal((await run(fixture,{environment,evidence})).status,"hold");
    const forged=await run(fixture,{...partial,signature:"invalid"});
    assert.equal(forged.status,"blocked");
    assert.equal(forged.stage,"review");
    const bad=await run({...fixture,fields:{f17:"private-invalid-value"}});
    assert.equal(bad.status,"blocked");
    assert.equal(bad.stage,"submit");
    assert.deepEqual(bad.forms,[post.formId]);
    assert.ok(!JSON.stringify(bad).includes("private-invalid-value"));
  }
  const short=await run({...fixture,history:[]});
  assert.equal(short.status,"hold");
  assert.equal(short.stage,"compact");
  const rejected=await run({...fixture,offline:change(51)});
  assert.equal(rejected.status,"blocked",JSON.stringify(rejected));
  assert.equal(rejected.stage,"partial");
  assert.equal(rejected.reason,"invalid-destination-values");
  assert.deepEqual(rejected.forms,[edit.formId]);
},30000);

const stages=["review","submit","disconnect","partial","late-response","compact","rollback","reconnect"];
test("detailed shadow success preserves the summary and distinguishes invalid signatures",async()=>{
  const {source,baseline,full,partial,trust,fixture}=await rehearsalInputs();
  const trace=(f=fixture,p=partial,scenario="normal")=>
    rehearseRecoveryDetailed(source,baseline,full,p,trust,f,scenario);
  const success=await trace();
  assert.deepEqual(success.summary,await rehearseRecovery(source,baseline,full,partial,trust,fixture));
  assert.equal(success.approved,false);
  assert.equal(success.mode,"shadow");
  assert.equal(success.firstFailure,null);
  assert.deepEqual(success.steps.map(row=>row.stage),stages);
  assert.ok(success.steps.every(row=>row.expected===row.observed));
  assert.match(success.fingerprint,/^[a-f0-9]{64}$/);
  const forged=await trace(fixture,{...partial,signature:"invalid"});
  assert.equal(forged.firstFailure.code,"observation-signature-invalid");
  assert.equal(forged.summary.reason,"failed-review");
  await assert.rejects(trace(fixture,partial,"private-invalid-value"),/Unknown recovery scenario/);
  assert.notEqual(forged.fingerprint,success.fingerprint);
});

for(const [i,stage] of stages.entries()) test("reproduce first shadow failure without disclosing inputs: "+stage,async()=>{
  const {source,baseline,full,partial,trust,fixture,change,missing}=await rehearsalInputs();
  const now=Date.now,fixed=now();
  Date.now=()=>fixed;
  try{
    const trace=(f=fixture,p=partial,scenario="normal")=>
      rehearseRecoveryDetailed(source,baseline,full,p,trust,f,scenario);
    const cases=[
      ["provider-observation-incomplete",fixture,missing],
      ["post-not-confirmed",{...fixture,fields:{f17:"private-invalid-value"}}],
      ["offline-draft-invalid",{...fixture,offline:[{...intent[0],change:{op:"set",name:"absent",values:["1"]}}]}],
      ["invalid-destination-values",{...fixture,offline:change(51)}],
      ["queue-response-uncertain",fixture,partial,"lost-reply"],
      ["history-mismatch",fixture,partial,"missing-segment"],
      ["provider-rollback-mismatch",fixture,partial,"rollback-drift"],
      ["draft-checkpoint-mismatch",fixture,partial,"concurrent-edit"]
    ];
    const [code,f,p=partial,scenario="normal"]=cases[i];
    const result=await trace(f,p,scenario);
    assert.deepEqual(result,await trace(structuredClone(f),p,scenario));
    assert.equal(result.summary.status,i===0||i===4?"hold":"blocked",JSON.stringify(result));
    assert.equal(result.mode,"shadow");
    assert.equal(result.approved,false);
    assert.equal(result.summary.approved,false);
    assert.equal(result.summary.stage,stages[i]);
    assert.deepEqual(result.firstFailure,{stage:stages[i],code,forms:result.summary.forms});
    assert.deepEqual(result.steps.map(row=>row.stage),stages.slice(0,i+1));
    assert.ok(result.steps.slice(0,-1).every(row=>row.observed===row.expected));
    assert.equal(result.steps.at(-1).observed,code);
    assert.deepEqual(result.steps.at(-1).forms,result.summary.forms);
    assert.ok(result.summary.forms.length);
    assert.match(result.fingerprint,/^[a-f0-9]{64}$/);
    assert.equal(result.fingerprint,createHash("sha256").update(JSON.stringify(["mensor-rehearsal/1",scenario,
      source,baseline,full,p,trust,f])).digest("hex"));
    if(scenario==="normal") assert.deepEqual(result.summary,await rehearseRecovery(source,baseline,full,p,trust,f));
    const text=JSON.stringify(result);
    for(const value of ["private-invalid-value","PUBLIC KEY",full.signature,partial.signature,JSON.stringify("f17"),"_bc_csrf"])
      assert.equal(text.includes(value),false);
  }finally{Date.now=now;}
});

async function expansionFixture(){
  const source={...order,generation:2};
  const {releaseId}=await buildRevision(source,order);
  const project="expansion/next.json",baseline="expansion/live.json";
  mkdirSync("expansion",{recursive:true});
  const write=(path,value)=>writeFileSync(path,JSON.stringify(value));
  write(project,source);
  write(baseline,order);
  const registry={schemaVersion:1,releaseId,consumers:[]};
  const decisions={normal:"checks-passed",hold:"hold",block:"blocked",recovery:"restored"};
  const files=[],records=[],keys=new Map();
  const now=Date.now();
  async function signed(payload){
    const message=await hash(["mensor-external-run/1",payload]);
    return {payload,signature:sign(null,Buffer.from(message),keys.get(payload.consumer)).toString("base64")};
  }
  for(const id of ["A","B"]){
    const pair=generateKeyPairSync("ed25519");
    keys.set(id,pair.privateKey);
    const consumer={id,environment:"ci-"+id,workloadId:await hash(["deployment",id]),
      publicKey:pair.publicKey.export({type:"spki",format:"pem"}),scenarios:[]};
    registry.consumers.push(consumer);
    for(const [scenario,expected] of Object.entries(decisions)){
      const scope={scenario,affectedForms:[post.formId],firstFailingStage:
        scenario==="hold"?"review":scenario==="block"?"submit":null};
      consumer.scenarios.push(scope);
      for(let n=1;n<=3;n++){
        const runId=id+"-"+scenario+"-"+n;
        const state=await hash(["restored",runId]);
        const record=await signed({...scope,schemaVersion:1,mode:"external",consumer:id,runId,releaseId,
          workloadId:consumer.workloadId,environment:consumer.environment,expected,observed:expected,
          issuedAt:now-1000,expiresAt:now+300000,lostEdits:0,duplicateConfirmations:0,falseApprovals:0,
          providerEvidence:await hash(["observation",runId]),
          restoreEvidence:{before:state,after:state,receipt:await hash(["restore",runId])}});
        const file="expansion/"+runId+".json";
        files.push(file);
        records.push(record);
        write(file,record);
      }
    }
  }
  const path=process.cwd()+"/consumers.json";
  const args=["expansion",project,baseline];
  async function run(inputs=files,config=registry,csv=false,explain=false,command="expansion"){
    write(path,config);
    const env={MENSOR_CONSUMERS_FILE:path,MENSOR_PROVIDERS_FILE:""};
    const old=Object.keys(env).map(name=>[name,process.env[name]]);
    let stdout="";
    try{
      Object.assign(process.env,env);
      const exit=await runCli([...(explain?["explain"]:[]),command,project,baseline,...(csv?["--csv"]:[]),...inputs],s=>stdout+=s,assert.fail);
      return {exit,body:csv?stdout:JSON.parse(stdout)};
    }finally{
      for(const [key,value] of old) if(value===undefined) delete process.env[key];else process.env[key]=value;
    }
  }
  async function plan(inputs=files,config=registry){
    const result=await run(inputs,config,false,false,"expansion-plan");
    const legacy=await run(inputs,config);
    assert.equal(result.exit,legacy.exit);
    for(const key of ["status","credited","required","submitted","releaseId","approved","issues","rejected"])
      assert.deepEqual(result.body[key],legacy.body[key],key);
    assert.equal(result.body.scope,"expansion-plan");
    assert.equal(result.body.approved,false);
    return result.body;
  }
  return {run,plan,files,registry,records,path,args,releaseId,signed,now,write};
}

test("expansion counts only independent signed external runs and never grants deployment",async()=>{
  const {run,files,registry,records,path,args,releaseId,signed,now,write}=await expansionFixture();
  const passed=await run();
  assert.equal(passed.exit,0,JSON.stringify(passed.body));
  assert.equal(passed.body.status,"eligible");
  assert.equal(passed.body.approved,false);
  assert.equal(passed.body.credited,24);
  const schema=JSON.parse(readFileSync("node_modules/@0disoft/mensor-contract/schemas/consumer-registry-v1.schema.json","utf8"));
  const consumers=schema.properties.consumers;
  const scenarios=consumers.items.properties.scenarios;
  assert.equal(consumers.minItems,consumers.maxItems);
  assert.equal(scenarios.minItems,scenarios.maxItems);
  assert.equal(scenarios.minItems,scenarios.items.properties.scenario.enum.length);
  assert.equal(passed.body.required,consumers.minItems*scenarios.minItems*3);
  assert.equal(passed.body.required,24);
  assert.equal(passed.body.releaseId,releaseId);
  assert.equal("routing" in passed.body,false);
  for(const row of passed.body.coverage) assert.deepEqual(row.counts,{normal:3,hold:3,block:3,recovery:3});
  const priorRegistry=process.env.MENSOR_CONSUMERS_FILE;
  try{
    delete process.env.MENSOR_CONSUMERS_FILE;
    let diagnostic="";
    assert.equal(await runCli(["explain",...args],s=>diagnostic+=s,assert.fail),2);
    assert.equal(JSON.parse(diagnostic).code,"trust.consumers");
    assert.equal(JSON.parse(diagnostic).location,"MENSOR_CONSUMERS_FILE");
  }finally{if(priorRegistry!==undefined) process.env.MENSOR_CONSUMERS_FILE=priorRegistry;}
  const csv=await run(files,registry,true);
  assert.equal(csv.exit,0);
  const lines=csv.body.trim().split("\r\n");
  assert.equal(lines.length,25);
  assert.equal(lines[0],"consumer,scenario,run,release_id,environment,expected,observed,first_failing_stage,affected_forms,lost_edits,duplicate_confirmations,false_approvals,provider_evidence,restore_evidence");
  assert.ok(lines.some(line=>line.includes(",blocked,blocked,submit,")));
  assert.ok(!csv.body.includes("PUBLIC KEY")&&!csv.body.includes(records[0].signature));
  writeFileSync("expansion/report.csv",csv.body);
  const empty=await run(["expansion/report.csv"]);
  assert.equal(empty.exit,2);
  assert.equal(empty.body.credited,0);
  assert.equal((await run([])).body.credited,0);
  for(const change of [
    r=>r.releaseId=records[0].payload.providerEvidence,
    r=>r.consumers[1].workloadId=r.consumers[0].workloadId,
    r=>r.consumers[0].publicKey="invalid",
    r=>r.consumers[0].scenarios[0].affectedForms=["unknownForm"]
  ]){
    const invalid=structuredClone(registry);
    change(invalid);
    const diagnostic=await run([],invalid,false,true);
    assert.equal(diagnostic.exit,2);
    assert.equal(diagnostic.body.code,"expansion.registry");
    assert.equal(diagnostic.body.location,"MENSOR_CONSUMERS_FILE");
  }
  const incomplete=await run([],registry,false,true);
  assert.equal(incomplete.body.code,"expansion.hold");
  assert.equal(incomplete.body.location,"EVIDENCE");
  const foreign=await run(files,{...registry,releaseId:records[0].payload.providerEvidence});
  assert.equal(foreign.exit,2);
  assert.ok(foreign.body.issues.includes("registry-release-mismatch"));
  const short=await run(files.slice(1));
  assert.equal(short.exit,2);
  assert.equal(short.body.credited,23);
  const expiredCopy={...records[0].payload,expiresAt:now};
  write("expansion/expired.json",await signed(expiredCopy));
  const renewed=await run(["expansion/expired.json",...files]);
  assert.equal(renewed.exit,2);
  assert.equal(renewed.body.credited,24);
  assert.deepEqual(renewed.body.rejected,[{file:1,reason:"expired"}]);
  const duplicated=await run([...files,files[0]]);
  assert.equal(duplicated.exit,2);
  assert.equal(duplicated.body.credited,24);
  for(const field of ["id","publicKey","workloadId"]){
    const copy=structuredClone(registry);
    copy.consumers[1][field]=copy.consumers[0][field];
    const rejected=await run(files,copy);
    assert.equal(rejected.exit,2);
    assert.equal(rejected.body.credited,0);
    assert.ok(rejected.body.issues.includes("consumers-not-independent"));
  }
  const first=records[0],other=records[1].payload;
  const unbalanced={...first.payload,scenario:"hold",firstFailingStage:"review",expected:"hold",observed:"hold"};
  write(files[0],await signed(unbalanced));
  const uneven=await run();
  assert.equal(uneven.exit,2);
  assert.equal(uneven.body.credited,23);
  assert.equal(uneven.body.required,24);
  assert.ok(uneven.body.issues.includes("incomplete-coverage"));
  assert.equal(uneven.body.rejected.length,0);
  for(const [change,reason,exit=2] of [
    [p=>p.runId=other.runId,"duplicate-run-or-evidence"],
    [p=>p.providerEvidence=other.providerEvidence,"duplicate-run-or-evidence"],
    [p=>p.restoreEvidence.receipt=other.restoreEvidence.receipt,"duplicate-run-or-evidence"],
    [p=>p.mode="shadow","invalid-external-run"],
    [p=>p.releaseId=other.providerEvidence,"foreign-release"],
    [p=>p.environment="wrong","consumer-binding-mismatch"],
    [p=>p.expiresAt=now,"expired"],
    [p=>delete p.restoreEvidence,"invalid-external-run"],
    [p=>p.restoreEvidence.after=other.restoreEvidence.after,"restore-mismatch"],
    [p=>p.expected=p.observed="blocked","unexpected-decision"],
    [p=>p.observed="hold","unexpected-decision"],
    [p=>p.affectedForms=["unrelated"],"scope-mismatch"],
    [p=>p.firstFailingStage="unrelated","scope-mismatch"],
    ...["lostEdits","duplicateConfirmations","falseApprovals"].map(k=>[p=>p[k]=1,"safety-incident",1])
  ]){
    const payload=structuredClone(first.payload);
    change(payload);
    write(files[0],await signed(payload));
    const result=await run();
    assert.equal(result.exit,exit,reason);
    assert.ok(result.body.rejected.some(r=>r.reason===reason),JSON.stringify(result.body));
    assert.equal(result.body.approved,false);
    assert.ok(result.body.credited<24);
  }
  write(files[0],{...first,signature:records[1].signature});
  const forged=await run();
  assert.equal(forged.exit,2);
  assert.deepEqual(forged.body.rejected,[{file:1,reason:"invalid-signature"}]);
  write(files[0],first);
  const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js",...args,...files],
    {encoding:"utf8",env:{...process.env,MENSOR_CONSUMERS_FILE:path,MENSOR_PROVIDERS_FILE:""}});
  assert.equal(cli.status,0,cli.stderr+cli.stdout);
  assert.deepEqual(JSON.parse(cli.stdout),passed.body);
});

test("expansion plan caps credit by scenario and predicts only actual losses",async()=>{
  const {plan,run,files,records,now,write,signed,registry,args,path}=await expansionFixture();
  const originalNow=Date.now;
  try{
    Date.now=()=>now;
    const empty=await plan([]);
    assert.equal(empty.deficits.length,8);
    assert.ok(empty.deficits.every(row=>row.missing===3&&row.credited===0));
    assert.equal(empty.nextLoss,null);
    const short=await plan(files.slice(1));
    assert.equal(short.priority,"collect");
    assert.equal(short.credited,23);
    assert.deepEqual(short.deficits,[{consumer:"A",scenario:"normal",credited:2,missing:1}]);
    const full=await plan();
    assert.equal(full.priority,"monitor");
    assert.deepEqual(full.deficits,[]);
    assert.equal(full.nextLoss.remaining,0);
    assert.equal(full.nextLoss.affected.length,8);
    const first=records[0].payload;
    write(files[0],await signed({...first,scenario:"hold",expected:"hold",observed:"hold",firstFailingStage:"review"}));
    const uneven=await plan();
    assert.equal(uneven.credited,23);
    assert.deepEqual(uneven.deficits,short.deficits);
    write(files[0],await signed({...first,expiresAt:now+60000}));
    for(const i of [1,2,12]) write(files[i],await signed({...records[i].payload,expiresAt:now+120000}));
    const extra="expansion/surplus.json";
    write(extra,await signed({...first,runId:"extra",providerEvidence:await hash("extra-provider"),
      restoreEvidence:{...first.restoreEvidence,receipt:await hash("extra-receipt")}}));
    const all=[...files,extra];
    const surplus=await plan(all);
    assert.equal(surplus.credited,24);
    const raw=await run(all);
    assert.deepEqual(raw.body.coverage.find(row=>row.consumer==="A").counts,{normal:4,hold:3,block:3,recovery:3});
    assert.equal(raw.body.submitted,25);
    const csv=await run(all,registry,true);
    assert.equal(csv.body.trimEnd().split("\r\n").length,26);
    assert.ok(csv.body.includes("A,normal,extra,"));
    assert.deepEqual(surplus.deficits,[]);
    assert.deepEqual(surplus.nextLoss,{at:now+120000,remaining:21,affected:[
      {consumer:"A",scenario:"normal",lost:2},{consumer:"B",scenario:"normal",lost:1}
    ]});
    assert.deepEqual((await plan([...all].reverse())).nextLoss,surplus.nextLoss);
    Date.now=()=>now+60000;
    const expired=await plan(all);
    assert.equal(expired.priority,"rejected");
    assert.deepEqual(expired.deficits,[]);
    assert.deepEqual(expired.nextLoss,surplus.nextLoss);
    assert.deepEqual(expired.rejected,[{file:1,reason:"expired"}]);
    Date.now=()=>now+120000;
    const loss=await plan(all);
    assert.equal(loss.credited,surplus.nextLoss.remaining);
    assert.deepEqual(loss.deficits.map(r=>r.missing),[2,1]);
    write(files[0],records[0]);
    const renewed=await plan(all);
    assert.equal(renewed.credited,22);
    assert.equal(renewed.status,"hold");
    const cli=spawnSync(process.execPath,["node_modules/@0disoft/mensor-cli/bin.js","expansion-plan",...args.slice(1),...all],
      {encoding:"utf8",env:{...process.env,MENSOR_CONSUMERS_FILE:path,MENSOR_PROVIDERS_FILE:""}});
    assert.equal(cli.status,0,cli.stderr);
    assert.deepEqual(JSON.parse(cli.stdout).deficits,[]);
    for(const value of [registry.consumers[0].publicKey,first.providerEvidence,records[0].signature,extra,path])
      assert.ok(!cli.stdout.includes(value));
  }finally{Date.now=originalNow;}
});

test("expansion plan keeps incidents and rejected or synthetic evidence separate from missing runs",async()=>{
  const {plan,files,records,registry,signed,write,args}=await expansionFixture();
  const linked=structuredClone(registry);
  linked.consumers[1].publicKey=linked.consumers[0].publicKey;
  const invalid=await plan(files,linked);
  assert.equal(invalid.priority,"registry");
  assert.equal(invalid.deficits,null);
  assert.equal(invalid.nextLoss,null);
  assert.equal(invalid.credited,0);
  const duplicate=await plan([...files,files[0]]);
  assert.equal(duplicate.status,"hold");
  assert.equal(duplicate.credited,24);
  assert.deepEqual(duplicate.deficits,[]);
  assert.equal(duplicate.priority,"rejected");
  assert.deepEqual(duplicate.rejected,[{file:25,reason:"duplicate-run-or-evidence"}]);
  const extra="expansion/untrusted.json";
  const {source,baseline,full,partial,trust,fixture}=await rehearsalInputs();
  write(extra,await rehearseRecoveryFollowUp(source,baseline,full,partial,trust,fixture));
  const shadow=await plan([extra]);
  assert.equal(shadow.credited,0);
  assert.deepEqual(shadow.rejected,[{file:1,reason:"invalid-external-run"}]);
  write(extra,{...records[0],signature:records[1].signature});
  const forged=await plan([...files,extra]);
  assert.equal(forged.credited,24);
  assert.equal(forged.priority,"rejected");
  assert.deepEqual(forged.rejected,[{file:25,reason:"invalid-signature"}]);
  write(extra,await signed({...records[0].payload,lostEdits:1}));
  const incident=await plan([...files,extra,files[0]]);
  assert.equal(incident.status,"blocked");
  assert.equal(incident.priority,"incident");
  assert.equal(incident.credited,24);
  assert.deepEqual(incident.deficits,[]);
  assert.deepEqual(incident.rejected.map(r=>r.reason),["safety-incident","duplicate-run-or-evidence"]);
  let usage="";
  assert.equal(await runCli(["expansion-plan",...args.slice(1),"--csv"],assert.fail,s=>usage+=s),3);
  assert.match(usage,/expansion-plan/);
});
