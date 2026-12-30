import {reviewDeployment,type Review,type Trust,type ProviderRoute} from "@0disoft/mensor-compiler";
import {hash} from "@0disoft/typehtml/v4";

export interface ProviderAdapter {
  inspect(group:string):Promise<readonly ProviderRoute[]>;
  replace(group:string,expected:readonly ProviderRoute[],target:readonly ProviderRoute[]):Promise<void>;
}
async function matches(rows:readonly ProviderRoute[],expected:readonly ProviderRoute[]){
  const sorted=(values:readonly ProviderRoute[])=>[...values].sort((a,b)=>
    (a.action+"/"+a.role).localeCompare(b.action+"/"+b.role));
  return rows.length===expected.length&&await hash(sorted(rows))===await hash(sorted(expected));
}

export async function createProviderDeployment(source:unknown,baseline:unknown,input:Review,trust:Trust,
  adapter:ProviderAdapter){
  const review=await reviewDeployment(source,baseline,input,trust);
  const {deployment,expiresAt}=review;
  if(!deployment||!expiresAt||review.status!=="checks-passed"||deployment.fullStatus!=="checks-passed")
    throw new Error("Provider deployment requires complete signed coverage.");
  const {routes,forward,rollback,dependencies}=deployment;
  const active=new Set<string>();
  const groups=[...new Set(routes.map(r=>r.group))];
  let busy=false,stopped=false;
  const bindings=(group:string,current:boolean)=>routes.filter(r=>r.group===group&&r.side===(current?"current":"baseline"));
  const verify=async(group:string,current:boolean)=>{
    if(!await matches(await adapter.inspect(group),bindings(group,current))) throw new Error("Unexpected provider state: "+group);
  };
  const snapshot=()=>({active:forward.filter(g=>active.has(g)),stopped});
  async function exclusive(task:()=>Promise<void>){
    if(busy||stopped) throw new Error("Provider transition busy or stopped.");
    busy=true;
    try{await task();return snapshot();}finally{busy=false;}
  }
  async function restore(selected:Set<string>,activation?:{error:unknown}){
    try{
      for(const group of rollback){
        if(!selected.has(group)) continue;
        const old=bindings(group,false);
        const observed=await adapter.inspect(group);
        if(!await matches(observed,old)){
          if(!await matches(observed,bindings(group,true))) throw new Error("Unknown active provider: "+group);
          await adapter.replace(group,bindings(group,true),old);
          await verify(group,false);
        }
        active.delete(group);
      }
    }catch(error){
      stopped=true;
      const message="Recovery unverified. Stop traffic and reconcile provider state.";
      if(activation) throw new AggregateError([activation.error,error],message,{cause:error});
      throw new Error(message,{cause:error});
    }
  }
  return {
    review,snapshot,
    activate(){
      return exclusive(async()=>{
        if(active.size||Date.now()>=expiresAt) throw new Error("Already active or expired.");
        for(const group of groups) await verify(group,false);
        const attempted=new Set<string>();
        try{
          for(const group of forward){
            if(Date.now()>=expiresAt) throw new Error("Provider observation expired.");
            attempted.add(group);
            await adapter.replace(group,bindings(group,false),bindings(group,true));
            await verify(group,true);
            active.add(group);
          }
          for(const group of groups) await verify(group,active.has(group));
          if(Date.now()>=expiresAt) throw new Error("Provider observation expired.");
        }catch(error){
          await restore(attempted,{error});
          throw new Error("Provider activation failed. Attempted groups restored.",{cause:error});
        }
      });
    },
    rollback(failed?:string){
      return exclusive(async()=>{
        if(failed!==undefined&&!active.has(failed)) throw new Error("Group is not active.");
        const affected=failed===undefined?new Set(active):new Set([failed]);
        const pending=[...affected];
        while(pending.length){
          const group=pending.pop()!;
          const features=new Set(routes.filter(r=>r.group===group).map(r=>r.feature));
          const linked=dependencies.filter(d=>d.requires===group).map(d=>d.group);
          for(const row of routes) if(features.has(row.feature)) linked.push(row.group);
          for(const related of linked){
            if(active.has(related)&&!affected.has(related)){affected.add(related);pending.push(related);}
          }
        }
        await restore(affected);
      });
    }
  };
}
