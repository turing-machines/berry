import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Binding, Step, StepInput } from '../machine/control/step.ts'
import { validateOutput } from '../machine/control/tool-definition.ts'
import type { Call, Outcome, Target } from '../machine/control/call.ts'
import type { ModelConnection } from '../machine/models/catalog.ts'
import { readGeneration } from '../machine/models/generation.ts'
import { readClassification } from '../machine/models/classification.ts'
import { Context, type ContextState, type ContextTurn, type ContextSelection } from '../machine/context/context.ts'
import type { RoutineDefinition } from './parse.ts'
import { compactUntil, summaryInput } from './compaction.ts'
import type { Message } from '../machine/ports/port.ts'
import { contentTools, contentMessages, retainContent, type ContentBindings, type Dependency } from './content.ts'
import { modelRetry } from './retry.ts'
import type { Retry } from '../machine/models/error.ts'

export type ContextPolicy = Readonly<{ version: string; select: (context: Context) => ContextSelection }>

type State = Readonly<{ phase: 'generation' | 'tools' | 'summary' | 'waiting'; context: ContextState;
  pending: Omit<ContextTurn, 'results'> | null; composition: Json; summaryUntil: number | null; messages: readonly Message[];
  contextChanged?: true; retry?: Retry; budget?: StepInput['budget'] }>

function completedTurn(turn: Omit<ContextTurn, 'results'>, calls: readonly Call[]): ContextTurn | undefined {
  // Only executable proposals enter Control. Adapter rejections stay in the
  // recorded model response; merge them with admitted outcomes in request order.
  const start = calls.findIndex(call => call.id === turn.id) + 1
  const batch = calls.slice(start)
  if (start === 0 || batch.length !== turn.response.calls.filter(call => call.error === undefined).length) {
    throw new Error('Recorded tool batch does not match the model response')
  }
  if (batch.some(call => call.outcome === null)) return undefined
  let index = 0
  return { ...turn, results: turn.response.calls.map(call => ({ id: call.id, outcome: call.error === undefined
    ? batch[index++]!.outcome! : { status: 'failed', content: call.error } })) }
}

export class Routine {
  // Read only the context accepted with a native tool proposal. Later messages,
  // compaction and continuation cannot change this immutable snapshot.
  static context(state: Json, target: Target) {
    const saved = state as State | null
    const composition = saved?.composition as { implementation?: string; routines?: { source: RoutineDefinition }[] } | undefined
    if (!saved || saved.phase !== 'tools' || !saved.pending
      || composition?.implementation !== 'routine-v1' || address(saved.composition) !== target.version
      || !composition.routines?.some(node => node.source.definition.name === target.definition.name && node.source.model)) {
      throw new Error('Caller has no native model context')
    }
    const context = new Context(saved.context)
    const visible = (turn: Omit<ContextTurn, 'results'>) => ({ id: turn.id,
      ...(turn.messages ? { messages: turn.messages } : {}),
      response: { text: turn.response.text, calls: turn.response.calls } })
    return immutable({ turns: context.turns.map(turn => ({ ...visible(turn), results: turn.results })), pending: visible(saved.pending) })
  }

  readonly binding: Binding
  readonly permissions: readonly string[]
  readonly #content: ContentBindings | undefined
  readonly #source: RoutineDefinition
  readonly #model: ModelConnection & { settings: Readonly<Record<string, Json>> }
  readonly #tools: ReadonlyMap<string, Dependency>
  readonly #composition: Json
  readonly #context: ContextPolicy | undefined
  readonly #summary: Dependency | undefined

