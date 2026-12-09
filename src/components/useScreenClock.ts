import {useEffect,useState} from 'react';
import type {PublicState} from '../game/types';

export function useScreenClock(state:PublicState|null,receivedAt:number){
  const status=state?.role==='child'?state.timeStatus:undefined;
  const enabled=!!state?.settings.dailyMinutes&&!!status&&!state.settings.childLocked;
  const [tick,setTick]=useState(0);
  useEffect(()=>{
    if(!enabled)return;
    const interval=setInterval(()=>setTick(performance.now()),250);
    return ()=>clearInterval(interval);
  },[enabled]);
  if(!enabled||!status)return {mode:'off' as const,ms:0};
  const elapsed=Math.max(0,Math.max(performance.now(),tick)-receivedAt);
  if(status.mode==='rest')return {mode:'rest' as const,ms:0};
  const ms=Math.max(0,(status.mode==='finishing'?status.graceMs:status.remainingMs)-elapsed);
  if(status.leaseMs<=elapsed||!ms)return {mode:'sync' as const,ms:0};
  return {mode:status.mode,ms};
}
