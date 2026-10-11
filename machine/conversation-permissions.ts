import type {State, StateCondition} from './history/state.ts'
import type {ExecutionView, executionStatus} from './control/execution.ts'
import {retainedExports} from './installations.ts'
import {address, type Json} from './memory/value.ts'
import {isReference, reference} from './memory/memory.ts'

type Context = Readonly<{state: State | undefined; installations(): Parameters<typeof retainedExports>[0];
  latest(instanceId: string): ExecutionView & {status: ReturnType<typeof executionStatus>}; origin(executionId: string): Json | undefined}>

// Conversation-scoped permission intent, independent of transport and UI.
// Preparations own exact grants; this State selection chooses the next segment.
export class ConversationPermissions {
  static readonly namespace = 'machine.agent-settings'
  readonly #context: Context
  constructor(context: Context) {this.#context = {state: context.state, installations: context.installations.bind(context),
    latest: context.latest.bind(context), origin: context.origin.bind(context)}}

  async read(instanceId: string) {
    const context = this.#context
    const previous = context.latest(instanceId), origin = context.origin(previous.id), installations = context.installations()
    const applied = retainedExports(installations, {...previous, ...(origin === undefined ? {} : {origin})})[0]?.prepared
    if (!applied || !context.state) throw new Error('Conversation settings require an exact retained preparation')
    const selection = await context.state.get(ConversationPermissions.namespace, instanceId)
    if (selection.version && !isReference(selection.value)) throw new Error('Invalid retained conversation settings')
    const root = isReference(selection.value) ? selection.value.$ref : applied.root
    let desired = installations.find(item => item.root === root)
    if (!desired) throw new Error('Selected conversation preparation is unavailable')
    // An explicit source update supersedes the older program's permission
    // selection. Reconciliation must never restore that older authored source.
    if (address(desired.installation.package ?? null) !== address(applied.installation.package ?? null)
      || address(desired.installation.composition) !== address(applied.installation.composition)) desired = applied
    return {previous, applied, desired, selection}
  }

  async select(instanceId: string, version: number, preparation: string, signal: AbortSignal | undefined, conditions: readonly StateCondition[]) {
    const state = this.#context.state
    if (!state) throw new Error('Conversation settings require persistent State')
    return state.set(ConversationPermissions.namespace, instanceId, version, reference(preparation), signal, conditions)
  }

  async admission(instanceId: string): Promise<{conditions: readonly StateCondition[]; refusal?: string}> {
    const state = this.#context.state
    if (!state) return {conditions: []}
    const selection = await state.get(ConversationPermissions.namespace, instanceId)
    const conditions = [{namespace: ConversationPermissions.namespace, key: instanceId, version: selection.version}]
    if (!selection.version) return {conditions}
    const {applied, desired} = await this.read(instanceId)
    return {conditions, ...(desired.root === applied.root ? {} : {
      refusal: 'Conversation settings are pending; wait for the current response before sending another message',
    })}
  }
}
