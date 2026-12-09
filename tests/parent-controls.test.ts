import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {execute} from '../server/engine';
import {initialState,publicState,makePartner,grantShared,settleSharedQueue} from '../server/state';
import {gameCommand,type GameStore,type SaveRow} from '../server/game-service';
import {PgError} from '../server/pg';
import {hp,damage,defaultMoves} from '../server/game-data';
import {validateSave} from '../server/save-validation';
import type {ActionResult,GameState} from '../src/game/types';
const rt={now:new Date('2026-11-14T04:00:00Z'),uuid:randomUUID,random:()=>.3};
const cmd=(type:string,payload:Record<string,unknown>={})=>({type,payload,operationId:randomUUID()});
const act=(s:GameState,type:string,payload:Record<string,unknown>={},role:'child'|'parent'='child')=>execute(s,cmd(type,payload),role,rt);
const fresh=()=>act(initialState([],rt.now),'starter',{speciesId:25}).state;
class Store implements GameStore{
 row:SaveRow={state:fresh(),revision:1};source:SaveRow={state:fresh(),revision:3};operations=new Map<string,ActionResult>();writes=0;lockAtCommit=false;
 async one<T>(table:string,_columns:string,filters:Record<string,string>):Promise<T|null>{
  if(table==='rr_members')return {family_id:'qa',role:filters.uid==='parent'?'parent':'child'} as T;
  if(table==='rr_saves')return structuredClone(filters.family_id==='source'?this.source:this.row) as T;
  const result=this.operations.get(filters.operation_id);return (result?{result}:null) as T|null;
 }
 async rpc<T>(_name:string,p:Record<string,unknown>):Promise<T>{
  if(this.lockAtCommit){this.lockAtCommit=false;this.row.state.settings.childLocked=true;this.row.revision++;}
  if(p.p_revision!==this.row.revision)throw new PgError('REVISION_CONFLICT','40001');
  const prior=this.operations.get(String(p.p_operation));if(prior)return {...this.row,result:prior} as T;
  this.row={...this.row,state:structuredClone(p.p_state) as GameState,revision:this.row.revision+1};this.writes++;
  this.operations.set(String(p.p_operation),p.p_result as ActionResult);return structuredClone({...this.row,result:p.p_result}) as T;
 }
}
const run=(db:Store,type:string,payload:Record<string,unknown>={},role='child')=>gameCommand(cmd(type,payload),role,db,rt);
describe('parent control authorization and concurrency',()=>{
 it('reads without commits, operation records, or save mutation, including locked bootstrap',async()=>{
  const db=new Store();db.row.state.settings.childLocked=true;const before=structuredClone(db.row);
  for(const type of ['state.read','bootstrap'])expect((await run(db,type)).state?.settings.childLocked).toBe(true);
  expect(db.row).toEqual(before);expect(db.writes).toBe(0);expect(db.operations.size).toBe(0);
 });
 it('blocks all child writes and operation replays but permits parent unlock',async()=>{
  const db=new Store(),old=cmd('practice.start');expect((await gameCommand(old,'child',db,rt)).ok).toBe(true);
  await run(db,'parent.settings',{childLocked:true},'parent');const before=structuredClone(db.row);
  const q=db.row.state.question!;
  for(const type of ['answer','world.position','reward.claim','growth.ack','battle.leave','parent.settings','parent.gym.retry']){
   const r=await run(db,type,{questionId:q.id,optionId:q.correctOptionId,childLocked:false});expect(r.ok).toBe(false);expect(r.state?.settings.childLocked).toBe(true);
  }
  expect((await gameCommand(old,'child',db,rt)).ok).toBe(false);expect(db.row).toEqual(before);
  await run(db,'parent.settings',{childLocked:false},'parent');expect((await run(db,'answer',{questionId:q.id,optionId:q.correctOptionId})).ok).toBe(true);
 });
 it('rechecks a concurrent parent lock after commit conflict and preserves the unanswered question',async()=>{
  const db=new Store();await run(db,'practice.start');const q=structuredClone(db.row.state.question!);db.lockAtCommit=true;
  const result=await run(db,'answer',{questionId:q.id,optionId:q.correctOptionId});expect(result.ok).toBe(false);expect(result.state?.settings.childLocked).toBe(true);expect(db.row.state.question).toEqual(q);
 });
 it('validates settings and rejects child privilege escalation',async()=>{
  const db=new Store();expect((await run(db,'parent.settings',{childLocked:true})).ok).toBe(false);
  for(const payload of [{childLocked:'false'},{gymDifficulty:0},{gymDifficulty:3.1},{gymDifficulty:NaN},{gymDifficulty:Infinity},{gymDifficulty:1.55}])expect((await run(db,'parent.settings',payload,'parent')).ok).toBe(false);
  expect(db.writes).toBe(0);
 });
 it('follows lock and difficulty with unchanged local revision; retries remain local progress',async()=>{
  const db=new Store();db.row.content_source_family_id='source';db.source.state.settings.childLocked=true;db.source.state.settings.gymDifficulty=2;
  const a=await run(db,'state.read');expect(a.state?.settings.childLocked).toBe(true);expect(a.state?.settings.gymDifficulty).toBe(2);expect(db.writes).toBe(0);
  db.source.state.settings.childLocked=false;expect((await run(db,'state.read')).state?.settings.childLocked).toBe(false);
  expect((await run(db,'parent.settings',{childLocked:true},'parent')).ok).toBe(false);
  db.row.state.daily.gymStarts=1;expect((await run(db,'parent.gym.retry',{},'parent')).ok).toBe(true);expect(db.source.state.daily.gymExtraStarts).toBeUndefined();
 });
});
describe('gym difficulty and retry grants',()=>{
 it.each([.5,1,1.5,3])('scales every gym enemy and outgoing damage at %s',factor=>{
  let s=fresh();s.settings.gymDifficulty=factor;s=act(s,'gym.start').state;
  expect(s.battle!.enemyMaxHp).toBe(Math.floor(hp(s.battle!.enemy,s.battle!.enemyLevel)*factor));
  const p=s.partners[0],b=s.battle!,move=defaultMoves(b.enemy,b.enemyLevel).sort((a,c)=>damage(b.enemy,b.enemyLevel,p.speciesId,p.level,c)-damage(b.enemy,b.enemyLevel,p.speciesId,p.level,a))[0];
  s=act(s,'battle.move',{moveId:p.moves[0]}).state;const q=s.question!;
  const result=act(s,'answer',{questionId:q.id,optionId:q.correctOptionId});
  const attack=result.result.battlePlayback!.events.find(e=>e.kind==='attack'&&e.side==='enemy');
  expect(attack?.kind==='attack'&&attack.damage).toBe(Math.min(b.playerHp,Math.max(1,Math.floor(damage(b.enemy,b.enemyLevel,p.speciesId,p.level,move)*factor))));
  s=act(fresh(),'parent.settings',{gymDifficulty:factor},'parent').state;s=act(s,'gym.start').state;s.battle!.enemyHp=1;s.partners[0].moves=['normal-0'];
  s=act(s,'battle.move',{moveId:s.partners[0].moves[0]}).state;s=act(s,'answer',{questionId:s.question!.id,optionId:s.question!.correctOptionId}).state;
  expect(s.battle!.enemyIndex).toBe(1);expect(s.battle!.enemyMaxHp).toBe(Math.floor(hp(s.battle!.enemy,s.battle!.enemyLevel)*factor));validateSave(s);
 });
 it('preserves immunity, old active battles and wild battles',()=>{
  let s=fresh();delete s.settings.gymDifficulty;delete s.settings.childLocked;validateSave(s);expect(publicState(s,'child',1,rt.now).settings.gymDifficulty).toBe(1.5);
  s=act(s,'gym.start').state;expect(s.battle!.gymDifficulty).toBe(1.5);delete s.battle!.gymDifficulty;
  s=act(s,'parent.settings',{gymDifficulty:3},'parent').state;s.battle!.enemy=19;s.battle!.enemyLevel=1;s.battle!.enemyHp=1000;
  s.partners[0].speciesId=92;s=act(s,'battle.move',{moveId:s.partners[0].moves[0]}).state;
  const result=act(s,'answer',{questionId:s.question!.id,optionId:s.question!.correctOptionId});
  expect(result.state.battle!.playerHp).toBe(s.battle!.playerHp);
  s=fresh();s.settings.gymDifficulty=3;s=act(s,'encounter').state;expect(s.battle!.gymDifficulty).toBeUndefined();expect(s.battle!.enemyMaxHp).toBe(hp(s.battle!.enemy,s.battle!.enemyLevel));
 });
 it('snapshots a new battle and does not change it when parents adjust the next difficulty',()=>{
  let s=act(fresh(),'gym.start').state;const b=structuredClone(s.battle);s=act(s,'parent.settings',{gymDifficulty:.5},'parent').state;expect(s.battle).toEqual(b);
 });
 it('grants one outstanding retry, deduplicates replay and expires at Shanghai midnight',async()=>{
  const db=new Store();expect((await run(db,'parent.gym.retry',{},'parent')).ok).toBe(false);
  await run(db,'gym.start');expect((await run(db,'parent.gym.retry',{},'parent')).ok).toBe(false);await run(db,'battle.leave');
  const grant=cmd('parent.gym.retry');expect((await gameCommand(grant,'parent',db,rt)).state?.gymRemaining).toBe(1);
  expect((await run(db,'parent.gym.retry',{},'parent')).ok).toBe(false);await gameCommand(grant,'parent',db,rt);expect(db.row.state.daily.gymExtraStarts).toBe(1);
  await run(db,'gym.start');await run(db,'battle.leave');await gameCommand(grant,'parent',db,rt);expect(db.row.state.daily.gymExtraStarts).toBe(1);
  expect((await run(db,'parent.gym.retry',{},'parent')).state?.gymRemaining).toBe(1);
  const next=execute(db.row.state,cmd('bootstrap'),'child',{...rt,now:new Date('2026-11-14T16:00:00Z')});expect(next.state.daily.gymExtraStarts).toBeUndefined();expect(next.state.daily.gymStarts).toBe(0);
 });
 it('does not bypass weekday restrictions or consume a retry on a rejected start',()=>{
  let s=fresh();s.daily.date='2026-11-16';s.daily.gymStarts=1;s.daily.gymExtraStarts=1;
  expect(()=>execute(s,cmd('gym.start'),'child',{...rt,now:new Date('2026-11-16T04:00:00Z')})).toThrow('未开放');expect(s.daily.gymStarts).toBe(1);
 });
 it('simulates the same six partners across difficulty factors',()=>{
  const outcomes=[];
  for(const factor of [.5,1,1.5,3]){
   let s=fresh();s.partners=[25,1,4,7,133,39].map(id=>makePartner(id,8,rt));s.team=s.partners.map(p=>p.id);s.settings.gymDifficulty=factor;s=act(s,'gym.start').state;let turns=0;
   while(s.battle!.status==='active'&&turns<200){const b=s.battle!,p=s.partners.find(p=>p.id===b.playerId)!;const move=[...p.moves].sort((a,c)=>damage(p.speciesId,p.level,b.enemy,b.enemyLevel,c)-damage(p.speciesId,p.level,b.enemy,b.enemyLevel,a))[0];s=act(s,'battle.move',{moveId:move}).state;s=act(s,'answer',{questionId:s.question!.id,optionId:s.question!.correctOptionId}).state;turns++;}
   expect(turns).toBeLessThan(200);outcomes.push({factor,turns,status:s.battle!.status});
  }
  console.log('Fixed six-partner gym simulation',outcomes);expect(outcomes[0].status).toBe('won');expect(outcomes[3].turns).toBeGreaterThan(outcomes[1].turns);
 });
});

