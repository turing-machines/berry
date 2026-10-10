import type {Machine} from '../machine/machine.ts'
import type {Target} from '../machine/control/call.ts'
import {address} from '../machine/memory/value.ts'
import {readGeneration} from '../machine/models/generation.ts'
import {UIRefusal} from '../machine/ui/surfaces.ts'
import {isObject} from '../utils/object.ts'
import {readModelGeneration} from '../machine/models/state.ts'
import {recordedOutput, outputRecords} from './recorded-output.ts'
import {executionPermissions} from '../machine/control/execution.ts'

export type ResponseSource=Readonly<{executionId:string;recordId:string}>

// Projects an exact admitted model response, following only recorded output
// connections. Client selection, supplied text and the latest grants confer no
// authority. The bound producer describes its state; Control never interprets it.
export class UIResponses {
  readonly machine:Machine
  readonly capabilities:readonly Target[]
  constructor(machine:Machine,capabilities:Target|readonly Target[]){this.machine=machine;this.capabilities=Array.isArray(capabilities)?capabilities:[capabilities as Target]}

  async read(source:ResponseSource) {
    const {executionId,record}=await recordedOutput(this.machine, source, message => new UIRefusal(message))
    let callId:string,complete=false,text=''
    if(isObject(record.content) && record.content.type==='response.completed' && isObject(record.content.response)
      && typeof record.content.response.id==='string' && typeof record.content.response.content==='string'){
      callId=record.content.response.id;text=record.content.response.content;complete=true
    }else{
      // The origin of a streamed fragment is a connected model Tool port.
      callId=executionId
      const caller=await this.machine.queries.atCall(callId)
      for(const item of await outputRecords(this.machine, callId, message => new UIRefusal(message)))if(item.direction==='output' && item.kind==='message' && typeof item.content==='string')text+=item.content
      if(!caller.calls.some(call=>call.id===callId && call.output))throw new UIRefusal('UI response has no connected generation output')
    }
    const accepted=await this.machine.queries.atCall(callId)
    const caller=this.machine.inspect(accepted.id),call=caller.calls.find(item=>item.id===callId)
    if(!call?.dispatched || call.target?.kind!=='tool' || complete && caller.id!==executionId)throw new UIRefusal('UI response is outside its recorded producer')
    const permissions=executionPermissions(accepted)
    const generation=readModelGeneration(await this.machine.describeState(accepted))
    const capability=generation.tools.find(item=>item.kind==='tool' && item.id==='show_ui')
    if(call.target.id!==generation.connection || !capability || !permissions.includes('show_ui'))throw new UIRefusal('This response has no matching installed UI output contract')
    const available=this.capabilities.some(item=>address(capability)===address(item))
    if(!complete && call.outcome?.status==='completed' && caller.outcome?.status==='completed' && caller.calls.at(-1)?.id===callId){
      const response=readGeneration(call.outcome.content)
      if(caller.outcome.content===response.text){text=response.text;complete=true}
    }
    if(complete){
      if(call.outcome?.status!=='completed')throw new UIRefusal('UI generation has no successful durable outcome')
      const response=readGeneration(call.outcome.content)
      if(!['completed','tool_calls'].includes(response.status) || response.error || response.text!==text)throw new UIRefusal('UI response differs from its accepted generation')
    }
    return {text,complete,available,capability,owner:this.machine.queries.first(caller.rootId),id:`response:${callId}`,permissions,
      targets:generation.tools}
  }

}
