import type {State, StateCondition} from './history/state.ts'
import type {ExecutionView, executionStatus} from './control/execution.ts'
import type {retainedExports} from './installations.ts'
import type {Json} from './memory/value.ts'
import {isReference} from './memory/memory.ts'
import {isObject} from '../utils/object.ts'

type Context = Readonly<{state: State | undefined; installations(): Parameters<typeof retainedExports>[0];
  latest(instanceId: string): ExecutionView & {status: ReturnType<typeof executionStatus>}; origin(executionId: string): Json | undefined}>

// The installed agent's selection owns the program and grants of every
// instance. Retained preparations and accepted calls remain immutable; each
// continuation captures the selection's current preparation and grants.
export class AgentPermissions {
  static readonly namespace = 'selected.installations'
  readonly #context: Context
  constructor(context: Context) {this.#context = context}

  async read(instanceId: string) {
    const context = this.#context
    const previous = context.latest(instanceId), origin = context.origin(previous.id), installations = context.installations()
    if (!context.state || !isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string')
      throw new Error('Agent access requires a retained public agent identity')
    const selected = await context.state.get(AgentPermissions.namespace, origin.selection)
    const preparation = isObject(selected.value) ? selected.value.preparation ?? null : null
    const root = isReference(preparation) ? preparation.$ref : undefined
    const desired = installations.find(item => item.root === root)
    if (!desired || !Object.hasOwn(desired.agents, origin.agent)) throw new Error('Selected agent preparation is unavailable')
    return {previous, desired, agent: origin.agent, selection: {id: origin.selection, version: selected.version}}
  }

  // New input joins the current segment; a pending preparation applies at the
  // next idle boundary. The selection version guards the admission transaction.
  async admission(instanceId: string): Promise<{conditions: readonly StateCondition[]; refusal?: string}> {
    const context = this.#context, origin = context.origin(context.latest(instanceId).id)
    if (!context.state || !isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') return {conditions: []}
    const {selection} = await this.read(instanceId)
    return {conditions: [{namespace: AgentPermissions.namespace, key: selection.id, version: selection.version}]}
  }

  async opening(origin: Json | undefined, permissions: readonly string[]): Promise<{conditions: readonly StateCondition[]; refusal?: string}> {
    if (!isObject(origin) || typeof origin.selection !== 'string' || typeof origin.agent !== 'string') return {conditions: []}
    const {state} = this.#context
    if (!state || !isReference(origin.preparation as Json)) throw new Error('Agent opening requires its retained preparation and selection')
    const installations = this.#context.installations()
    const prepared = installations.find(item => item.root === (origin.preparation as {$ref: string}).$ref)
    const selected = await state.get(AgentPermissions.namespace, origin.selection)
    const reference = isObject(selected.value) ? selected.value.preparation : undefined
    const desired = isReference(reference as Json) ? installations.find(item => item.root === (reference as {$ref: string}).$ref) : undefined
    const conditions = [{namespace: AgentPermissions.namespace, key: origin.selection, version: selected.version}]
    if (!prepared || !desired || !Object.hasOwn(desired.agents, origin.agent))
      return {conditions, refusal: 'Selected agent preparation is unavailable'}
    // The exact accepted source stays pinned. Current installed-agent grants
    // may stop future openings, but never lend new authority to an older one.
    const denied = prepared.installation.permissions.find(id => permissions.includes(id) && !desired.installation.permissions.includes(id))
    return {conditions, ...(denied === undefined ? {} : {refusal: 'Agent access no longer permits: ' + denied})}
  }
}
