import type {Machine} from '../machine/machine.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {Target} from '../machine/control/call.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {UIRefusal, type UIAction, type Interaction} from '../machine/ui/surfaces.ts'

export type ToolAction = Readonly<{name: string; tool: string; uses: number; limits: UIAction['limits']; access?: UIAction['access']}>

// Invoking an already granted Tool needs bounded work, not a new agent bundle.
// The fixed Step only proposes that exact call. Control owns its effects,
// recording, limits and cancellation just as for any other invocation.
export class UIActions {
  readonly binding: Binding
  readonly #machine: Machine

  constructor(machine: Machine) {
    this.#machine = machine
    this.binding = {id:'ui_action',version:'ui-action-v1',definition:{name:'ui_action',description:'Invoke the exact capability retained by a UI publication.',input:{},output:{}},
      step:({input,state,results})=>{
        if (state === null) {
          const {target,value}=input as {target: Target; value: Json}
          const current=machine.targets.find(item=>item.id===target.id)
          if (!current || address(current)!==address(target) || target.kind!=='tool') {
            return {state:null,consume:[],calls:[],result:{status:'failed',content:'UI action capability is unavailable or changed'}}
          }
          return {state:true,consume:[],calls:[{target:target.id,args:value}]}
        }
        const result=results[0]
        return {state,consume:results.map(item=>item.id),calls:[],...(result ? {result:result.outcome} : {})}
      }}
  }

  bind(action: ToolAction, grants: readonly string[], memory: Memory): UIAction {
    const runner=this.#machine.targets.find(target=>target.id===this.binding.id)
    if (!runner || address(runner)!==address(targetOf(this.binding))) throw new UIRefusal('UI Tool action execution is not configured')
    const targets=this.#machine.targets.filter(target=>target.kind==='tool' && grants.includes(target.id)
      && (target.id===action.tool || target.definition.name===action.tool))
    if (targets.length!==1) throw new UIRefusal('UI action must name one already granted Tool: '+action.tool)
    const target=targets[0]!
    return {name:action.name,root:reference(memory.put(target as Json)),target:this.binding.id,
      permissions:[target.id],definition:target.definition,uses:action.uses,limits:action.limits,
      ...(action.access ? {access:action.access} : {})}
  }

  async start(interaction: Interaction, action: UIAction): Promise<string> {
    const existing=this.#machine.queries.request(interaction.id)
    if (existing) return existing
    if (interaction.target!==this.binding.id) {
      return this.#machine.start(interaction.target,interaction.input,interaction.permissions,interaction.limits,interaction.id)
    }
    const target=await this.#machine.value(action.root.$ref) as Target
    const current=this.#machine.targets.find(item=>item.id===target.id)
    if (!current || address(current)!==address(target) || target.kind!=='tool'
      || address(action.permissions)!==address([target.id]) || address(action.definition)!==address(target.definition)) {
      throw new UIRefusal('UI action capability is unavailable or changed')
    }
    return this.#machine.start(this.binding.id,{target:target as Json,value:interaction.input},
      interaction.permissions,interaction.limits,interaction.id)
  }
}
