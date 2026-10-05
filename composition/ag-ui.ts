import type {Machine} from '../machine/machine.ts'
import type {Agents} from '../machine/agents.ts'
import type {HostChannel} from '../server/channel.ts'
import {address,encode} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import {runInput,event,textEvents,TextProjection} from '../adapters/ag-ui/protocol.ts'

// One protocol run invokes one ordinary finite export. History already owns
// the full input, identity, fixed deadline, calls and outcome. No thread registry.
export function agUI(machine:Machine,agents:Agents):HostChannel {
  const identity=(target:string,threadId:string,runId:string)=>`agui:${address([target,threadId,runId]).slice(7)}`
  return {name:'ag-ui',
    read:async()=>({protocolVersion:'1.0',profile:'berry-finite-runs-v1',endpoint:'/resources/ag-ui/events',
      targets:agents.list().filter(item=>!item.conversation),clientTools:false,interrupts:false,
      disconnect:'observation-only',retry:'same target, threadId, runId and complete input'}),
    send:async(value,signal)=>{
      if(!isObject(value) || Object.keys(value).sort().join(',')!=='operation,runId,target,threadId' || value.operation!=='cancel'
        || typeof value.target!=='string' || typeof value.threadId!=='string' || typeof value.runId!=='string')throw Error('Expected an explicit AG-UI run cancellation')
      const request=`instance:${address([value.target,identity(value.target,value.threadId,value.runId)]).slice(7)}`
      const id=machine.queries.request(request)
      if(!id)throw Error('Unknown AG-UI run')
      signal.throwIfAborted();await machine.cancel(id)
      return {executionId:id}
    },
    async *subscribe(){throw Error('Use POST events with an explicit RunAgentInput')},
    async *stream(value,signal){
      const input=runInput(value)
      const {threadId,runId,target}=input
      const selected=agents.list().find(item=>item.id===target)
      const accepted=machine.queries.request(`instance:${address([target,identity(target,threadId,runId)]).slice(7)}`)
      if(!accepted && (!selected || selected.conversation))throw Error('AG-UI requires an explicitly selected finite public export')
      signal.throwIfAborted()
      const id=await agents.start(target,input.input,identity(target,threadId,runId))
      yield event({type:'RUN_STARTED',threadId,runId,protocolVersion:'1.0'})
      const calls=new Set<string>(),text=new TextProjection()
      let cursor=0,resolve:(()=>void)|undefined,fault:Error|undefined
      const changed=(error?:Error)=>{fault??=error;resolve?.();resolve=undefined}
      const unwatch=machine.watch(changed)
      const aborted=()=>changed()
      signal.addEventListener('abort',aborted)
      try{
        for(;;){
          signal.throwIfAborted()
          if(fault)throw fault
          const wake=new Promise<void>(done=>{resolve=done}),revision=machine.revision
          const page=await machine.queries.events(id,{after:cursor,signal})
          for(const record of page.events){
            if(record.type==='execution.stepped')for(const call of record.calls){
              if(!call.target || ['generate','classify'].includes(call.target.definition.name))continue
              calls.add(call.id)
              yield event({type:'TOOL_CALL_START',toolCallId:call.id,toolCallName:call.target.definition.name})
              yield event({type:'TOOL_CALL_ARGS',toolCallId:call.id,delta:encode(call.args===null?null:await machine.value(call.args))})
              yield event({type:'TOOL_CALL_END',toolCallId:call.id})
            }
            if(record.type==='call.completed' && calls.has(record.callId)){
              yield event({type:'TOOL_CALL_RESULT',toolCallId:record.callId,messageId:`result:${record.callId}`,role:'tool',content:encode(record.outcome)})
            }
            if(record.type==='port.message' && record.portId===id && record.message.direction==='output' && record.message.kind==='message'){
              const content=await machine.value(record.message.content),messageId=`message:${id}:${record.message.id}`
              if(typeof content==='string')yield* text.write(messageId,content)
              else if(isObject(content) && content.type==='response.completed' && isObject(content.response) && Object.hasOwn(content.response,'content')){
                yield* text.complete(messageId,content.response.content!)
              }else if(isObject(content) && content.type==='ag-ui' && isObject(content.event)){
                if(!['STATE_SNAPSHOT','STATE_DELTA','ACTIVITY_SNAPSHOT','ACTIVITY_DELTA','CUSTOM'].includes(String(content.event.type)))throw Error('Authored AG-UI events cannot forge lifecycle, messages or machine calls')
                yield event(content.event)
              }
            }
            if(record.type==='execution.completed'){
              yield* text.close()
              if(record.outcome.status==='completed'){
                if(!text.count)yield* textEvents(`result:${id}`,record.outcome.content)
                yield event({type:'RUN_FINISHED',threadId,runId,result:record.outcome.content})
              }else if(record.outcome.status==='cancelled')yield event({type:'RUN_FINISHED',threadId,runId,outcome:{type:'cancelled'}})
              else yield event({type:'RUN_ERROR',message:typeof record.outcome.content==='string'?record.outcome.content:encode(record.outcome.content),code:record.outcome.status})
              return
            }
          }
          cursor=page.cursor
          if(!page.more && machine.revision===revision && !fault)await wake
        }
      }catch(error){
        if(signal.aborted)throw error
        yield* text.close()
        yield event({type:'RUN_ERROR',message:error instanceof Error?error.message:'Run observation failed',code:'observation_failed'})
      }finally{unwatch();signal.removeEventListener('abort',aborted)}
    },
  }
}
