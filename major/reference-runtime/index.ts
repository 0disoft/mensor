import {decode,type Plan} from "@0disoft/typehtml/v4";
import {compileAction,immutable,renderForm,verifyManifest,type Manifest,type Entry} from "@0disoft/mensor-contract";
import {EditInputError} from "./binding.js";
import {documents,type Edit,type Store} from "./store.js";
export {memoryStore,sqliteStore,type Store,type Edit,type Receipt,type DocumentState} from "./store.js";

type Async<T>=T|Promise<T>;
export interface Context {documentId?:string;epoch?:string;principal:string;action:string;input:Readonly<Record<string,unknown>>;signal:AbortSignal}
type Rule=(context:Context)=>Async<boolean>;
type Handler=(context:Context)=>Async<string|boolean>;
export interface Options {
  manifest:Manifest; origin:string; store?:Store;
  receipts?:{mode:"lookup"|"replay";authorize:Rule};
  authenticate(request:Request):Async<{principal:string;csrf:string}|null>;
  guards:Record<string,Rule>;validators:Record<string,Rule>;handlers:Record<string,Handler>;
}
function lookup<T>(map:Record<string,T>,name:string):T{
  const value=map[name];
  if(!Object.hasOwn(map,name)||typeof value!=="function") throw new TypeError("Missing registration: "+name);
  return value;
}
function reply(status:number,html?:string){
  return new Response(html??null,{status,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}});
}
async function fields(request:Request,entry:Entry){
  const reader=request.body?.getReader();
  if(!reader) throw new TypeError("Missing body.");
  const limit=entry.action.maxBytes;
  const data=new Uint8Array(limit);
  let size=0;
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},entry.transport.limits.readTimeoutMs);
  try {
    while(true){
      const {done,value}=await reader.read();
      if(timedOut) throw new Error("Read timeout.");
      if(done) break;
      if(size+value.byteLength>limit){void reader.cancel().catch(()=>{});throw new RangeError("Body too large.");}
      data.set(value,size);size+=value.byteLength;
    }
  } finally {clearTimeout(timer);reader.releaseLock();}
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(0,size));
  const result=new Map<string,string>();
  const decodePart=(s:string)=>decodeURIComponent(s.replaceAll("+"," "));
  for(const pair of raw.split("&")){
    const i=pair.indexOf("=");
    if(i<1) throw new TypeError("Malformed form.");
    const name=decodePart(pair.slice(0,i)),value=decodePart(pair.slice(i+1));
    if(new TextEncoder().encode(name).length>entry.transport.limits.maxKeyBytes) throw new RangeError("Key too large.");
    if(result.has(name)||result.size>=entry.transport.limits.maxEntries) throw new TypeError("Duplicate or excess field.");
    if(new TextEncoder().encode(value).length>entry.transport.limits.maxValueBytes) throw new RangeError("Value too large.");
    result.set(name,value);
  }
  return result;
}

