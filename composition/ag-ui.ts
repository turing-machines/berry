import type {Machine} from '../machine/machine.ts'
import type {Agents} from '../machine/agents.ts'
import type {HostChannel} from '../server/channel.ts'
import {address,encode} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {runInput,event,textEvents,TextProjection} from '../adapters/ag-ui/protocol.ts'
import type {Event} from '../machine/control/events.ts'
import type {Json} from '../machine/memory/value.ts'
import {textEvidence} from '../machine/context/evidence.ts'
import {executionEvidence} from '../machine/agents.ts'
import {utf8Length} from '../utils/utf8.ts'

function evidence(value: Json, limit = 65536): Json {
  const shown = textEvidence(value)
  return utf8Length(encode(shown)) <= limit ? {complete: true, value: shown}
    : {complete: false, ...executionEvidence(value, limit)}
}

// Both transports project the same accepted facts. Native private Step state
// and provider requests are never part of the AG-UI observation contract.
async function project(machine: Machine, record: Event, threadId: string, runId: string, text?: TextProjection): Promise<Json[]> {
  const result: Json[] = [], execution = machine.inspect(record.executionId)
  const metadata = {executionId: execution.id, event: record.type}
  const emit = (value: Record<string, Json>, detail: Record<string, Json> = {}) => result.push(event({...value, timestamp: record.at, metadata: {berry: {...metadata, ...detail}}}))
  if (record.type === 'execution.started') emit({type: 'RUN_STARTED', threadId, runId, protocolVersion: '1.0'})
  if (record.type === 'execution.advanced') emit({type: 'ACTIVITY_SNAPSHOT', messageId: `position:${execution.id}:${record.offset}`,
    activityType: 'execution.position', content: {name: record.target.definition.name, target: record.target.id,
      input: evidence(record.input === null ? null : await machine.value(record.input)), previous: evidence(record.outcome)}})
  if (record.type === 'execution.stepped') for (const call of record.calls) {
    if (!call.target || ['generate', 'classify'].includes(call.target.definition.name)) continue
    const current = execution.calls.find(item => item.id === call.id)
    const value = call.args === null ? null : await machine.value(call.args)
    const args = text ? undefined : evidence(value, Math.max(256, Math.floor(131072 / Math.max(1, record.calls.length)))) as {complete: boolean; value?: Json}
    result.push(event({type: 'TOOL_CALL_START', toolCallId: call.id, toolCallName: call.target.definition.name, timestamp: record.at,
      metadata: {berry: {...metadata, ...(current?.childId ? {childId: current.childId} : {}), ...(args ? {arguments: args} : {})}}}))
    // An incomplete argument is evidence in metadata, never a fabricated Tool input.
    if (text || args?.complete && utf8Length(encode(value)) <= 131072 / Math.max(1, record.calls.length)) emit({type: 'TOOL_CALL_ARGS', toolCallId: call.id, delta: encode(value)})
    emit({type: 'TOOL_CALL_END', toolCallId: call.id})
  }
  if (record.type === 'call.completed') {
    const call = execution.calls.find(item => item.id === record.callId)
    if (call?.target && !['generate', 'classify'].includes(call.target.definition.name)) {
      const shown = evidence(record.outcome), content = encode(record.outcome)
      emit({type: 'TOOL_CALL_RESULT', toolCallId: record.callId, messageId: `result:${record.callId}`, role: 'tool',
        content: text || utf8Length(content) <= 65536 ? content : encode(shown)}, text ? {} : {result: shown})
    }
  }
  if (record.type === 'port.message' && record.portId === execution.id && record.message.direction === 'output' && record.message.kind === 'message') {
    const content = await machine.value(record.message.content), messageId = `message:${execution.id}:${record.message.id}`
    if (text && typeof content === 'string') result.push(...text.write(messageId, content))
    else if (text && isObject(content) && content.type === 'response.completed' && isObject(content.response) && Object.hasOwn(content.response, 'content'))
      result.push(...text.complete(messageId, content.response.content!))
    else if (isObject(content) && content.type === 'ag-ui' && isObject(content.event)) {
      if (!['STATE_SNAPSHOT','STATE_DELTA','ACTIVITY_SNAPSHOT','ACTIVITY_DELTA','CUSTOM'].includes(String(content.event.type))) throw Error('Authored AG-UI events cannot forge lifecycle, messages or machine calls')
      result.push(event({...content.event, metadata: {...(isObject(content.event.metadata) ? content.event.metadata : {}), berry: metadata}}))
    }
  }
  if (record.type === 'execution.completed') {
    if (text) result.push(...text.close())
    if (record.outcome.status === 'completed') {
      if (text && !text.count) result.push(...textEvents(`result:${execution.id}`, record.outcome.content))
      emit({type: 'RUN_FINISHED', threadId, runId, ...(text || utf8Length(encode(record.outcome.content)) <= 65536 ? {result: record.outcome.content} : {})}, text ? {} : {result: evidence(record.outcome)})
    } else if (record.outcome.status === 'cancelled') emit({type: 'RUN_FINISHED', threadId, runId, outcome: {type: 'cancelled'}})
    else emit({type: 'RUN_ERROR', message: encode(text ? record.outcome.content : evidence(record.outcome.content)), code: record.outcome.status})
  }
  return result
}

