import {immutable,type Entry} from "@0disoft/mensor-contract";
import type {Patch} from "@0disoft/typehtml/v4";
import type {Edit,Binding} from "./store.js";

export function binding(entry:Entry):Binding {
  const scope=entry.action.scope;
  if(!scope) throw new TypeError("Expected edit action.");
  return {owner:entry.action.persistentId,scope,planId:entry.planId,generation:entry.writerGeneration};
}
export function same(left:Binding,right:Binding){
  return left.owner===right.owner && left.scope===right.scope && left.planId===right.planId && left.generation===right.generation;
}
export const key=(scope:string,id:string)=>JSON.stringify([scope,id]);
export function envelope(entry:Entry,patch:Patch):Edit {
  const wire=new Map(entry.action.fields.map(f=>[f.wire,f.id]));
  const id=(name:string)=>{
    const field=wire.get(name);
    if(!field) throw new TypeError("Unknown field in edit.");
    return field;
  };
  return immutable({format:"mensor-patch/1",...binding(entry),patch,
    fields:patch.changes.map(op=>id(op.change.name)),
    reads:patch.changes.flatMap(op=>Object.keys(op.reads).map(id))});
}

export class EditInputError extends Error {
  constructor(readonly status:400|409){super("Invalid or stale edit.");}
}
