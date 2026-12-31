export interface ObservationBudget {timeoutMs:number;signal?:AbortSignal}

type StopReason="timeout"|"cancelled"|"probe-failed";

export function observationDeadline({timeoutMs,signal}:ObservationBudget,interrupt:()=>void){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)
    throw new RangeError("Expected a whole observation budget of 1 to 2147483647 ms.");
  const deadline=performance.now()+timeoutMs;
  const controller=new AbortController();
  let stopped:StopReason|undefined;
  function stop(reason:StopReason){
    if(stopped) return;
    stopped=reason;
    interrupt();
    controller.abort();
  }
  const cancel=()=>stop("cancelled");
  function expired(){
    if(signal?.aborted) cancel();
    if(performance.now()>=deadline) stop("timeout");
    return stopped;
  }
  const timer=setTimeout(()=>stop("timeout"),Math.max(1,Math.ceil(deadline-performance.now())));
  function close(){
    clearTimeout(timer);
    signal?.removeEventListener("abort",cancel);
  }
  try{
    signal?.addEventListener("abort",cancel,{once:true});
  }catch(error){
    close();
    throw error;
  }
  return {signal:controller.signal,expired,stop,close,get reason(){return stopped;}};
}
