import {MAPS} from '../content/geometry';
import {z} from 'zod';
import {PACKS} from '../content/packs';
import {MOVES} from '../content/world';
import words from '../content/words.json';
import type {GameState} from '../src/game/types';

const id=z.string().min(1),count=z.number().int().nonnegative(),day=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ids=z.array(id),numbers=z.array(z.number().int().positive());
const checkinReview=z.object({
  rewardMode:z.literal('shared-half').optional(),
  tasks:z.array(z.object({id,name:id,status:z.enum(['unsubmitted','pending','approved','rejected']),submittedAt:id.optional(),reviewedAt:id.optional(),reason:z.string().optional()}).passthrough()).min(1).max(20),
  rules:z.object({baseExp:count,fastMultiplier:z.number().min(1).max(2),fastDeadline:id,englishPerQuestion:z.number().nonnegative(),streakBonus:count}).passthrough(),
  submissionVersion:count,settled:count,streakReward:count,
}).passthrough();
const word=z.object({id,word:id,meaning:id,topic:id,level:z.number().int().positive(),example:z.string(),active:z.boolean().optional()}).passthrough();
const question=z.object({id,wordId:id,prompt:id,options:z.array(z.object({id,text:id}).passthrough()).min(2),correctOptionId:id,wrong:z.boolean(),firstCorrect:z.boolean().optional(),learningPool:z.enum(['new','due','familiar']).optional(),kind:z.enum(['daily','review','battle','catch','npc']),explanation:z.string(),word:id,example:z.string(),moveId:id.optional(),npcId:id.optional()}).passthrough();
const memoryCard=z.object({due:z.string().datetime(),stability:z.number().positive().finite(),difficulty:z.number().min(1).max(10),elapsed_days:count,scheduled_days:z.number().int().min(1).max(365),learning_steps:count,reps:count,lapses:count,state:z.union([z.literal(0),z.literal(1),z.literal(2),z.literal(3)]),last_review:z.string().datetime().optional()}).passthrough();
// passthrough preserves future additive fields when a backup is restored.
export const saveSchema:z.ZodType<GameState>=z.object({
  growth:z.object({lastSeq:count,readThrough:count,entries:z.array(z.object({seq:count,at:z.string().datetime(),partnerId:id,fromSpecies:z.number().int().positive(),toSpecies:z.number().int().positive(),fromExp:count,toExp:count,fromLevel:z.number().int().min(1).max(50),toLevel:z.number().int().min(1).max(50)}).passthrough())}).passthrough().optional(),
  gymProgress:z.object({initializedOn:day,firstWins:z.record(id,day),legacyOpenRegions:ids}).passthrough().optional(),
  recentWordIds:ids.max(3).optional(),
  screenTime:z.object({date:day,usedMs:count,extraMinutes:count,accountedAt:count,sessions:z.record(z.uuid(),count),
    grace:z.object({until:count,questionId:id.optional(),battleId:id.optional(),turn:count.optional()}).optional(),
    syncRevisions:z.object({from:count,to:count}).optional()}).optional(),
  schemaVersion:z.literal(1),nickname:id,realName:z.string(),started:z.boolean(),
  partners:z.array(z.object({id,speciesId:z.number().int().positive(),exp:count,level:z.number().int().min(1).max(50),moves:ids.min(1).max(4),parentLocked:z.boolean().optional(),sealed:count.optional(),sealCountedDates:z.array(day).optional(),acquiredAt:day}).passthrough()),
  boxes:z.array(z.object({id,name:id,slots:z.array(id.nullable()).length(30)}).passthrough()).optional(),
  discoveries:ids.optional(),
  sharedRewards:z.array(z.object({base:count,partnerIds:ids.min(1).max(6),rate:z.union([z.literal(0.5),z.literal(1)])}).passthrough()).optional(),
  sharedUnallocated:count.optional(),expHalfRemainders:z.record(id,z.number().int().min(0).max(1)).optional(),
  team:ids.max(6),seen:numbers,caught:numbers,badges:ids,
  position:z.object({regionId:id,x:z.number().int(),y:z.number().int()}).passthrough(),
  battle:z.object({captureRecipientId:id.optional(),ballLimit:count.min(1).max(10).optional(),gymDifficulty:z.number().min(0.5).max(3).optional(),id,kind:z.enum(['wild','gym']),regionId:id,enemy:z.number().int().positive(),enemyLevel:count,enemyHp:count,enemyMaxHp:count,playerId:id,playerHp:count,playerMaxHp:count,teamHp:z.record(id,count),enemyIndex:count,enemies:numbers,combo:count,balls:count,turn:count,log:z.array(z.string()),status:z.enum(['active','won','lost','caught','fled'])}).passthrough().nullable(),
  question:question.nullable(),
  daily:z.object({wildSpecies:numbers.optional(),extraEncounters:count.optional(),extraEncountersUsed:count.optional(),gymExtrasUsed:count.optional(),gymExtraStarts:count.optional(),baseExpUsed:count.optional(),date:day,questions:count,correct:count,completedIds:ids,encounters:count,expGranted:count,practiceFinished:z.boolean(),goal:count.optional(),gymStarts:count.optional(),newWordCount:count.optional()}).passthrough(),
  checkins:z.array(z.object({date:day,taskIds:ids,status:z.enum(['pending','partial','approved','rejected']),submittedAt:id,englishCorrect:count,granted:count,reason:z.string().optional(),reviewedAt:id.optional(),review:checkinReview.optional()}).passthrough()),
  mastery:z.record(id,z.object({correct:count,wrong:count,due:day,stage:count,reviewStarted:day.optional(),lastAnsweredOn:day.optional(),fsrs:z.object({algorithm:z.literal('fsrs-6'),card:memoryCard,scheduledOn:day,lastRating:z.enum(['good','again'])}).passthrough().optional()}).passthrough()),
  carry:count,carryTargets:ids,carryByPartner:z.record(id,count).optional(),unallocatedExp:count.optional(),streakRewardsSettled:count.optional(),
  settings:z.object({dailyMinutes:count.max(1440).optional(),adventureDays:z.array(count.max(6)).max(7).optional(),gymLimit:count.max(30).optional(),ballLimit:count.min(1).max(10).optional(),childLocked:z.boolean().optional(),gymDifficulty:z.number().min(0.5).max(3).optional(),baseExp:count,dailyCap:count,captureLimit:count,attackBonus:z.number().nonnegative(),comboBonus:z.number().nonnegative(),catchBonus:z.number().nonnegative(),fastMultiplier:z.number().nonnegative(),fastDeadline:id,streakBonus:count,englishPerQuestion:z.number().nonnegative(),sealDays:count,maxWordLevel:count,weekdayPassDate:z.string(),tasks:z.array(z.object({id,name:id,active:z.boolean()}).passthrough())}).passthrough(),
  npcs:z.array(z.object({id,name:id,regionId:id,x:z.number().int(),y:z.number().int(),kind:z.enum(['family','classmate']),line:z.string(),quest:z.string()}).passthrough()),
  customWords:z.array(word),disabledWordIds:ids,npcCompleted:ids,events:z.array(z.object({date:id,message:z.string()}).passthrough()),
}).passthrough();

