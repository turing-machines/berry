import { address, immutable, type Json } from '../machine/history/value.ts'
import { targetOf, type Binding, type Step, type StepInput } from '../machine/control/step.ts'
import { validateOutput } from '../machine/control/tool-definition.ts'
import type { Outcome, Target } from '../machine/control/call.ts'
import { ModelCatalog, type ModelConnection } from '../machine/models/catalog.ts'
import { readGeneration, type GenerationInput } from '../machine/models/generation.ts'
import { readClassification } from '../machine/models/classification.ts'
import type { RoutineDefinition } from './parse.ts'

type State = Readonly<{ phase: 'generation' | 'tools'; context: GenerationInput; source: RoutineDefinition; model: Json; settings: Json }>

export class Routine {
  readonly binding: Binding
  readonly permissions: readonly string[]
  readonly #source: RoutineDefinition
  readonly #model: ModelConnection & { settings: Readonly<Record<string, Json>> }
  readonly #tools: ReadonlyMap<string, Target>

  constructor(source: RoutineDefinition, catalog: ModelCatalog, bindings: readonly Binding[]) {
    this.#source = immutable(source)
    const available = new Map(bindings.map(binding => [binding.id, binding]))
    const selected = source.tools.map(id => {
      const binding = available.get(id)
      if (!binding) throw new Error(`Routine tool is unavailable: ${id}`)
      return immutable(targetOf(binding))
    })
    this.#tools = new Map(selected.map(target => [target.definition.name, target]))
    if (this.#tools.size !== selected.length) throw new Error('Offered tool names are ambiguous')
    this.#model = source.questions === undefined
      ? catalog.resolve(source.model, { operation: 'generation', tools: selected.length > 0, structured_output: source.definition.output !== undefined })
      : catalog.resolve(source.model, { operation: 'classification' })
    const descriptor = this.#model.descriptor
    this.permissions = Object.freeze([descriptor.connection, ...source.tools])
    this.binding = Object.freeze({ id: source.definition.name,
      version: address({ source, model: descriptor, settings: this.#model.settings, tools: selected, implementation: 'routine-v1' }),
      definition: this.#source.definition, step: (input: StepInput) => this.#step(input) })
  }

  #request(state: State, consume: readonly string[]): Step {
    if (!('generation' in this.#model)) throw new Error('Routine does not use generation')
    return { state: { ...state, phase: 'generation' }, consume,
      calls: [{ target: this.#model.descriptor.connection, args: this.#model.generation.prepare(state.context, this.#model.settings) }] }
  }

  #step({ state, input, results }: StepInput): Step {
    if ('classification' in this.#model) {
      const source = this.#source
      if (state === null) return { state: { source, model: this.#model.descriptor, settings: this.#model.settings }, consume: [],
        calls: [{ target: this.#model.descriptor.connection, args: this.#model.classification.prepare({
          state: { instructions: source.instructions, ...(input === undefined ? {} : { input }) }, questions: source.questions!,
        }, this.#model.settings) }] }
      if (results.length !== 1) throw new Error('Routine expects one pending classification')
      const received = results[0]!
      let outcome = received.outcome
      if (outcome.status === 'completed') {
        try {
          const content = readClassification(outcome.content, source.questions!).answers
          validateOutput(source.definition, content)
          outcome = { status: 'completed', content }
        } catch { outcome = { status: 'failed', content: 'Classification does not satisfy the routine output contract' } }
      }
      return { state, consume: [received.id], calls: [], result: outcome }
    }
    if (state === null) {
      const source = this.#source
      return this.#request({ phase: 'generation', source, model: this.#model.descriptor, settings: this.#model.settings,
        context: { instructions: source.instructions, ...(input === undefined ? {} : { input }),
          tools: [...this.#tools.values()].map(target => target.definition),
          ...(source.definition.output === undefined ? {} : { output: source.definition.output }), turns: [] } }, [])
    }
    const saved = state as State
    if (results.length !== 1) throw new Error('Routine expects one pending call')
    const received = results[0]!
    const consume = [received.id]
    const finish = (outcome: Outcome): Step => ({ state, consume, calls: [], result: outcome })
    if (saved.phase === 'generation') {
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const response = readGeneration(received.outcome.content)
      if (response.status !== 'tool_calls') {
        if (response.status !== 'completed') return finish({ status: 'failed', content: `Generation ${response.status}` })
        let value: Json = response.text
        try {
          if (this.#source.definition.output !== undefined) value = JSON.parse(response.text) as Json
          validateOutput(this.#source.definition, value)
        } catch { return finish({ status: 'failed', content: 'Model result does not satisfy the routine output schema' }) }
        return finish({ status: 'completed', content: value })
      }
      if (response.calls.some(call => !this.#tools.has(call.name))) return finish({ status: 'failed', content: 'Model requested a tool that was not offered' })
      const next: State = { ...saved, phase: 'tools', context: { ...saved.context,
        turns: [...saved.context.turns, { response, results: [] }] } }
      return this.#call(next, consume)
    }
    const turns = [...saved.context.turns]
    const last = turns.at(-1)!
    const call = last.response.calls[last.results.length]!
    turns[turns.length - 1] = { ...last, results: [...last.results, { id: call.id, outcome: received.outcome }] }
    const next: State = { ...saved, context: { ...saved.context, turns } }
    return last.results.length + 1 === last.response.calls.length ? this.#request(next, consume) : this.#call(next, consume)
  }

  #call(state: State, consume: readonly string[]): Step {
    const turn = state.context.turns.at(-1)!
    const call = turn.response.calls[turn.results.length]!
    const binding = this.#tools.get(call.name)!
    return { state, consume, calls: [{ target: binding.id, ...(call.args === undefined ? {} : { args: call.args }) }] }
  }
}
