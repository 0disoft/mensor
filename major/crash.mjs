import {readFileSync} from "node:fs";
import {createReferenceRuntime,sqliteStore} from "@0disoft/mensor-reference-runtime";
const [file,point]=process.argv.slice(2);
const {manifest,body,path}=JSON.parse(readFileSync(file+".json","utf8"));
const db=process.versions.bun?new (await import("bun:sqlite")).Database(file):
  new (await import("node:sqlite")).DatabaseSync(file);
const backing=sqliteStore(db);
function stop(stage){
  if(point===stage) process.exit(71);
}
const store={load:backing.load,async exchange(key,expected,next){
  if(next.receipts.length) stop("before-save");
  const written=await backing.exchange(key,expected,next);
  if(written&&next.receipts.length) stop("after-save");
  return written;
}};
const origin="https://example.test";
const app=await createReferenceRuntime({manifest,origin,store,receipts:{mode:"replay",authorize:()=>true},
  authenticate:()=>({principal:"user",csrf:"test-token"}),guards:{"member@1":()=>true},
  validators:{"stock@1":()=>true},handlers:{"edit@1":()=>true,"buy@1":()=>"/receipt"}});
const response=await app.fetch(new Request(origin+path,{method:"POST",headers:{origin,
  "content-type":"application/x-www-form-urlencoded"},body}));
if(response.status!==200) throw new Error("Unexpected status "+response.status);
stop("before-response");
if((await response.json()).commit!==1) throw new Error("Unconfirmed response");
stop("after-response");
throw new Error("Unknown crash point");