describe('family adventure rules',()=>{
 const date='2026-11-14';
 const payload=(kind:'wild'|'gym',amount:number)=>({date,kind,amount});
 it.each(['wild','gym'] as const)('stacks %s grants during questions and battles, with date-bound retries',async kind=>{
  const db=new Store();const start=kind==='gym'?'gym.start':'encounter';
  const remaining=kind==='gym'?'gymRemaining':'encounterRemaining';
  await run(db,'practice.start');const question=structuredClone(db.row.state.question!);
  const grant=cmd('parent.adventure.grant',payload(kind,3));
  expect((await gameCommand(grant,'child',db,rt)).ok).toBe(false);
  for(let i=0;i<2;i++)expect((await gameCommand(grant,'parent',db,rt)).state?.[remaining]).toBe((kind==='gym'?1:3)+3);
  expect(db.row.state.question).toEqual(question);
  await run(db,'answer',{questionId:question.id,optionId:question.correctOptionId});await run(db,start);
  const battle=structuredClone(db.row.state.battle!);
  expect((await run(db,'parent.adventure.grant',payload(kind,2),'parent')).ok).toBe(true);
  expect(db.row.state.battle).toEqual(battle);
  const tomorrow={...rt,now:new Date('2026-11-14T16:00:00Z')};
  expect((await gameCommand(grant,'parent',db,tomorrow)).state?.[remaining]).toBe(kind==='gym'?1:3);
  expect((await gameCommand(cmd(grant.type,grant.payload),'parent',db,tomorrow)).ok).toBe(false);
  for(const amount of [0,1.5,31])expect((await run(db,grant.type,payload(kind,amount),'parent')).ok).toBe(false);
 });
 it('grants remain spendable if the parent lowers the daily allowance below past usage',()=>{
  let s=fresh();
  for(let i=0;i<3;i++){s=act(s,'encounter').state;s=act(s,'battle.leave').state;}
  s=act(s,'parent.settings',{captureLimit:0},'parent').state;
  s=act(s,'parent.adventure.grant',payload('wild',1),'parent').state;
  expect(publicState(s,'child',1,rt.now).encounterRemaining).toBe(1);
  s=act(s,'encounter').state;expect(publicState(s,'child',1,rt.now).encounterRemaining).toBe(0);validateSave(s);
 });
 it('applies opening days, daily pass, and a per-battle ball limit',()=>{
  let s=act(fresh(),'parent.settings',{adventureDays:[],gymLimit:0,ballLimit:1},'parent').state;
  s=act(s,'parent.adventure.grant',payload('gym',1),'parent').state;
  expect(()=>act(s,'gym.start')).toThrow('未开放');
  s=act(s,'parent.settings',{weekdayPassDate:true},'parent').state;
  s=act(s,'gym.start').state;expect(publicState(s,'child',1,rt.now).gymRemaining).toBe(0);s=act(s,'battle.leave').state;
  s=act(s,'parent.settings',{adventureDays:[6],weekdayPassDate:false},'parent').state;
  s=act(s,'encounter').state;s=act(s,'parent.settings',{ballLimit:10},'parent').state;
  s=act(s,'battle.catch').state;const q=s.question!;
  const answer=cmd('answer',{questionId:q.id,optionId:q.correctOptionId});
  expect(execute(s,answer,'child',{...rt,random:()=>.999}).state.battle?.status).toBe('fled');
  delete s.battle!.ballLimit;
  expect(execute(s,answer,'child',{...rt,random:()=>.999}).state.battle?.status).toBe('active');
  for(const rules of [{adventureDays:[7]},{adventureDays:[1,1]},{ballLimit:0},{gymLimit:31},{ballLimit:1.5}])expect(()=>act(s,'parent.settings',rules,'parent')).toThrow();
 });
 it('atomically substitutes the last partner and protects against stale team edits',async()=>{
  const db=new Store(),first=db.row.state.team[0],other=makePartner(7,5,rt);
  const lock=(locked:boolean,extra={})=>({partnerId:first,locked,expectedRevision:db.row.revision,...extra});
  expect((await run(db,'parent.partner.lock',lock(true),'parent')).ok).toBe(false);
  db.row.state.partners.push(other);
  await run(db,'practice.start');expect((await run(db,'parent.partner.lock',lock(true,{replacementId:other.id}),'parent')).ok).toBe(false);
  const q=db.row.state.question!;await run(db,'answer',{questionId:q.id,optionId:q.correctOptionId});
  const oldRev=db.row.revision;
  expect((await run(db,'parent.partner.lock',lock(true,{replacementId:other.id}),'child')).ok).toBe(false);
  const locked=await run(db,'parent.partner.lock',lock(true,{replacementId:other.id}),'parent');
  expect(locked.state?.team).toEqual([other.id]);expect(locked.state?.boxes?.[0].slots).toContain(first);
  for(const revision of [oldRev,db.row.revision])expect((await run(db,'team.update',{expectedRevision:revision,partnerIds:[first]})).ok).toBe(false);
  expect((await run(db,'parent.partner.lock',lock(false,{expectedRevision:oldRev}),'parent')).ok).toBe(false);
  expect((await run(db,'parent.partner.lock',lock(false),'parent')).state?.team).toEqual([other.id]);
  validateSave(db.row.state);
 });
 it('preserves a locked partner’s evolution and queued reward, and assigns new experience to the remaining team',()=>{
  let s=fresh();const resting=makePartner(1,16,rt);
  s.partners.push(resting);s.team.push(resting.id);
  s.settings.dailyCap=1;grantShared(s,10);
  s=act(s,'parent.partner.lock',{partnerId:resting.id,locked:true},'parent').state;
  expect(s.team).toHaveLength(1);
  const previous=s.partners[1].exp;
  s.settings.dailyCap=300;settleSharedQueue(s);
  expect(s.partners[1].exp).toBeGreaterThan(previous);
  const earned=s.partners[1].exp;grantShared(s,20);expect(s.partners[1].exp).toBe(earned);
  s=act(s,'evolve',{partnerId:resting.id,speciesId:2}).state;
  expect(s.partners[1]).toMatchObject({id:resting.id,speciesId:2,parentLocked:true});
  const battle=act(s,'gym.start').state;expect(battle.battle?.teamHp).not.toHaveProperty(resting.id);
  expect(()=>act(battle,'battle.switch',{partnerId:resting.id})).toThrow();validateSave(battle);
 });
 it('serializes simultaneous parent locking and child team changes',async()=>{
  const db=new Store(),reserve=makePartner(7,5,rt);db.row.state.partners.push(reserve);db.row.state.boxes![0].slots[0]=reserve.id;
  const expectedRevision=db.row.revision;
  const results=await Promise.all([
    run(db,'parent.partner.lock',{partnerId:reserve.id,locked:true,expectedRevision},'parent'),
    run(db,'team.update',{partnerIds:[...db.row.state.team,reserve.id],expectedRevision})
  ]);
  expect(results.filter(r=>r.ok)).toHaveLength(1);
  expect(db.row.state.team.includes(reserve.id)).toBe(!db.row.state.partners[1].parentLocked);validateSave(db.row.state);
 });
 it('keeps follow-family grants and partner locks local while weekly rules follow the source',async()=>{
  const db=new Store();db.row.content_source_family_id='source';
  db.source.state.settings.gymLimit=4;db.source.state.settings.ballLimit=7;db.source.state.settings.adventureDays=[];
  const reserve=makePartner(7,5,rt);db.row.state.partners.push(reserve);db.row.state.boxes![0].slots[0]=reserve.id;
  expect((await run(db,'parent.partner.lock',{partnerId:reserve.id,locked:true,expectedRevision:db.row.revision},'parent')).ok).toBe(true);
  const result=await run(db,'parent.adventure.grant',payload('gym',1),'parent');
  expect(result.state?.gymRemaining).toBe(5);expect(result.state?.canBattle).toBe(false);expect(result.state?.settings.ballLimit).toBe(7);
  expect(db.source.state.daily.gymExtraStarts).toBeUndefined();expect(db.source.state.partners.some(p=>p.parentLocked)).toBe(false);
  expect((await run(db,'parent.settings',{gymLimit:0},'parent')).ok).toBe(false);
 });
});

