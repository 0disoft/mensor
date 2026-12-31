import {decode,hash,type Plan} from "@0disoft/typehtml/v4";
import {compileAction,immutable,renderForm,verifyManifest,type Manifest,type Entry} from "@0disoft/mensor-contract";
import {EditInputError} from "./binding.js";
import {checkLedger} from "./receipts.js";
import {documents,type DocumentState,type Edit,type Store} from "./store.js";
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
function registrations(input:Pick<Options,"guards"|"validators"|"handlers">){
  function copy<T>(map:Record<string,T>){
    const result:Record<string,T>={};
    for(const name of Object.getOwnPropertyNames(map))
      Object.defineProperty(result,name,{value:map[name],enumerable:true});
    return result;
  }
  return {guards:copy(input.guards),validators:copy(input.validators),handlers:copy(input.handlers)};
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
  let data:Uint8Array|undefined;
  let size=0;
  const {signal}=request;
  const abort=()=>{void reader.cancel(signal.reason).catch(()=>{});};
  signal.addEventListener("abort",abort,{once:true});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},entry.transport.limits.readTimeoutMs);
  try {
    if(signal.aborted) abort();
    while(true){
      const {done,value}=await reader.read();
      signal.throwIfAborted();
      if(timedOut) throw new Error("Read timeout.");
      if(done) break;
      const needed=size+value.byteLength;
      if(needed>limit){void reader.cancel().catch(()=>{});throw new RangeError("Body too large.");}
      if(!data||needed>data.length){
        const next=new Uint8Array(Math.min(limit,Math.max(needed,(data?.length??0)*2)));
        if(data) next.set(data.subarray(0,size));
        data=next;
      }
      data.set(value,size);
      size=needed;
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort",abort);
    reader.releaseLock();
  }
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(data?.subarray(0,size));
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

type Route={entry:Entry;plan:Plan;guard:Rule;validate:Rule;handler:Handler};

function bindRoute(entry:Entry,plan:Plan,registered:ReturnType<typeof registrations>):Route{
  const {guard,validator,handler}=entry.action;
  return {entry,plan,guard:lookup(registered.guards,guard),
    validate:lookup(registered.validators,validator),handler:lookup(registered.handlers,handler)};
}

function parseEdit(data:Map<string,string>,receipts:Options["receipts"]){
  const raw=data.get("_bc_patch");
  const lookupOnly=data.get("_bc_receipt")==="lookup";
  if(lookupOnly&&receipts) data.delete("_bc_receipt");
  if(!raw||data.size!==2||!data.has("_bc_request")) return;
  let edit:Edit;
  try {edit=JSON.parse(raw);if(JSON.stringify(edit)!==raw||edit.patch.batchId!==data.get("_bc_request")) return;}
  catch{return;}
  if(typeof edit.patch.documentId!=="string"||typeof edit.patch.epoch!=="string") return;
  return {edit,lookupOnly};
}

async function handleEdit(route:Route,store:Store,receipts:Options["receipts"],data:Map<string,string>,
  principal:string,signal:AbortSignal){
  const parsed=parseEdit(data,receipts);
  if(!parsed) return reply(400);
  const {edit,lookupOnly}=parsed;
  const {documentId,epoch}=edit.patch;
  const {entry,plan,guard,validate,handler}=route;
  const context=(input:Context["input"])=>Object.freeze({principal,action:entry.action.persistentId,
    signal,input:immutable(input),documentId,epoch});
  const preflight:{failure?:unknown}={};
  const allow=async(input:Context["input"])=>{
    const ctx=context(input);
    if(!receipts) return false;
    ctx.signal.throwIfAborted();
    if(await guard(ctx)!==true) return false;
    ctx.signal.throwIfAborted();
    const allowed=await receipts.authorize(ctx);
    ctx.signal.throwIfAborted();
    return allowed===true;
  };
  const approve=async(input:Context["input"])=>{
    const ctx=context(input);
    try{
      ctx.signal.throwIfAborted();
      if(await guard(ctx)!==true) return false;
      ctx.signal.throwIfAborted();
      if(await validate(ctx)!==true) return false;
      ctx.signal.throwIfAborted();
    }catch(error){
      // A negative decision releases only this reservation. Never release after handler entry.
      preflight.failure=error;
      return false;
    }
    const accepted=await handler(ctx);
    ctx.signal.throwIfAborted();
    return accepted===true;
  };
  let result;
  try{
    const docs=documents(entry,plan,store);
    result=lookupOnly?await docs.lookup(edit,principal,allow):
      await docs.commit(edit,principal,approve,receipts?.mode==="replay"?allow:undefined);
    // After approve fails, a 409 means the reserved revision changed before cleanup.
    if("failure" in preflight&&result.status===409)
      throw new Error("Edit reservation cleanup conflict. Reconcile the current writer checkpoint before retrying.");
  }catch(error){
    if("failure" in preflight)
      throw new AggregateError([preflight.failure,error],"Edit preflight and reservation cleanup failed.",{cause:preflight.failure});
    if(error instanceof EditInputError) return reply(error.status);
    throw error;
  }
  if("failure" in preflight) throw preflight.failure;
  if(result.status!==200) return reply(result.status);
  return Response.json(result.receipt,{headers:{"cache-control":"no-store"}});
}

async function waitForSession<T>(auth:Promise<T>,signal:AbortSignal){
  let cancel:(()=>void)|undefined;
  const aborted=new Promise<never>((_,reject)=>{
    cancel=()=>reject(signal.reason);
    if(signal.aborted) cancel();
    else signal.addEventListener("abort",cancel,{once:true});
  });
  try{return await Promise.race([auth,aborted]);}
  finally{if(cancel) signal.removeEventListener("abort",cancel);}
}

export function createReferenceRuntime(options:Options){
  return runtime(options);
}
type Dispatch=(entry:Entry,ctx:Context,data:Map<string,string>,handler:Handler,request:Request)=>Promise<string|boolean|Response>;
async function runtime(options:Options,dispatch?:Dispatch){
  const {origin,authenticate,store}=options;
  const receipts=options.receipts&&{...options.receipts};
  const registered=registrations(options);
  const manifest=await verifyManifest(options.manifest);
  if(manifest.manual.length) throw new TypeError("Unsupported actions require review.");
  if(receipts&&(!["lookup","replay"].includes(receipts.mode)||typeof receipts.authorize!=="function"))
    throw new TypeError("Receipt access requires a mode and authorization policy.");
  if(!manifest.actions.length||!/^https?:$/.test(new URL(origin).protocol)||new URL(origin).origin!==origin||
    typeof authenticate!=="function") throw new TypeError("Origin and authentication required.");
  const paths=new Map<string,Route>();
  for(const entry of manifest.actions){
    const a=entry.action;
    const {plan}=await compileAction(a,manifest.project.generation);
    if(a.scope&&!store) throw new TypeError("Atomic edit store required.");
    if(paths.has(plan.url)) throw new TypeError("Ambiguous action.");
    paths.set(plan.url,bindRoute(entry,plan,registered));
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
      request.signal.throwIfAborted();
      const auth=authenticate(request);
      const session=auth&&typeof auth==="object"&&"then" in auth?await waitForSession(auth,request.signal):auth;
      request.signal.throwIfAborted();
      if(!session) return reply(403);
      const {principal,csrf}=session;
      if(!principal||!csrf) return reply(403);
      if(request.method==="GET") return reply(200,renderForm(entry,csrf));
      if(!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")??"")) return reply(415);
      let data;
      try {data=await fields(request,entry);} catch(e){
        request.signal.throwIfAborted();
        return reply(e instanceof RangeError?413:e instanceof Error&&e.message==="Read timeout."?408:400);
      }
      request.signal.throwIfAborted();
      if(data.get("_bc_csrf")!==csrf) return reply(403);
      data.delete("_bc_csrf");
      if(a.scope&&store) return handleEdit(route,store,receipts,data,principal,request.signal);
      if([...data.keys()].some(k=>!a.fields.some(f=>f.wire===k))) return reply(400);
      const parsed=decode(plan,Array.from(data,([key,value])=>({key,value})));
      const invalid=()=>reply(422,renderForm(entry,csrf,Object.fromEntries(data),true));
      if(parsed.issues.length) return invalid();
      const ctx=Object.freeze({principal,action:a.persistentId,signal:request.signal,input:immutable(parsed.value)});
      if(await guard(ctx)!==true) return reply(403);
      ctx.signal.throwIfAborted();
      if(await validate(ctx)!==true) return invalid();
      request.signal.throwIfAborted();
      const location=dispatch?await dispatch(entry,ctx,data,handler,request):await handler(ctx);
      if(dispatch&&location instanceof Response) return location;
      if(typeof location!=="string"||!location.startsWith("/")||new URL(location,origin).origin!==origin) throw new Error("Invalid receipt location.");
      const encoded=location.replace(/[^\x00-\x7f]+/gu,encodeURIComponent);
      return new Response(null,{status:303,headers:{location:encoded,"cache-control":"no-store"}});
    }
  };
}

export interface SuccessionOptions extends Omit<Options,"manifest"|"guards"|"validators"|"handlers"> {
  previous:Pick<Options,"guards"|"validators"|"handlers">;
  current:Pick<Options,"guards"|"validators"|"handlers">;
  identify(ctx:Context,request:Request):Async<{intent:string;batch:string}|null>;
  claim(operation:string,digest:string):Async<boolean>;
}

export async function operationId(actor:string,batch:string){
  if(!actor||!batch) throw new TypeError("Missing submission identity.");
  return hash(["mensor-operation/1",actor,batch]);
}

export async function branchReceipts(action:string,states:readonly DocumentState[]){
  const receipts=[];
  for(const state of structuredClone(states)){
    if(state.owner!==action||!state.writerPaused||!state.paused||state.pending||state.legacy?.used.length)
      throw new TypeError("Expected a paused and reconciled source.");
    await checkLedger(state);
    for(const row of state.receipts){
      receipts.push({operation:await operationId(row.actor,row.batch),digest:row.digest});
    }
  }
  return {action,receipts};
}

export function sqliteClaims(db:{exec(sql:string):unknown;prepare(sql:string):{
  run(...args:string[]):{changes:number|bigint}}}){
  db.exec("CREATE TABLE IF NOT EXISTS mensor_claims_v1(operation TEXT PRIMARY KEY, digest TEXT NOT NULL)");
  const insert=db.prepare("INSERT INTO mensor_claims_v1(operation,digest) VALUES(?,?) ON CONFLICT(operation) DO NOTHING");
  return (operation:string,digest:string)=>Number(insert.run(operation,digest).changes)===1;
}

export async function createSuccessionRuntime(source:unknown,baseline:unknown,
  input:import("@0disoft/mensor-compiler").Review,trust:import("@0disoft/mensor-compiler").Trust,
  settings:SuccessionOptions){
  const {identify,claim,origin,authenticate,store}=settings;
  const previous=registrations(settings.previous),current=registrations(settings.current);
  const shared={origin,authenticate,...(store?{store}:{}),...(settings.receipts?{receipts:{...settings.receipts}}:{})};
  const snapshot=structuredClone({source,baseline,input,trust});
  const {selectRouting}=await import("@0disoft/mensor-compiler");
  const {review,manifest,baseline:old}=await selectRouting(snapshot.source,snapshot.baseline,snapshot.input,snapshot.trust);
  const {succession,expiresAt}=review;
  const evidence=snapshot.input.observation?.succession;
  if(review.status!=="checks-passed"||!succession.complete||!evidence||!expiresAt)
    throw new TypeError("A verified succession with reconciled receipts is required.");
  const historical=new Set(evidence.branches.flatMap(b=>b.receipts.map(r=>r.operation)));
  const retained=new Set(old.actions.filter(e=>succession.sources.includes(e.action.persistentId)).map(e=>e.transport.action));
  const destinations=new Map<string,Route>();
  for(const entry of manifest.actions){
    const a=entry.action;
    if(!succession.targets.includes(a.persistentId)) continue;
    const {plan}=await compileAction(a,entry.writerGeneration);
    destinations.set(a.persistentId,bindRoute(entry,plan,current));
  }
  let restored=false,busy=0;
  const hold=()=>reply(409,"Submission paused. Check the original operation before retrying.");
  const dispatch:Dispatch=async(entry,ctx,data,handler,request)=>{
    const inherited=succession.sources.includes(ctx.action);
    if(!inherited&&!destinations.has(ctx.action)) return handler(ctx);
    const result=identify(ctx,request);
    const decision=result&&typeof result==="object"&&"then" in result?await result:result;
    ctx.signal.throwIfAborted();
    if(!decision) return hold();
    const {batch,intent}=decision;
    if(typeof batch!=="string"||!batch.trim()||!intent) return hold();
    if(!inherited&&!succession.edges.some(e=>e.id===ctx.action&&e.intent===intent)) return hold();
    let selected=ctx,execute=handler;
    if(inherited&&!restored){
      const matches=succession.edges.filter(e=>e.source===ctx.action&&e.intent===intent);
      const edge=matches[0];
      if(matches.length!==1||!edge) return hold();
      const target=destinations.get(edge.id);
      if(!target) return hold();
      const entries=[];
      for(const [wire,value] of data){
        const sourceId=entry.action.fields.find(f=>f.wire===wire)?.id;
        const id=edge.fields.find(f=>f.from===sourceId)?.to;
        const field=target.entry.action.fields.find(f=>f.id===id);
        if(!field) return hold();
        entries.push({key:field.wire,value});
      }
      const parsed=decode(target.plan,entries);
      if(parsed.issues.length) return hold();
      selected=Object.freeze({...ctx,action:edge.id,input:immutable(parsed.value)});
      if(await target.guard(selected)!==true) return reply(403);
      ctx.signal.throwIfAborted();
      if(await target.validate(selected)!==true) return reply(422);
      execute=target.handler;
    }
    const operation=await operationId(ctx.principal,batch);
    const digest=await hash([ctx.action,intent,ctx.input]);
    ctx.signal.throwIfAborted();
    if(historical.has(operation)||Date.now()>=expiresAt||await claim(operation,digest)!==true) return hold();
    ctx.signal.throwIfAborted();
    if(Date.now()>=expiresAt) return hold();
    return execute(selected);
  };
  const retainedApp=await runtime({...shared,...previous,manifest:old},dispatch);
  const active=await runtime({...shared,...current,manifest},dispatch);
  return {
    review,
    rollback(){
      if(busy) throw new Error("Drain submissions before rollback.");
      restored=true;
    },
    async fetch(request:Request){
      if(Date.now()>=expiresAt) return hold();
      const incoming=retained.has(new URL(request.url).pathname);
      if(!restored&&incoming&&request.method!=="POST") return hold();
      busy++;
      try{return await (restored||incoming?retainedApp:active).fetch(request);}
      finally{busy--;}
    }
  };
}
