import type {GameCommand,GameState,ScreenTimeDay,ScreenTimeStatus} from '../src/game/types';

const minute=60_000;
const lease=25_000;
const graceLength=2*minute;

function allowance(state:GameState,day:ScreenTimeDay){
  return ((state.settings.dailyMinutes??0)+day.extraMinutes)*minute;
}

function finishWindow(state:GameState,at:number):ScreenTimeDay['grace']{
  const until=at+graceLength;
  if(state.question)return {until,questionId:state.question.id};
  if(state.battle?.status==='active')return {until,battleId:state.battle.id,turn:state.battle.turn};
  return {until:0};
}

// All open intervals start at accountedAt. Their union ends at the last expiry.
export function projectTime(state:GameState,date:string,now:number):ScreenTimeDay{
  const saved=state.screenTime;
  const day:ScreenTimeDay=saved?.date===date?structuredClone(saved):{
    date,usedMs:0,extraMinutes:0,accountedAt:Date.parse(date+'T00:00:00+08:00'),
    sessions:{...saved?.sessions},
  };
  const start=day.accountedAt;
  const end=Math.min(now,Math.max(start,...Object.values(day.sessions)));
  const remaining=allowance(state,day)-day.usedMs;
  if(state.settings.dailyMinutes&&!state.settings.childLocked){
    const elapsed=Math.max(0,end-start);
    day.usedMs+=Math.min(elapsed,Math.max(0,remaining));
    if(remaining<=elapsed&&!day.grace){
      day.grace=finishWindow(state,remaining>0?start+remaining:now);
    }
  }
  day.accountedAt=Math.max(now,start);
  for(const [id,expiry] of Object.entries(day.sessions)){
    if(expiry<=now||state.settings.childLocked||!state.settings.dailyMinutes)delete day.sessions[id];
  }
  return day;
}

export function timeStatus(state:GameState,day:ScreenTimeDay,now:number,sessionId?:string):ScreenTimeStatus{
  const remainingMs=Math.max(0,allowance(state,day)-day.usedMs);
  const grace=day.grace;
  const sameActivity=state.question?state.question.id===grace?.questionId
    :state.battle?.status==='active'&&state.battle.id===grace?.battleId&&state.battle.turn===grace.turn;
  const graceMs=sameActivity?Math.max(0,(grace?.until??0)-now):0;
  const mode=!state.settings.dailyMinutes?'unlimited':remainingMs?'available':graceMs?'finishing':'rest';
  return {mode,remainingMs,graceMs,extraMinutes:day.extraMinutes,usedMs:day.usedMs,
    leaseMs:Math.max(0,(sessionId?day.sessions[sessionId]??0:0)-now)};
}

export function syncSession(day:ScreenTimeDay,status:ScreenTimeStatus,id:string,visible:boolean,now:number){
  if(!visible||status.mode==='rest'){
    if(!(id in day.sessions))return false;
    delete day.sessions[id];
  }else{
    if((day.sessions[id]??0)>now+10_000)return false;
    day.sessions[id]=now+lease;
  }
  return true;
}

export function canFinish(state:GameState,day:ScreenTimeDay,command:GameCommand){
  const grace=day.grace;
  if(!grace)return false;
  if(state.question)return command.type==='answer'&&command.payload.questionId===grace.questionId&&state.question.id===grace.questionId;
  return state.battle?.status==='active'&&state.battle.id===grace.battleId&&state.battle.turn===grace.turn
    &&['battle.move','battle.catch','battle.switch'].includes(command.type);
}

export function afterTimeAction(before:GameState,after:GameState,day:ScreenTimeDay,command:GameCommand,now:number){
  if(!before.settings.dailyMinutes&&!after.settings.dailyMinutes&&!before.screenTime)return;
  if(command.type==='parent.time.grant')day.extraMinutes+=Number(command.payload.minutes);
  if(!after.settings.dailyMinutes||after.settings.childLocked)day.sessions={};
  if(!after.settings.dailyMinutes||day.usedMs<allowance(after,day))delete day.grace;
  else if(!day.grace){
    // Lowering the limit below today's use starts the same bounded finish period.
    day.grace=finishWindow(after,now);
  }else if(canFinish(before,day,command)){
    if(after.question)day.grace.questionId=after.question.id;
    else day.grace={until:0};
  }
  delete day.syncRevisions;
  after.screenTime=day;
}
