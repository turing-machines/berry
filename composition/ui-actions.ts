import type {InterfaceAction} from '../machine/interfaces.ts'
import {invoke} from '../machine/control/invoke.ts'
import type {Machine} from '../machine/machine.ts'
import {targetOf, type Binding} from '../machine/control/step.ts'
import type {Target} from '../machine/control/call.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {UIRefusal, type UIAction, type Interaction, type Publication} from '../machine/ui/surfaces.ts'
import {InstanceInputRefusal} from '../machine/control/control.ts'
import type {Message} from '../machine/ports/port.ts'
import type {Limits} from '../machine/control/limits.ts'
import {InvocationAccess} from '../machine/invocation-authority.ts'
import {exportGrant} from '../machine/installations.ts'

export type ToolAction = Readonly<{name: string; tool: string; uses: number; limits: UIAction['limits']; access?: UIAction['access']}>

// Invoking an already granted Tool needs bounded work, not a new agent bundle.
// The fixed Step only proposes that exact call. Control owns its effects,
// recording, limits and cancellation just as for any other invocation.
export class UIActions {
  readonly binding: Binding
  readonly #machine: Machine

  constructor(machine: Machine) {
    this.#machine = machine
    this.binding = {id:"machine.ui.call",version:'ui-action-v2',definition:{name:"machine.ui.call",visibility:'contextual',description:'Invoke the exact capability retained by a UI publication.',input:{},output:{}},
      step:input=>{
        const {target,value}=input.input as {target: Target; value: Json}
        if (input.state === null) {
          const available=machine.hasTarget(target)
          if (!available || target.kind!=='tool') {
            return {state:null,consume:[],calls:[],result:{status:'failed',content:'UI action capability is unavailable or changed'}}
          }
        }
        return invoke(input,{target,args:value})
      }}
  }

  bind(action: ToolAction, grants: readonly string[], memory: Memory, captured = this.#machine.targets): UIAction {
    if (action.limits.calls < 1 || action.limits.steps < 2) throw new UIRefusal('A UI Tool action needs at least one call and two steps (dispatch and completion)')
    const runner=this.#machine.targets.find(target=>target.id===this.binding.id)
    if (!runner || address(runner)!==address(targetOf(this.binding))) throw new UIRefusal('UI Tool action execution is not configured')
    const targets=captured.filter(target=>target.kind==='tool' && grants.includes(target.id)
      && (target.id===action.tool || target.definition.name===action.tool))
    if (targets.length!==1) throw new UIRefusal('UI action must name one already granted Tool: '+action.tool)
    const target=targets[0]!
    if (!this.#machine.hasTarget(target)) throw new UIRefusal('UI action capability is unavailable or changed: '+action.tool)
    return {name:action.name,root:reference(memory.put(target as Json)),target:this.binding.id,
      permissions:[target.id],definition:target.definition,uses:action.uses,limits:action.limits,
      ...(action.access ? {access:action.access} : {})}
  }

  // The publication points into accepted History, which owns the ceiling.
  // A stable conversation ID or the currently selected agent is not authority.
  async sendInput(publication: Pick<Publication, 'instanceId' | 'inputExecutionId'>, message: Message, limits: Limits, signal?: AbortSignal) {
    const {instanceId} = publication
    if (!instanceId) throw new UIRefusal('This UI action has no attached instance')
    const executionId = publication.inputExecutionId ?? instanceId
    if (this.#machine.queries.first(executionId) !== instanceId) throw new UIRefusal('UI input authority belongs to another instance')
    const captured = this.#machine.inspect(executionId)
    if (captured.parentCallId !== null || !captured.target.port?.input) throw new UIRefusal('UI input authority requires its publishing root')
    try {
      return await this.#machine.sendInstance(instanceId, message, limits, signal, {permissions: captured.permissions, conditions: []})
    } catch (error) {
      if (error instanceof InstanceInputRefusal) throw new UIRefusal(error.message)
      throw error
    }
  }

  async start(interaction: Interaction, action: UIAction): Promise<string> {
    const existing=this.#machine.queries.request(interaction.id)
    if (existing) return existing
    if (interaction.target!==this.binding.id) {
      return this.#machine.start(interaction.target,interaction.input,interaction.permissions,interaction.limits,interaction.id)
    }
    const target=await this.#machine.value(action.root.$ref) as Target
    const available=this.#machine.hasTarget(target)
    if (!available || target.kind!=='tool'
      || address(action.permissions)!==address([target.id]) || address(action.definition)!==address(target.definition)) {
      throw new UIRefusal('UI action capability is unavailable or changed')
    }
    return this.#machine.start(this.binding.id,{target:target as Json,value:interaction.input},
      interaction.permissions,interaction.limits,interaction.id)
  }
}

// Resolve only through the exact prepared root; reachability is not authority.
export function bindInterfaceActions(machine: Machine, root: string, actions: readonly InterfaceAction[], grants: readonly string[]): readonly UIAction[] {
  const access = new InvocationAccess(machine)
  return actions.map(item => {
    access.check(root, item.entry, grants)
    const prepared = machine.installations.find(item => item.root === root)!, installation = prepared.installation
    const entry = installation.exports.find(entry => entry.name === item.entry)
    if (!entry || entry.conversation) throw new Error('UI action requires a finite prepared export')
    const target = installation.bindings.find(binding => binding.id === entry.target)!
    return {name: item.name, root: reference(root), target: entry.target, permissions: exportGrant(prepared, entry, machine.targets, grants), definition: target.definition, limits: item.limits, uses: item.uses, ...(item.access ? {access: item.access} : {})}
  })
}
