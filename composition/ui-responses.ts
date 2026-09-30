import type {Machine} from '../machine/machine.ts'
import type {Target} from '../machine/control/call.ts'
import {address} from '../machine/memory/value.ts'
import {readGeneration} from '../machine/models/generation.ts'
import {UIRefusal} from '../machine/ui/surfaces.ts'
import {isObject} from '../utils/object.ts'
import {ModelRoutine} from '../native/model.ts'

export type ResponseSource=Readonly<{executionId:string;recordId:string}>
type OutputRecord=Awaited<ReturnType<Machine['read']>>['records'][number]

// Projects an exact admitted native response, following only recorded output
// connections. Client selection, supplied text and the latest grants confer no
// authority. This adapter owns native output interpretation, not Control.
export class UIResponses {
  readonly machine:Machine
  readonly capability:Target
  constructor(machine:Machine,capability:Target){this.machine=machine;this.capability=capability}

  async read(source:ResponseSource) {
    const {executionId,record}=await this.#origin(source)
    let callId:string,complete=false,text=''
    if(isObject(record.content) && record.content.type==='response.completed' && isObject(record.content.response)
      && typeof record.content.response.id==='string' && typeof record.content.response.content==='string'){
      callId=record.content.response.id;text=record.content.response.content;complete=true
    }else{
      // The origin of a streamed fragment is a connected model Tool port.
      callId=executionId
      const caller=await this.machine.queries.atCall(callId)
      for(const item of await this.#records(callId))if(item.direction==='output' && item.kind==='message' && typeof item.content==='string')text+=item.content
      if(!caller.calls.some(call=>call.id===callId && call.output))throw new UIRefusal('UI response has no connected generation output')
    }
    const accepted=await this.machine.queries.atCall(callId)
    const caller=this.machine.inspect(accepted.id),call=caller.calls.find(item=>item.id===callId)
    if(!call?.dispatched || call.target?.kind!=='tool' || complete && caller.id!==executionId)throw new UIRefusal('UI response is outside its recorded producer')
    const saved=accepted.state ? await this.machine.value(accepted.state) : null
    const target=accepted.position?.target ?? accepted.target
    const permissions=accepted.position?.permissions ?? accepted.permissions
    const generation=ModelRoutine.generation(saved,target)
    const capability=generation.tools.find(item=>item.kind==='tool' && item.id===this.capability.id)
    if(call.target.id!==generation.connection || !capability || !permissions.includes(this.capability.id))throw new UIRefusal('This response has no matching installed UI output contract')
    const available=address(capability)===address(this.capability)
    if(!complete && call.outcome?.status==='completed' && caller.outcome?.status==='completed' && caller.calls.at(-1)?.id===callId){
      const response=readGeneration(call.outcome.content)
      if(caller.outcome.content===response.text){text=response.text;complete=true}
    }
    if(complete){
      if(call.outcome?.status!=='completed')throw new UIRefusal('UI generation has no successful durable outcome')
      const response=readGeneration(call.outcome.content)
      if(!['completed','tool_calls'].includes(response.status) || response.error || response.text!==text)throw new UIRefusal('UI response differs from its accepted generation')
    }
    return {text,complete,available,owner:this.machine.queries.first(caller.rootId),id:`response:${callId}`,permissions,
      targets:generation.tools}
  }

  async #records(id:string) {
    const records:OutputRecord[]=[]
    let cursor=0,bytes=0
    for(let page=0;page<128;page++){
      const value=await this.machine.read(id,cursor,128)
      for(const record of value.records){bytes+=Buffer.byteLength(JSON.stringify(record.content));if(bytes>16777216)throw new UIRefusal('UI output lookup exceeds 16 MiB');records.push(record)}
      if(!value.more)return records
      if(value.cursor<=cursor)break
      cursor=value.cursor
    }
    throw new UIRefusal('UI output lookup exceeds its record allowance')
  }

  async #origin(source:ResponseSource) {
    let id=source.executionId,recordId=source.recordId,executionPort=true
    for(let depth=0;depth<32;depth++){
      const record=(await this.#records(id)).find(item=>item.id===recordId && item.direction==='output' && item.kind==='message')
      if(!record)throw new UIRefusal('Unknown recorded UI output')
      if(!executionPort)return {executionId:id,record}
      const match=/^(.+)\/output\/(\d+)$/.exec(record.id)
      if(!match)return {executionId:id,record}
      const execution=this.machine.inspect(id),port=match[1]!
      const call=execution.calls.find(call=>call.output && (call.id===port || call.childId===port))
      if(!call)throw new UIRefusal('UI output connection is unavailable')
      const original=(await this.#records(port)).find(item=>item.sequence===Number(match[2]) && item.direction==='output' && item.kind==='message')
      if(!original || address(original.content)!==address(record.content))throw new UIRefusal('UI forwarded output does not match its source')
      id=port;recordId=original.id;executionPort=call.childId===port
    }
    throw new UIRefusal('UI output forwarding depth exceeds 32')
  }
}
