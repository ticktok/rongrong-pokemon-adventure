import {initializeBoxes,storePartner,updateTeam,createBox,movePartners} from './partner-storage';
import {adventureAccess,adventureQuota,initializeGymProgress,gymRemaining} from './gym-progress';
import {recordGrowth,acknowledgeGrowth} from './growth';
import {battleFrame,attackEvent,stageEvent} from './battle-events';
import { MOVES } from '../content/world';
import {STARTERS,NPC_GIFTS} from '../content/packs';
import {isWalkable,mapOf,safePoint,placedNpcs} from '../content/geometry';
import type { GameState, GameCommand, ActionResult, Role, Word, Npc, Question, Partner, BattleEvent } from '../src/game/types';
import {wildEncounterOptions} from '../content/packs';
import { species, region, hp, damage, captureChance, availableMoves, defaultMoves, EVOLUTIONS, wordsFor,wordBank,sameLineage,dailyGoal,syncLearning } from './game-data';
import { dayOf, rollover, canBattle, grant, makePartner, addEvent, updateSeals,initializeRewardProgress, type Runtime } from './state';
import { makeQuestion, recordFirst } from './quiz';
import {reviewRules,ensureReview,updateCheckinStatus,settleCheckin,claimReward} from './checkins';
const text=(p:Record<string,unknown>,key:string,max=200)=>{const v=p[key];if(typeof v!=='string'||!v.trim().length||v.length>max)throw new Error('请检查填写内容');return v.trim();};
const number=(p:Record<string,unknown>,key:string,min:number,max:number)=>{const v=p[key];if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw new Error('数值超出可用范围');return v;};
function integer(p:Record<string,unknown>,key:string,min:number,max:number){
  const value=number(p,key,min,max);
  if(!Number.isInteger(value))throw new Error('次数必须是整数');
  return value;
}
const ids=(p:Record<string,unknown>,key:string,max=20)=>{const v=p[key];if(!Array.isArray(v)||v.length>max||!v.every(x=>typeof x==='string'))throw new Error('请选择有效项目');return [...new Set(v)] as string[];};
function requireParent(role:Role){if(role!=='parent')throw new Error('这项操作需要家长登录');}
function noQuestion(s:GameState){if(s.question)throw new Error('先完成眼前这道题，再继续吧');}
function requireCaptureChoiceResolved(s:GameState){
  if(s.battle?.captureRecipientId)throw new Error('先决定把新伙伴收入盒子，还是换成经验吧');
}
function noBattle(s:GameState){if(s.battle?.status==='active')throw new Error('先完成这场冒险，再做这件事吧');}
function current(s:GameState):Partner { const p=s.partners.find(p=>p.id===s.battle?.playerId);if(!p)throw new Error('请先选择出战伙伴');return p; }
function addCaught(s:GameState,id:number){if(!s.caught.includes(id))s.caught.push(id);if(!s.seen.includes(id))s.seen.push(id);}
function log(s:GameState,message:string){if(s.battle)s.battle.log=[...s.battle.log,message].slice(-12);}
function startBattle(s:GameState,kind:'wild'|'gym',rt:Runtime):ActionResult {
  noQuestion(s);noBattle(s);requireCaptureChoiceResolved(s);
  if(!s.started||!s.team.length)throw new Error('先邀请一位宝可梦伙伴吧');
  if(!canBattle(s,dayOf(rt.now)))throw new Error('今天未开放冒险，可以请家长临时放行');
  const r=region(s.position.regionId);
  const access=adventureAccess(s,dayOf(rt.now))[r.id];
  if(!access.regionOpen)throw new Error(access.regionReason);
  const quota=adventureQuota(s,dayOf(rt.now),kind);
  let enemy:number,level:number,enemies:number[];
  if(kind==='wild'){
    if(quota.remaining<=0)throw new Error('今天的捕捉冒险已完成，下次再来看看吧');
    const {candidates,reason}=wildEncounterOptions(r.id,s.caught,s.daily.wildSpecies);
    if(!candidates.length)throw new Error(reason);
    enemy=candidates[Math.floor(rt.random()*candidates.length)];
    level=Math.max(3,r.level-4+Math.floor(rt.random()*3));enemies=[enemy];
    s.daily.extraEncountersUsed=quota.spent+(quota.baseRemaining===0?1:0);
    (s.daily.wildSpecies??=[]).push(enemy);
    s.daily.encounters++;
  }else{if(!access.gymAvailable)throw new Error(access.gymReason);enemy=r.boss[0];level=r.level;enemies=r.boss;}
  const team=s.team.map(id=>s.partners.find(p=>p.id===id)!).filter(p=>!p.sealed&&!p.parentLocked);
  if(!team.length)throw new Error('出战伙伴还没有准备好');
  if(kind==='gym'){
    s.daily.gymExtrasUsed=quota.spent+(quota.baseRemaining===0?1:0);
    s.daily.gymStarts=(s.daily.gymStarts??0)+1;
  }
  const p=team[0],ph=hp(p.speciesId,p.level),eh=Math.max(1,Math.floor(hp(enemy,level)*(kind==='gym'?s.settings.gymDifficulty??1.5:1)));
  s.battle={...(kind==='gym'?{gymDifficulty:s.settings.gymDifficulty??1.5}:{ballLimit:s.settings.ballLimit??3}),id:rt.uuid(),kind,regionId:r.id,enemy,enemyLevel:level,enemyHp:eh,enemyMaxHp:eh,playerId:p.id,playerHp:ph,playerMaxHp:ph,teamHp:Object.fromEntries(team.map(p=>[p.id,hp(p.speciesId,p.level)])),enemyIndex:0,enemies,combo:0,balls:0,turn:1,log:[kind==='gym'?r.leader+'：准备好了吗？一起认真打一场！':'野生的'+species(enemy).name+'出现了！'],status:'active'};
  if(!s.seen.includes(enemy))s.seen.push(enemy);
  return {message:kind==='wild'?'草丛里的新朋友出现了！':'道馆挑战开始了'};
}
function enemyTurn(s:GameState,events:BattleEvent[]):ActionResult|undefined {
  const b=s.battle!;const p=current(s);
  const move=defaultMoves(b.enemy,b.enemyLevel).sort((a,c)=>damage(b.enemy,b.enemyLevel,p.speciesId,p.level,c)-damage(b.enemy,b.enemyLevel,p.speciesId,p.level,a))[0];
  const before=battleFrame(s),baseDamage=damage(b.enemy,b.enemyLevel,p.speciesId,p.level,move),n=baseDamage===0?0:Math.max(1,Math.floor(baseDamage*(b.kind==='gym'?b.gymDifficulty??1:1)));
  b.playerHp=Math.max(0,b.playerHp-n);b.teamHp[p.id]=b.playerHp;b.turn++;
  attackEvent(events,before,s,'enemy',move);
  log(s,species(b.enemy).name+'使用'+MOVES.find(m=>m.id===move)!.name+'，造成 '+n+' 点伤害。');
  if(b.playerHp===0){
    stageEvent(events,battleFrame(s),s,'faint','own',species(p.speciesId).name+'暂时休息了');
    const fallen=battleFrame(s);
    const next=s.team.map(id=>s.partners.find(p=>p.id===id)!).find(p=>(b.teamHp[p.id]??0)>0);
    if(next){b.playerId=next.id;b.playerHp=b.teamHp[next.id];b.playerMaxHp=hp(next.speciesId,next.level);log(s,species(next.speciesId).name+'接力上场！');stageEvent(events,fallen,s,'sendout','own',species(next.speciesId).name+'接力上场！');}
    else{b.status='lost';stageEvent(events,fallen,s,'outcome','own','伙伴需要休息，下次再来！');return {message:'伙伴需要休息。我们整理一下，下次再来！',effect:'lose'};}
  }
}
function win(s:GameState,rt:Runtime,events:BattleEvent[]):ActionResult {
  const before=battleFrame(s),b=s.battle!,r=region(b.regionId);b.status='won';
  stageEvent(events,before,s,'outcome','own','挑战成功！');
  if(b.kind==='gym'&&!s.badges.includes(r.id)){
    s.badges.push(r.id);s.gymProgress!.firstWins[r.id]=dayOf(rt.now);
    const gift=makePartner(r.gift,r.level,rt);gift.sealed=s.settings.sealDays;gift.sealCountedDates=[];s.partners.push(gift);addCaught(s,r.gift);updateSeals(s,dayOf(rt.now),rt);
    const message='获得'+r.badge+'！'+species(r.gift).name+'也来了，坚持打卡唤醒它吧。';
    addEvent(s,rt,message);return {message,effect:'gift'};
  }
  return {message:b.kind==='wild'?'你的伙伴赢了！这次冒险真勇敢。':'挑战成功，你们配合得越来越好了！',effect:'win'};
}
function settleAction(s:GameState,q:Question,firstCorrect:boolean,rt:Runtime,events:BattleEvent[]):ActionResult {
  const b=s.battle;
  if(!b||b.status!=='active')throw new Error('这场冒险已结束');
  if(q.kind==='catch'){
    const before=battleFrame(s);b.balls++;
    const chance=captureChance(b.enemy,b.enemyHp,b.enemyMaxHp,firstCorrect?s.settings.catchBonus:0);
    if(rt.random()<chance){
      b.status='caught';addCaught(s,b.enemy);
      const duplicate=s.partners.find(p=>p.speciesId===b.enemy&&!p.sealed)??s.partners.find(p=>sameLineage(p.speciesId,b.enemy)&&!p.sealed);
      let message:string;
      if(duplicate){
        b.captureRecipientId=duplicate.id;
        message='抓到了 '+b.enemyLevel+' 级'+species(b.enemy).name+'！请选择收入盒子或换成经验。';
      }
      else{const p=makePartner(b.enemy,b.enemyLevel,rt);s.partners.push(p);if(s.team.length<6)s.team.push(p.id);message='捕捉成功！'+species(b.enemy).name+'加入了你的冒险。';}
      addEvent(s,rt,message);stageEvent(events,before,s,'capture','enemy','捕捉成功！');return {message,effect:'catch'};
    }
    stageEvent(events,before,s,'capture','enemy','它跳出了精灵球！');
    log(s,species(b.enemy).name+'跳出了精灵球。');
    if(b.balls>=(b.ballLimit??3)){const escaped=battleFrame(s);b.status='fled';stageEvent(events,escaped,s,'outcome','enemy','它回到了草丛里');return {message:'它回到草丛里了。今天的相遇已经记进图鉴。'};}
    return enemyTurn(s,events)??{message:'差一点点！降低它的体力，再试一次。',effect:'attack'};
  }
  const p=current(s),move=q.moveId!;
  b.combo=firstCorrect?b.combo+1:0;
  const bonus=firstCorrect?(b.combo===3?s.settings.comboBonus:s.settings.attackBonus):1;
  if(b.combo===3)b.combo=0;
  const before=battleFrame(s),n=damage(p.speciesId,p.level,b.enemy,b.enemyLevel,move,bonus);
  b.enemyHp=Math.max(0,b.enemyHp-n);
  attackEvent(events,before,s,'own',move,bonus);
  log(s,species(p.speciesId).name+'使用'+MOVES.find(m=>m.id===move)!.name+'，造成 '+n+' 点伤害'+(bonus>1?'（英语助攻）':'')+'。');
  if(b.enemyHp===0){
    stageEvent(events,battleFrame(s),s,'faint','enemy',species(b.enemy).name+'倒下了');
    const fallen=battleFrame(s);
    if(b.enemyIndex+1<b.enemies.length){
      b.enemyIndex++;b.enemy=b.enemies[b.enemyIndex];b.enemyMaxHp=Math.max(1,Math.floor(hp(b.enemy,b.enemyLevel)*(b.kind==='gym'?b.gymDifficulty??1:1)));b.enemyHp=b.enemyMaxHp;
      if(!s.seen.includes(b.enemy))s.seen.push(b.enemy);
      log(s,'下一位对手：'+species(b.enemy).name+'！');
      stageEvent(events,fallen,s,'sendout','enemy','下一位对手：'+species(b.enemy).name+'！');
      return {message:'漂亮！下一位对手上场了。',effect:'attack'};
    }
    return win(s,rt,events);
  }
  return enemyTurn(s,events)??{message:n===0?'单词记住了！这个属性对对手无效，换一个招式试试。':bonus>1?'英语助攻！伙伴的招式更有力量了。':'单词记住了，伙伴使出了普通招式。',effect:'attack'};
}
function answer(s:GameState,p:Record<string,unknown>,rt:Runtime,events:BattleEvent[]):ActionResult {
  const q=s.question;
  if(!q||q.id!==text(p,'questionId'))throw new Error('题目已更新，请刷新后继续');
  const optionId=text(p,'optionId');
  if(!q.options.some(o=>o.id===optionId))throw new Error('请选择题目中的选项');
  const correct=optionId===q.correctOptionId;
  if(!q.wrong)recordFirst(s,q,correct,rt);
  if(!correct){q.wrong=true;q.firstCorrect=false;return {message:'差一点，看看提示。记住这个单词，再选一次吧。',effect:'wrong'};}
  const firstCorrect=!q.wrong;s.question=null;
  if(q.kind==='battle'||q.kind==='catch')return settleAction(s,q,firstCorrect,rt,events);
  if(q.kind==='daily'){
    s.daily.questions++;s.daily.completedIds.push(q.wordId);if(q.learningPool==='new')s.daily.newWordCount=(s.daily.newWordCount??0)+1;if(firstCorrect)s.daily.correct++;
    syncLearning(s);
    const checkin=s.checkins.find(c=>c.date===s.daily.date);
    let reward='';
    if(checkin?.review){checkin.englishCorrect=s.daily.correct;const settled=settleCheckin(s,checkin,rt);if(settled.total){reward=settled.message;addEvent(s,rt,'英语加成补足。'+reward);}}
    return {message:(s.daily.practiceFinished?'今日 '+s.daily.goal+' 题完成！首次答对 '+s.daily.correct+' 题。':'记住了！今日进度 '+s.daily.questions+' / '+s.daily.goal+'。')+reward,effect:'correct',dailyFeedback:{questionId:q.id,word:q.word,explanation:q.explanation,example:q.example,completed:s.daily.questions,correct:s.daily.correct,date:s.daily.date,goal:s.daily.goal,...(reward?{rewardMessage:reward}:{})}};
  }
  if(q.kind==='npc'&&q.npcId){
    const key=dayOf(rt.now)+':'+q.npcId;if(!s.npcCompleted.includes(key))s.npcCompleted.push(key);s.npcCompleted=s.npcCompleted.slice(-400);
    const gift=NPC_GIFTS.find(g=>g.npcId===q.npcId&&s.badges.length>=g.badges&&!s.caught.includes(g.speciesId));
    if(gift){const partner=makePartner(gift.speciesId,gift.level,rt);s.partners.push(partner);addCaught(s,gift.speciesId);const message=species(gift.speciesId).name+'带着家人的鼓励加入了队伍！';addEvent(s,rt,message);return {message,effect:'gift'};}
  }
  return {message:'记住这个词了，下次遇见它试着自己读出来！',effect:'correct'};
}
export function execute(input:GameState,cmd:GameCommand,role:Role,rt:Runtime):{state:GameState;result:ActionResult}{
  if(role==='child'&&input.settings.childLocked&&cmd.type!=='bootstrap')throw new Error('家长让冒险暂停一下，休息好了再回来吧。');
  const s=structuredClone(input);initializeBoxes(s);initializeRewardProgress(s);rollover(s,rt);initializeGymProgress(s,dayOf(rt.now));syncLearning(s);const p=cmd.payload,day=dayOf(rt.now);
  const events:BattleEvent[]=[];
  let result:ActionResult={message:''};
  if(cmd.type.startsWith('parent.'))requireParent(role);
  switch(cmd.type){
    case 'bootstrap':break;
    case 'growth.ack':acknowledgeGrowth(s,p.through,role);break;
    case 'starter':{
      if(s.started)throw new Error('已经拥有初始伙伴了');
      const id=number(p,'speciesId',1,100000);if(!STARTERS.includes(id))throw new Error('请选择初始伙伴之一');
      const partner=makePartner(id,5,rt);s.partners.push(partner);s.team=[partner.id];s.started=true;addCaught(s,id);
      result={message:species(id).name+'决定和你一起冒险！',effect:'gift'};addEvent(s,rt,result.message);break;
    }
    case 'practice.start':{
      noQuestion(s);noBattle(s);
      const mode=p.mode==='review'?'review':'daily';
      if(mode==='daily'){
        s.daily.goal=dailyGoal(s);
        if(!s.daily.goal)throw new Error('可出题单词不足，请家长准备至少四组不同词义的单词');
        if(s.daily.questions>=s.daily.goal)throw new Error('今天的 '+s.daily.goal+' 题已完成，可以去复习单词');
      }
      s.question=makeQuestion(s,mode,rt);break;
    }
    case 'npc.challenge':{
      noQuestion(s);noBattle(s);const npc=s.npcs.find(n=>n.id===text(p,'npcId'));
      if(!npc||npc.regionId!==s.position.regionId)throw new Error('先走到这位朋友身边吧');
      s.question=makeQuestion(s,'npc',rt,{npcId:npc.id});break;
    }
    case 'answer':result=answer(s,p,rt,events);break;
    case 'checkin.submit':{
      if(!s.started)throw new Error('先选择初始伙伴吧');
      if('date'in p&&p.date!==day)throw new Error('只能提交今天的任务，历史记录仅供查看');
      const taskIds=ids(p,'taskIds');
      if(!taskIds.length)throw new Error('勾选今天实际完成的任务吧');
      let c=s.checkins.find(c=>c.date===day);
      if(c?.status==='pending')throw new Error('还有任务等待家长确认，确认后再补交');
      if(c?.status==='approved')throw new Error('今天的任务已经全部通过了');
      const newCheckin=!c;
      if(!c){c={date:day,taskIds:[],status:'pending',submittedAt:rt.now.toISOString(),englishCorrect:s.daily.correct,granted:0};s.checkins.push(c);}
      if(!c.review)c.review={...(newCheckin?{rewardMode:'shared-half' as const}:{}),tasks:s.settings.tasks.filter(t=>t.active).map(({id,name})=>({id,name,status:'unsubmitted'})),rules:reviewRules(s),submissionVersion:0,settled:0,streakReward:0};
      if(taskIds.some(id=>!c.review!.tasks.some(t=>t.id===id&&(t.status==='unsubmitted'||t.status==='rejected'))))throw new Error('只能提交尚未通过的当天任务');
      const submittedAt=rt.now.toISOString();
      for(const task of c.review.tasks)if(taskIds.includes(task.id)){task.status='pending';task.submittedAt=submittedAt;delete task.reason;delete task.reviewedAt;}
      c.taskIds=[...new Set([...c.taskIds,...taskIds])];c.review.submissionVersion++;c.submittedAt=submittedAt;c.englishCorrect=s.daily.correct;delete c.reason;
      updateCheckinStatus(c);
      result={message:'已送给家长，等待确认。你今天的努力已经记下来了！'};break;
    }
    case 'parent.review':{
      const c=s.checkins.find(c=>c.date===text(p,'date'));
      if(!c||c.status!=='pending')throw new Error('这条打卡已处理，请刷新查看');
      const review=ensureReview(s,c),pending=review.tasks.filter(t=>t.status==='pending');
      let approved:string[];
      if('approvedTaskIds'in p){
        if(p.submissionVersion!==review.submissionVersion)throw new Error('提交批次已更新，请刷新后重新审核');
        approved=ids(p,'approvedTaskIds');
      }else{
        // Old clients may handle only the first untouched batch, never a later resubmission.
        if(typeof p.approve!=='boolean'||review.submissionVersion>1||review.tasks.some(t=>t.status==='approved'))throw new Error('请刷新页面后逐项审核');
        approved=p.approve?pending.map(t=>t.id):[];
      }
      if(approved.some(id=>!pending.some(t=>t.id===id)))throw new Error('只能审核本批次待确认的任务');
      c.reviewedAt=rt.now.toISOString();
      const reason=typeof p.reason==='string'&&p.reason.trim()?p.reason.trim().slice(0,200):'再检查一下，完成后当天可以重新提交。';
      for(const task of pending){task.status=approved.includes(task.id)?'approved':'rejected';task.reviewedAt=c.reviewedAt;if(task.status==='rejected')task.reason=reason;}
      if(pending.length>approved.length)c.reason=reason;else delete c.reason;
      updateCheckinStatus(c);
      const old=s.partners.map(p=>p.level),settled=settleCheckin(s,c,rt,true);
      result={message:`通过 ${approved.length} 项，退回 ${pending.length-approved.length} 项。`+(settled.total?settled.message:''),effect:s.partners.some((p,i)=>p.level>old[i])?'level':'approve'};
      addEvent(s,rt,result.message);break;
    }
    case 'reward.claim':noBattle(s);noQuestion(s);result=claimReward(s);addEvent(s,rt,result.message);break;
    case 'world.position':{
      noBattle(s);noQuestion(s);
      const id=text(p,'regionId'),r=region(id);const access=adventureAccess(s,day)[r.id];if(!access.regionOpen)throw new Error(access.regionReason);
      const x=Math.round(number(p,'x',1,38)),y=Math.round(number(p,'y',1,24));
      if(!isWalkable(x,y,r.id))throw new Error('这里暂时无法停留，请选择附近的空地');
      if(placedNpcs(s.npcs,id).some(n=>n.x===x&&n.y===y))throw new Error('这里有朋友，请选择附近的空地');
      s.position={regionId:id,x,y};break;
    }
    case 'world.interact':{
      noBattle(s);noQuestion(s);const m=mapOf(s.position.regionId),point=m.discoveries.find(d=>d.id===text(p,'discoveryId'));
      if(!adventureAccess(s,day)[m.id].regionOpen||!point||Math.hypot(s.position.x-point.x,s.position.y-point.y)>2.4)throw new Error('先走到发现点附近吧');
      s.discoveries??=[];if(!s.discoveries.includes(point.id)){s.discoveries.push(point.id);addEvent(s,rt,'发现了'+point.name+'！');}
      result={message:point.description};break;
    }
    case 'encounter':result=startBattle(s,'wild',rt);break;
    case 'gym.start':result=startBattle(s,'gym',rt);break;
    case 'battle.move':{
      noQuestion(s);const b=s.battle;if(!b||b.status!=='active')throw new Error('没有进行中的对战');
      const moveId=text(p,'moveId');if(!current(s).moves.includes(moveId))throw new Error('伙伴还没有装备这个招式');
      s.question=makeQuestion(s,'battle',rt,{moveId});break;
    }
    case 'battle.catch':{
      noQuestion(s);const b=s.battle;if(!b||b.status!=='active'||b.kind!=='wild')throw new Error('只能捕捉野生宝可梦');
      s.question=makeQuestion(s,'catch',rt);break;
    }
    case 'battle.switch':{
      noQuestion(s);const b=s.battle,id=text(p,'partnerId');if(!b||b.status!=='active'||!s.team.includes(id)||s.partners.find(p=>p.id===id)?.parentLocked||(b.teamHp[id]??0)<=0)throw new Error('这位伙伴现在不能出战');
      const before=battleFrame(s),next=s.partners.find(p=>p.id===id)!;b.playerId=id;b.playerHp=b.teamHp[id];b.playerMaxHp=hp(next.speciesId,next.level);
      stageEvent(events,before,s,'sendout','own',species(next.speciesId).name+'上场了！');
      result=enemyTurn(s,events)??{message:species(next.speciesId).name+'上场了！',effect:'attack'};break;
    }
    case 'battle.resolveCapture':{
      const b=s.battle;
      if(!b?.captureRecipientId||b.kind!=='wild'||b.status!=='caught'||p.battleId!==b.id)
        throw new Error('这场捕获已处理，请查看最新进度');
      let message:string;
      if(p.choice==='keep'){
        const partner=makePartner(b.enemy,b.enemyLevel,rt);
        s.partners.push(partner);
        const {box,slot}=storePartner(s,partner.id);
        message=partner.level+' 级'+species(partner.speciesId).name+'已收入「'+box.name+'」第 '+(slot+1)+' 格。';
      }else if(p.choice==='experience'){
        const recipient=s.partners.find(partner=>partner.id===b.captureRecipientId);
        if(!recipient)throw new Error('找不到领取经验的伙伴');
        const actual=grant(s,80,[recipient.id]);
        message=species(recipient.speciesId).name+'获得 '+actual+' 经验。';
        if(actual<80)message+='剩余 '+(80-actual)+(recipient.level>=50?' 经验可在伙伴页分配。':' 经验顺延。');
      }else throw new Error('请选择收入盒子或换成经验');
      delete b.captureRecipientId;
      log(s,message);addEvent(s,rt,message);result={message};break;
    }
    case 'battle.leave':requireCaptureChoiceResolved(s);noQuestion(s);s.battle=null;result={message:'回到地图，伙伴们已经恢复体力。'};break;
    case 'team.update':{
      noBattle(s);noQuestion(s);updateTeam(s,ids(p,'partnerIds',6));result={message:'出战队伍准备好了！'};break;
    }
    case 'box.create':noBattle(s);noQuestion(s);createBox(s,text(p,'name',20));result={message:'新盒子准备好了'};break;
    case 'box.rename':{
      noBattle(s);noQuestion(s);const box=s.boxes!.find(b=>b.id===text(p,'boxId'));if(!box)throw new Error('盒子不存在');box.name=text(p,'name',20);result={message:'盒子名称已保存'};break;
    }
    case 'box.move':noBattle(s);noQuestion(s);movePartners(s,ids(p,'partnerIds',30),text(p,'boxId'));result={message:'伙伴已经搬好家了'};break;
    case 'moves.update':{
      noBattle(s);noQuestion(s);const partner=s.partners.find(x=>x.id===text(p,'partnerId'));if(!partner)throw new Error('伙伴不存在');
      const moves=ids(p,'moveIds',4);if(!moves.length||moves.some(id=>!availableMoves(partner).some(m=>m.id===id)))throw new Error('选择 1 到 4 个已经学会的招式');
      partner.moves=moves;result={message:'招式准备好了！'};break;
    }
    case 'evolve':{
      noBattle(s);noQuestion(s);const partner=s.partners.find(x=>x.id===text(p,'partnerId')),to=number(p,'speciesId',1,10000);
      if(!partner||partner.sealed||!EVOLUTIONS.some(e=>e.from===partner.speciesId&&e.to===to&&e.level<=partner.level))throw new Error('还没到这次进化的时机');
      partner.speciesId=to;partner.moves=defaultMoves(to,partner.level);addCaught(s,to);result={message:'进化成功！'+species(to).name+'会继续陪你冒险。',effect:'evolve'};addEvent(s,rt,result.message);break;
    }
    case 'parent.adventure.grant':{
      if(p.date!==day)throw new Error('追加日期已过，请刷新后为今天加次数');
      const amount=integer(p,'amount',1,30);
      if(p.kind==='wild')s.daily.extraEncounters=(s.daily.extraEncounters??0)+amount;
      else if(p.kind==='gym'){
        s.daily.gymExtrasUsed=adventureQuota(s,day,'gym').spent;
        s.daily.gymExtraStarts=(s.daily.gymExtraStarts??0)+amount;
      }else throw new Error('请选择野外遭遇或道馆挑战');
      result={message:'今天已增加 '+amount+' 次'+(p.kind==='gym'?'道馆挑战':'野外遭遇')};break;
    }
    case 'parent.partner.lock':{
      const partner=s.partners.find(item=>item.id===p.partnerId);
      if(!partner||typeof p.locked!=='boolean')throw new Error('请选择伙伴和锁定状态');
      if(p.locked&&s.team.includes(partner.id)){
        noBattle(s);noQuestion(s);
        const team=s.team.filter(id=>id!==partner.id);
        if(!team.length){
          const replacement=s.partners.find(item=>item.id===p.replacementId&&!item.sealed&&!item.parentLocked&&item.id!==partner.id);
          if(!replacement)throw new Error('请先选择一位已唤醒、未锁定的替补');
          team.push(replacement.id);
        }
        updateTeam(s,team);
      }
      partner.parentLocked=p.locked;
      result={message:p.locked?'伙伴已锁定，在盒子里休息':'已解锁，可以重新加入小队'};break;
    }
    case 'parent.gym.retry':{
      noBattle(s);noQuestion(s);
      if(gymRemaining(s,day)>0)throw new Error('还有未使用的挑战机会，用完后再补充吧');
      s.daily.gymExtrasUsed=adventureQuota(s,day,'gym').spent;
      s.daily.gymExtraStarts=(s.daily.gymExtraStarts??0)+1;
      result={message:'今天已增加一次道馆挑战机会'};break;
    }
    case 'parent.time.grant':{
      if(!s.settings.dailyMinutes)throw new Error('请先开启每日限时');
      if(p.date!==day)throw new Error('日期已变，请刷新后为今天加时');
      const minutes=integer(p,'minutes',1,1440);
      result={message:'今天已增加 '+minutes+' 分钟'};break;
    }
    case 'parent.settings':{
      if('dailyMinutes' in p)s.settings.dailyMinutes=integer(p,'dailyMinutes',0,1440);
      if('adventureDays' in p){
        const days=p.adventureDays;
        if(!Array.isArray(days)||days.length>7||days.some(d=>!Number.isInteger(d)||d<0||d>6)||new Set(days).size!==days.length)throw new Error('请选择有效的每周开放日');
        s.settings.adventureDays=[...days];
      }
      if('gymLimit' in p)s.settings.gymLimit=integer(p,'gymLimit',0,30);
      if('ballLimit' in p)s.settings.ballLimit=integer(p,'ballLimit',1,10);
      if('childLocked' in p){if(typeof p.childLocked!=='boolean')throw new Error('锁定状态必须是开或关');s.settings.childLocked=p.childLocked;}
      if('gymDifficulty' in p){const value=number(p,'gymDifficulty',0.5,3);if(Math.abs(value*10-Math.round(value*10))>1e-8)throw new Error('难度系数请按 0.1 调整');s.settings.gymDifficulty=value;}
      const numeric:Record<string,[number,number]>={baseExp:[0,1000],dailyCap:[1,5000],captureLimit:[0,30],attackBonus:[1,2],comboBonus:[1,3],catchBonus:[0,0.5],fastMultiplier:[1,2],streakBonus:[0,500],englishPerQuestion:[0,0.1],sealDays:[1,30],maxWordLevel:[1,3]};
      for(const [key,[min,max]] of Object.entries(numeric)){if(key in p){const value=number(p,key,min,max);Object.assign(s.settings,{[key]:['attackBonus','comboBonus','catchBonus','fastMultiplier','englishPerQuestion'].includes(key)?value:Math.round(value)});}}
      if('weekdayPassDate'in p){
        if('date' in p&&p.date!==day)throw new Error('日期已过，请刷新后调整今天的放行');
        s.settings.weekdayPassDate=p.weekdayPassDate===true?day:'';
      }
      if('fastDeadline'in p){const time=text(p,'fastDeadline',5);if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('请输入有效时间');s.settings.fastDeadline=time;}
      result={message:'家庭规则已保存'};break;
    }
    case 'parent.tasks':{
      if(!Array.isArray(p.tasks)||p.tasks.length>20)throw new Error('最多设置 20 项任务');
      s.settings.tasks=p.tasks.map((item:unknown)=>{if(!item||typeof item!=='object')throw new Error('任务格式错误');const t=item as Record<string,unknown>;return {id:text(t,'id',60),name:text(t,'name',40),active:t.active===true};});
      if(new Set(s.settings.tasks.map(t=>t.id)).size!==s.settings.tasks.length)throw new Error('任务编号不能重复');
      result={message:'任务清单已保存'};break;
    }
    case 'parent.words':{
      if(!Array.isArray(p.words)||p.words.length>1000)throw new Error('每次最多导入 1000 个词');
      for(const raw of p.words){
        if(!raw||typeof raw!=='object')throw new Error('词表格式有误');const w=raw as Record<string,unknown>;
        const word=text(w,'word',60).trim(),bank=wordBank(s);
        const existing=bank.find(x=>x.id===w.id)??bank.find(x=>x.word.toLowerCase()===word.toLowerCase());
        if(bank.some(x=>x.word.toLowerCase()===word.toLowerCase()&&x.id!==existing?.id))throw new Error('词库中已有同名单词，请直接编辑原词');
        const item:Word={id:existing?.id??rt.uuid(),word,meaning:text(w,'meaning',100).trim(),topic:text(w,'topic',40),level:number(w,'level',1,3),example:text(w,'example',200)};
        s.customWords=s.customWords.filter(x=>x.id!==item.id);s.customWords.push(item);s.disabledWordIds=s.disabledWordIds.filter(id=>id!==item.id);
      }
      result={message:'词库已更新，共 '+wordsFor(s).length+' 个可用词'};break;
    }
    case 'parent.word.disable':{
      const id=text(p,'wordId');
      if(p.disabled===false){s.disabledWordIds=s.disabledWordIds.filter(x=>x!==id);result={message:'该单词已恢复出题'};}
      else {if(wordsFor(s).length<=4)throw new Error('至少保留四个单词');if(!s.disabledWordIds.includes(id))s.disabledWordIds.push(id);result={message:'该单词已暂停出题'};}
      break;
    }
    case 'parent.npc':{
      const npc=s.npcs.find(n=>n.id===text(p,'id'));if(!npc)throw new Error('NPC 不存在');
      const regionId=text(p,'regionId');region(regionId);
      const update:Partial<Npc>={name:text(p,'name',30),line:text(p,'line',200),quest:text(p,'quest',100),regionId,x:Math.round(number(p,'x',2,37)),y:Math.round(number(p,'y',2,23))};
      if(!isWalkable(update.x!,update.y!,regionId)||placedNpcs(s.npcs,regionId).some(n=>n.id!==npc.id&&n.x===update.x&&n.y===update.y))throw new Error('请把朋友放在没有障碍、没有其他 NPC 的空地上');
      Object.assign(npc,update);result={message:'朋友的信息已保存'};break;
    }
    default:throw new Error('不支持的操作，请刷新页面');
  }
  if(s.battle?.status!=='active'){const occupied=placedNpcs(s.npcs,s.position.regionId).map(n=>[n.x,n.y] as const);const [x,y]=safePoint(s.position.regionId,s.position.x,s.position.y,occupied);s.position={...s.position,x,y};}
  initializeBoxes(s);syncLearning(s);
  recordGrowth(input,s,rt.now.toISOString());
  if(events.length)result.battlePlayback={battleId:events[0].before.battle.id,events};
  return {state:s,result};
}