export function contentIdentity(){
  unique(PACKS.flatMap(p=>p.species.map(s=>s.id)),'content species IDs');
  unique(PACKS.flatMap(p=>p.regions.map(r=>r.id)),'content region IDs');
  unique(words.map(w=>w.id),'content word IDs');unique(MOVES.map(m=>m.id),'content move IDs');
  return {
    species:Object.fromEntries(PACKS.flatMap(p=>p.species.map(s=>[s.id,p.id+':'+s.english]))),
    regions:Object.fromEntries(PACKS.flatMap(p=>p.regions.map(r=>[r.id,p.id+':'+r.name]))),
    words:Object.fromEntries(words.map(w=>[w.id,w.word.toLowerCase()])),
    moves:Object.fromEntries(MOVES.map(m=>[m.id,m.type+':'+m.name])),
  };
}
export type ContentIdentity=ReturnType<typeof contentIdentity>;
export function compareContent(previous:ContentIdentity,current=contentIdentity()){
  const problems:string[]=[];
  for(const kind of ['species','regions','words','moves'] as const){
    for(const [key,value] of Object.entries(previous[kind]))if(current[kind][key]!==value)problems.push(`${kind}:${key} was removed or reassigned`);
  }
  return problems;
}
function unique(values:readonly (string|number)[],name:string){if(new Set(values).size!==values.length)throw new Error('Duplicate '+name);}
export function validateSave(value:unknown,content=contentIdentity()):GameState{
  const parsed=saveSchema.safeParse(value);
  if(!parsed.success)throw new Error('Invalid save structure: '+parsed.error.issues.map(i=>i.path.join('.')).join(', '));
  const s=parsed.data,partners=new Set(s.partners.map(p=>p.id)),npcs=new Set(s.npcs.map(n=>n.id));
  const wordIds=new Set([...Object.keys(content.words),...s.customWords.map(w=>w.id)]);
  const requireRef=(ok:boolean,path:string)=>{if(!ok)throw new Error('Unresolved save reference: '+path);};
  const species=(n:number,path:string)=>requireRef(Object.hasOwn(content.species,n),path);
  const move=(n:string,path:string)=>requireRef(Object.hasOwn(content.moves,n),path);
  const region=(n:string,path:string)=>requireRef(Object.hasOwn(content.regions,n),path);
  unique(s.partners.map(p=>p.id),'partner IDs');unique(s.team,'team IDs');unique(s.npcs.map(n=>n.id),'NPC IDs');unique(s.customWords.map(w=>w.id),'custom word IDs');
  unique(s.checkins.map(c=>c.date),'checkin dates');
  for(const c of s.checkins){
    unique(c.taskIds,'submitted task IDs');
    if(!c.review){requireRef(c.status!=='partial','partial checkin tasks');continue;}
    const tasks=c.review.tasks;unique(tasks.map(t=>t.id),'checkin task IDs');
    c.taskIds.forEach(id=>requireRef(tasks.some(t=>t.id===id),'checkin task'));
    const status=tasks.some(t=>t.status==='pending')?'pending':tasks.every(t=>t.status==='approved')?'approved':tasks.some(t=>t.status==='approved')?'partial':'rejected';
    requireRef(c.status===status,'checkin status');
  }
  if(s.growth){
    const h=s.growth;requireRef(h.readThrough<=h.lastSeq,'growth read position');
    let previous=0;
    for(const e of h.entries){
      requireRef(e.seq>previous&&e.seq<=h.lastSeq,'growth sequence');previous=e.seq;
      requireRef(partners.has(e.partnerId),'growth partner');species(e.fromSpecies,'growth original species');species(e.toSpecies,'growth evolved species');
      requireRef(e.toExp>=e.fromExp&&e.toLevel>=e.fromLevel,'growth progress');
    }
  }
  for(const p of s.partners){species(p.speciesId,'partners.speciesId');unique(p.moves,'equipped moves');p.moves.forEach(m=>move(m,'partners.moves'));}
  for(const p of [...s.team,...s.carryTargets,...Object.keys(s.carryByPartner??{})])requireRef(partners.has(p),'partner ID');
  unique(s.settings.adventureDays??[],'adventure days');
  requireRef(!s.partners.some(p=>p.parentLocked&&s.team.includes(p.id)),'locked team member');
  requireRef((s.daily.extraEncountersUsed??0)<=Math.min(s.daily.encounters,s.daily.extraEncounters??0),'extra encounters used');
  requireRef((s.daily.gymExtrasUsed??0)<=Math.min(s.daily.gymStarts??0,s.daily.gymExtraStarts??0),'extra gym starts used');
  requireRef(!s.started||s.team.length>0,'started team');
  if(s.discoveries){unique(s.discoveries,'discoveries');s.discoveries.forEach(id=>requireRef(MAPS.some(m=>m.discoveries.some(d=>d.id===id)),'discovery'));}
  if(s.boxes){
    unique(s.boxes.map(b=>b.id),'box IDs');
    const stored=s.boxes.flatMap(b=>b.slots.filter((id):id is string=>id!==null));
    unique([...s.team,...stored],'partner locations');
    requireRef(stored.length+s.team.length===s.partners.length,'partner locations');
    stored.forEach(id=>requireRef(partners.has(id),'box partner'));
  }
  for(const r of s.sharedRewards??[]){unique(r.partnerIds,'reward recipients');r.partnerIds.forEach(id=>requireRef(partners.has(id),'reward recipient'));}
  Object.keys(s.expHalfRemainders??{}).forEach(id=>requireRef(partners.has(id),'experience remainder'));

  (s.daily.wildSpecies??[]).forEach(n=>species(n,'daily wild species'));
  [...s.caught,...s.seen].forEach(n=>species(n,'Pokedex'));s.badges.forEach(n=>region(n,'badges'));region(s.position.regionId,'position');
  if(s.gymProgress){Object.keys(s.gymProgress.firstWins).forEach(n=>{region(n,'gym first win');requireRef(s.badges.includes(n),'gym badge');});s.gymProgress.legacyOpenRegions.forEach(n=>region(n,'legacy region'));}
  s.npcs.forEach(n=>region(n.regionId,'NPC region'));
  for(const n of s.npcCompleted)requireRef(npcs.has(n.slice(n.indexOf(':')+1)),'completed NPC');
  for(const w of [...Object.keys(s.mastery),...s.disabledWordIds,...s.daily.completedIds,...(s.recentWordIds??[])])requireRef(wordIds.has(w),'word ID');
  requireRef((s.daily.newWordCount??0)<=s.daily.questions,'daily new word count');
  for(const m of Object.values(s.mastery))if(m.fsrs){
    const f=m.fsrs;
    requireRef(f.card.due===new Date(m.due+'T00:00:00+08:00').toISOString(),'memory due date');
    requireRef(f.card.last_review===new Date(f.scheduledOn+'T00:00:00+08:00').toISOString(),'memory review date');
    requireRef(!!m.lastAnsweredOn&&m.lastAnsweredOn>=f.scheduledOn,'memory last answer');
  }
  if(s.battle){const b=s.battle;
    if(b.captureRecipientId)requireRef(b.kind==='wild'&&b.status==='caught'&&partners.has(b.captureRecipientId),'capture recipient');
    region(b.regionId,'battle region');[b.enemy,...b.enemies].forEach(n=>species(n,'battle species'));for(const p of [b.playerId,...Object.keys(b.teamHp)])requireRef(partners.has(p),'battle partner');}
  if(s.question){const q=s.question;requireRef(wordIds.has(q.wordId),'question word');unique(q.options.map(o=>o.id),'question options');requireRef(q.options.some(o=>o.id===q.correctOptionId),'question answer');if(q.moveId)move(q.moveId,'question move');if(q.npcId)requireRef(npcs.has(q.npcId),'question NPC');if(q.kind==='battle'||q.kind==='catch')requireRef(s.battle!==null,'question battle');}
  return s;
}
