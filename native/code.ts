import type {Binding, Step, StepHandler, StepInput} from '../machine/control/step.ts'
import type {Call, Outcome} from '../machine/control/call.ts'
import {immutable, type Json} from '../machine/memory/value.ts'
import {isReference, type Reference} from '../machine/memory/memory.ts'
import type {CodeRoutineDefinition} from './definition.ts'
import {hasKeys, isObject} from '../utils/object.ts'

type Saved = Readonly<{implementation: 'code-conversation-v1'; replay: Json; previous?: Reference;
  results?: StepInput['results']; notifications?: NonNullable<StepInput['notifications']>}>
type Previous = Readonly<{previous?: Reference; calls: readonly Call[]; background: readonly Call[]}>

// Native owns continuation of a declared conversation. The guest still receives
// the same pure code contract. Prior accepted calls are replay operands, never
// new Control requests, effects or authority for the resumed invocation.
export class CodeRoutine {
  readonly binding: Binding
  readonly permissions: readonly string[]
  constructor(source: CodeRoutineDefinition, compiled: StepHandler, id: string, version: string, permissions: readonly string[],
    transfer?: (input: Json | undefined, output: Json) => Step['next']) {
    this.permissions = Object.freeze([...permissions])
    const conversation = source.conversation === true
    this.binding = Object.freeze({id, version, definition: source.definition,
      ...(source.port ? {port: source.port} : {}),
      ...(conversation ? {sourceUpdates: 'fresh' as const, resume: async (input: StepInput & {outcome: Outcome}): Promise<Json> => {
        if (!input.memory) throw new Error('Code continuation requires retained Content')
        // An explicitly reviewed fresh program receives no predecessor replay
        // operands. Its previous calls and messages remain in Control/History.
        if (input.state === null) return {implementation: 'code-conversation-v1', replay: null}
        const saved = this.#saved(input.state)
        // A missing result cannot be invented by continuation. Control owns
        // cancellation/reconciliation of the original calls before this point.
        if ([...input.calls, ...input.background ?? []].some(call => !call.outcome))
          throw new Error('Code continuation requires the original call outcomes; reconcile unfinished work first')
        const previous = input.memory.put({...(saved.previous ? {previous: saved.previous} : {}),
          calls: input.calls, background: input.background ?? []} as Json)
        return {implementation: 'code-conversation-v1', replay: saved.replay, previous,
          results: [...saved.results ?? [], ...input.results], notifications: [...saved.notifications ?? [], ...input.notifications ?? []]} as Json
      }} : {}),
      step: async (input: StepInput) => {
        const saved = conversation ? this.#saved(input.state) : undefined
        const prior = saved ? await this.#previous(saved.previous, input) : undefined
        const replayInput = saved ? {...input, state: saved.replay,
          calls: [...prior!.calls, ...input.calls], background: [...prior!.background, ...input.background ?? []],
          results: [...saved.results ?? [], ...input.results], notifications: [...saved.notifications ?? [], ...input.notifications ?? []]} : input
        const step = await compiled(replayInput)
        if (!step || !Array.isArray(step.calls)) throw new Error('Invalid JavaScript adapter proposal: calls must be an array')
        const next = transfer && step.result?.status === 'completed' ? transfer(input.input, step.result.content) : undefined
        const carried = new Set([...saved?.results ?? [], ...saved?.notifications ?? []].map(item => item.id))
        return {...step, ...(next ? {next} : {}),
          ...(saved ? {consume: step.consume.filter(id => !carried.has(id)),
            state: {implementation: 'code-conversation-v1', replay: step.state,
              ...(saved.previous ? {previous: saved.previous} : {})} as Json} : {})}
      },
    })
  }

  #saved(state: Json): Saved {
    if (state === null) return {implementation: 'code-conversation-v1', replay: null}
    if (!isObject(state) || !hasKeys(state, ['implementation', 'replay'], ['previous', 'results', 'notifications'])
      || state.implementation !== 'code-conversation-v1' || state.previous !== undefined && !isReference(state.previous)
      || state.results !== undefined && !Array.isArray(state.results)
      || state.notifications !== undefined && !Array.isArray(state.notifications)) throw new Error('Invalid retained code conversation')
    return state as Saved
  }

  async #previous(reference: Reference | undefined, input: StepInput) {
    const frames: Previous[] = [], seen = new Set<string>()
    while (reference) {
      if (!input.memory || seen.has(reference.$ref)) throw new Error('Invalid code continuation closure')
      seen.add(reference.$ref)
      const value = await input.memory.get(reference.$ref)
      if (!isObject(value) || !hasKeys(value, ['calls', 'background'], ['previous'])
        || !Array.isArray(value.calls) || !Array.isArray(value.background)
        || value.previous !== undefined && !isReference(value.previous)) throw new Error('Invalid code continuation frame')
      frames.push(value as Previous); reference = (value as Previous).previous
    }
    frames.reverse()
    return immutable({calls: frames.flatMap(frame => frame.calls), background: frames.flatMap(frame => frame.background)})
  }
}
