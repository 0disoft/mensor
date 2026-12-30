import {createPublicKey, verify} from "node:crypto";
import {hash} from "@0disoft/typehtml/v4";
import type {Action, Project, Owner} from "@0disoft/mensor-contract";

export function index(project:Project){
  return {generation:project.generation,actions:new Map(project.features.flatMap(feature=>feature.actions.map(action=>
    [action.persistentId,{feature:feature.id,action}] as const)))};
}

export type ProjectIndex=ReturnType<typeof index>;

export function endpoint({feature,action:a}:{feature:string;action:Action}){
  return {feature,provider:a.provider,form:a.formId,name:a.name,path:a.path};
}

function invariant(a:Action){
  const {name,path,formId,provider,fields,...rest}=a;
  return {...rest,fields:fields.map(({name,wire,...field})=>field)};
}

export async function compareMoves(previous:ProjectIndex,current:ProjectIndex){
  const before=previous.actions,after=current.actions;
  const rows=[];
  for(const [id,next] of after){
    const prior=before.get(id);
    if(!prior) continue;
    const from=endpoint(prior),to=endpoint(next);
    const old=prior.action,action=next.action;
    const fields=[];
    let conflict=false;
    for(const field of action.fields){
      const prev=old.fields.find(f=>f.id===field.id);
      if(!prev) continue;
      if(old.fields.some(f=>f.id!==field.id&&(f.wire===field.wire||f.name===field.name))) conflict=true;
      if(prev.name!==field.name||prev.wire!==field.wire){
        fields.push({id:field.id,
          logicalName:prev.name===field.name?null:{from:prev.name,to:field.name},
          wire:prev.wire===field.wire?null:{from:prev.wire,to:field.wire}});
      }
    }
    if(!fields.length&&await hash(from)===await hash(to)) continue;
    const eligible=action.kind==="post"&&!action.predecessors.length&&
      await hash(invariant(old))===await hash(invariant(action));
    const change={id,from,to,fields,status:conflict?"conflict":eligible?"review":"manual"};
    rows.push({...change,moveId:await hash(["mensor-move/1",previous.generation,current.generation,change])});
  }
  return {rows,created:[...after.keys()].filter(id=>!before.has(id)),retired:[...before.keys()].filter(id=>!after.has(id))};
}
type Move={moveId:string;id:string;from:ReturnType<typeof endpoint>;to:ReturnType<typeof endpoint>;status:string};
export type {Owner} from "@0disoft/mensor-contract";
export interface Approval {moveId:string;owner:string;signature:string}

export function ownerMessage(releaseId:string,environment:string,moveId:string,owner:string){
  return hash(["mensor-owner-approval/1",releaseId,environment,moveId,owner]);
}

export async function authorizeMove(row:Move,releaseId:string,environment:string,owners:Owner[],
  approvals:Approval[],revoked:string[]){
  const required=new Map<string,string>();
  const result=(status:"approved"|"missing"|"manual"|"conflict"|"revoked"|"invalid")=>
    ({moveId:row.moveId,action:row.id,owners:[...required.keys()],status});
  let missing=false;
  for(const {feature,provider} of [row.from,row.to]){
    const matches=owners.filter(o=>o.feature===feature&&o.provider===provider);
    if(matches.length>1) return result("conflict");
    const o=matches[0];
    if(!o||!o.owner||!o.publicKey){missing=true;continue;}
    if(required.has(o.owner)&&required.get(o.owner)!==o.publicKey) return result("conflict");
    required.set(o.owner,o.publicKey);
  }
  if(revoked.includes(row.moveId)) return result("revoked");
  if(row.status!=="review") return result(row.status==="conflict"?"conflict":"manual");
  if(missing) return result("missing");
  const votes=approvals.filter(a=>a.moveId===row.moveId);
  if(votes.some(a=>!required.has(a.owner))||new Set(votes.map(a=>a.owner)).size!==votes.length)
    return result("conflict");
  for(const [owner,pem] of required){
    const vote=votes.find(a=>a.owner===owner);
    if(!vote) return result("missing");
    const key=createPublicKey(pem);
    const message=await ownerMessage(releaseId,environment,row.moveId,owner);
    if(key.asymmetricKeyType!=="ed25519"||!verify(null,Buffer.from(message),key,Buffer.from(vote.signature,"base64")))
      return result("invalid");
  }
  return result("approved");
}