  constructor(source: RoutineDefinition, model: ModelConnection & { settings: Readonly<Record<string, Json>> },
    composition: Json, tools: readonly Dependency[], permissions: readonly string[], context?: ContextPolicy, summary?: Dependency,
    id = source.definition.name, content?: ContentBindings) {
    this.#source = immutable(source)
    this.#content = content
    this.#tools = new Map(tools.map(dependency => [dependency.name ?? dependency.target.definition.name, immutable(dependency)]))
    if (this.#tools.size !== tools.length) throw new Error('Offered tool names are ambiguous')
    this.#model = model
    this.#composition = immutable(composition)
    this.#context = context === undefined ? undefined : Object.freeze({ version: context.version, select: context.select })
    this.#summary = summary === undefined ? undefined : immutable(summary)
    this.permissions = Object.freeze([...permissions])
    this.binding = Object.freeze({ id,
      version: address(this.#composition),
      ...(source.port === undefined ? {} : { port: this.#source.port! }),
      ...(source.conversation ? { resume: (input: StepInput & { outcome: Outcome }) => this.#resume(input) } : {}),
      definition: this.#source.definition, step: (input: StepInput) => this.#step(input) })
  }

  #resume({ state, input, calls, messages, outcome }: StepInput & { outcome: Outcome }): State {
    const saved = state as State | null
    const changed = saved && address(saved.composition) !== address(this.#composition)
    if (changed) {
      const before = saved.composition as { implementation: string; routines: { source: RoutineDefinition }[] }
      const after = this.#composition as typeof before
      const previous = before?.routines?.find(node => node.source.definition.name === this.#source.definition.name)
      const current = after.routines.find(node => node.source.definition.name === this.#source.definition.name)!
      if (before.implementation !== after.implementation || !previous?.source.conversation
        || address(previous.source.definition) !== address(current.source.definition)) {
        throw new Error('Conversation state is incompatible with the configured routine')
      }
    }
    let context = new Context(saved?.context)
    if (saved?.pending) {
      const turn = completedTurn(saved.pending, calls)
      if (!turn) throw new Error('Terminated routine has an unfinished tool batch')
      context = context.append(turn)
      if (!changed && this.#content) context = retainContent(context, turn, this.#content, this.#offered(context))
    }
    const interrupted = [...(saved?.messages ?? []), ...messages]
    if (interrupted.length || saved && saved.phase !== 'waiting') {
      // Retain the interruption as input evidence, never as a fabricated model
      // answer or provider continuation. Only the next user message starts work.
      interrupted.push({ id: `interruption:${context.turns.length}:${interrupted.length}`, content: {
        outcome, notice: 'Previous work stopped. External effects may remain unresolved. Verify their state before acting; do not automatically repeat the interrupted request.',
      } })
    }
    if (changed && 'generation' in this.#model) {
      // Provider-specific opaque reasoning may be invalid under a changed prefix.
      // Check compilation before admitting an updated continuation, without IO.
      context = new Context({ turns: context.turns, selection: context.selection })
      this.#model.generation.prepare(context.compile({ instructions: this.#source.instructions,
        ...(input === undefined ? {} : { input }), messages: interrupted,
        tools: [...this.#offered(context)].map(([name, dependency]) => ({ ...dependency.target.definition, name })),
      }), this.#model.settings, true)
    }
    return { phase: 'waiting', composition: this.#composition, pending: null, summaryUntil: null,
      messages: interrupted, context: context.state,
      ...(saved?.contextChanged || changed || address(context.references) !== address(saved?.context.references ?? []) ? { contextChanged: true } : {}) }
  }

  #offered(context: Context): ReadonlyMap<string, Dependency> {
    const offered = new Map(this.#tools)
    for (const dependency of this.#content ? contentTools(context.references, this.#content, this.permissions) : []) {
      const name = dependency.name!
      if (offered.has(name) && address(offered.get(name)) !== address(dependency)) throw new Error('Loaded tool name conflicts with an offered interface')
      offered.set(name, dependency)
    }
    return offered
  }

  #request(state: State, consume: readonly string[], input: Json | undefined, messages: readonly Message[], budget: StepInput['budget']): Step {
    if (!('generation' in this.#model)) throw new Error('Routine does not use generation')
    if (state.pending !== null) throw new Error('Cannot compile context with pending tools')
    const before = new Context(state.context)
    let context = this.#context ? before.select(this.#context.select(before)) : before
    if (this.#source.compaction) {
      const end = compactUntil(context, this.#source.compaction)
      if (end > context.selection.start) {
        if (this.#summary) return { state: { ...state, phase: 'summary', summaryUntil: end }, consume,
          calls: [{ target: this.#summary.target.id, permissions: this.#summary.permissions,
            args: summaryInput(context, end, this.#source.instructions, input) }] }
        context = context.select({ start: end })
      }
    }
    return this.#generate(state, consume, input, context, messages, budget)
  }

  #generate(state: State, consume: readonly string[], input: Json | undefined, context: Context, messages: readonly Message[], budget: StepInput['budget'], retry?: Retry): Step {
    if (!('generation' in this.#model)) throw new Error('Routine does not use generation')
    const before = state.context.selection
    const { contextChanged, retry: previousRetry, ...current } = state
    const changed = !!contextChanged || context.selection.start !== before.start || context.selection.summary !== before.summary
    const source = this.#source
    const retained = [...state.messages, ...messages]
    // Runtime context is distinct from external messages. Retain the observation
    // with this generation so retries and later continuations keep its prefix.
    const observed = retry ? state.budget : budget
    const presented = [...(this.#content ? contentMessages(context, this.#content, this.permissions) : []), ...retained]
    const prepared = context.compile({ instructions: this.#source.instructions, ...(input === undefined ? {} : { input }),
      ...(observed === undefined ? {} : { budget: observed }),
      ...(presented.length ? { messages: presented } : {}),
      tools: [...this.#offered(context)].map(([name, dependency]) => ({ ...dependency.target.definition, name })),
      ...(source.definition.output === undefined ? {} : { output: source.definition.output }) })
    let args: Json
    try { args = this.#model.generation.prepare({ ...prepared, ...(retry ? { retry } : {}) }, this.#model.settings, changed) }
    catch (error) {
      return { state, consume, calls: [], result: { status: 'failed',
        content: `Model input preparation failed: ${error instanceof Error ? error.message : 'Invalid input'}` } }
    }
    return { state: { ...current, phase: 'generation', summaryUntil: null, messages: retained, context: context.state,
      ...(observed === undefined ? {} : { budget: observed }), ...(retry ? { retry } : {}) }, consume,
      ...(messages.length ? { consumeMessages: messages.map(message => message.id) } : {}),
      calls: [{ target: this.#model.descriptor.connection,
        ...(source.port?.output && this.#model.descriptor.interaction === 'stream' ? { output: true } : {}),
        args, permissions: [] }] }
  }

  #step({ state, input, calls, results, messages, budget }: StepInput): Step {
    if ('classification' in this.#model) {
      const source = this.#source
      if (state === null) return { state: { composition: this.#composition }, consume: [],
        calls: [{ target: this.#model.descriptor.connection, args: this.#model.classification.prepare({
          state: { instructions: source.instructions, ...(input === undefined ? {} : { input }) }, questions: source.questions!,
        }, this.#model.settings), permissions: [] }] }
      if (results.length !== 1) throw new Error('Routine expects one pending classification')
      const received = results[0]!
      const retry = modelRetry(received, (state as { retry?: Retry }).retry)
      if (retry) return { state: { composition: this.#composition, retry }, consume: [received.id],
        calls: [{ target: this.#model.descriptor.connection, args: this.#model.classification.prepare({
          state: { instructions: source.instructions, ...(input === undefined ? {} : { input }) }, questions: source.questions!, retry,
        }, this.#model.settings), permissions: [] }] }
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
      const initial: State = { phase: 'waiting', composition: this.#composition, pending: null, summaryUntil: null,
        messages: [], context: { turns: [], selection: { start: 0 } } }
      if (this.#source.conversation && input === undefined && !messages.length) return { state: initial, consume: [], calls: [], wait: true }
      return this.#request(initial, [], input, messages, budget)
    }
    const saved = state as State
    if (saved.phase === 'waiting') {
      if (results.length || !messages.length) throw new Error('Waiting conversation requires new input')
      return this.#request(saved, [], input, messages, budget)
    }
    if (saved.phase === 'tools') {
      const consume = results.map(result => result.id)
      const turn = completedTurn(saved.pending!, calls)
      if (!turn) return { state, consume, calls: [] }
      const before = new Context(saved.context)
      let context = before.append(turn)
      if (this.#content) context = retainContent(context, turn, this.#content, this.#offered(before))
      return this.#request({ ...saved, pending: null, context: context.state,
        ...(address(context.references) !== address(before.references) ? { contextChanged: true } : {}) }, consume, input, messages, budget)
    }
    if (results.length !== 1) throw new Error('Routine expects one pending call')
    const received = results[0]!
    const consume = [received.id]
    const finish = (outcome: Outcome): Step => ({ state, consume, calls: [], result: outcome })
    if (saved.phase === 'summary') {
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const summary = received.outcome.content
      if (typeof summary !== 'string' || !summary.trim()) return finish({ status: 'failed', content: 'Summary must be nonempty text' })
      const context = new Context(saved.context).select({ start: saved.summaryUntil!, summary })
      return this.#generate(saved, consume, input, context, messages, budget)
    }
    if (saved.phase === 'generation') {
      const retry = modelRetry(received, saved.retry)
      if (retry) return this.#generate(saved, consume, input, new Context(saved.context), [], budget, retry)
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const response = readGeneration(received.outcome.content)
      if (response.status !== 'tool_calls') {
        if (response.status !== 'completed') return finish({ status: 'failed', content:
          response.incomplete_details?.reason === 'max_output_tokens'
            ? `Model reached its output token limit (${this.#model.settings.max_output_tokens}). No tool calls from the incomplete response were executed.`
            : `Generation ${response.status}` })
        let value: Json = response.text
        try {
          if (this.#source.definition.output !== undefined) value = JSON.parse(response.text) as Json
          validateOutput(this.#source.definition, value)
        } catch { return finish({ status: 'failed', content: 'Model result does not satisfy the routine output schema' }) }
        if (messages.length) {
          const context = new Context(saved.context).append({ id: received.id, response, results: [],
            ...(saved.budget === undefined ? {} : { budget: saved.budget }),
            ...(saved.messages.length ? { messages: saved.messages } : {}) })
          return { ...this.#request({ ...saved, messages: [], context: context.state }, consume, input, messages, budget),
            ...(this.#source.conversation ? { updates: [{ kind: 'message',
              content: { type: 'response.completed', response: { id: received.id, content: value } } }] } : {}) }
        }
        if (this.#source.conversation) {
          const context = new Context(saved.context).append({ id: received.id, response, results: [],
            ...(saved.budget === undefined ? {} : { budget: saved.budget }),
            ...(saved.messages.length ? { messages: saved.messages } : {}) })
          return { state: { ...saved, phase: 'waiting', messages: [], context: context.state },
            consume, calls: [], wait: true, updates: [{ kind: 'message',
              content: { type: 'response.completed', response: { id: received.id, content: value } } }] }
        }
        return finish({ status: 'completed', content: value })
      }
      const offered = this.#offered(new Context(saved.context))
      const executable = response.calls.filter(call => call.error === undefined)
      if (executable.some(call => !offered.has(call.name))) return finish({ status: 'failed', content: 'Model requested a tool that was not offered' })
      const next: State = { ...saved, phase: 'tools', messages: [], pending: { id: received.id, response,
        ...(saved.budget === undefined ? {} : { budget: saved.budget }),
        ...(saved.messages.length ? { messages: saved.messages } : {}) } }
      const updates = this.#source.port?.output && response.text.trim()
        ? [{ kind: 'message' as const, content: { type: 'response.completed', response: { id: received.id, content: response.text } } }] : []
      if (!executable.length) {
        const context = new Context(saved.context).append(completedTurn(next.pending!, calls)!)
        return { ...this.#request({ ...next, pending: null, context: context.state }, consume, input, messages, budget),
          ...(updates.length ? { updates } : {}) }
      }
      return { state: next, consume, calls: executable.map(call => {
        const binding = offered.get(call.name)!
        return { target: binding.target.id, permissions: binding.permissions,
          ...(call.args === undefined ? {} : { args: call.args }) }
      }), ...(updates.length ? { updates } : {}) }
    }
    throw new Error('Invalid routine phase')
  }
}
