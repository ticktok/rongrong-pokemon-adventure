import {z} from 'zod';
import {execute} from './engine';
import {projectTime,timeStatus,syncSession,canFinish,afterTimeAction} from './screen-time';
import {publicState,dayOf,rollover,type Runtime} from './state';
import {followContent,requireOwnContent} from './follow-content';
import {PgError,type PgStore} from './pg';
import type {GameState,Role,ApiResponse,ActionResult} from '../src/game/types';

const inputSchema=z.object({type:z.string().min(1).max(60),operationId:z.uuid(),payload:z.record(z.string(),z.unknown()).default({}),sessionId:z.uuid().optional(),expectedUid:z.string().min(1).optional()});
export interface SaveRow {state:GameState;revision:number;content_source_family_id?:string|null}
interface Member {family_id:string;role:Role}
interface CommitResult extends SaveRow {result:ActionResult}
export type GameStore=Pick<PgStore,'one'|'rpc'>;

export async function gameCommand(event:unknown,uid:string,db:GameStore,rt:Runtime):Promise<ApiResponse>{
  try{
    const command=inputSchema.parse(event);
    if(!uid)return {ok:false,error:'请先登录家庭账号'};
    if(command.expectedUid&&command.expectedUid!==uid)return {ok:false,error:'账号已切换，请在当前账号重新操作'};
    const member=await db.one<Member>('rr_members','family_id,role',{uid});
    if(!member)return {ok:false,error:'这个账号还没有加入家庭'};
    for(let attempt=0;attempt<3;attempt++){
      const saved=await db.one<SaveRow>('rr_saves','state,revision,content_source_family_id',{family_id:member.family_id});
      if(!saved)throw new Error('暂时没有读到云端存档，请稍后重试');
      const sourceId=saved.content_source_family_id,following=!!sourceId;
      requireOwnContent(command,following);
      let state=saved.state;
      if(sourceId){
        if(sourceId===member.family_id)throw new Error('内容跟随关系无效，请联系家长检查');
        let source:SaveRow|null;
        try{source=await db.one<SaveRow>('rr_saves','state,revision,content_source_family_id',{family_id:sourceId});}
        catch{throw new Error('暂时无法读取跟随内容，测试进度已保留，请稍后重试');}
        if(!source||source.content_source_family_id)throw new Error('内容来源不存在或不能继续跟随，测试进度已保留');
        state=followContent(saved.state,source.state);
      }
      // A request which loses a revision race can arrive behind a newer heartbeat, including across midnight.
      const now=Math.max(rt.now.getTime(),state.screenTime?.accountedAt??0);
      const effectiveRuntime=now===rt.now.getTime()?rt:{...rt,now:new Date(now)};
      const date=dayOf(effectiveRuntime.now);
      const day=projectTime(state,date,now);
      const status=timeStatus(state,day,now,command.sessionId);
      const view=(value:GameState,revision:number)=>{
        let display=value;
        if(value.settings.dailyMinutes&&value.daily.date!==date){
          display=structuredClone(value);
          rollover(display,effectiveRuntime);
        }
        return {...publicState(display,member.role,revision,effectiveRuntime.now),
          timeStatus:timeStatus(value,projectTime(value,date,now),now,command.sessionId),
          contentMode:following?'follow' as const:'own' as const};
      };
      const read=()=>({ok:true,state:view(state,saved.revision)});
      const child=member.role==='child',sync=command.type==='time.sync';
      if(command.type==='state.read'||(command.type==='bootstrap'&&child&&(state.settings.childLocked||state.settings.dailyMinutes)))return read();
      if(child&&state.settings.childLocked)return sync?read():{ok:false,error:'家长让冒险暂停一下，休息好了再回来吧。',state:view(state,saved.revision)};
      if(sync&&(!child||!command.sessionId||typeof command.payload.visible!=='boolean'))throw new Error('计时会话无效，请刷新后重试');
      if(sync&&(!state.settings.dailyMinutes||!syncSession(day,status,command.sessionId!,command.payload.visible===true,now)))return read();
      if(command.type==='parent.export'){
        if(child)throw new Error('这项操作需要家长登录');
        return {ok:true,export:state,state:view(state,saved.revision)};
      }
      const old=await db.one<{result:ActionResult}>('rr_operations','result',{family_id:member.family_id,operation_id:command.operationId});
      if(old)return {ok:true,state:view(state,saved.revision),result:{...old.result,battlePlayback:undefined}};
      if(child&&!sync&&state.settings.dailyMinutes){
        if(status.mode==='rest'||(status.mode==='finishing'&&!canFinish(state,day,command)))
          return {ok:false,error:'今天的使用时间到了，休息一下吧。',state:view(state,saved.revision)};
        if(!status.leaseMs)return {ok:false,error:'请同步儿童端使用时间后继续',state:view(state,saved.revision)};
      }
      const range=state.screenTime?.syncRevisions,expected=command.payload.expectedRevision;
      const currentRevision=expected===saved.revision||(range?.to===saved.revision&&typeof expected==='number'&&Number.isInteger(expected)&&expected>=range.from&&expected<=range.to);
      if((command.type==='team.update'||command.type==='parent.partner.lock'||command.type.startsWith('box.'))&&!currentRevision){
        return {ok:false,error:'伙伴位置已更新，请根据最新队伍重新选择',state:view(state,saved.revision)};
      }
      const next=sync?{state:{...state,screenTime:day},result:{message:''}}:execute(state,command,member.role,effectiveRuntime);
      if(sync)day.syncRevisions={from:range?.to===saved.revision?range.from:saved.revision,to:saved.revision+1};
      else afterTimeAction(state,next.state,day,command,now);
      try{
        const result=await db.rpc<CommitResult>('rr_commit',{p_family:member.family_id,p_operation:command.operationId,p_revision:saved.revision,p_state:next.state,p_result:next.result});
        return {ok:true,state:view(result.state,result.revision),result:result.result};
      }catch(error){
        if(error instanceof PgError&&error.message.includes('REVISION_CONFLICT'))continue;
        throw error;
      }
    }
    return {ok:false,error:'另一台设备刚刚更新了进度，请刷新后再试'};
  }catch(error:unknown){
    if(error instanceof z.ZodError)return {ok:false,error:'操作信息不完整，请刷新后重试'};
    if(error instanceof PgError){console.error('pg_error',{code:error.code});return {ok:false,error:'云端保存暂时没有完成，请重试这次操作'};}
    return {ok:false,error:error instanceof Error?error.message:'暂时连接不上，请稍后重试'};
  }
}

// Read the trusted invocation context, never a warm process's previous identity or event payload.
export function gameCaller(context:unknown):string {
  const parsed=z.object({namespace:z.string().min(1),environment:z.string()}).safeParse(context);
  if(!parsed.success)return '';
  try{
    const env=z.record(z.string(),z.unknown()).parse(JSON.parse(parsed.data.environment));
    if(env.SCF_NAMESPACE!==parsed.data.namespace||env.TCB_ISANONYMOUS_USER===true||env.TCB_ISANONYMOUS_USER==='true')return '';
    return typeof env.TCB_UUID==='string'?env.TCB_UUID:'';
  }catch{return '';}
}
