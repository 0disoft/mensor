import {immutable,type Entry} from "@0disoft/mensor-contract";
import type {Revision,reviewRelease} from "./index.js";
import type {ProjectIndex} from "./moves.js";

export function byAction<T extends {action:string}>(rows:readonly T[]){
  return new Map(rows.map(row=>[row.action,row]));
}
export function byEntry(entries:readonly Entry[]){
  return new Map(entries.map(entry=>[entry.action.persistentId,entry]));
}
export function groupById<T>(rows:readonly T[],key:(row:T)=>string){
  const groups=new Map<string,T[]>();
  for(const row of rows){
    const id=key(row),list=groups.get(id)??[];
    list.push(row);
    groups.set(id,list);
  }
  return groups;
}

interface Prepared {
  revision:Revision;
  from:ProjectIndex;
  to:ProjectIndex;
  movesById:Map<string,Revision["moves"]["rows"][number]>;
}
export function projectImpact({revision,from,to,movesById}:Prepared,review?:Awaited<ReturnType<typeof reviewRelease>>){
  const {before,after,rollout,succession,providers,marker,releaseId}=revision;
  const left=from.actions,right=to.actions;
  const matrix=byAction(rollout.matrix);
  const transfers=new Map(review?.transfers.map(t=>[t.moveId,t.status]));
  const links=succession.edges.map(({source,id,intent,moveId,status})=>
    ({source,id,intent,moveId,status,decision:transfers.get(moveId)??"unverified"}));
  const incoming=groupById(links,e=>e.id),outgoing=groupById(links,e=>e.source);
  const routes=groupById((providers.policy?.routes??[]).map(({action,side,role},row)=>({action,side,role,row})),r=>r.action);
  const dependencies=groupById(providers.policy?.dependencies??[],d=>d.group);
  const reasons=review?.reasons??["missing-trusted-observation"];
  const gaps=review?.rollout.gaps??[];
  const issues=[...reasons,...gaps,...rollout.manual,...succession.issues,...(providers.policy?.issues??[])];
  const byId=groupById([...new Set(issues)],s=>s.split(":")[0]!);
  const verified=review?.status==="checks-passed";
  const dual=!!review?.rollout.ready&&rollout.rollback.length>0;
  const status=review?.status==="blocked"||[before,after].some(a=>a.report.status==="failed")?"blocked":
    verified&&dual?"checks-passed":"hold";
  const actions=Array.from(new Set([...right.keys(),...left.keys()]),id=>{
    const old=left.get(id),next=right.get(id),item=next??old!;
    const {atomicGroup,kind}=item.action;
    const row=matrix.get(id),move=movesById.get(id);
    const sources=incoming.get(id)??[],targets=outgoing.get(id)??[];
    const change=sources.length>1?"merge":targets.length>1?"split":sources.length||targets.length?"succession":
      !next?"deleted":!old?"created":move?"move":row?.oldToNew==="direct"?"unchanged":
      JSON.stringify(old.action)===JSON.stringify(next.action)?"unchanged":"changed";
    function direction(fromPrior:boolean){
      if(kind!=="post") return "not-applicable";
      if(!(fromPrior?old:next)) return "not-applicable";
      if(sources.length||targets.length) return "unverified";
      if(!(fromPrior?next:old)) return "unavailable";
      if(!row) return "unverified";
      const path=fromPrior?row.oldToNew:row.newToOld;
      if(path==="reenter") return "reenter";
      return verified&&dual?path:"unverified";
    }
    return {feature:item.feature,group:atomicGroup,action:id,kind,change,
      before:old?{feature:old.feature,group:old.action.atomicGroup,form:old.action.formId,path:old.action.path}:null,
      after:next?{feature:next.feature,group:next.action.atomicGroup,form:next.action.formId,path:next.action.path}:null,
      existingTabPost:direction(true),rollbackPost:direction(false),
      editDraft:kind!=="edit"?"not-applicable":!old?"not-applicable":!next?"unavailable":
        verified&&row?"recovery-checked":"unverified",
      rollbackDraft:kind!=="edit"||!next?"not-applicable":!old?"unavailable":"unverified",
      matrix:row??null,move:move?{moveId:move.moveId,status:move.status,decision:transfers.get(move.moveId)??"unverified"}:null,
      sources,targets,providerRoutes:routes.get(id)??[],issues:byId.get(id)??[]};
  });
  const features=Array.from(groupById(actions,a=>a.feature),([feature,items])=>({feature,
    groups:Array.from(groupById(items,a=>a.group),([group,actions])=>({group,
      requires:(dependencies.get(group)??[]).map(d=>d.requires),actions}))}));
  return immutable({schemaVersion:1,scope:"impact",approved:false,releaseId,reviewId:review?.reviewId??null,
    status,staticStatus:{baseline:before.report.status,current:after.report.status},reviewStatus:review?.status??"unverified",reasons,gaps,manual:rollout.manual,
    successionIssues:succession.issues,providerIssues:providers.policy?.issues??[],
    providerDependencies:providers.policy?.dependencies??[],order:marker.order,
    dualRollback:!rollout.rollback.length?"unavailable":dual?"checks-passed":"unverified",features});
}