export async function createReferenceRuntime(options:Options){
  const manifest=await verifyManifest(options.manifest);
  if(manifest.manual.length) throw new TypeError("Unsupported actions require review.");
  const {origin,authenticate,store}=options;
  const receipts=options.receipts&&{...options.receipts};
  if(receipts&&(!["lookup","replay"].includes(receipts.mode)||typeof receipts.authorize!=="function"))
    throw new TypeError("Receipt access requires a mode and authorization policy.");
  if(!manifest.actions.length||!/^https?:$/.test(new URL(origin).protocol)||new URL(origin).origin!==origin||
    typeof authenticate!=="function") throw new TypeError("Origin and authentication required.");
  const paths=new Map<string,{entry:Entry;plan:Plan;guard:Rule;validate:Rule;handler:Handler}>();
  for(const entry of manifest.actions){
    const a=entry.action;
    const {plan}=await compileAction(a,manifest.project.generation);
    if(a.scope&&!store) throw new TypeError("Atomic edit store required.");
    if(paths.has(plan.url)) throw new TypeError("Ambiguous action.");
    paths.set(plan.url,{entry,plan,guard:lookup(options.guards,a.guard),
      validate:lookup(options.validators,a.validator),handler:lookup(options.handlers,a.handler)});
  }
  return {
    manifest,
    documents(id:string){
      const route=[...paths.values()].find(r=>r.entry.action.persistentId===id);
      if(!route||!store) throw new TypeError("Edit action not registered.");
      return documents(route.entry,route.plan,store);
    },
    async fetch(request:Request){
      const url=new URL(request.url);
      const route=paths.get(url.pathname);
      if(!route||url.origin!==origin||url.search) return reply(404);
      const {entry,plan,guard,validate,handler}=route;
      const a=entry.action;
      if(request.method!=="POST" && !(request.method==="GET"&&a.kind==="post")) return reply(405);
      if(request.method==="POST" && request.headers.get("origin")!==origin) return reply(403);
      const session=await authenticate(request);
      if(!session?.principal||!session.csrf) return reply(403);
      if(request.method==="GET") return reply(200,renderForm(entry,session.csrf));
      if(!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")??"")) return reply(415);
      let data;
      try {data=await fields(request,entry);} catch(e){return reply(e instanceof RangeError?413:e instanceof Error&&e.message==="Read timeout."?408:400);}
      if(data.get("_bc_csrf")!==session.csrf) return reply(403);
      data.delete("_bc_csrf");
      const context=(input:Context["input"])=>Object.freeze({principal:session.principal,action:a.persistentId,
        signal:request.signal,input:immutable(input)});
      if(a.scope&&store){
        const raw=data.get("_bc_patch");
        const lookupOnly=data.get("_bc_receipt")==="lookup";
        if(lookupOnly&&receipts) data.delete("_bc_receipt");
        if(!raw||data.size!==2||!data.has("_bc_request")) return reply(400);
        let edit:Edit;
        try {edit=JSON.parse(raw);if(JSON.stringify(edit)!==raw||edit.patch.batchId!==data.get("_bc_request")) return reply(400);}
        catch{return reply(400);}
        if(typeof edit.patch.documentId!=="string"||typeof edit.patch.epoch!=="string") return reply(400);
        const {documentId,epoch}=edit.patch;
        let result;
        try {
          const docs=documents(entry,plan,store);
          const allow=async(input:Context["input"])=>{
            const ctx=Object.freeze({...context(input),documentId,epoch});
            return !!receipts&&await guard(ctx)===true&&await receipts.authorize(ctx)===true;
          };
          result=lookupOnly?await docs.lookup(edit,session.principal,allow):await docs.commit(edit,session.principal,async input=>{
            const ctx=Object.freeze({...context(input),documentId,epoch});
            if(await guard(ctx)!==true||await validate(ctx)!==true) return false;
            request.signal.throwIfAborted();
            const accepted=await handler(ctx);
            request.signal.throwIfAborted();
            return accepted===true;
          },receipts?.mode==="replay"?allow:undefined);
        }catch(error){
          if(error instanceof EditInputError) return reply(error.status);
          throw error;
        }
        if(result.status!==200) return reply(result.status);
        return Response.json(result.receipt,{headers:{"cache-control":"no-store"}});
      }
      if([...data.keys()].some(k=>!a.fields.some(f=>f.wire===k))) return reply(400);
      const parsed=decode(plan,Array.from(data,([key,value])=>({key,value})));
      const invalid=()=>reply(422,renderForm(entry,session.csrf,Object.fromEntries(data),true));
      if(parsed.issues.length) return invalid();
      const ctx=context(parsed.value);
      if(await guard(ctx)!==true) return reply(403);
      if(await validate(ctx)!==true) return invalid();
      request.signal.throwIfAborted();
      const location=await handler(ctx);
      if(typeof location!=="string"||!location.startsWith("/")||new URL(location,origin).origin!==origin) throw new Error("Invalid receipt location.");
      return new Response(null,{status:303,headers:{location,"cache-control":"no-store"}});
    }
  };
}
