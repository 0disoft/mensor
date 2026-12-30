import {hash} from "@0disoft/typehtml/v4";
import type {Field} from "@0disoft/mensor-contract";
import {endpoint,type ProjectIndex} from "./moves.js";

function compatible(from:Field|undefined,to:Field|undefined){
  return from&&to&&from.type===to.type&&from.required===to.required&&from.min===to.min&&from.max===to.max;
}

export async function successionPlan(previous:ProjectIndex,current:ProjectIndex){
  const before=previous.actions,after=current.actions;
  const edges=[];
  const issues=new Set<string>();
  const branching=new Map<string,number>();
  const choices=new Set<string>();
  for(const [id,target] of after){
    const a=target.action;
    const existing=before.get(id);
    if(existing){
      if(await hash([existing.action.predecessors,existing.action.inheritance??[]])!==
         await hash([a.predecessors,a.inheritance??[]])) issues.add(id+":modified-lineage");
      continue;
    }
    for(const link of a.inheritance??[]){
      const source=before.get(link.from);
      if(!source||after.has(link.from)){issues.add(id+":unknown-predecessor");continue;}
      const old=source.action;
      const choice=link.from+"/"+link.intent;
      if(choices.has(choice)) issues.add(choice+":ambiguous-intent");
      choices.add(choice);
      branching.set(link.from,(branching.get(link.from)??0)+1);
      const fromIds=new Set(link.fields.map(f=>f.from)),toIds=new Set(link.fields.map(f=>f.to));
      const valid=old.kind==="post"&&a.kind==="post"&&old.provider===a.provider&&old.atomicGroup===a.atomicGroup&&old.maxBytes===a.maxBytes&&
        link.fields.length>0&&link.fields.length===fromIds.size&&fromIds.size===toIds.size&&
        old.fields.every(f=>!f.required||fromIds.has(f.id))&&a.fields.every(f=>!f.required||toIds.has(f.id))&&
        link.fields.every(f=>compatible(old.fields.find(x=>x.id===f.from),a.fields.find(x=>x.id===f.to)));
      if(!valid) issues.add(choice+":unverified-ownership");
      const edge={id,source:link.from,intent:link.intent,fields:link.fields,from:endpoint(source),to:endpoint(target),
        status:valid?"review":"manual"};
      edges.push({...edge,moveId:await hash(["mensor-succession/1",previous.generation,current.generation,edge])});
    }
  }
  for(const edge of edges){
    const split=(branching.get(edge.source)??0)>1;
    const merge=after.get(edge.id)!.action.predecessors.length>1;
    if(split===merge) issues.add(edge.source+":unsupported-cardinality");
  }
  const sources=[...branching.keys()],targets=[...new Set(edges.map(e=>e.id))];
  const complete=edges.length>0&&!issues.size&&
    [...before.keys()].every(id=>after.has(id)||branching.has(id))&&
    [...after.keys()].every(id=>before.has(id)||targets.includes(id));
  return {edges,sources,targets,issues:[...issues],complete};
}

export type Branch={action:string;receipts:{operation:string;digest:string}[]};
export type SuccessionProof={branches:Branch[];edges:{moveId:string;delivery:"passed"|"failed"|"manual";
  rollback:"passed"|"failed"|"manual"}[]};

export function reconcileBranches(sources:string[],branches:Branch[]){
  const seen=new Map<string,string>();
  if(branches.length!==sources.length||new Set(branches.map(b=>b.action)).size!==sources.length||
    branches.some(b=>!sources.includes(b.action))) return "manual";
  for(const branch of branches) for(const receipt of branch.receipts){
    if(seen.has(receipt.operation)&&seen.get(receipt.operation)!==receipt.digest) return "failed";
    seen.set(receipt.operation,receipt.digest);
  }
  return "passed";
}
