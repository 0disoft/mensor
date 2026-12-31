import {verify as verifySignature,createPublicKey} from "node:crypto";
import {hash} from "@0disoft/typehtml/v4";
import type {Review,Revision,Trust} from "./index.js";

export const observationStages=["registration","forward","rollback"] as const;

export function validObservationLifetime(ttlMs:number){
  return Number.isSafeInteger(ttlMs)&&ttlMs>0&&ttlMs<=86400000;
}

export async function assessObservation({releaseId,marker}:Revision,{observation,signature}:Review,
  trust:Trust,ids:ReadonlySet<string>){
  const reasons=new Set<string>();
  let blocked=false;
  const now=Date.now();
  let observationId:string|null=null;
  if(!observation||!signature) reasons.add("missing-trusted-observation");
  else {
    observationId=await hash(observation);
    let key;
    try{key=createPublicKey(trust.publicKey);}
    catch(error){
      if(error instanceof Error) Object.assign(error,{mensorCode:"trust.key"});
      throw error;
    }
    if(key.asymmetricKeyType!=="ed25519"||!verifySignature(null,Buffer.from(observationId),key,Buffer.from(signature,"base64")))
      throw Object.assign(new TypeError("Invalid observation signature."),{mensorCode:key.asymmetricKeyType==="ed25519"?"observation.signature":"trust.key"});
    if(observation.environment!==trust.environment||observation.observer!==trust.observer||observation.releaseId!==releaseId||
       await hash(observation.order)!==await hash(marker.order)||await hash(observation.recovery)!==await hash(marker.recovery))
      reasons.add("foreign-observation");
    if(!Number.isSafeInteger(observation.issuedAt)||!Number.isSafeInteger(observation.expiresAt)||
       observation.issuedAt>now||observation.expiresAt<=now||!validObservationLifetime(observation.expiresAt-observation.issuedAt))
      reasons.add("stale-observation");
    if(!Array.isArray(observation.results)||new Set(observation.results.map(r=>r.action)).size!==observation.results.length||
      observation.results.some(r=>!ids.has(r.action))) throw new TypeError("Invalid observation coverage.");
    for(const row of observation.results){
      for(const name of observationStages){
        if(row[name]==="failed") blocked=true;
        if(row[name]!=="passed") reasons.add(row.action+":"+name);
      }
    }
  }
  return {observationId,reasons,blocked};
}