// Authority is checked by the publication owner before reaching this reader.
// Cursors are existing journal positions; reconnecting reads, never invokes.
export async function instanceEvents(machine: Machine, instanceId: string, executionId: string | undefined, after: number, signal: AbortSignal) {
  const id = executionId ?? machine.queries.latest(instanceId), view = machine.inspect(id)
  if (machine.queries.first(view.rootId) !== instanceId) throw Error('Execution is outside this attached instance')
  const page = await machine.queries.events(id, {after, limit: 8, signal})
  const events = (await Promise.all(page.events.map(record => project(machine, record, instanceId, id)))).flat()
  const children = view.calls.filter(call => call.childId).slice(-32).map(call => ({callId: call.id, executionId: call.childId!, name: call.target?.definition.name ?? null}))
  events.push(event({type: 'ACTIVITY_SNAPSHOT', messageId: `execution:${id}`, activityType: 'execution', metadata: {berry: {executionId: id, event: 'observation'}}, content: {executionId: id, instanceId, entry: view.target.definition.name,
    status: view.status, waitingInput: view.waitingInput, input: evidence(view.input === null ? null : await machine.value(view.input)),
    ...(view.position ? {position: {name: view.position.target.definition.name, target: view.position.target.id}} : {}),
    outcome: view.outcome === null ? null : evidence(await machine.outcome(view.outcome)), children,
    ...(view.previousExecutionId ? {previousExecutionId: view.previousExecutionId} : {})}}))
  return {events, cursor: page.cursor, more: page.more}
}

// One protocol run invokes one ordinary finite export. History already owns
// the full input, identity, fixed deadline, calls and outcome. No thread registry.
export function agUI(machine:Machine,agents:Agents):HostChannel {
  const identity=(target:string,threadId:string,runId:string)=>`agui:${address([target,threadId,runId]).slice(7)}`
  return {name:'ag-ui',
    read:async()=>({protocolVersion:'1.0',profile:'berry-finite-runs-v1',endpoint:'/resources/ag-ui/events',
      targets:agents.list().filter(item=>!item.conversation),clientTools:false,interrupts:false,
      disconnect:'observation-only',retry:'same target, threadId, runId and complete input'}),
    send:async(value,signal)=>{
      if(!isObject(value) || !hasKeys(value,['operation','runId','target','threadId']) || value.operation!=='cancel'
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
      const text=new TextProjection()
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
            yield* await project(machine, record, threadId, runId, text)
            if(record.type==='execution.completed')return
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
