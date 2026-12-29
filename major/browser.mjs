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
}finally{await browser?.close();server.closeAllConnections();server.close();}
