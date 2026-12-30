import {selectRouting,type Review,type Trust} from "@0disoft/mensor-compiler";
import {immutable,type Manifest} from "@0disoft/mensor-contract";
import {createReferenceRuntime,type Context,type Options} from "./index.js";

type Registrations=Pick<Options,"guards"|"validators"|"handlers">;
export interface RolloutOptions extends Pick<Options,"origin"|"authenticate"> {
  previous:Registrations;
  current:Registrations;
  canary(request:Request):boolean;
}

const transitions={
  baseline:["canary"],canary:["active","stop-issuing"],active:["settled","stop-issuing"],
  "stop-issuing":["drain"],drain:["restored"],settled:[],restored:[]
} as const;
export type Phase=keyof typeof transitions;

function bind(issuer:Manifest,receiver:Manifest,registrations:Registrations,live:()=>boolean){
  const bindings=new Map(issuer.actions.map(({action})=>{
    const target=receiver.actions.find(e=>e.action.persistentId===action.persistentId)!.action;
    return [action.persistentId,action.fields.map(f=>[f.name,target.fields.find(t=>t.id===f.id)!.name] as const)];
  }));
  const contexts=new WeakMap<Context,Context>();
  function translate(ctx:Context){
    let result=contexts.get(ctx);
    if(!result){
      const pairs=bindings.get(ctx.action)!;
      const input=Object.fromEntries(pairs.filter(([key])=>Object.hasOwn(ctx.input,key))
        .map(([key,name])=>[name,ctx.input[key]]));
      result=Object.freeze({...ctx,input:immutable(input)});
      contexts.set(ctx,result);
    }
    return result;
  }
  function wrap<T>(entries:Record<string,(ctx:Context)=>T>,writing=false){
    return Object.fromEntries(Object.entries(entries).map(([key,fn])=>{
      if(typeof fn!=="function") throw new TypeError("Invalid rollout registration.");
      return [key,(ctx:Context)=>{
        if(writing&&!live()) throw new WindowClosed();
        return fn(translate(ctx));
      }];
    }));
  }
  return {guards:wrap(registrations.guards),validators:wrap(registrations.validators),handlers:wrap(registrations.handlers,true)};
}
class WindowClosed extends Error {}
function reenter(){
  return new Response("This form is no longer active. Return to the current form and enter your values again.",{
    status:409,headers:{"cache-control":"no-store","content-type":"text/plain; charset=utf-8"}});
}

export async function createRolloutRuntime(source:unknown,baseline:unknown,input:Review,trust:Trust,options:RolloutOptions){
  const {origin,canary,authenticate}=options;
  const copy=({guards,validators,handlers}:Registrations)=>({
    guards:{...guards},validators:{...validators},handlers:{...handlers}
  });
  const previous=copy(options.previous),current=copy(options.current);
  const {manifest:next,baseline:old,review}=await selectRouting(source,baseline,input,trust);
  if(!review.rollout.ready||!review.expiresAt) throw new TypeError("Dual routing requires a verified POST matrix.");
  const expires=review.expiresAt;
  let phase:Phase="baseline";
  let pending=0;
  const live=()=>Date.now()<expires;
  const build=(issuer:Manifest,receiver:Manifest,registrations:Registrations)=>
    createReferenceRuntime({manifest:issuer,origin,authenticate,
      ...bind(issuer,receiver,registrations,live)});
  const [oo,on,no,nn]=await Promise.all([build(old,old,previous),build(old,next,current),
    build(next,old,previous),build(next,next,current)]);
  const prior=new Set(old.actions.map(e=>e.transport.action));
  const candidate=new Set(next.actions.map(e=>e.transport.action));
  return {
    review,
    get phase(){return phase;},
    advance(to:Phase){
      if(!transitions[phase].some(step=>step===to)||pending||!live()) throw new Error("Invalid, busy or expired rollout transition.");
      phase=to;
    },
    async fetch(request:Request){
      const url=new URL(request.url);
      const left=prior.has(url.pathname),right=candidate.has(url.pathname);
      if(url.origin!==origin||url.search||(!left&&!right)) return new Response(null,{status:404});
      if(!live()) return reenter();
      pending++;
      try {
        const useNew=phase==="active"||phase==="settled"||phase==="stop-issuing"||
          (phase==="canary"&&canary(request)===true);
        const issueNew=useNew&&phase!=="stop-issuing";
        if(request.method==="GET"){
          if(issueNew?!right:!left) return reenter();
          return await (issueNew?nn:oo).fetch(request);
        }
        if((!left&&(phase==="baseline"||phase==="restored"))||(!right&&phase==="settled")) return reenter();
        const fromNew=right&&(!left||useNew);
        const runtime=fromNew?(useNew?nn:no):(useNew?on:oo);
        const response=await runtime.fetch(request);
        if(response.status===422&&fromNew&&(phase==="stop-issuing"||phase==="drain")&&!left) return reenter();
        return response;
      }catch(error){
        if(error instanceof WindowClosed) return reenter();
        throw error;
      }finally{pending--;}
    }
  };
}
