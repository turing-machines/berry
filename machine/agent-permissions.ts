import type {State, StateCondition} from './history/state.ts'
import type {ExecutionView, executionStatus} from './control/execution.ts'
import {retainedExports} from './installations.ts'
import {address, type Json} from './memory/value.ts'
import {isReference} from './memory/memory.ts'
import {isObject} from '../utils/object.ts'

type Context = Readonly<{state: State | undefined; installations(): Parameters<typeof retainedExports>[0];
  latest(instanceId: string): ExecutionView & {status: ReturnType<typeof executionStatus>}; origin(executionId: string): Json | undefined}>

// The installed agent's selection owns grants for every instance. Retained
// preparations and accepted calls remain immutable; a continuation captures the
// current grants with that instance's original authored source and connections.
export class AgentPermissions {
  static readonly namespace = 'selected.installations'
  readonly #context: Context
  constructor(context: Context) {this.#context = context}

  async read(instanceId: string) {
    const context = this.#context
    const previous = context.latest(instanceId), origin = context.origin(previous.id), installations = context.installations()
    const applied = retainedExports(installations, {...previous, ...(origin === undefined ? {} : {origin})})[0]?.prepared
    if (!applied || !context.state || !isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string')
      throw new Error('Agent access requires an exact retained agent preparation')
    const selected = await context.state.get(AgentPermissions.namespace, origin.selection)
    const preparation = isObject(selected.value) ? selected.value.preparation ?? null : null
    const root = isReference(preparation) ? preparation.$ref : undefined
    const desired = installations.find(item => item.root === root)
    if (!desired || !Object.hasOwn(desired.agents, origin.agent)) throw new Error('Selected agent preparation is unavailable')
    const selection = {id: origin.selection, version: selected.version}
    const pending = address(applied.installation.permissions) !== address(desired.installation.permissions)
    return {previous, applied, desired, selection, pending}
  }

  async admission(instanceId: string): Promise<{conditions: readonly StateCondition[]; refusal?: string}> {
    const context = this.#context, origin = context.origin(context.latest(instanceId).id)
    if (!context.state || !isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') return {conditions: []}
    const {selection, pending} = await this.read(instanceId)
    return {conditions: [{namespace: AgentPermissions.namespace, key: selection.id, version: selection.version}],
      ...(pending ? {refusal: 'Agent access is pending; wait for the current response before sending another message'} : {})}
  }
}
