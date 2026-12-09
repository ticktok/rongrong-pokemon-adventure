import {useCallback,useEffect,useRef,useState} from 'react';
import {Compass,BookOpen,Heart,NotebookPen,ShieldCheck,Volume2,LogOut,Sparkles,ArrowRight,Check,Cloud,RefreshCw,X,Map,Lock,ChevronRight,Leaf,Target,LoaderCircle,Settings2} from 'lucide-react';
import {auth,request,asset,dueWords,type Run} from './lib';
import {REGIONS} from '../content/world';
import {TypeIcons} from './components/TypeIcon';
import {NPC_GIFTS} from '../content/packs';
import {pokemon} from './game/catalog';
import type {PublicState,ApiResponse,GameCommand,Npc,DailyFeedback} from './game/types';
import World from './components/World';
import {WorldMap} from './components/WorldMaps';
import Quiz from './components/Quiz';
import Pronunciation from './components/Pronunciation';
import {stopPronunciation} from './pronunciation';
import Battle from './components/Battle';
import type {Playback} from './components/useBattlePlayback';
import Growth from './components/Growth';
import {Team} from './components/Collection';
import BadgeCollection,{BadgeImage} from './components/BadgeCollection';
import {BADGE_COLLECTIONS} from './game/badges';
import Pokedex from './components/Pokedex';
import {duration} from './components/ScreenTimeControls';
import {useScreenClock} from './components/useScreenClock';
import Parent from './components/Parent';
import DailyTasks from './components/DailyTasks';
import {prepareAudio,playEffect,stopEffects,cancelEffects} from './audio';
import {version} from '../package.json';
import {useEncounterTransition,EncounterOverlay} from './components/useEncounterTransition';
import {useMusic} from './components/useMusic';
import {playCaptureCue} from './music';
const pages=['adventure','partners','pokedex','learning','parent','collection'];
function pageFromHash(){const value=location.hash.slice(1).replace(/^\//,'').split('?')[0];return pages.includes(value)?value:'adventure';}
export default function App(){
  const [user,setUser]=useState<string|null>(null),[authReady,setAuthReady]=useState(false),[error,setError]=useState('');
  const currentUid=useRef<string|null>(null);
  const isCurrent=useCallback((uid:string)=>currentUid.current===uid,[]);
  useEffect(()=>{
    let alive=true,authEvent=false;
    const accept=(uid:string|null)=>{if(alive){currentUid.current=uid;setUser(uid);setError('');setAuthReady(true);}};
    const listener=auth.onAuthStateChange((_event,session)=>{authEvent=true;accept(session&&!session.user.is_anonymous?String(session.user.id):null);});
    auth.getSession().then(({data,error})=>{
      if(!alive||authEvent)return;
      if(error){setError(error.message);setAuthReady(true);return;}
      accept(data?.session&&!data.session.user.is_anonymous?String(data.session.user.id):null);
    }).catch(e=>{if(alive&&!authEvent){setError(String(e));setAuthReady(true);}});
    return()=>{alive=false;currentUid.current=null;listener.data.subscription.unsubscribe();};
  },[]);
  if(!authReady)return <div className="loading-screen"><div className="pokeball"/><p>正在打开冒险手册…</p></div>;
  if(!user)return <Login onError={setError} error={error}/>;
  return <GameSession key={user} user={user} isCurrent={isCurrent}/>;
}
function GameSession({user,isCurrent}:{user:string;isCurrent:(uid:string)=>boolean}){
  const [state,setState]=useState<PublicState|null>(null);
  const [playback,setPlayback]=useState<(Playback&{message:string;effect:string;previous:PublicState})|null>(null),[growthHistory,setGrowthHistory]=useState(false),[inspectPartner,setInspectPartner]=useState('');
  const stateRef=useRef<PublicState|null>(null),requestSequence=useRef(0),acceptedSequence=useRef(0),readBusy=useRef(false);
  const [sessionId]=useState(()=>crypto.randomUUID());
  const sampledAt=useRef(0);
  const acceptState=useCallback((next:PublicState,sequence:number,requestStarted:number)=>{
    const old=stateRef.current;
    if(old&&(next.revision<old.revision||(next.revision===old.revision&&sequence<acceptedSequence.current)))return false;
    sampledAt.current=requestStarted;stateRef.current=next;acceptedSequence.current=sequence;setState(next);return true;
  },[]);
  const playbackRef=useRef(false),presentedOperations=useRef(new Set<string>());
  playbackRef.current=!!playback;
  const [feedback,setFeedback]=useState<DailyFeedback|null>(null);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[tab,setTab]=useState(pageFromHash),[effect,setEffect]=useState('');
  const [sound,setSound]=useState(localStorage.getItem('rr-sound')!=='off'),[reduced,setReduced]=useState(localStorage.getItem('rr-reduced')==='on'),[npc,setNpc]=useState<Npc|null>(null),[mapOpen,setMapOpen]=useState(false),[pending,setPending]=useState<GameCommand|null>(null),[settingsOpen,setSettingsOpen]=useState(false);
  const {transition,active:transitionActive,begin:beginEncounter,settle:settleEncounter,cancel:cancelEncounter}=useEncounterTransition(reduced);
  const clock=useScreenClock(state,sampledAt.current);
  const childLocked=state?.role==='child'&&(!!state.settings.childLocked||clock.mode==='rest'||clock.mode==='sync');
  const bgm=useMusic(childLocked?null:state,tab,playback);
  const [starter,setStarter]=useState(25);
  const busyRef=useRef(false),aliveRef=useRef(true),noticeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const pendingRef=useRef<GameCommand|null>(null),soundRef=useRef(sound);
  soundRef.current=sound;
  useEffect(()=>{aliveRef.current=true;return()=>{aliveRef.current=false;clearTimeout(noticeTimer.current);};},[]);
  const perform=useCallback(async(command:GameCommand):Promise<ApiResponse|undefined>=>{
    if(!aliveRef.current||!isCurrent(user)||busyRef.current||playbackRef.current||transitionActive.current)return;
    if(pendingRef.current&&command.type!=='bootstrap'&&command.operationId!==pendingRef.current.operationId){setError('先重试上次的操作，确认云端结果后再继续吧。');return;}
    if(stateRef.current?.role==='child'&&stateRef.current.settings.childLocked&&command.type!=='bootstrap')return;
    if(command.type==='encounter'&&stateRef.current&&!stateRef.current.battle)beginEncounter(command.operationId,stateRef.current);
    const beforePresentation=stateRef.current;
    const sequence=++requestSequence.current,requestStarted=performance.now();
    busyRef.current=true;setBusy(true);setError('');
    const key='rr-pending-'+user;
    if(command.type!=='bootstrap'){localStorage.setItem(key,JSON.stringify(command));setPending(command);pendingRef.current=command;}
    try{
      const result=await request({...command,sessionId},user);
      if(!aliveRef.current||!isCurrent(user))return;
      if(!result.ok){if(result.state)acceptState(result.state,sequence,requestStarted);localStorage.removeItem(key);setPending(null);pendingRef.current=null;throw new Error(result.error??'这次操作没有完成');}
      const accepted=!result.state||acceptState(result.state,sequence,requestStarted);
      if(result.state&&accepted){
        const f=result.result?.dailyFeedback;
        setFeedback(previous=>{
          if(result.state!.question)return null;
          const candidate=f??previous;
          return candidate?.date===result.state!.daily.date&&candidate.completed===result.state!.daily.questions?{...candidate,goal:result.state!.daily.goal??candidate.goal}:null;
        });
      }
      if(command.type!=='bootstrap'){localStorage.removeItem(key);setPending(null);pendingRef.current=null;}
      if(!accepted||(stateRef.current?.role==='child'&&(stateRef.current.settings.childLocked||stateRef.current.timeStatus?.mode==='rest')))return result;
      const animation=result.result?.battlePlayback;
      if(animation){setNotice('');clearTimeout(noticeTimer.current);}
      if(beforePresentation&&command.type!=='bootstrap'&&animation?.events.length&&animation.battleId===result.state?.battle?.id&&!presentedOperations.current.has(command.operationId)){
        presentedOperations.current.add(command.operationId);
        if(presentedOperations.current.size>100)presentedOperations.current.delete(presentedOperations.current.values().next().value!);
        setPlayback({...animation,previous:beforePresentation,id:command.operationId,message:result.result?.message??'',effect:result.result?.effect??''});
      }
      setEffect(result.result?.effect??'');
      if(command.type!=='evolve'&&result.result?.effect&&!animation)playEffect(result.result.effect,soundRef.current);
      if(result.result?.dailyFeedback){setNotice('');clearTimeout(noticeTimer.current);}
      else if(command.type!=='evolve'&&result.result?.message&&!animation){setNotice(result.result.message);clearTimeout(noticeTimer.current);noticeTimer.current=setTimeout(()=>setNotice(''),6500);}
      return result;
    }catch(e){if(aliveRef.current&&isCurrent(user))setError(e instanceof Error?e.message:'暂时连接不上，请稍后重试');}
    finally{if(aliveRef.current)settleEncounter(command.operationId);busyRef.current=false;if(aliveRef.current&&isCurrent(user))setBusy(false);}
  },[user,sessionId,isCurrent,acceptState,beginEncounter,settleEncounter,transitionActive]);
  const run:Run=useCallback((type,payload={})=>perform({type,payload,operationId:crypto.randomUUID()}),[perform]);
  useEffect(()=>{const saved=localStorage.getItem('rr-pending-'+user);if(saved){try{const restored=JSON.parse(saved) as GameCommand;setPending(restored);pendingRef.current=restored;}catch{setError('上次未完成的操作记录无法读取，请刷新云端存档');}}void run('bootstrap');},[user,run]);
  const queuedVisibility=useRef<boolean|null>(null);
  const readState=useCallback(async(visible=document.visibilityState==='visible')=>{
    queuedVisibility.current=visible;
    if(readBusy.current||!aliveRef.current||!isCurrent(user))return;
    readBusy.current=true;
    try{
      while(queuedVisibility.current!==null&&aliveRef.current&&isCurrent(user)){
        const foreground=queuedVisibility.current;
        queuedVisibility.current=null;
        const sequence=++requestSequence.current,current=stateRef.current,requestStarted=performance.now();
        const timed=current?.role==='child'&&current.settings.dailyMinutes&&!current.settings.childLocked;
        const response=await request({type:timed?'time.sync':'state.read',sessionId,payload:timed?{visible:foreground}:{},operationId:crypto.randomUUID()},user);
        if(!aliveRef.current||!isCurrent(user))return;
        if(!response.ok||!response.state)throw new Error(response.error??'暂时无法同步，请重新连接');
        if(acceptState(response.state,sequence,requestStarted))setSyncError('');
      }
    }catch(e){if(aliveRef.current&&isCurrent(user))setSyncError(e instanceof Error?e.message:'暂时无法同步，请重新连接');}
    finally{readBusy.current=false;}
  },[user,sessionId,isCurrent,acceptState]);
  const [syncError,setSyncError]=useState('');
  const limited=!!state?.settings.dailyMinutes&&!state.settings.childLocked;
  useEffect(()=>{
    if(state?.role!=='child')return;
    const refresh=()=>{if(document.visibilityState==='visible')void readState(true);};
    const visibility=()=>void readState(document.visibilityState==='visible');
    const hide=()=>{if(limited)void readState(false);};
    if(limited)refresh();
    const interval=setInterval(refresh,5000);
    document.addEventListener('visibilitychange',visibility);window.addEventListener('online',refresh);window.addEventListener('focus',refresh);
    window.addEventListener('pagehide',hide);window.addEventListener('pageshow',refresh);
    return()=>{clearInterval(interval);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('online',refresh);window.removeEventListener('focus',refresh);window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',refresh);};
  },[state?.role,limited,readState]);
  useEffect(()=>{
    if(clock.mode==='sync'&&document.visibilityState==='visible')void readState(true);
  },[clock.mode,readState]);
  const signOut=async()=>{if(limited&&state?.role==='child')await readState(false);await auth.signOut();};
  useEffect(()=>{
    if(!childLocked&&clock.mode!=='finishing')return;
    stopPronunciation();stopEffects();cancelEncounter();setPlayback(null);setFeedback(null);setNpc(null);setMapOpen(false);setSettingsOpen(false);setInspectPartner('');setGrowthHistory(false);setNotice('');clearTimeout(noticeTimer.current);
  },[childLocked,clock.mode==='finishing',cancelEncounter]);
  useEffect(()=>{const handler=()=>setTab(pageFromHash());window.addEventListener('hashchange',handler);return()=>window.removeEventListener('hashchange',handler);},[]);
  useEffect(()=>{document.documentElement.dataset.reduced=String(reduced);localStorage.setItem('rr-reduced',reduced?'on':'off');},[reduced]);
  useEffect(()=>{localStorage.setItem('rr-sound',sound?'on':'off');if(!sound)cancelEffects();},[sound]);
  useEffect(()=>{const unlock=()=>{if(soundRef.current&&!(stateRef.current?.role==='child'&&stateRef.current.settings.childLocked))prepareAudio();};window.addEventListener('pointerdown',unlock,{passive:true});return()=>window.removeEventListener('pointerdown',unlock);},[]);
  useEffect(()=>{stopPronunciation();return stopPronunciation;},[tab]);
  useEffect(()=>{if(tab!=='adventure'){setPlayback(null);cancelEncounter();stopEffects();}},[tab,playback,cancelEncounter]);
  const playbackDone=useCallback(()=>{cancelEffects();setPlayback(null);if(playback){if(playback.effect==='catch')playCaptureCue(playback.id,soundRef.current);else playEffect(playback.effect,soundRef.current);setNotice(playback.message);clearTimeout(noticeTimer.current);noticeTimer.current=setTimeout(()=>setNotice(''),6500);}},[playback]);
  useEffect(()=>()=>stopEffects(),[]);
  const inspected=useCallback(()=>setInspectPartner(''),[]);
  const navigate=(page:string)=>{setFeedback(null);setTab(page);location.hash='/'+page;setNpc(null);};
  if(!state)return <div className="loading-screen"><div className="pokeball"/><h2>正在取回云端存档</h2>{error&&<p className="error-text">{error}</p>}<button onClick={()=>run('bootstrap')} disabled={busy}><RefreshCw size={16}/>重新连接</button><button className="text-button" onClick={()=>void signOut()}>切换账号</button></div>;
  const manual=!!state.settings.childLocked;
  if(childLocked)return <main className="child-rest-page"><section className="admin-panel"><Lock size={44}/><span className="eyebrow">TIME FOR A LITTLE REST</span><h1>{manual?'冒险先休息一下':clock.mode==='sync'?'正在核对剩余时间':'今天的使用时间到了'}</h1><p>{manual?'家长让我们暂停一会儿。':clock.mode==='sync'?'连接后会自动继续。':'今天辛苦了，伙伴和进度都在。明天或家长加时后可以继续。'}</p><small>{manual?'正在等待家长解锁…':clock.mode==='rest'?'正在等待新的使用额度…':''}</small>{syncError&&<p role="alert">{syncError}</p>}<div><button className="primary" onClick={()=>void readState()}><RefreshCw size={17}/>重新连接</button><button onClick={()=>void signOut()}><LogOut size={17}/>退出账号</button></div></section></main>;
  const timeDisplay=clock.mode==='available'||clock.mode==='finishing'?<div className="child-time-display">
    <span role="status">{clock.mode==='finishing'?'做完这一题或这一回合就休息 · ':clock.ms<=60000?'还剩最后 1 分钟 · ':clock.ms<=300000?'准备休息啦 · ':''}</span>
    {clock.mode==='finishing'?'收尾剩余':'今日剩余'} {duration(clock.ms)}
  </div>:null;
  if(clock.mode==='finishing')return <main className="time-finish">{timeDisplay}
    {state.question?<Quiz question={state.question} feedback={null} pending={!!pending} dismiss={()=>{}} run={run} busy={busy} sound={sound} error={error} retry={()=>void (pending?perform(pending):readState())}/>
      :state.battle&&<Battle state={state} run={run} busy={busy||!!pending} playback={null} reduced={reduced} sound={sound} onPlaybackDone={()=>{}} finishing/>}
    {pending&&!state.question&&<button onClick={()=>void perform(pending)}>重试未完成操作</button>}
  </main>;
  const presentationState=playback?.previous??state;
  const region=REGIONS.find(r=>r.id===state.position.regionId)!,goal=state.daily.goal??10,nav=[['adventure','去冒险',Compass],['partners','我的伙伴',Heart],['pokedex','发现图鉴',BookOpen],['learning','学习手册',NotebookPen],['collection','我的收藏',ShieldCheck]] as const;
  const renderTasks=()=> <DailyTasks state={state} run={run} busy={busy||!!pending||!!playback}/>;
  return <div className="app-shell">
    <header className="topbar"><button className="brand" onClick={()=>navigate('adventure')}><img src={import.meta.env.BASE_URL+'icon.svg'} alt=""/><span>融融的宝可梦<span>英语冒险手册</span></span></button><nav aria-label="主导航">{nav.map(([id,label,Icon])=><button key={id} className={tab===id?'active':''} onClick={()=>navigate(id)}><Icon size={18}/>{label}</button>)}</nav><div className="header-tools"><span className="cloud-state" title={'云端存档版本 '+state.revision}>{busy?<LoaderCircle className="spin" size={15}/>:<Cloud size={15}/>}<span>{busy?'保存中':pending?'待重试':'已同步'}</span></span><button className="icon-button" aria-label="设置" onClick={()=>setSettingsOpen(!settingsOpen)}><Settings2 size={19}/></button>{state.role==='parent'&&<button className={'parent-link '+(tab==='parent'?'active':'')} onClick={()=>navigate('parent')}><ShieldCheck size={17}/>家长</button>}</div></header>
    {timeDisplay}
    {state.contentMode==='follow'&&<div className="trial-banner" role="note"><ShieldCheck size={17}/><strong>测试账号 · 进度独立</strong><span>内容与规则自动跟随融融</span></div>}
    {settingsOpen&&<div className="settings-popover"><h3>冒险偏好</h3><label><span>游戏提示音</span><input type="checkbox" checked={sound} onChange={e=>setSound(e.target.checked)}/></label><label><span>背景音乐</span><input type="checkbox" checked={bgm.enabled} onChange={e=>{bgm.setEnabled(e.target.checked);}}/></label><label className="music-volume"><span>音乐音量 {Math.round(bgm.volume*100)}%</span><input aria-label="音乐音量" type="range" min="0" max="100" step="5" value={Math.round(bgm.volume*100)} disabled={!bgm.enabled} onChange={e=>bgm.setVolume(Number(e.target.value)/100)}/></label><label><span>减少动画</span><input type="checkbox" checked={reduced} onChange={e=>setReduced(e.target.checked)}/></label><button className="text-button" onClick={()=>{void signOut();setSettingsOpen(false);}}><LogOut size={17}/>退出账号</button></div>}
    {error&&<div className="connection-banner" role="alert"><span>{error}</span><button disabled={busy} onClick={()=>pending?perform(pending):run('bootstrap')}><RefreshCw size={16}/>重试</button><button className="icon-button" aria-label="关闭提示" onClick={()=>setError('')}><X size={16}/></button></div>}
    {pending&&!error&&!busy&&<div className="connection-banner"><span>上次有一项操作尚未收到结果，重试后会核对云端记录。</span><button onClick={()=>perform(pending)}>重试未完成操作</button></div>}
    {!state.started&&!(tab==='parent'&&state.role==='parent')?<main className="starter-page"><span className="eyebrow">A NEW ADVENTURE BEGINS</span><h1>{state.nickname}，选一位伙伴吧！</h1><p>从今天起，你们一起学单词，一起认识更大的世界。</p><div className="starter-grid">{[1,4,7,25].map(id=><button className={'starter-card '+(starter===id?'selected':'')} key={id} onClick={()=>setStarter(id)}><TypeIcons types={pokemon(id).types} size={32} className="starter-types"/><img src={asset('art',id)} alt={pokemon(id).name}/><h2>{pokemon(id).name}</h2><p>{id===1?'稳稳地，陪你一点点长大':id===4?'带着小火苗，一起勇敢出发':id===7?'认真练习，也别忘了开心': '把每天的努力，变成闪亮电光'}</p><span className="choose-indicator">{starter===id?<Check size={20}/>:<Heart size={18}/>}</span></button>)}</div><button className="primary starter-confirm" disabled={busy} onClick={()=>run('starter',{speciesId:starter})}>就决定是你了，{pokemon(starter).name}！<ArrowRight size={20}/></button>{state.role==='parent'&&<button className="text-button" onClick={()=>navigate('parent')}>先去家长空间</button>}</main>:<>
      {tab==='adventure'&&<main className="adventure-page"><div className="adventure-heading"><div><span className="eyebrow"><Leaf size={13}/>关都篇 · 第 {region.requiredBadges+1} 站</span><h1>{state.nickname}，今天也一起出发吧！</h1><p>{region.description}</p></div><button className="map-open" onClick={()=>setMapOpen(true)}><Map size={22}/><span>冒险地图<small>{state.badges.length} / 8 枚徽章</small></span><ChevronRight size={17}/></button></div>
        <div className="adventure-layout"><aside className="left-rail">{renderTasks()}<section className="vocab-note"><div className="note-icon"><BookOpen size={23}/></div><div><span>今天也认识新单词</span><strong>{state.daily.questions}<small> / {goal} 题</small></strong></div><button onClick={()=>navigate('learning')} aria-label="打开英语练习"><ArrowRight size={21}/></button><div className="little-progress"><span style={{width:(goal?state.daily.questions/goal*100:0)+'%'}}/></div></section><div className="family-quote">“先试一次，再试一次，<br/>我们一直都在。”<span>— 家人们</span></div></aside>
        <section className="adventure-center"><div className="adventure-viewport">{state.battle&&(!transition||transition.opening)?<Battle state={{...presentationState,battle:state.battle,question:state.question}} run={run} busy={busy||!!pending||!!transition} playback={playback} reduced={reduced} sound={sound} onPlaybackDone={playbackDone}/>:<World state={transition&&!transition.opening?transition.world:state} busy={busy||!!pending||!!transition||!!npc||mapOpen||settingsOpen||(state.role==='child'&&!!state.growth?.entries.some(e=>e.seq>state.growth!.readThrough))} run={run} onNpc={setNpc} reduced={reduced}/>}{transition&&<EncounterOverlay transition={transition} reduced={reduced}/>}</div><div className="world-footer"><span><Target size={15}/>今日野外剩余 {state.encounterRemaining} 次</span><span>{state.canBattle?'今天冒险开放中':'今天未开放冒险'}</span><span><Cloud size={14}/>进度保存在云端</span></div></section>
        <aside className="right-rail"><div className="rail-heading"><h2>冒险小队</h2><button aria-label="管理伙伴" onClick={()=>navigate('partners')}><ChevronRight size={18}/></button></div>{presentationState.team.map((id,index)=>{const p=presentationState.partners.find(p=>p.id===id)!,info=pokemon(p.speciesId);return <button className={'team-mini partner-'+index} key={id} onClick={()=>navigate('partners')}><span className="mini-level">Lv.{p.level}</span><img src={asset('art',p.speciesId)} alt={info.name}/><strong>{info.name}</strong><TypeIcons types={info.types}/><div className="mini-exp"><span style={{width:(p.level>=50?100:Math.min(100,100*(p.exp-10*(p.level-1)**2)/(10*p.level**2-10*(p.level-1)**2)))+'%'}}/></div></button>;})}{presentationState.team.length<6&&<div className="team-empty"><Heart size={22}/><span>下一位伙伴<br/>正在草丛里等你</span></div>}<div className="badge-rail"><span>一路收集的勇气</span><div>{BADGE_COLLECTIONS.flatMap(pack=>pack.badges.map(b=><button key={b.regionId} title={b.name} aria-label={'查看'+b.name} className={presentationState.badges.includes(b.regionId)?'earned':''} onClick={()=>{navigate('collection');location.hash='/collection?generation='+pack.id;}}><BadgeImage image={b.image} name={b.name}/></button>))}</div></div></aside></div>
        <div className="mobile-task-panel">{renderTasks()}</div></main>}
      {tab==='partners'&&<Team reduced={reduced} onGrowth={()=>setGrowthHistory(true)} inspectId={inspectPartner} onInspected={inspected} state={state} run={run} busy={busy} error={error} pending={!!pending} retry={()=>pending?perform(pending):run('bootstrap')}/>}
      {tab==='collection'&&<BadgeCollection state={state}/>}
      {tab==='pokedex'&&<Pokedex state={state}/>}
      {tab==='learning'&&<main className="page-content"><div className="section-heading"><div><span className="eyebrow">A LITTLE PRACTICE, EVERY DAY</span><h1>把单词变成冒险的力量</h1><p>每天最多 10 题，认真读，慢慢选。答错的词，我们再练一次。</p></div><span className="soft-tag"><BookOpen size={17}/>{state.wordCount} 个词等你认识</span></div><div className="learning-grid"><section className="practice-card"><div className="practice-art"><img src={asset('art',1)} alt="妙蛙种子陪你练习"/><span>Aa</span></div><div><span className="eyebrow">DAILY WORDS</span><h2>{goal===10?'今天的十个小挑战':'今天的 '+goal+' 个小挑战'}</h2><div className="practice-dots">{Array.from({length:goal},(_,i)=><span key={i} className={i<state.daily.questions?'done':''}>{i<state.daily.questions?<Check size={15}/>:i+1}</span>)}</div><p>首次答对 {state.daily.correct} 题 · 英语加成随已通过任务比例发放</p><button className="primary" disabled={busy||state.daily.questions>=goal||!!state.battle} onClick={()=>run('practice.start',{mode:'daily'})}>{!goal?'请家长补充词库':state.daily.questions>=goal?'今日挑战完成':state.daily.questions?'继续练习':'开始今天的练习'}<ArrowRight size={18}/></button></div></section><section className="review-practice"><BookOpen size={32}/><span className="eyebrow">MEET AGAIN</span><h2>再见一次，就更熟悉</h2><strong>{dueWords(state)}<small> 个词等待复习</small></strong><p>根据掌握情况安排复习。记得越牢，间隔越长；答错的词明天再练。</p><button disabled={busy||!dueWords(state)||!!state.battle} onClick={()=>run('practice.start',{mode:'review'})}>开始复习<RefreshCw size={17}/></button></section></div><div className="learning-bottom"><section className="admin-panel"><h2>我认识的单词</h2><div className="word-chips">{state.reviewWords.map(w=><Pronunciation word={w.word} className={w.reviewable!==false&&state.mastery[w.id].due<=state.today?'due':''} key={w.id}><span className="english">{w.word}<Volume2 size={13}/></span><small>{w.meaning}</small></Pronunciation>)}{!state.reviewWords.length&&<p>完成第一道题，就把新单词收进这里。</p>}</div></section>{renderTasks()}</div></main>}
      {tab==='parent'&&(state.role==='parent'?<Parent state={state} run={run} busy={busy||!!pending} refresh={readState}/>:<div className="empty-state"><Lock size={38}/><h2>这里需要家长账号</h2><p>请让家长在自己的设备登录。</p><button onClick={()=>navigate('adventure')}>回到冒险</button></div>)}
    </>}
    {npc&&<div className="modal-scrim npc-scrim"><section className="npc-dialog"><div className="npc-portrait"><UsersAvatar kind={npc.kind}/></div><div><span className="eyebrow">{npc.kind==='family'?'一直陪在你身边':'一起冒险的朋友'}</span><h2>{npc.name}</h2><p>{npc.line}</p>{NPC_GIFTS.filter(g=>g.npcId===npc.id&&!state.caught.includes(g.speciesId)).map(g=><p className="npc-completed" key={g.speciesId}><Sparkles size={16}/>{state.badges.length>=g.badges?'完成小挑战，领取'+pokemon(g.speciesId).name+'的收藏赠礼':'集齐 '+g.badges+' 枚徽章后，'+pokemon(g.speciesId).name+'会来做朋友。'}</p>)}{state.npcCompleted.includes(state.today+':'+npc.id)&&<p className="npc-completed"><Check size={16}/>今天的小挑战已经完成啦！</p>}<div className="npc-dialog-actions"><button className="primary" disabled={busy} onClick={async()=>{const result=await run('npc.challenge',{npcId:npc.id});if(result?.ok)setNpc(null);}}><BookOpen size={17}/>{npc.quest}</button><button onClick={()=>setNpc(null)}>一会儿见！</button></div></div></section></div>}
    {mapOpen&&<WorldMap state={state} run={run} busy={busy} onClose={()=>setMapOpen(false)}/>}
    {(state.question||feedback)&&tab!=='parent'&&<Quiz question={state.question} feedback={feedback} pending={!!pending} dismiss={()=>setFeedback(null)} run={run} busy={busy} sound={sound} error={error} retry={()=>{void (pending?perform(pending):run('bootstrap'));}}/>}
    <Growth state={state} run={run} busy={busy} pending={!!pending} error={error} retry={()=>{void (pending?perform(pending):run('bootstrap'));}} blocked={!!transition||!!state.question||!!feedback||!!playback||state.battle?.status==='active'||!!state.battle?.captureRecipientId||!!npc||mapOpen||settingsOpen||!!inspectPartner} historyOpen={growthHistory} closeHistory={()=>setGrowthHistory(false)} inspect={id=>{setInspectPartner(id);navigate('partners');}} viewTeam={()=>navigate('partners')}/>
    {notice&&!transition&&<div className={'toast '+effect} role="status"><Sparkles size={20}/><span>{notice}</span><button aria-label="关闭消息" onClick={()=>setNotice('')}><X size={15}/></button></div>}
    <footer className="app-footer"><span>融融的冒险手册 · 关都篇</span><a href={import.meta.env.BASE_URL+'audio-credits.html'} target="_blank" rel="noreferrer">单词音频来源</a><a href={import.meta.env.BASE_URL+'music-credits.html'} target="_blank" rel="noreferrer">背景音乐来源</a><span>v{version}</span></footer>
  </div>;
}
function UsersAvatar({kind}:{kind:string}){return <div className={'drawn-avatar '+kind}><i/><b/><span/></div>;}
function Login({error,onError}:{error:string;onError:(value:string)=>void}){
  const [username,setUsername]=useState(pageFromHash()==='parent'?'rongrong-parent':'rongrong'),[password,setPassword]=useState(''),[loading,setLoading]=useState(false);
  async function login(e:React.FormEvent){e.preventDefault();setLoading(true);onError('');try{const result=await auth.signInWithPassword({username:username.trim(),password});if(result.error)throw new Error(result.error.message);if(!result.data?.session)throw new Error('没有建立登录会话，请重试');}catch(e){onError(e instanceof Error?e.message:'暂时登录不上');}finally{setLoading(false);}}
  return <div className="login-page"><header className="login-brand"><img src={import.meta.env.BASE_URL+'icon.svg'} alt=""/><span>融融的宝可梦<span>英语冒险手册</span></span><small>专属于我们的小世界</small></header><main className="login-layout"><section className="login-story"><span className="eyebrow"><Leaf size={16}/>第一章 · 关都的风</span><h1>融融，<br/>下一站是<span>冒险！<svg viewBox="0 0 350 18"><path d="M3 13Q170-4 345 10" fill="none" stroke="#ffd45a" strokeWidth="9" strokeLinecap="round"/></svg></span></h1><p>做完今天的小任务，<br/>带上宝可梦伙伴，一起学英语、去探索。</p><div className="login-badges"><span><Compass size={17}/>8 个冒险区域</span><span><BookOpen size={17}/>151 位宝可梦伙伴</span></div><div className="hero-illustration"><div className="hero-sun"/><div className="hero-hill hill-back"/><div className="hero-hill hill-front"/><div className="hero-dots"/><img className="hero-pikachu" src={asset('art',25)} alt="皮卡丘等待与你一起冒险"/><img className="hero-bulbasaur" src={asset('art',1)} alt="妙蛙种子"/><img className="hero-squirtle" src={asset('art',7)} alt="杰尼龟"/><span className="hero-note"><Sparkles size={17}/>今天，也会有新发现。</span></div></section><section className="login-form-panel"><span className="paper-tape"/><div className="login-stamp"><Compass size={32}/></div><span className="eyebrow">WELCOME HOME, TRAINER</span><h2>打开我们的冒险手册</h2><p>使用家长准备好的家庭账号登录。</p><form onSubmit={login}><label>账号<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required/></label><label>密码<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>{error&&<div className="form-error" role="alert">{error}</div>}<button className="primary login-submit" disabled={loading}>{loading?<LoaderCircle className="spin" size={19}/>:<Compass size={19}/>}进入冒险<ArrowRight size={18}/></button></form><div className="login-switch"><button onClick={()=>{setUsername('rongrong');setPassword('');location.hash='/adventure';}}>我是融融</button><span>·</span><button onClick={()=>{setUsername('rongrong-parent');setPassword('');location.hash='/parent';}}>我是家长</button></div><div className="login-footnote"><Cloud size={17}/><span>成长进度存在云端，<br/>换一台设备，也能接着冒险。</span></div></section></main><footer>为融融和家人准备的宝可梦同人学习网站 · 家庭自用</footer></div>;
}
