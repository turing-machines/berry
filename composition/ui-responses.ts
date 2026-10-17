import type {Machine} from '../machine/machine.ts'
import type {Target} from '../machine/control/call.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {readGeneration} from '../machine/models/generation.ts'
import {UIRefusal, type Publication} from '../machine/ui/surfaces.ts'
import {hasKeys, isObject} from '../utils/object.ts'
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
  readonly #published:(owner:string,requestId:string)=>Promise<Publication|undefined>
  constructor(machine:Machine,capabilities:Target|readonly Target[],published:(owner:string,requestId:string)=>Promise<Publication|undefined>=async()=>undefined){
    this.machine=machine;this.capabilities=Array.isArray(capabilities)?capabilities:[capabilities as Target];this.#published=published
  }

  async read(source:ResponseSource) {
    const {executionId,record}=await recordedOutput(this.machine, source, message => new UIRefusal(message))
    if(isObject(record.content) && hasKeys(record.content,['type','callId','publication']) && record.content.type==='ui.presentation'
      && typeof record.content.callId==='string') return this.#presentation(executionId,record.content.callId,record.content.publication!)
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
    const capability=generation.tools.find(item=>item.kind==='tool' && item.id==="machine.ui.publish")
    if(call.target.id!==generation.connection || !capability || !permissions.includes("machine.ui.publish"))throw new UIRefusal('This response has no matching installed UI output contract')
    const available=this.capabilities.some(item=>address(capability)===address(item))
    if(!complete && call.outcome?.status==='completed' && caller.outcome?.status==='completed' && caller.calls.at(-1)?.id===callId){
      const response=readGeneration((await this.machine.outcome(call.outcome)).content)
      if((await this.machine.outcome(caller.outcome)).content===response.text){text=response.text;complete=true}
    }
    if(complete){
      if(call.outcome?.status!=='completed')throw new UIRefusal('UI generation has no successful durable outcome')
      const response=readGeneration((await this.machine.outcome(call.outcome)).content)
      if(!['completed','tool_calls'].includes(response.status) || response.error || response.text!==text)throw new UIRefusal('UI response differs from its accepted generation')
    }
    return {text,complete,available,capability,owner:this.machine.queries.first(caller.rootId),inputExecutionId:caller.rootId,id:`response:${callId}`,permissions,
      targets:generation.tools,presentation:undefined}
  }

  async #presentation(executionId:string,callId:string,publication:Json) {
    const accepted=await this.machine.queries.atCall(callId)
    if(accepted.id!==executionId)throw new UIRefusal('Presentation is outside its recorded caller')
    const call=this.machine.inspect(executionId).calls.find(item=>item.id===callId)
    if(!call?.target || call.rejected)throw new UIRefusal('Presentation requires an admitted call')
    // Its first publication passed the checks below and is the record of what
    // it showed. A later program cannot describe the original state again.
    const shown=await this.#published(this.machine.queries.first(accepted.rootId),`presentation:${callId}`)
    if(shown)return {shown:{surface:shown.surface,revision:shown.revision}}
    const state=await this.machine.describeState(accepted)
    const ui=isObject(state) && isObject(state.ui)?state.ui:undefined
    if(!ui || !Array.isArray(ui.targets) || !ui.targets.some(target=>address(target)===address(call.target))
      || !isObject(ui.capability) || ui.capability.kind!=='tool' || ui.capability.id!=="machine.ui.publish")throw new UIRefusal('Presentation has no captured producer contract')
    const capability=ui.capability as Target
    const permissions=executionPermissions(accepted)
    if(!capability || !permissions.includes(capability.id))throw new UIRefusal('Presentation has no captured UI grant')
    if(!isObject(publication) || !hasKeys(publication,['format','document','title','fallback']) || typeof publication.format!=='string'
      || typeof publication.title!=='string' || typeof publication.fallback!=='string')throw new UIRefusal('Invalid declared publication')
    return {text:'',complete:true,available:this.capabilities.some(item=>address(item)===address(capability)),capability,
      owner:this.machine.queries.first(accepted.rootId),inputExecutionId:accepted.rootId,id:`presentation:${callId}`,permissions,targets:[] as Target[],
      presentation:publication as {format:string;document:Json;title:string;fallback:string}}
  }

}
