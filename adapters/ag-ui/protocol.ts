import {RunAgentInputSchema, EventSchema} from '@ag-ui/core/schemas'
import {capture, encode, type Value} from '../../runtime/memory/value.ts'
import {isObject} from '../../utils/object.ts'

// The full protocol input is retained as the routine argument. Client state,
// context and tool declarations are data; none become runtime authority.
export function runInput(value:Value) {
  const held=capture(value, 1048576)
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
export function event(value:Value):Value {
  const checked=EventSchema.safeParse(value)
  if(!checked.success)throw Error('Invalid AG-UI output: '+checked.error.message.slice(0,1024))
  return capture(value, 1048576)
}
export function textEvents(id:string,content:Value,role:'user'|'assistant'='assistant'):Value[] {
  const text=typeof content==='string'?content:encode(content)
  return [{type:'TEXT_MESSAGE_START',messageId:id,role},
    ...(text ? [{type:'TEXT_MESSAGE_CONTENT',messageId:id,delta:text}]:[]),{type:'TEXT_MESSAGE_END',messageId:id}]
}
