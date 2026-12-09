import {useEffect,useState} from 'react';
import type {PublicState} from '../game/types';
import type {Run} from '../lib';

export function duration(ms:number){
  const seconds=Math.ceil(ms/1000);
  return Math.floor(seconds/60)+' 分 '+String(seconds%60).padStart(2,'0')+' 秒';
}

export default function ScreenTimeControls({state,run,busy}:{state:PublicState;run:Run;busy:boolean}){
  const limit=state.settings.dailyMinutes??0;
  const [enabled,setEnabled]=useState(!!limit),[minutes,setMinutes]=useState(String(limit||30)),[extra,setExtra]=useState('');
  useEffect(()=>{setEnabled(!!limit);if(limit)setMinutes(String(limit));},[limit]);
  const readOnly=state.contentMode==='follow',status=state.timeStatus;
  const valid=(value:string)=>Number.isInteger(Number(value))&&Number(value)>=1&&Number(value)<=1440;
  const grant=(amount:number)=>run('parent.time.grant',{minutes:amount,date:state.today});
  return <section className="screen-time-settings" aria-label="每日使用时长">
    <h3>每日使用时长</h3>
    <fieldset disabled={busy||readOnly}>
      <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> 启用每日限时</label>
      {enabled&&<label>每天可用（分钟） <input type="number" min="1" max="1440" value={minutes} onChange={e=>setMinutes(e.target.value)}/></label>}
      <button disabled={(enabled&&!valid(minutes))||(enabled?Number(minutes):0)===limit} onClick={()=>void run('parent.settings',{dailyMinutes:enabled?Number(minutes):0})}>保存限时</button>
    </fieldset>
    <p>孩子打开儿童端时计时，切到后台或锁屏后暂停。每天北京时间零点重新计算。</p>
    <dl className="time-metrics">{[['每日额度',limit?limit+' 分钟':'不限时'],['今日已用',duration(status?.usedMs??0)],['今日加时',(status?.extraMinutes??0)+' 分钟'],['当前剩余',limit?duration(status?.remainingMs??0):'不限时']].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {limit>0&&<fieldset disabled={busy}><legend>今天临时加时</legend>
      {[5,10].map(n=><button key={n} onClick={()=>void grant(n)}>加 {n} 分钟</button>)}
      <label>自定义分钟数 <input type="number" min="1" max="1440" value={extra} onChange={e=>setExtra(e.target.value)}/></label>
      <button disabled={!valid(extra)} onClick={async()=>{if((await grant(Number(extra)))?.ok)setExtra('');}}>确认加时</button>
    </fieldset>}
  </section>;
}