describe('daily wild species',()=>{
 it('shares one species list across regions, counts a retry once and preserves unused quota at exhaustion',async()=>{
   const db=new Store(),state=db.row.state;
   state.settings.captureLimit=30;
   const enter=cmd('encounter'),first=await gameCommand(enter,'child',db,rt);
   const id=first.state!.battle!.enemy;
   await gameCommand(enter,'child',db,rt);
   expect(db.row.state.daily.wildSpecies).toEqual([id]);
   expect(db.row.state.daily.encounters).toBe(1);
   await run(db,'battle.leave');
   db.row.state.position.regionId='blue-river';
   db.row.state.badges=['home-meadow','blue-river'];
   const other=await run(db,'encounter');
   expect(other.ok).toBe(true);
   const second=other.state!.battle!.enemy;
   expect(db.row.state.daily.wildSpecies).toEqual([id,second]);
   await run(db,'battle.leave');
   db.row.state.position.regionId='home-meadow';
   for(let i=1;i<9;i++){
     expect((await run(db,'encounter')).ok).toBe(true);
     await run(db,'battle.leave');
   }
   expect(new Set(db.row.state.daily.wildSpecies).size).toBe(10);
   const before=structuredClone(db.row);
   expect((await run(db,'encounter')).error).toContain('都见过');
   expect(db.row).toEqual(before);
   const tomorrow=await gameCommand(cmd('encounter'),'child',db,{...rt,now:new Date('2026-11-14T16:00:00Z')});
   expect(tomorrow.ok).toBe(true);
   expect(tomorrow.state!.daily.wildSpecies).toEqual([id]);
   expect(tomorrow.state!.daily.encounters).toBe(1);
 });
});

