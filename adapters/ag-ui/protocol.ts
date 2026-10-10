import {utf8Length} from '../../utils/utf8.ts'
import {RunAgentInputSchema, EventSchema} from '@ag-ui/core/schemas'
import {immutable,encode,type Json} from '../../machine/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// The full protocol input is retained as the routine argument. Client state,
// context and tool declarations are data; none become machine authority.
export function runInput(value:Json) {
  const held=immutable(value)
  if(utf8Length(encode(held))>1048576)throw Error('AG-UI input exceeds 1 MiB')
  const parsed=RunAgentInputSchema.safeParse(held)
  if(!parsed.success)throw Error('Invalid AG-UI RunAgentInput: '+parsed.error.message.slice(0,2048))
  if(!isObject(held) || Object.keys(held).some(key=>!['threadId','runId','protocolVersion','parentRunId','state','messages','tools','context','forwardedProps','resume'].includes(key)))throw Error('Unknown AG-UI input field')
  const {threadId,runId,protocolVersion,forwardedProps,tools,resume}=parsed.data
  if(!threadId || threadId.length>256 || !runId || runId.length>256)throw Error('Invalid AG-UI run identity')
  if(protocolVersion!==undefined && protocolVersion!=='1.0')throw Error('Unsupported AG-UI protocol version')
  if(!isObject(forwardedProps) || typeof forwardedProps.target!=='string')throw Error('AG-UI forwardedProps.target must select an authorized finite export')
  if(tools?.length || resume?.length)throw Error('Client-executed tools and interrupt resumption are not negotiated by this host')
  return {input:held,threadId,runId,target:forwardedProps.target}
}
export function event(value:Json):Json {
  const checked=EventSchema.safeParse(value)
  if(!checked.success)throw Error('Invalid AG-UI output: '+checked.error.message.slice(0,1024))
  if(utf8Length(encode(value))>1048576)throw Error('AG-UI event exceeds 1 MiB')
  return immutable(value)
}
export function textEvents(id:string,content:Json):Json[] {
  const text=typeof content==='string'?content:encode(content)
  return [event({type:'TEXT_MESSAGE_START',messageId:id,role:'assistant'}),
    ...(text ? [event({type:'TEXT_MESSAGE_CONTENT',messageId:id,delta:text})]:[]),event({type:'TEXT_MESSAGE_END',messageId:id})]
}

// Native visible chunks remain visible after stop/failure. A completed response
// closes the same message instead of duplicating its already published prefix.
export class TextProjection {
  #open:{id:string;text:string}|undefined
  count=0
  write(id:string,delta:string):Json[]{
    if(!delta)return []
    const events:Json[]=[]
    if(!this.#open){this.#open={id,text:''};this.count++;events.push(event({type:'TEXT_MESSAGE_START',messageId:id,role:'assistant'}))}
    this.#open.text+=delta
    events.push(event({type:'TEXT_MESSAGE_CONTENT',messageId:this.#open.id,delta}))
    return events
  }
  complete(id:string,content:Json):Json[]{
    if(this.#open && typeof content==='string' && content.startsWith(this.#open.text))return [...this.write(id,content.slice(this.#open.text.length)),...this.close()]
    const previous=this.close();this.count++
    return [...previous,...textEvents(id,content)]
  }
  close():Json[]{
    if(!this.#open)return []
    const {id}=this.#open;this.#open=undefined
    return [event({type:'TEXT_MESSAGE_END',messageId:id})]
  }
}
