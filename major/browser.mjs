import {createRolloutRuntime} from "@0disoft/mensor-reference-runtime/rollout";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {compileManifest} from "@0disoft/mensor-contract";
import {createSuccessionRuntime,memoryStore,createReferenceRuntime,sqliteClaims} from "@0disoft/mensor-reference-runtime";

const {chromium}=await import(pathToFileURL(process.env.MENSOR_PLAYWRIGHT));
const manifest=await compileManifest(JSON.parse(readFileSync("order.json","utf8")));
let app,origin;
const server=createServer(async (req,res)=>{
  if(req.url==="/journal.js"){
    res.writeHead(200,{"Content-Type":"text/javascript"}).end(readFileSync("node_modules/@0disoft/mensor-reference-runtime/queue-api.js"));return;
  }
  if(req.url==="/queue.js"){
    res.writeHead(200,{"Content-Type":"text/javascript"}).end(readFileSync("node_modules/@0disoft/mensor-reference-runtime/queue.js"));return;
  }
  if(req.url==="/offline"){
    res.writeHead(200,{"Content-Type":"text/html"}).end("<title>Offline</title>");return;
  }
  if(req.url.startsWith("/receipt/")){
    res.writeHead(200,{"Content-Type":"text/plain"}).end(req.url);return;
  }
  const chunks=[];
  for await(const part of req) chunks.push(part);
  const result=await app.fetch(new Request(new URL(req.url,origin),{method:req.method,headers:req.headers,
    ...(req.method==="POST"?{body:Buffer.concat(chunks)}:{})}));
  res.writeHead(result.status,Object.fromEntries(result.headers)).end(await result.text());
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
origin="http://127.0.0.1:"+server.address().port;
let browser;
try{
  const purchases=[];
  app=await createReferenceRuntime({origin,manifest,authenticate:()=>({principal:"tester",csrf:"test-token"}),
    guards:{"member@1":()=>true},validators:{"stock@1":ctx=>ctx.input.qty!==2},
    handlers:{"buy@1":ctx=>{purchases.push(ctx.input.qty);return "/receipt/"+ctx.input.qty;}}});
  browser=await chromium.launch({channel:"chrome",headless:true});
  const page=await browser.newPage({javaScriptEnabled:false});
  page.setDefaultTimeout(10000);
  await page.goto(origin+manifest.actions[0].transport.action);
  const input=page.locator('[name="f17"]');
  const submit=async (qty,status)=>{
    await input.fill(qty);
    const response=page.waitForResponse(r=>r.request().method()==="POST");
    await page.getByRole("button").click();
    assert.equal((await response).status(),status);
  };
  await submit("2",422);
  assert.equal(await input.inputValue(),"2");
  await submit("3",303);
  await page.waitForURL(origin+"/receipt/3");
  assert.deepEqual(purchases,[3]);
  console.log("Chrome without JavaScript: 422 preserved, 303 receipt, single execution.");
  const succession=JSON.parse(readFileSync("split.json","utf8"));
  const twin=await browser.newPage({javaScriptEnabled:false});
  await page.goto(origin+manifest.actions[0].transport.action);
  await twin.goto(origin+manifest.actions[0].transport.action);
  await input.fill("11");
  await twin.locator('[name="f17"]').fill("11");
  const {DatabaseSync}=await import("node:sqlite");
  const db=new DatabaseSync(":memory:");
  try{
    const rules={guards:{"member@1":()=>true},validators:{"stock@1":()=>true}};
    const calls=[];
    const count=ctx=>{calls.push([ctx.action,ctx.input]);return "/receipt/11";};
    app=await createSuccessionRuntime(succession.source,succession.baseline,succession.input,succession.trust,{
      origin,authenticate:()=>({principal:"tester",csrf:"test-token"}),
      previous:{...rules,handlers:{"buy@1":count}},current:{...rules,handlers:{"save@1":count,"final@1":count}},
      identify:()=>({intent:"draft",batch:"retained-tab"}),claim:sqliteClaims(db)});
    await submit("11",303);
    await page.waitForURL(origin+"/receipt/11");
    app.rollback();
    const result=twin.waitForResponse(r=>r.request().method()==="POST");
    await twin.getByRole("button").click();
    assert.equal((await result).status(),409);
    assert.deepEqual(calls,[["act_00000021",Object.assign(Object.create(null),{save:11})]]);
    console.log("Chrome without JavaScript: split selected draft only and rollback fenced the duplicate.");
  }finally{db.close();await twin.close();}
  const {source,order,input:proof,trust,oldPath,newPath}=JSON.parse(readFileSync("rollout.json","utf8"));
  const registrations=(key,gen)=>({guards:{"member@1":()=>true},validators:{"stock@1":()=>true},
    handlers:{"buy@1":ctx=>{purchases.push([gen,ctx.input[key]]);return "/receipt/"+ctx.input[key];}}});
  app=await createRolloutRuntime(source,order,proof,trust,{origin,authenticate:()=>({principal:"tester",csrf:"test-token"}),
    previous:registrations("qty",1),current:registrations("amount",2),canary:()=>true});
  await page.goto(origin+oldPath);
  await input.fill("7");
  app.advance("canary");
  const recent=await browser.newPage({javaScriptEnabled:false});
  await recent.goto(origin+newPath);
  await recent.locator('[name="f18"]').fill("8");
  app.advance("active");
  await page.getByRole("button").click();
  await page.waitForURL(origin+"/receipt/7");
  app.advance("stop-issuing");
  app.advance("drain");
  await recent.getByRole("button").click();
  await recent.waitForURL(origin+"/receipt/8");
  assert.deepEqual(purchases,[3,[2,7],[1,8]]);
  console.log("Chrome without JavaScript: retained tabs submitted once across rollout and rollback.");
  const offline=JSON.parse(readFileSync("offline.json","utf8"));
  const {transfer}=offline;
  let writes=0,principal="user",authorizeLookup=()=>true;
  app=await createReferenceRuntime({origin,manifest:offline.manifest,store:memoryStore(),receipts:{mode:"lookup",authorize:()=>authorizeLookup()},
    authenticate:()=>({principal,csrf:"live"}),guards:{"member@1":()=>true},validators:{"stock@1":()=>true},
    handlers:{"buy@1":()=>"/receipt/1","edit@1":()=>{writes++;return true;}}});
  const docs=app.documents(transfer.original.owner);
  await docs.initialize("offline","epoch",transfer.original.base.entries);
  const context=await browser.newContext();
  async function open(session=context){
    const tab=await session.newPage();
    await tab.goto(origin+"/offline");
    await tab.evaluate(async()=>{
      const {openQueueJournal}=await import("/journal.js");
      window.queue=await openQueueJournal("user");
    });
    return tab;
  }
  async function inspect(tab,state,next,{expired=false,pending=1,offset=0,lastCommit=0}={}){
    const priorWrites=writes;
    const {modes,before,after,status}=await tab.evaluate(async({item,expired})=>{
      const q=window.queue;
      const before=await q.read(item);
      const modes=[];
      const transaction=IDBDatabase.prototype.transaction;
      const now=Date.now;
      let status;
      try{
        if(expired) Date.now=()=>before.transfer.expiresAt;
        IDBDatabase.prototype.transaction=function(...args){
          const tx=transaction.apply(this,args);
          modes.push(tx.mode);
          return tx;
        };
        // Only the stored transfer may determine expiry, even for a stale caller.
        status=await q.status({...item,expiresAt:expired?Number.MAX_SAFE_INTEGER:0});
      }finally{
        IDBDatabase.prototype.transaction=transaction;
        Date.now=now;
      }
      return {modes,before,after:await q.read(item),status};
    },{item:transfer,expired});
    assert.deepEqual(modes,["readonly"]);
    assert.deepEqual(after,before);
    assert.deepEqual(status,{state,pending,offset,lastCommit,evidenceExpired:expired,next});
    assert.equal(writes,priorWrites);
  }
  const a=await open(),b=await open();
  await context.setOffline(true);
  await a.evaluate(item=>window.queue.stage(item),transfer);
  const recovered=await b.evaluate(()=>window.queue.recover("saved","offline","epoch"));
  assert.deepEqual(recovered.transfer.original,transfer.original);
  await inspect(b,"staged",["activate","restore"]);
  await inspect(a,"staged",["renew-evidence","restore"],{expired:true});
  await assert.rejects(b.evaluate(item=>window.queue.status({...item,actor:"other"}),transfer),/owner/);
  await b.evaluate(item=>window.queue.activate(item),transfer);
  await inspect(a,"active",["sendNext","restore","refresh"]);
  await inspect(b,"active",["refresh"],{expired:true});
  await assert.rejects(a.evaluate(async item=>{
    const now=Date.now;
    try{
      Date.now=()=>item.expiresAt;
      await window.queue.sendNext(item,async()=>{throw new Error("Unexpected send");});
    }finally{Date.now=now;}
  },transfer),/Refresh transfer evidence/);
  await inspect(b,"active",["sendNext","restore","refresh"]);
  await context.setOffline(false);
  const send=(tab,queued=transfer)=>tab.evaluate(async item=>{
    let invoked=false;
    try{
      await window.queue.sendNext(item,async(url,edit)=>{
        invoked=true;
        const res=await fetch(url,{method:"POST",body:new URLSearchParams({_bc_csrf:"live",_bc_request:edit.patch.batchId,_bc_patch:JSON.stringify(edit)})});
        if(res.status!==200) throw new Error("Write failed");
        throw new Error("Lost reply");
      });
    }catch(error){return [invoked,error.message];}
  },queued);
  const outcomes=await Promise.all([send(a),send(b)]);
  assert.equal(outcomes.filter(([invoked])=>invoked).length,1);
  assert.equal(outcomes.find(([invoked])=>invoked)[1],"Lost reply");
  assert.equal(writes,1);
  await Promise.all([a,b].map(tab=>inspect(tab,"uncertain",["lookup-receipt"])));
  await a.close();await b.close();
  const reopened=await open();
  assert.equal((await reopened.evaluate(()=>window.queue.recover("saved","offline","epoch"))).state,"uncertain");
  assert.equal((await send(reopened))[0],false);
  await assert.rejects(reopened.evaluate(item=>window.queue.restore(item),transfer),/Reconcile/);
  await inspect(reopened,"uncertain",["lookup-receipt"],{expired:true});
  await reopened.evaluate(expiry=>{
    window.originalNow=Date.now;
    Date.now=()=>expiry;
  },transfer.expiresAt+1);
  const lost=await context.storageState({indexedDB:true});
  const saved=await docs.read("offline");
  assert.equal(saved.data.commit,1);
  const confirm=receipt=>reopened.evaluate(([item,receipt])=>window.queue.reconcile(item,receipt),[transfer,receipt]);
  await assert.rejects(confirm({...saved.receipts[0],actor:"other"}),/matching/);
  await assert.rejects(reopened.evaluate(([item,receipt])=>{
    const pending=window.queue.reconcile(item,receipt);
    receipt.actor="user";
    return pending;
  },[transfer,{...saved.receipts[0],actor:"other"}]),/matching/);
  assert.equal((await reopened.evaluate(item=>window.queue.read(item),transfer)).state,"uncertain");
  const verified=await reopened.evaluate(async item=>{
    const edit=item.pending[0].edit;
    const response=await fetch(item.url,{method:"POST",body:new URLSearchParams({_bc_csrf:"live",_bc_receipt:"lookup",
      _bc_request:edit.patch.batchId,_bc_patch:JSON.stringify(edit)})});
    if(response.status!==200) throw new Error("No receipt");
    return response.json();
  },transfer);
  assert.deepEqual(verified,saved.receipts[0]);
  assert.equal((await confirm(verified)).state,"complete");
  await assert.rejects(confirm(verified),/matching/);
  await inspect(reopened,"complete",[],{expired:true,pending:0,offset:1,lastCommit:1});
  await reopened.evaluate(()=>{Date.now=window.originalNow;});
  assert.equal((await send(reopened))[0],false);
  assert.equal(writes,1);
  // Exercise the helper and the manual path from the same lost reply.
  const recovery=await browser.newContext({storageState:lost});
  const left=await open(recovery),right=await open(recovery);
  const requests=[];
  recovery.on("request",request=>{
    if(request.method()==="POST") requests.push([request.url(),Object.fromEntries(new URLSearchParams(request.postData()))]);
  });
  const credentials={url:transfer.url,actor:"user",csrf:"live"};
  const attempt=await left.evaluate(()=>window.queue.recover("saved","offline","epoch"));
  assert.equal(attempt.state,"uncertain");
  const lookup=(tab,options=credentials,item=attempt)=>tab.evaluate(async([attempt,settings])=>{
    const {recoverReceipt}=await import("/journal.js");
    const result=recoverReceipt(window.queue,attempt,settings);
    attempt.transfer.pending[attempt.offset].edit.patch.batchId="mutated";
    settings.url="/unexpected";
    return result;
  },[item,options]);
  for(const url of ["https://elsewhere.invalid/lookup","//elsewhere.invalid/lookup","/lookup?write=1","/lookup#fragment"])
    await assert.rejects(lookup(left,{...credentials,url}),/same-origin/);
  await assert.rejects(lookup(left,{...credentials,actor:"other"}),/owner/);
  const changed=structuredClone(attempt);
  changed.transfer.pending[0].edit.patch.batchId="wrong";
  assert.deepEqual(await lookup(left,credentials,changed),{status:"unresolved",reason:"stale"});
  assert.equal(requests.length,0);

  await recovery.setOffline(true);
  assert.deepEqual(await lookup(left),{status:"unresolved",reason:"unavailable"});
  await recovery.setOffline(false);
  await inspect(left,"uncertain",["lookup-receipt"]);
  assert.deepEqual(await lookup(left,{...credentials,csrf:"expired"}),{status:"unresolved",reason:"http",httpStatus:403});
  await inspect(left,"uncertain",["lookup-receipt"]);
  principal="other";
  assert.deepEqual(await lookup(right),{status:"unresolved",reason:"http",httpStatus:409});
  principal="user";
  await inspect(right,"uncertain",["lookup-receipt"]);
  for(const status of [403,409]){
    const result=await left.evaluate(async([attempt,credentials,status])=>{
      const {recoverReceipt}=await import("/journal.js");
      const original=window.fetch;
      let cancelled=false,finish,timer;
      const cleanup=new Promise(resolve=>{finish=resolve;});
      window.fetch=async()=>new Response(new ReadableStream({
        cancel(){
          cancelled=true;
          return status===403?Promise.reject(new Error("body disconnected")):cleanup;
        }
      }),{status});
      try{
        const outcome=await Promise.race([
          recoverReceipt(window.queue,attempt,credentials),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error("Waiting for body cancellation")),5000);})
        ]);
        return {cancelled,outcome};
      }finally{
        clearTimeout(timer);
        finish();
        window.fetch=original;
      }
    },[attempt,credentials,status]);
    assert.deepEqual(result,{cancelled:true,outcome:{status:"unresolved",reason:"http",httpStatus:status}});
    await inspect(left,"uncertain",["lookup-receipt"]);
  }
  const endpoint=new URL(transfer.url,origin).href;
  for(const change of [{actor:"other"},{batch:"wrong"},{digest:"0".repeat(64)}]){
    await left.route(endpoint,route=>route.fulfill({json:{...verified,...change}}),{times:1});
    assert.deepEqual(await lookup(left),{status:"unresolved",reason:"mismatch"});
    await inspect(left,"uncertain",["lookup-receipt"]);
  }
  const staleUrl=structuredClone(attempt);
  staleUrl.transfer.url="/unapproved";
  for(const tab of [left,right]) await tab.evaluate(expiry=>{Date.now=()=>expiry;},transfer.expiresAt+1);
  let release,arrived=0;
  const both=new Promise(resolve=>{release=resolve;});
  authorizeLookup=async()=>{
    if(++arrived===2) release();
    await both;
    return true;
  };
  const limit=setTimeout(()=>release(),5000);
  const results=await Promise.all([lookup(left,credentials,staleUrl),lookup(right)]).finally(()=>clearTimeout(limit));
  authorizeLookup=()=>true;
  assert.equal(arrived,2);
  assert.deepEqual(results.find(r=>r.status==="confirmed"),{status:"confirmed",offset:1,lastCommit:1});
  assert.deepEqual(results.find(r=>r.status==="unresolved"),{status:"unresolved",reason:"stale"});
  const count=requests.length;
  assert.deepEqual(await lookup(right),{status:"unresolved",reason:"stale"});
  assert.equal(requests.length,count);
  assert.ok(count>=7);
  for(const [url,body] of requests){
    assert.equal(url,endpoint);
    assert.deepEqual(body,{_bc_csrf:body._bc_csrf,_bc_receipt:"lookup",
      _bc_request:transfer.pending[0].edit.patch.batchId,_bc_patch:JSON.stringify(transfer.pending[0].edit)});
  }
  for(const tab of [left,right]) await inspect(tab,"complete",[],{expired:true,pending:0,offset:1,lastCommit:1});
  assert.equal(writes,1);
  assert.deepEqual(await docs.read("offline"),saved);
  await recovery.close();
  console.log("Chrome receipt recovery: offline, 403, 409, mismatches and two expired tabs confirmed one write once.");
  const multi=JSON.parse(readFileSync("multi.json","utf8"));
  const progress=await reopened.evaluate(async({transfer,refreshed,first,last})=>{
    const q=window.queue;
    await q.stage(transfer);
    await q.activate(transfer);
    await q.sendNext(transfer,async()=>first);
    const mid=await q.status(transfer);
    let stale=false,expired=false;
    try{await q.refresh(transfer);}catch{stale=true;}
    try{await q.refresh({...refreshed,expiresAt:0});}catch{expired=true;}
    await q.refresh(refreshed);
    const saved=await q.sendNext(refreshed,async()=>last);
    return [stale,expired,saved.state,saved.offset,saved.lastCommit,mid];
  },multi);
  assert.deepEqual(progress,[true,true,"complete",2,2,
    {state:"active",pending:1,offset:1,lastCommit:1,evidenceExpired:false,next:["sendNext","refresh"]}]);
  await context.close();
  const rollback=await browser.newPage();
  await rollback.goto(origin+"/offline");
  const restored=await rollback.evaluate(async item=>{
    const {openQueueJournal}=await import("/journal.js");
    const journal=window.queue=await openQueueJournal("user");
    await journal.stage(item);
    return journal.restore(item);
  },transfer);
  assert.equal(restored.state,"restored");
  await inspect(rollback,"restored",[],{pending:0});
  await rollback.evaluate(()=>window.queue.close());
  assert.deepEqual(restored.transfer.original,transfer.original);
  const {replacement}=JSON.parse(readFileSync("offline.json","utf8"));
  assert.equal(replacement.status,"ready");
  await rollback.evaluate(async item=>{
    const {openQueueJournal}=await import("/journal.js");
    window.queue=await openQueueJournal("user");
    await window.queue.stage(item);
    await window.queue.activate(item);
  },replacement);
  await assert.rejects(rollback.evaluate(item=>window.queue.sendNext(item,async()=>item.pending[0].receipt),transfer),/Stale/);
  await assert.rejects(rollback.evaluate(item=>window.queue.status(item),transfer),/Stale/);
  const race=await rollback.evaluate(async([old,next])=>{
    let calls=0;
    const pending=window.queue.sendNext(old,async()=>{calls++;throw new Error("Unexpected send");});
    Object.assign(old,next);
    return [await pending.catch(error=>error.message),calls];
  },[transfer,replacement]);
  assert.deepEqual(race,["Stale queue.",0]);
  assert.equal((await rollback.evaluate(item=>window.queue.read(item),replacement)).state,"active");
  console.log("Chrome IndexedDB: read-only status, expiry, receipt ownership, offline staging, rollback, concurrent tabs, lost reply and restart passed.");

  let executions=0;
  app=await createReferenceRuntime({origin,manifest:multi.manifest,store:memoryStore(),
    receipts:{mode:"lookup",authorize:()=>true},authenticate:()=>({principal:"user",csrf:"live"}),
    guards:{"member@1":()=>true},validators:{"stock@1":()=>true},
    handlers:{"buy@1":()=>"/receipt/1","edit@1":()=>{executions++;return true;}}});
  const writer=app.documents(multi.transfer.original.owner);
  await writer.initialize("multiple","epoch",multi.transfer.original.base.entries);
  const session=await browser.newContext();
  const client=await open(session);
  const batches=[];
  session.on("request",req=>{
    if(req.method()==="POST"){
      const body=new URLSearchParams(req.postData());
      batches.push([body.get("_bc_request"),body.get("_bc_receipt")]);
    }
  });
  const readAttempt=()=>client.evaluate(()=>window.queue.recover("saved","multiple","epoch"));
  const settings={...credentials,url:multi.transfer.url};
  await client.evaluate(async item=>{
    await window.queue.stage(item);
    await window.queue.activate(item);
  },multi.transfer);
  assert.deepEqual(await send(client,multi.transfer),[true,"Lost reply"]);
  const firstAttempt=await readAttempt();
  assert.equal(firstAttempt.state,"uncertain");
  assert.deepEqual(await lookup(client,settings,firstAttempt),{status:"confirmed",offset:1,lastCommit:1});
  assert.equal((await readAttempt()).state,"active");
  await client.evaluate(item=>window.queue.refresh(item),multi.refreshed);
  assert.deepEqual(await send(client,multi.refreshed),[true,"Lost reply"]);
  const secondAttempt=await readAttempt();
  assert.equal(secondAttempt.state,"uncertain");
  assert.equal(secondAttempt.offset,1);
  assert.deepEqual(await lookup(client,settings,firstAttempt),{status:"unresolved",reason:"stale"});
  assert.deepEqual(await readAttempt(),secondAttempt);
  assert.deepEqual(await lookup(client,settings,secondAttempt),{status:"confirmed",offset:2,lastCommit:2});
  assert.deepEqual(await client.evaluate(item=>window.queue.status(item),multi.refreshed),
    {state:"complete",pending:0,offset:2,lastCommit:2,evidenceExpired:false,next:[]});
  assert.deepEqual(batches,[[multi.first.batch,null],[multi.first.batch,"lookup"],
    [multi.last.batch,null],[multi.last.batch,"lookup"]]);
  assert.equal(executions,2);
  const finalDoc=await writer.read("multiple");
  assert.deepEqual(finalDoc.receipts,[multi.first,multi.last]);
  assert.deepEqual(finalDoc.data.entries,[{key:"f17",value:"4"},{key:"f18",value:"memo"}]);
  await session.close();
  console.log("Chrome multi-edit recovery: both replies lost, stale checkpoint ignored, each batch written once.");
}finally{await browser?.close();server.closeAllConnections();server.close();}
