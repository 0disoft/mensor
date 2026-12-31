import {immutable,type Field} from "@0disoft/mensor-contract";
import type {ProjectIndex} from "./moves.js";
import type {Revision} from "./index.js";

type Mapping="identity"|"declared"|"unverified"|"added"|"removed";
type Reason="unverified"|"removed"|"required"|"type"|"range"|"wire"|"wire-conflict"|"name";
const properties=["id","name","wire","type","required","min","max"] as const;

function direction(source:Field|null,target:Field|null,bindings:Map<string,string>,unverified:boolean){
  const reasons:Reason[]=[];
  const excluded:{min:number;max:number}[]=[];
  if(unverified) reasons.push("unverified");
  if(unverified&&(!source||!target)) return {reasons,excluded};
  if(!target) reasons.push("removed");
  else{
    if(target.required&&!source?.required) reasons.push("required");
    if(source){
      if(source.name!==target.name) reasons.push("name");
      if(source.wire!==target.wire) reasons.push("wire");
      if(source.type!==target.type) reasons.push("type");
      else{
        const floor=source.type==="integer"?Number.MIN_SAFE_INTEGER:0;
        const low=source.min??floor,high=source.max??Number.MAX_SAFE_INTEGER;
        const min=target.min??floor,max=target.max??Number.MAX_SAFE_INTEGER;
        if(low<min) excluded.push({min:low,max:Math.min(high,min-1)});
        if(high>max) excluded.push({min:Math.max(low,max+1),max:high});
        if(excluded.length) reasons.push("range");
      }
    }
  }
  if(source&&bindings.has(source.wire)&&bindings.get(source.wire)!==target?.id) reasons.push("wire-conflict");
  return {reasons,excluded};
}

function compare(before:Field[],after:Field[],mapping:Mapping,links:{from:string;to:string}[]){
  const wires=(fields:Field[])=>new Map(fields.map(f=>[f.wire,f.id]));
  const oldWires=wires(before),newWires=wires(after);
  const targets=new Map(after.map(f=>[f.id,f]));
  const pairs=new Map<string,string>(),used=new Set<string>();
  const ambiguous=new Set<string>(),destinations=new Set<string>();
  for(const link of links){
    if(pairs.has(link.from)) ambiguous.add(link.from);
    if(destinations.has(link.to)) ambiguous.add(link.to);
    pairs.set(link.from,link.to);
    destinations.add(link.to);
  }
  function row(old:Field|null,next:Field|null){
    const unknown=mapping==="unverified";
    const changes:(keyof Field|"unmapped"|"removed"|"added")[]=old&&next?
      properties.filter(key=>old[key]!==next[key]):[unknown?"unmapped":old?"removed":"added"];
    return {before:old,after:next,changes,
      forward:direction(old,next,newWires,unknown),rollback:direction(next,old,oldWires,unknown)};
  }
  const rows=before.map(old=>{
    const id=mapping==="identity"?old.id:pairs.get(old.id);
    const next=id&&!ambiguous.has(old.id)&&!ambiguous.has(id)?targets.get(id):undefined;
    if(next) used.add(next.id);
    return row(old,next??null);
  });
  for(const next of after) if(!used.has(next.id)) rows.push(row(null,next));
  return rows;
}

export function projectFieldImpact(revision:Revision,from:ProjectIndex,to:ProjectIndex){
  const {succession,releaseId}=revision;
  const incoming=new Map<string,Map<string,typeof succession.edges[number]>>();
  for(const edge of succession.edges){
    const sources=incoming.get(edge.id)??new Map<string,typeof edge>();
    sources.set(edge.source,edge);
    incoming.set(edge.id,sources);
  }
  const used=new Set<string>();
  function compareAction(before:string|null,after:string|null,mapping:Mapping){
    if(before) used.add(before);
    const edge=before&&after?incoming.get(after)?.get(before):undefined;
    const left=before?from.actions.get(before)?.action.fields:undefined;
    const right=after?to.actions.get(after)?.action.fields:undefined;
    return {before,after,mapping,intent:edge?.intent??null,
      fields:compare(left??[],right??[],mapping,edge?.fields??[])};
  }
  const actions=[];
  for(const [id,{action}] of to.actions){
    if(from.actions.has(id)) actions.push(compareAction(id,id,"identity"));
    else if(!action.predecessors.length) actions.push(compareAction(null,id,"added"));
    else for(const source of action.predecessors){
      const edge=incoming.get(id)?.get(source);
      actions.push(compareAction(source,id,edge&&succession.complete?"declared":"unverified"));
    }
  }
  for(const id of from.actions.keys()) if(!used.has(id)) actions.push(compareAction(id,null,"removed"));
  return immutable({schemaVersion:1 as const,scope:"field-impact" as const,approved:false as const,
    releaseId,issues:succession.issues,actions});
}
