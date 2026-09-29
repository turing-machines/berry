import type {Machine} from '../machine/machine.ts'
import type {Agents} from '../machine/agents.ts'
import type {Resource} from '../server/resource.ts'
import {address,encode} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import {runInput,event,textEvents,TextProjection} from '../adapters/ag-ui/protocol.ts'

// One protocol run invokes one ordinary finite export. History already owns
// the full input, identity, fixed deadline, calls and outcome. No thread registry.
export function agUI(machine:Machine,agents:Agents):Resource {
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
      const selected=agents.list().find(item=>item.target===target)
      const accepted=machine.queries.request(`instance:${address([target,identity(target,threadId,runId)]).slice(7)}`)
      if(!accepted && (!selected || selected.conversation))throw Error('AG-UI requires an explicitly selected finite public export')
      signal.throwIfAborted()
      const id=await agents.start(target,input.input,identity(target,threadId,runId))
      yield event({type:'RUN_STARTED',threadId,runId,protocolVersion:'1.0'})
      const messages=new Set<string>(),calls=new Set<string>(),results=new Set<string>()
      const text=new TextProjection()
      let revision=-1,resolve:(()=>void)|undefined
      const changed=()=>{resolve?.();resolve=undefined}
      const unwatch=machine.watch(changed)
      signal.addEventListener('abort',changed)
      try{
        for(;;){
          signal.throwIfAborted()
          // Register the wake-up before reading so a commit during projection
          // cannot be missed. A revision change avoids sleeping on old facts.
          const wake=new Promise<void>(done=>{resolve=done})
          revision=machine.revision
          const view=machine.inspect(id)
          for(const call of view.calls){
            if(!call.target || call.target.definition.name==='generate' || call.target.definition.name==='classify')continue
            if(!calls.has(call.id)){
              calls.add(call.id)
              yield event({type:'TOOL_CALL_START',toolCallId:call.id,toolCallName:call.target.definition.name})
              yield event({type:'TOOL_CALL_ARGS',toolCallId:call.id,delta:encode(call.args===null?null:await machine.value(call.args))})
              yield event({type:'TOOL_CALL_END',toolCallId:call.id})
            }
            if(call.outcome && !results.has(call.id)){
              results.add(call.id)
              yield event({type:'TOOL_CALL_RESULT',toolCallId:call.id,messageId:`result:${call.id}`,role:'tool',content:encode(call.outcome)})
            }
          }
          for(const record of view.ports[id]?.records??[]){
            if(record.direction!=='output' || record.kind!=='message' || messages.has(record.id))continue
            messages.add(record.id)
            const content=await machine.value(record.content)
            if(typeof content==='string')yield* text.write(`message:${id}:${record.id}`,content)
            else if(isObject(content) && content.type==='response.completed' && isObject(content.response) && Object.hasOwn(content.response,'content')){
              yield* text.complete(`message:${id}:${record.id}`,content.response.content!)
            }else if(isObject(content) && content.type==='ag-ui' && isObject(content.event)){
              if(!['STATE_SNAPSHOT','STATE_DELTA','ACTIVITY_SNAPSHOT','ACTIVITY_DELTA','CUSTOM'].includes(String(content.event.type)))throw Error('Authored AG-UI events cannot forge lifecycle, messages or machine calls')
              yield event(content.event)
            }
          }
          if(view.outcome){
            yield* text.close()
            if(view.outcome.status==='completed'){
              if(!text.count)yield* textEvents(`result:${id}`,view.outcome.content)
              yield event({type:'RUN_FINISHED',threadId,runId,result:view.outcome.content})
            }else if(view.outcome.status==='cancelled')yield event({type:'RUN_FINISHED',threadId,runId,outcome:{type:'cancelled'}})
            else yield event({type:'RUN_ERROR',message:typeof view.outcome.content==='string'?view.outcome.content:encode(view.outcome.content),code:view.outcome.status})
            return
          }
          if(machine.revision===revision)await wake
        }
      }catch(error){
        if(signal.aborted)throw error
        yield* text.close()
        yield event({type:'RUN_ERROR',message:error instanceof Error?error.message:'Run observation failed',code:'observation_failed'})
      }finally{unwatch();signal.removeEventListener('abort',changed)}
    },
  }
}
