import {createRolloutRuntime} from "@0disoft/mensor-reference-runtime/rollout";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {compileManifest} from "@0disoft/mensor-contract";
import {createReferenceRuntime} from "@0disoft/mensor-reference-runtime";

const {chromium}=await import(pathToFileURL(process.env.MENSOR_PLAYWRIGHT));
const manifest=await compileManifest(JSON.parse(readFileSync("order.json","utf8")));
let app,origin;
const server=createServer(async (req,res)=>{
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
}finally{await browser?.close();server.closeAllConnections();server.close();}