describe('daily child screen time',()=>{
 function clock(db:Store,start=rt.now){
   const session=randomUUID();
   const send=(seconds:number,type:string,payload:Record<string,unknown>={},role='child',id=session,operationId=randomUUID())=>
     gameCommand({type,payload,sessionId:id,operationId},role,db,{...rt,now:new Date(+start+seconds*1000)});
   const pulse=(t:number,id=session,visible=true)=>send(t,'time.sync',{visible},'child',id);
   return {session,send,pulse};
 }
 it('merges two devices, pauses in background and caps missing disconnects at lease expiry',async()=>{
   const db=new Store(),{send,pulse,session}=clock(db),other=randomUUID();
   await send(0,'parent.settings',{dailyMinutes:1},'parent');
   await pulse(0);await pulse(8,other);await pulse(15,session,false);
   expect((await send(20,'state.read')).state?.timeStatus?.usedMs).toBe(20000);
   await pulse(21,other,false);expect((await send(90,'state.read')).state?.timeStatus?.usedMs).toBe(21000);
   await pulse(100);expect((await send(200,'state.read')).state?.timeStatus?.usedMs).toBe(46000);
   expect((await send(200,'practice.start')).ok).toBe(false);
   await send(200,'parent.settings',{dailyMinutes:0},'parent');await send(250,'parent.settings',{dailyMinutes:1},'parent');
   expect((await send(250,'state.read')).state?.timeStatus?.remainingMs).toBe(14000);
   validateSave(db.row.state);
 });
 it.each(['practice','battle'])('only finishes the original %s and commits the answer once',async kind=>{
   const db=new Store(),{send,pulse}=clock(db);
   await send(0,'parent.settings',{dailyMinutes:1},'parent');await pulse(0);
   if(kind==='battle')await send(1,'gym.start');else await send(1,'practice.start');
   for(const t of [15,30,45,60])await pulse(t);
   expect((await send(60,'state.read')).state?.timeStatus?.mode).toBe('finishing');
   expect((await send(61,'practice.start')).ok).toBe(false);
   if(kind==='battle')expect((await send(61,'battle.move',{moveId:db.row.state.partners[0].moves[0]})).ok).toBe(true);
   const q=db.row.state.question!,answer={questionId:q.id,optionId:q.correctOptionId},op=randomUUID();
   expect((await send(62,'answer',{...answer,optionId:q.options.find(o=>o.id!==q.correctOptionId)!.id})).state?.timeStatus?.mode).toBe('finishing');
   expect((await send(63,'answer',answer,'child',undefined,op)).state?.timeStatus?.mode).toBe('rest');
   const revision=db.row.revision;
   expect((await send(64,'answer',answer,'child',undefined,op)).ok).toBe(true);expect(db.row.revision).toBe(revision);
   expect((await send(65,'battle.switch')).ok).toBe(false);
   const g=randomUUID(),grant={date:db.row.state.daily.date,minutes:5};
   for(let i=0;i<2;i++)expect((await send(70,'parent.time.grant',grant,'parent',undefined,g)).state?.timeStatus?.extraMinutes).toBe(5);
 });
 it('holds the grace deadline through refresh, device changes, and manual lock; local grants do not unlock or cross midnight',async()=>{
   const db=new Store(),{send,pulse}=clock(db,new Date('2026-11-14T15:55:00Z'));
   db.row.content_source_family_id='source';db.source.state.settings.dailyMinutes=1;
   await pulse(0);await send(1,'practice.start');
   for(const t of [15,30,45,60])await pulse(t);
   const q=db.row.state.question!;
   expect((await pulse(175,randomUUID())).state?.timeStatus?.graceMs).toBe(5000);
   expect((await send(180,'bootstrap')).state?.timeStatus?.mode).toBe('rest');
   expect((await send(181,'answer',{questionId:q.id,optionId:q.correctOptionId})).ok).toBe(false);
   db.source.state.settings.childLocked=true;
   expect((await send(185,'parent.time.grant',{date:'2026-11-14',minutes:2},'parent')).ok).toBe(true);
   expect((await send(186,'answer')).state?.settings.childLocked).toBe(true);
   expect(db.source.state.screenTime).toBeUndefined();
   db.source.state.settings.childLocked=false;
   const tomorrow=await pulse(300);expect(tomorrow.state?.timeStatus).toMatchObject({mode:'available',usedMs:0,extraMinutes:0,remainingMs:60000});
   expect(tomorrow.state?.question?.id).toBe(q.id);
   expect((await send(301,'parent.time.grant',{date:'2026-11-14',minutes:2},'parent')).ok).toBe(false);
 });
 it('accepts a position revision across time syncs but rejects it after a game change',async()=>{
   const db=new Store(),{send,pulse}=clock(db);
   await send(0,'parent.settings',{dailyMinutes:1},'parent');const expectedRevision=db.row.revision;
   await pulse(0);await pulse(15);
   expect((await send(16,'box.create',{expectedRevision,name:'新盒子'})).ok).toBe(true);
   await pulse(30);expect((await send(31,'box.create',{expectedRevision,name:'旧操作'})).ok).toBe(false);
   expect((await send(32,'parent.time.grant',{minutes:5,date:'2026-11-14'})).ok).toBe(false);
 });
});

it('rolls a continuous foreground session over Shanghai midnight and fences out an older request',async()=>{
  const db=new Store(),sessionId=randomUUID();
  const call=(iso:string,type:string,payload:Record<string,unknown>,role='child')=>
    gameCommand({...cmd(type,payload),sessionId},role,db,{...rt,now:new Date(iso)});
  const yesterday='2026-11-14T15:59:55Z',today='2026-11-14T16:00:04Z';
  await call(yesterday,'parent.settings',{dailyMinutes:2},'parent');
  await call(yesterday,'parent.time.grant',{date:'2026-11-14',minutes:10},'parent');
  await call(yesterday,'time.sync',{visible:true});
  const read=await call(today,'state.read',{});
  expect(read.state?.daily.date).toBe('2026-11-15');
  expect(read.state?.timeStatus).toMatchObject({usedMs:4000,extraMinutes:0,remainingMs:116000});
  await call(today,'time.sync',{visible:false});
  expect((await call(yesterday,'parent.time.grant',{date:'2026-11-14',minutes:1},'parent')).ok).toBe(false);
});
