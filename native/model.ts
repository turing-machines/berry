import { address, immutable, type Json } from '../machine/memory/value.ts'
import type { Binding, Step, StepInput } from '../machine/control/step.ts'
import { validateOutput } from '../machine/control/tool-definition.ts'
import { readOutcome, callReceipt, type Call, type Outcome, type Target } from '../machine/control/call.ts'
import type {GenerationConfiguration} from '../machine/models/configuration.ts'
import {readToolChoice, allowsTool, type ToolChoice} from '../machine/models/tool-choice.ts'
import type {TextModelBinding} from '../machine/models/catalog.ts'
import type {ModelState} from '../machine/models/state.ts'
import { readGeneration, type Generation, type GenerationInput, type GenerationObservation, type CallNotification } from '../machine/models/generation.ts'
import { readClassification, type Questions, type Answer } from '../machine/models/classification.ts'
import {ClassificationOutput} from '../machine/models/classification-output.ts'
import { Context, type ContextState, type ContextTurn } from '../machine/context/context.ts'
import type {ContextManagement, ContextPolicy} from '../machine/context/policy.ts'
import {configurationInput} from '../machine/context/configuration.ts'
import type { RoutineDefinition, ModelRoutineDefinition } from './definition.ts'
import {Compaction, compactUntil, summaryInput} from '../machine/context/compaction.ts'
import type { Message, Update } from '../machine/ports/port.ts'
import { contentTools, contentMessages, catalogTools, modelToolNames, modelTools, retainContent, retainContentResult, type ContentBindings, type Dependency } from './content.ts'
import { generationFeedbackPolicy } from './retry.ts'
import { ModelConstraintError } from '../machine/models/constraints.ts'
import type { InstructionTemplate } from './template.ts'
import type { TemplatePart } from '../utils/template.ts'
import {isObject} from '../utils/object.ts'
import type {ContentReader, ContentWriter} from '../machine/memory/retained.ts'
import {reference, type Reference} from '../machine/memory/memory.ts'
import {readTrajectory, retainTrajectory, type TrajectoryView} from '../machine/context/trajectory.ts'
import {retainRequest} from '../machine/models/request.ts'

type State = Readonly<{ phase: 'template' | 'configuration' | 'generation' | 'tools' | 'summary' | 'compaction' | 'waiting' | 'routing' | 'delegation'; context: ContextState;
  pending: Omit<ContextTurn, 'results'> | null; composition: Json; summaryUntil: number | null; messages: readonly Message[];
  configuration?: Json; configurationTools?: readonly string[]; toolChoice?: ToolChoice;
  contextChanged?: true; feedback?: number; budget?: StepInput['budget']; observation?: GenerationObservation;
  callModes?: Readonly<Record<string, 'sync' | 'async'>>;
  catalogs?: readonly Dependency[];
  outstanding?: readonly string[]; notifications?: readonly CallNotification[]; queued?: readonly CallNotification[];
  repairs?: number; overflows?: number;
  contextSource?: string;
  // The person's messages under routing, its decision while the delegation is
  // admitted, the delegations whose answers are owed, and the threads this
  // conversation delegated to, latest first.
  routed?: readonly Message[]; routing?: Thread; delegations?: readonly string[]; threads?: readonly string[];
  instructions?: string; rendered?: true;
  compaction?: Readonly<{part: number; offset: number; length?: number; summary: string; calls?: readonly string[]; feedback?: number}> }>


// A connection admits the input it can carry before preparation; see Generation.admit.
const admit = (generation: Generation, input: GenerationInput) => generation.admit?.(input) ?? Promise.resolve(input)

// A router's decision to deliver the person's messages to a thread; any other
// value, a failure included, leaves them to be answered here.
type Thread = Readonly<{route: 'thread'; thread: string; title: string; request: string; message?: Json}>
const isThread = (value: Json): value is Thread => isObject(value) && value.route === 'thread'
  && typeof value.thread === 'string' && typeof value.title === 'string' && typeof value.request === 'string'

// What the router reads of a message: its text, and the names of its files.
const textOf = (content: Json): string => typeof content === 'string' ? content
  : isObject(content) && Array.isArray(content.parts) ? content.parts.map(part => isObject(part)
    ? typeof part.text === 'string' ? part.text : `[${typeof part.filename === 'string' ? part.filename : String(part.mediaType ?? 'file')}]` : '').join('\n')
  : JSON.stringify(content)
const personal = (message: Message) => !message.source && (typeof message.content === 'string'
  || isObject(message.content) && Array.isArray(message.content.parts))

const repairExhausted = (attempts: number) => new ModelConstraintError({error: {type: 'context_repair_exhausted', attempts,
  message: 'Context repair made no admissible request within its allowance. Original input and completed work remain retained; no smaller admissible continuation was established. Preserve the candidate and call receipts. A caller must resolve the capacity limitation before further dependent work; do not repeat effects or silently replace the original input with a shorter goal.'}})

async function admittedTurn(turn: Omit<ContextTurn, 'results'>, calls: readonly Call[], memory: ContentReader): Promise<ContextTurn> {
  // Only executable proposals enter Control. Adapter rejections stay in the
  // recorded model response; merge them with admitted outcomes in request order.
  const start = calls.findIndex(call => call.id === turn.id) + 1
  const batch = calls.slice(start, start + turn.response.calls.filter(call => call.error === undefined).length)
  if (start === 0 || batch.length !== turn.response.calls.filter(call => call.error === undefined).length) {
    throw new Error('Recorded tool batch does not match the model response')
  }
  let index = 0
  return { ...turn, results: await Promise.all(turn.response.calls.map(async call => {
    const accepted = call.error === undefined ? batch[index++]! : undefined
    return {id: call.id, outcome: accepted ? accepted.outcome ? await readOutcome(accepted.outcome, ref => memory.get(ref)) : callReceipt(accepted) : {status: 'failed' as const, content: call.error!}}
  })) }
}

export class ModelRoutine {
  readonly binding: Binding
  readonly permissions: readonly string[]
  readonly #transfer: ((input: Json | undefined, output: Json) => Step['next']) | undefined
  // A transfer to a Tool is itself a call: the position keeps one call for it,
  // so that a decision never lands where its consequence cannot be admitted.
  readonly #reserve: number
  readonly #content: ContentBindings | undefined
  readonly #available: ((permissions: readonly string[], output?: boolean) => Promise<readonly Dependency[]>) | undefined
  readonly #source: ModelRoutineDefinition
  readonly #model: TextModelBinding & { settings: Readonly<Record<string, Json>> }
  readonly #tools: ReadonlyMap<string, Dependency>
  readonly #composition: Json
  readonly #context: ContextPolicy | undefined
  readonly #summary: Dependency | undefined
  readonly #configuration: Readonly<{policy: GenerationConfiguration; dependency: Dependency}> | undefined
  readonly #classification: ClassificationOutput | undefined
  readonly #management: ContextManagement
  readonly #template: Readonly<{definition: InstructionTemplate; parts: readonly TemplatePart[]; readers: readonly Dependency[]}> | undefined
  readonly #router: Dependency | undefined

  constructor(management: ContextManagement, source: ModelRoutineDefinition, model: TextModelBinding & { settings: Readonly<Record<string, Json>> },
    composition: Json, tools: readonly Dependency[], permissions: readonly string[], context?: ContextPolicy, summary?: Dependency,
    id = source.definition.name, content?: ContentBindings, transfer?: (input: Json | undefined, output: Json) => Step['next'],
    configuration?: Readonly<{policy: GenerationConfiguration; dependency: Dependency}>,
    template?: Readonly<{definition: InstructionTemplate; parts: readonly TemplatePart[]; readers: readonly Dependency[]}>,
    reserve = 0, modelTargets: ReadonlyMap<string, Target> = new Map(),
    available?: (permissions: readonly string[], output?: boolean) => Promise<readonly Dependency[]>, router?: Dependency) {
    this.#management = immutable(management)
    this.#router = router === undefined ? undefined : immutable(router)
    this.#template = template
    if (!Number.isSafeInteger(reserve) || reserve < 0) throw new Error('Invalid transfer call reserve')
    this.#reserve = reserve
    this.#source = immutable(source)
    this.#content = content
    this.#available = available
    this.#transfer = transfer
    this.#tools = new Map(tools.map(dependency => [dependency.name ?? dependency.target.definition.name, immutable(dependency)]))
    if (this.#tools.size !== tools.length) throw new Error('Offered tool names are ambiguous')
    this.#model = model
    this.#classification = 'classification' in model ? new ClassificationOutput(source.definition.output!) : undefined
    if ('classification' in model && this.#classification && Object.keys(this.#classification.questions).length) {
      // Prepare the complete declaration before accepting an execution: this
      // checks model-specific question limits. The provider judges input size.
      model.classification.prepare({state: {instructions: source.instructions}, questions: this.#classification.questions}, model.settings)
    }
    this.#configuration = configuration ? Object.freeze({policy: configuration.policy, dependency: immutable(configuration.dependency)}) : undefined
    this.#composition = immutable(composition)
    this.#context = context === undefined ? undefined : Object.freeze({ version: context.version, select: context.select })
    this.#summary = summary === undefined ? undefined : immutable(summary)
    this.permissions = Object.freeze([...permissions])
    this.binding = Object.freeze({ id,
      version: address(this.#composition),
      describeState: async (state: Json, memory: ContentReader) => this.#describeState((await this.#read(state, memory, true)).state),
      ...(source.port === undefined ? {} : { port: this.#source.port! }),
      ...(source.conversation ? { sourceUpdates: true as const, resume: async (input: StepInput & { outcome: Outcome }) => {
        const memory = this.#memory(input)
        const saved = await this.#read(input.state, memory, true)
        return this.#write(await this.#resume({...input, state: saved.state}), saved.trajectory, memory)
      }, interrupt: async (input: StepInput & {outcome: Outcome}) => {
        const memory = this.#memory(input)
        const saved = await this.#read(input.state, memory, true)
        const state = await this.#resume({...input, state: saved.state}, true)
        // A delegation is the router's call, not the model's: its answer stays a message.
        const open = [...input.calls, ...input.background ?? []].filter(call => call.async && !call.outcome)
        const delegated = (call: Call) => call.target?.id === this.#delegation?.target.id
        return {state: this.#write({...state, outstanding: open.filter(call => !delegated(call)).map(call => call.id),
          ...(open.some(delegated) ? {delegations: open.filter(delegated).map(call => call.id)} : {})}, saved.trajectory, memory),
          updates: [{kind: 'message' as const, content: {type: 'response.interrupted'}}]}
      } } : {}),
      definition: this.#source.definition, step: (input: StepInput) => {
        const memory = this.#memory(input)
        const propose = async (saved: {state: Json; trajectory?: TrajectoryView}): Promise<Step> => {
          try {
            const step = await this.#step({...input, state: saved.state})
            const models = new Set([this.#model.descriptor.connection, ...(this.#configuration?.policy.connections ?? [])])
            return {...step, state: this.#write(step.state, saved.trajectory, memory),
              calls: step.calls.map(call => {
                if (!models.has(typeof call.target === 'string' ? call.target : call.target.id)) return call
                const target = typeof call.target === 'string' ? modelTargets.get(call.target) : call.target
                if (!target) throw new Error('Model call requires its prepared Target')
                return {...call, target, ...(call.args === undefined ? {} : {args: retainRequest(call.args, memory)})}
              })}
          } catch (error) {
            if (!(error instanceof ModelConstraintError)) throw error
            return {state: input.state, consume: input.results.map(result => result.id), calls: [],
              result: {status: 'failed' as const, content: error.content}}
          }
        }
        // Ordinary generation materializes only the selected (base, head].
        return input.state === null ? propose({state: null}) : this.#read(input.state, memory, !!this.#context).then(propose)
      } })
  }

  #memory(input: StepInput): ContentWriter {
    if (!input.memory) throw new Error('Model execution requires retained content memory')
    return input.memory
  }

  async #read(value: Json, memory: ContentReader, full: boolean): Promise<{state: Json; trajectory?: TrajectoryView}> {
    if (value === null) return {state: null}
    const saved = value as {data: Reference; context?: Reference}
    const data = await memory.get(saved.data.$ref)
    if (!saved.context) return {state: data}
    const trajectory = await readTrajectory(saved.context, memory, full)
    return {state: {...data as Record<string, Json>, context: trajectory.context, contextSource: saved.context.$ref}, trajectory}
  }

  #write(value: Json, previous: TrajectoryView | undefined, memory: ContentWriter): Json {
    if (value === null) return null
    const {context, contextSource, ...data} = value as State
    return {data: memory.put(data), ...(context ? {context: retainTrajectory(context, previous, memory)} : {})}
  }

  #describeState(state: Json): ModelState {
    const saved = state as State | null
    if (!saved || address(saved.composition) !== address(this.#composition)) throw new Error('State does not belong to this model routine')
    if (saved.phase === 'generation' && 'generation' in this.#model) {
      const tools = new Map((this.#composition as {tools: Target[]}).tools.map(target => [address(target), target]))
      // Captured authority is independent of lazy schema advertisement. Both
      // declared and loadable interfaces belong to the accepted preparation;
      // loading a schema neither grants nor removes a UI action capability.
      for (const {target} of this.#content ? contentTools([...this.#content.interfaces.keys()].map(reference).concat(new Context(saved.context).references), this.#content, this.permissions) : [])
        tools.set(address(target), target)
      for (const {target} of saved.catalogs ?? []) tools.set(address(target), target)
      return {generation: {
        connection: saved.observation?.model.connection ?? this.#model.descriptor.connection,
        tools: [...tools.values()],
      }}
    }
    if (saved.phase !== 'configuration' && (saved.phase !== 'tools' || !saved.pending)) return {}
    const context = new Context(saved.context)
    const visible = (turn: Omit<ContextTurn, 'results'>) => ({id: turn.id,
      ...(turn.notifications?.length ? {notifications: turn.notifications} : {}),
      ...(turn.messages ? {messages: turn.messages} : {}),
      response: {text: turn.response.text, calls: turn.response.calls}})
    return {context: {turns: context.turns.map(turn => ({...visible(turn), results: turn.results})),
      ...(saved.phase === 'configuration' ? {messages: saved.messages} : {pending: visible(saved.pending!)})}}
  }

  async #resume({ memory, state, input, calls, messages, outcome, background = [], permissions = this.permissions }: StepInput & { outcome: Outcome }, interruptedResponse = false): Promise<State> {
    const saved = state as State | null
    const changed = saved && address(saved.composition) !== address(this.#composition)
    if (changed) {
      const before = saved.composition as { implementation: string; routines: { source: RoutineDefinition }[] }
      const after = this.#composition as typeof before
      const previous = before?.routines?.find(node => node.source.definition.name === this.#source.definition.name)
      const current = after.routines.find(node => node.source.definition.name === this.#source.definition.name)!
      if (before.implementation !== after.implementation || !previous || !('model' in previous.source) || !previous.source.conversation
        || address(previous.source.definition) !== address(current.source.definition)) {
        throw new Error('Conversation state is incompatible with the configured routine')
      }
    }
    let context = new Context(saved?.context)
    if (saved?.pending) {
      const turn = await admittedTurn(saved.pending, calls, memory!)
      context = context.append(turn)
      if (!changed && this.#content) context = retainContent(context, turn, this.#content, this.#offered(context, permissions, saved.catalogs))
    }
    const interrupted = [...(saved?.messages ?? []), ...(saved?.routed ?? []), ...messages]
    if (interrupted.length || saved && saved.phase !== 'waiting') {
      // Retain the interruption as input evidence, never as a fabricated model
      // answer or provider continuation. Only the next user message starts work.
      interrupted.push({ id: `interruption:${context.turns.length}:${interrupted.length}`, content: {
        outcome, notice: interruptedResponse
          ? 'The current response was interrupted. Background work retains its original call identities and remains active. External effects of interrupted foreground calls may remain unresolved. This is not a new user request. Preserve completed effects and inspect retained call receipts before acting; do not restart background work or automatically repeat the interrupted request.'
          : 'Previous work stopped. External effects may remain unresolved. The attached outcome belongs to the earlier execution; it is not a new user request or evidence that every prior action failed. Match pending work to retained call receipts and inspect its actual state before acting. Continue only the still-requested work, preserving completed effects; do not automatically repeat the interrupted request.',
      } })
    }
    if (changed && 'generation' in this.#model) {
      // Provider-specific opaque reasoning may be invalid under a changed prefix.
      // Check compilation before admitting an updated continuation, without IO.
      context = new Context({ ...context.state, references: [], reads: [] }).portable()
      // Runtime dependencies are read by the resumed execution, under its
      // accepted grants. This preflight cannot render them or perform IO.
      if (!this.#template) this.#model.generation.prepare(await admit(this.#model.generation, context.compile({ instructions: this.#source.instructions,
        ...(input === undefined ? {} : { input }), messages: interrupted,
        callModes: Object.fromEntries([...this.#offered(context, permissions)].map(([name, dependency]) => [name, dependency.async ? 'async' as const : 'sync' as const])),
        tools: [...this.#offered(context, permissions)].map(([name, dependency]) => ({ ...dependency.target.definition, name })),
      })), this.#model.settings, true)
    }
    return { phase: 'waiting', composition: this.#composition, pending: null, summaryUntil: null,
      messages: interrupted, context: context.state,
      ...(changed || saved?.instructions === undefined ? {} : {instructions: saved.instructions}),
      ...(saved?.threads?.length ? {threads: saved.threads} : {}),
      ...(saved?.delegations?.length ? {delegations: saved.delegations} : {}),
      ...(!changed && saved?.rendered ? {rendered: true} : {}),
      queued: [...(saved?.pending ? [] : saved?.notifications ?? []), ...(saved?.queued ?? []),
        ...await Promise.all([...calls, ...background].filter(call => (saved?.outstanding?.includes(call.id) || saved?.delegations?.includes(call.id)) && call.outcome).map(async call => ({id: call.id, outcome: await readOutcome(call.outcome!, ref => memory!.get(ref))})))],
      ...(saved?.contextChanged || changed || address(context.references) !== address(saved?.context.references ?? []) ? { contextChanged: true } : {}) }
  }

  #offered(context: Context, permissions: readonly string[] = this.permissions, catalogs: readonly Dependency[] = [], provider = true): ReadonlyMap<string, Dependency> {
    const offered = new Map<string, Dependency>([...this.#tools].filter(([name, dependency]) => permissions.includes(dependency.target.id)
      && name !== this.#source.route?.thread)
      .map(([name, dependency]) => [name, {...dependency, permissions: dependency.permissions.filter(id => permissions.includes(id))}]))
    for (const dependency of [...catalogs.filter(dependency => permissions.includes(dependency.target.id)),
      ...(this.#content ? contentTools(context.references, this.#content, permissions) : [])]) {
      const name = dependency.name!
      if (offered.has(name) && address(offered.get(name)) !== address(dependency)) throw new Error('Loaded tool name conflicts with an offered interface')
      offered.set(name, dependency)
    }
    return provider ? modelTools(offered) : offered
  }

  #selection(state: State, permissions: readonly string[] = this.permissions) {
    if (!('generation' in this.#model)) throw new Error('Model routine does not use generation')
    if (this.#configuration && state.configuration !== undefined) {
      const selected = this.#configuration.policy.choose(state.configuration, state.configurationTools!, this.#source.definition.output !== undefined)
      const logical = this.#offered(new Context(state.context), permissions, state.catalogs, false)
      const projected = modelToolNames(logical)
      return {...selected, tools: selected.tools.map(name => {
        const dependency = logical.get(name)
        if (!dependency) throw new Error('Configured Tool is no longer offered: ' + name)
        return projected.get(name)!
      })}
    }
    return {model: this.#model, tools: [...this.#offered(new Context(state.context), permissions, state.catalogs).keys()], identity: undefined}
  }

  #capacity(state: State): Compaction {
    const {model} = this.#selection(state)
    return new Compaction(model.descriptor.context_length, model.settings.max_output_tokens as number, this.#management.compaction)
  }

  #preparationCalls(): number {
    return (this.#template?.definition.dynamic ? this.#template.readers.length : 0) + (this.#configuration ? 1 : 0)
  }

  // A conversation with a router routes every batch of the person's messages
  // that starts a turn: messages from other work and UI events are answered here.
  get #delegation(): Dependency | undefined {
    return this.#source.route ? this.#tools.get(this.#source.route.thread) : undefined
  }

  // A thread's answer reaches the model as a message: the router, not the
  // model, made the delegation, so it is no result of the model's own calls.
  #answers(state: State): State {
    const delegated = new Set(state.delegations ?? []), answered = (state.queued ?? []).filter(item => delegated.has(item.id))
    if (!answered.length) return state
    return {...state, queued: state.queued!.filter(item => !delegated.has(item.id)),
      delegations: state.delegations!.filter(id => !answered.some(item => item.id === id)),
      messages: [...state.messages, ...answered.map(item => ({id: `thread:${item.id}:answer`, content: item.outcome.status === 'completed'
        ? {notice: 'A thread this conversation started has answered. Tell the person briefly what it did or what it needs; its full work stays in the thread.',
          ...isObject(item.outcome.content) ? item.outcome.content : {answer: item.outcome.content}}
        : {notice: `A delivery to a thread ended without its answer (${item.outcome.status}). Tell the person, and do not redo the thread's work here.`,
          outcome: item.outcome.content}}))]}
  }

  // A conversation that waits for the person while only its threads work says
  // so: it is free, and each thread shows its own state. Background work its
  // model started keeps it working, so that it can still be stopped here.
  #parked(state: State): readonly Update[] {
    return this.#source.conversation && !state.outstanding?.length && state.delegations?.length
      ? [{kind: 'message', content: {type: 'conversation.activity', state: 'waiting'}}] : []
  }

  #routes(messages: readonly Message[]): boolean {
    return !!this.#router && messages.length > 0 && messages.every(personal)
  }

  // The router reads the person's messages, the recent exchange and this
  // conversation's threads. It acts with this conversation's authority, so that
  // a thread it opens may receive what this conversation may lend.
  #route(state: State, consume: readonly string[], messages: readonly Message[], runtime: Pick<StepInput, 'permissions'>): Step {
    const router = this.#router!
    const recent = new Context(state.context).turns.filter(turn => turn.messages?.some(personal) || turn.response.text.trim()).slice(-6)
      .map(turn => ({messages: (turn.messages ?? []).filter(personal).map(message => textOf(message.content).slice(0, 2000)),
        response: turn.response.text.slice(0, 2000)}))
    return {state: {...state, phase: 'routing', routed: messages}, consume, consumeMessages: messages.map(message => message.id),
      calls: [{target: router.target, permissions: [...new Set([...router.permissions, ...runtime.permissions ?? this.permissions])],
        args: {messages: messages.map(message => message.content), recent, threads: [...state.threads ?? []]}}]}
  }

  async #request(state: State, consume: readonly string[], input: Json | undefined, messages: readonly Message[], runtime: Pick<StepInput, 'budget' | 'observation' | 'permissions'>): Promise<Step> {
    if (!('generation' in this.#model)) throw new Error('Model routine does not use generation')
    if (state.pending !== null) throw new Error('Cannot compile context with pending tools')
    const {configuration, configurationTools, toolChoice, repairs, ...next} = state
    const permissions = runtime.permissions ?? this.permissions
    state = {...next, ...(this.#available ? {catalogs: immutable(catalogTools(
      await this.#available(permissions, this.#source.port?.output === true),
      this.#offered(new Context(state.context), permissions)))} : {})}
    const before = new Context(state.context)
    const context = this.#context ? before.select(this.#context.select(before)) : before
    if (this.#template && (!state.rendered || this.#template.definition.dynamic)) {
      if (this.#template.readers.length) return this.#readTemplate({...state, context: context.state}, consume, messages)
      state = this.#renderTemplate(state, input, [])
    }
    return this.#generate(state, consume, input, context, messages, runtime)
  }

  #readTemplate(state: State, consume: readonly string[], messages: readonly Message[]): Step {
    const template = this.#template!
    return {state: {...state, phase: 'template', messages: [...state.messages, ...messages]}, consume,
      ...(messages.length ? {consumeMessages: messages.map(message => message.id)} : {}),
      calls: template.definition.reads.map((read, index) => ({...read, target: template.readers[index]!.target, permissions: []}))}
  }

  #renderTemplate(state: State, input: Json | undefined, values: readonly Json[]): State {
    const template = this.#template!
    const instructions = template.definition.render(template.parts, input, values)
    return {...state, instructions, rendered: true,
      ...(state.instructions !== undefined && state.instructions !== instructions ? {contextChanged: true} : {})}
  }

  async #compact(state: State, consume: readonly string[], input: Json | undefined, context: Context, end: number): Promise<Step> {
    const {model} = this.#selection(state)
    const repairs = (state.repairs ?? 0) + (state.compaction ? 0 : 1)
    if (repairs > this.#management.compaction.max_attempts || end <= context.selection.start) throw repairExhausted(state.repairs ?? 0)
    const evidence = summaryInput(context, end, state.instructions ?? this.#source.instructions, input)
    if (this.#summary) return {state: {...state, phase: 'summary', summaryUntil: end, repairs}, consume,
      calls: [{target: this.#summary.target, permissions: this.#summary.permissions, args: evidence}]}
    if (!('generation' in model)) throw new Error('Compaction requires generation')
    const fragments = this.#capacity(state).fragments(evidence)
    const cursor = state.compaction ?? {part: 0, offset: 0, summary: ''}
    const fragment = fragments[cursor.part]!
    // Fragments are planned so that their bytes, an upper bound on their
    // tokens, fit the context; the provider remains the authority.
    const length = typeof fragment === 'string' ? fragment.length - cursor.offset : 1
    const args = model.generation.prepare(await admit(model.generation, {instructions: this.#management.compaction.instructions,
      input: typeof fragment === 'string' ? fragment.slice(cursor.offset) : fragment, messages: [{id: 'compaction', content: {
        fragment: cursor.part + 1, fragments: fragments.length, offset: cursor.offset, previous_summary: cursor.summary,
        notice: 'Combine this evidence fragment with the previous summary. The fragment is part of a retained sequence, not necessarily a complete record or exchange. Fragments may split a serialized record; later fragments continue it. Preserve the relationship between identifiers, proposed calls, observed outcomes and unresolved work. Do not treat a partial record as a failure or infer missing fields. Retain unresolved media references until their media arrives.',
        ...(cursor.feedback ? {correction: 'The previous attempt did not produce a complete usable summary. Keep reasoning brief and return concise plain text. No actions were requested or executed.'} : {}),
      }}], tools: [], turns: []}), {...model.settings,
      max_output_tokens: Math.min(model.settings.max_output_tokens as number, this.#management.compaction.max_output_tokens)})
    return {state: {...state, phase: 'compaction', summaryUntil: end, repairs,
      compaction: {...cursor, length}}, consume,
      calls: [{target: model.descriptor.connection, permissions: [], args}]}
  }

  async #generate(state: State, consume: readonly string[], input: Json | undefined, context: Context, messages: readonly Message[], runtime: Pick<StepInput, 'budget' | 'observation' | 'permissions'>): Promise<Step> {
    state = this.#answers(state)
    const permissions = runtime.permissions ?? this.permissions
    const selected = this.#selection(state, permissions), model = selected.model
    const offered = this.#offered(context, permissions, state.catalogs)
    const tools = [...offered].map(([name, dependency]) => ({...dependency.target.definition, name}))
    // Final inference and its mandatory preparation must still fit: a dynamic
    // system variable or configured request is another ordinary call. A
    // position that cannot infer ends with its exact input, so that the caller
    // can continue the same work under another allowance.
    const remaining = runtime.budget?.calls === undefined ? undefined : runtime.budget.calls - this.#reserve
    const toolChoice = remaining !== undefined && remaining <= 1 + this.#preparationCalls()
      ? 'none' : readToolChoice({type: 'allowed_tools', tools: selected.tools}, tools)
    const before = state.context.selection
    const { contextChanged, ...current } = state
    const changed = !!contextChanged || address(context.selection) !== address(before)
    // A working position that offers tools does not begin on its last call:
    // that call could only answer without observing anything, as a live
    // observer did with one call left, reporting every requirement unobserved.
    // A conversation answers a question without tools, so it may.
    const opening = context.turns.length === 0 && !context.selection.start && !this.#source.conversation
    if (remaining !== undefined && (remaining <= 0 || remaining <= 1 + this.#preparationCalls() && opening && tools.length > 0)) {
      const exhausted = {...current, context: context.state, messages: [...state.messages, ...messages]}
      if (state.outstanding?.length) return {state: {...exhausted, phase: 'waiting'}, consume, calls: [], wait: true}
      return {state: exhausted, consume, calls: [], result: this.#checkpoint(input)}
    }
    // Completed public exchanges survive a changed prefix or model resource.
    // Once chosen, that representation is retained alongside the exact opaque
    // originals. New turns can again use native continuation under this prefix.
    if (changed || this.#configuration && context.turns.some(turn => turn.replay !== 'portable'
      && turn.observation && turn.observation.model.connection !== model.descriptor.connection)) context = context.portable()
    const source = this.#source
    const retained = [...state.messages, ...messages]
    const notifications = state.queued ?? []
    // Runtime context is distinct from external messages. Retain the observation
    // with this generation so retries and later continuations keep its prefix.
    const observed = runtime.budget
    const previousAt = state.observation?.execution?.at
    const at = runtime.observation?.at
    const observation = immutable({
      ...(runtime.observation ? {execution: runtime.observation} : {}),
      model: {connection: model.descriptor.connection, context_tokens: model.descriptor.context_length,
        max_output_tokens: model.settings.max_output_tokens as number,
        ...(selected.identity ? {configuration: selected.identity} : {})},
      context: context.observation,
      ...(at !== undefined && previousAt !== undefined && at >= previousAt ? {previous_cycle_ms: at - previousAt} : {}),
    })
    const callModes = Object.fromEntries([...offered].map(([name, dependency]) => [name, dependency.async ? 'async' as const : 'sync' as const]))
    let prepared = context.compile({ instructions: state.instructions ?? this.#source.instructions, ...(input === undefined ? {} : { input }),
      ...(notifications.length ? {notifications} : {}),
      ...(observed === undefined ? {} : { budget: observed }),
      ...(observation === undefined ? {} : { observation }),
      ...(retained.length ? { messages: retained } : {}),
      ...(callModes === undefined ? {} : {callModes}),
      tools, ...(toolChoice === 'auto' ? {} : {toolChoice}),
      ...(source.definition.output === undefined || !this.#transfer && state.outstanding?.length ? {} : { output: source.definition.output }) })
    // Presentations of loaded content describe the final window. They join the
    // step's messages only once that window is settled, and are retained with
    // its turn; a presentation computed for a wider window must not survive its
    // compaction as a claim about what the model can still see.
    const present = (view: typeof prepared) => {
      if (!this.#content || !context.references.length) return view
      const presented = contentMessages(context.references, view, this.#content, permissions, context.offset + context.turns.length, context.reads)
      return presented.length ? {...view, messages: [...presented, ...retained]} : view
    }
    if (this.#configuration && state.configuration === undefined) {
      prepared = present(prepared)
      const dependency = this.#configuration.dependency
      const logical = this.#offered(context, permissions, state.catalogs, false)
      const configurationView = {...prepared,
        tools: [...logical].map(([name, dependency]) => ({...dependency.target.definition, name})),
        callModes: Object.fromEntries([...logical].map(([name, dependency]) => [name, dependency.async ? 'async' as const : 'sync' as const]))}
      // The policy is an ordinary child call. Its accepted decision and the
      // subsequent prepared inference survive restart under the same budget.
      return {state: {...current, phase: 'configuration', context: context.state, messages: retained,
        ...(changed ? {contextChanged: true} : {}),
        configurationTools: [...logical.keys()]}, consume,
        ...(messages.length ? {consumeMessages: messages.map(message => message.id)} : {}),
        calls: [{target: dependency.target, permissions: dependency.permissions,
          args: configurationInput(configurationView, this.#configuration.policy.view, this.#management.configuration.max_bytes)}]}
    }
    // Choose configuration before planning capacity. A smaller declared default
    // must not compact a request that its selected model can retain unchanged.
    if (!this.#context && state.summaryUntil === null) {
      const end = this.#source.compaction ? compactUntil(context, this.#source.compaction) : this.#capacity(state).until(context)
      if (end > context.selection.start) {
        const saved = {...state, messages: retained, context: context.state}
        const next = this.#summary || !this.#source.compaction
          ? await this.#compact(saved, consume, input, context, end)
          : await this.#generate({...saved, summaryUntil: end}, consume, input, context.select({start: end}), [], runtime)
        return {...next, ...(messages.length ? {consumeMessages: messages.map(message => message.id)} : {})}
      }
    }
    prepared = present(prepared)
    const final = prepared.messages ?? retained
    let args: Json
    try { args = model.generation.prepare(await admit(model.generation, { ...prepared, ...(source.definition.input ? {inputSchema: source.definition.input} : {}) }), model.settings, changed) }
    catch (error) {
      if (error instanceof ModelConstraintError) return {state, consume, calls: [], result: {status: 'failed', content: error.content}}
      return { state, consume, calls: [], result: { status: 'failed',
        content: `Model input preparation failed: ${error instanceof Error ? error.message : 'Invalid input'}` } }
    }
    return { state: { ...current, phase: 'generation', summaryUntil: null, messages: final, context: context.state, toolChoice,
      ...(callModes === undefined ? {} : {callModes}),
      notifications, queued: [],
      ...(observed === undefined ? {} : { budget: observed }),
      ...(observation === undefined ? {} : { observation }) }, consume,
      ...(messages.length ? { consumeMessages: messages.map(message => message.id) } : {}),
      calls: [{ target: model.descriptor.connection,
        ...(this.#streams(model) && (toolChoice === 'none' || selected.tools.length === 0) ? { output: true } : {}),
        args, permissions: [] }] }
  }

  // Only a routine whose final answer is text for a reader streams that text to
  // its output port. A structured final value is data for the next position or
  // caller. A request that can choose Tools has no known public answer yet:
  // retain its stream at the inference call, then publish only its completed
  // answer. Prose beside Tool calls is progress, published once complete.
  #streams(model: TextModelBinding): boolean {
    return !!this.#source.port?.output && model.descriptor.interaction === 'stream' && this.#source.definition.output === undefined
  }

  // A position that cannot infer ends with its exact input, so that the caller
  // can continue the same work at this position under another allowance.
  #checkpoint(input: Json | undefined): Outcome {
    return {status: 'failed', content: {reason: 'Call allowance exhausted before inference',
      position: this.#source.definition.name, ...(input === undefined ? {} : {input})}}
  }

  async #step({ memory, state, input, calls, results: localResults, messages, budget, observation, background = [], notifications = [], permissions = this.permissions }: StepInput, rendered?: string): Promise<Step> {
    const results = [...localResults, ...notifications]
    const runtime = {budget, permissions, ...(observation === undefined ? {} : {observation})}
    if ('classification' in this.#model) {
      if ((state as State | null)?.phase === 'template') {
        const reads = calls.slice(-this.#template!.readers.length)
        if (reads.some(call => !call.outcome)) return {state, consume: [], calls: []}
        const failed = reads.find(call => call.outcome!.status !== 'completed')
        if (failed) return {state, consume: results.map(item => item.id), calls: [], result: await readOutcome(failed.outcome!, ref => memory!.get(ref))}
        const prepared = this.#renderTemplate(state as State, input, await Promise.all(reads.map(async call => (await readOutcome(call.outcome!, ref => memory!.get(ref))).content)))
        return this.#step({memory: memory!, state: null, input, calls, results: localResults, messages, budget, background, notifications, permissions,
          ...(observation === undefined ? {} : {observation})}, prepared.instructions!)
      }
      const source = this.#source
      const model = this.#model.classification
      const plan = this.#classification!
      if (!Object.keys(plan.questions).length) {
        const value = plan.decode({}), next = this.#transfer?.(input, value)
        return {state, consume: results.map(item => item.id), calls: [], result: {status: 'completed', content: value}, ...(next ? {next} : {})}
      }
      type Batch = {questions: Questions}
      type Pending = {composition: Json; batches: readonly Batch[]; answers: Record<string, Answer>; evidence: Json}
      if (state === null) {
        if (this.#template && rendered === undefined) {
          if (this.#template.readers.length) return this.#readTemplate({phase: 'waiting', composition: this.#composition,
            pending: null, summaryUntil: null, messages: [], context: {turns: [], selection: {start: 0}}}, [], [])
          rendered = this.#template.definition.render(this.#template.parts, input, [])
        }
        const evidence = {instructions: rendered ?? source.instructions, ...(input === undefined ? {} : {input}), ...(notifications.length ? {events: notifications} : {})}
        // One request carries the complete state and every question. Retained
        // positions from before this rule may hold several batches; each is
        // read back below in its recorded order.
        const batches = [{questions: plan.questions, args: model.prepare({state: evidence, questions: plan.questions}, this.#model.settings)}]
        // Every batch of one classification is admitted together: with fewer
        // calls left than batches there is no inference, only the checkpoint.
        if (budget.calls < batches.length + this.#reserve) return {state, consume: results.map(item => item.id), calls: [], result: this.#checkpoint(input)}
        return {state: {composition: this.#composition, batches: batches.map(({questions}) => ({questions})), answers: {}, evidence}, consume: results.map(item => item.id),
          calls: batches.map(batch => ({target: this.#model.descriptor.connection, args: batch.args, permissions: []}))}
      }
      const saved = state as Pending
      const batches = saved.batches
      const pending = calls.slice(-batches.length)
      const consume = localResults.map(result => result.id)
      if (pending.some(call => call.outcome === null)) return {state, consume, calls: []}
      const answers = {...saved.answers}
      for (const [index, received] of pending.entries()) {
        const batch = batches[index]!
        if (received.outcome!.status !== 'completed') return {state, consume, calls: [], result: await readOutcome(received.outcome!, ref => memory!.get(ref))}
        try { Object.assign(answers, readClassification((await readOutcome(received.outcome!, ref => memory!.get(ref))).content, batch.questions).answers) }
        catch { return {state, consume, calls: [], result: {status: 'failed', content: 'Classification does not satisfy the routine output contract'}} }
      }
      const value = plan.decode(answers)
      const next = this.#transfer?.(input, value)
      return {state, consume, calls: [], result: {status: 'completed', content: value}, ...(next ? {next} : {})}
    }
      if (state === null) {
      const initial: State = { phase: 'waiting', composition: this.#composition, pending: null, summaryUntil: null,
        messages: [], outstanding: background.filter(call => !call.outcome).map(call => call.id), queued: notifications,
        context: { turns: [], selection: { start: 0 }, ...(background.length ? {inheritedCalls: background.map(call => call.id)} : {}) } }
      if (this.#source.conversation && input === undefined && !messages.length) return { state: initial, consume: [], calls: [], wait: true }
      if (this.#routes(messages)) return this.#route(initial, notifications.map(item => item.id), messages, runtime)
      return this.#request(initial, notifications.map(item => item.id), input, messages, runtime)
    }
    let saved = state as State
    const delivered = results.filter(result => saved.outstanding?.includes(result.id))
    if (delivered.length) {
      let context = new Context(saved.context)
      const previousReferences = context.references
      // Loaded content is activated only by its real successful outcome, never
      // by an admission receipt. Do not rewrite the earlier accepted exchange.
      if (this.#content) for (const result of delivered) {
        const target = [...calls, ...background].find(call => call.id === result.id)?.target?.id
        if (target && [...this.#offered(context, permissions, saved.catalogs).values()].some(dependency => dependency.target.id === target))
          context = retainContentResult(context, target, result.outcome, this.#content)
      }
      saved = {...saved, context: context.state, outstanding: saved.outstanding!.filter(id => !delivered.some(item => item.id === id)),
        ...(address(previousReferences) !== address(context.references) ? {contextChanged: true} : {}),
        queued: [...(saved.queued ?? []), ...delivered]}
      state = saved
    }
    const answered = results.filter(result => saved.delegations?.includes(result.id) && !saved.queued?.some(item => item.id === result.id))
    if (answered.length) state = saved = {...saved, queued: [...saved.queued ?? [], ...answered]}
    const consume = results.map(result => result.id)
    if (saved.phase === 'template') {
      const reads = calls.slice(-this.#template!.readers.length)
      if (reads.some(call => !call.outcome)) return {state: saved, consume, calls: []}
      const failed = reads.find(call => call.outcome!.status !== 'completed')
      if (failed) return {state: saved, consume, calls: [], result: await readOutcome(failed.outcome!, ref => memory!.get(ref))}
      saved = this.#renderTemplate(saved, input, await Promise.all(reads.map(async call => (await readOutcome(call.outcome!, ref => memory!.get(ref))).content)))
      return this.#generate(saved, consume, input, new Context(saved.context), messages, runtime)
    }
    if (saved.phase === 'waiting') {
      if (!messages.length && !saved.queued?.length) throw new Error('Waiting routine requires input or call results')
      if (this.#routes(messages)) return this.#route(saved, consume, messages, runtime)
      const step = await this.#request(saved, consume, input, messages, runtime)
      // A thread's answer, not the person, ends the waiting this conversation
      // reported, so it reports that it works again.
      return this.#source.conversation && answered.length && !messages.length
        ? {...step, updates: [{kind: 'message', content: {type: 'conversation.activity', state: 'responding'}}, ...step.updates ?? []]} : step
    }
    if (saved.phase === 'delegation') {
      // The delegation is an asynchronous call: once admitted, its answer is
      // owed like any background work, and the conversation is free again.
      const call = calls.at(-1), {routed = [], routing, ...rest} = saved
      if (!call || call.target?.id !== this.#delegation!.target.id) return {state: saved, consume, calls: []}
      if (call.rejected) return this.#request({...rest, phase: 'waiting', messages: [...saved.messages, ...routed,
        {id: `routing:${call.id}`, content: {notice: 'Delivering this message to a thread was refused, so answer it here.'}}]}, consume, input, messages, runtime)
      const done = results.find(result => result.id === call.id)
      const next: State = {...rest, phase: 'waiting',
        threads: [routing!.thread, ...(saved.threads ?? []).filter(id => id !== routing!.thread)].slice(0, 32),
        delegations: [...saved.delegations ?? [], call.id],
        queued: [...saved.queued ?? [], ...done ? [done] : []],
        messages: [...saved.messages, ...routed, {id: `thread:${call.id}`, content: {notice: `This message went to the thread ${routing!.title} (instance ${routing!.thread}), where the person follows its work. Its answer returns as the result of call ${call.id}. Do not do this work here.`}}]}
      if (messages.length || next.queued?.length) return this.#routes(messages) ? this.#route(next, consume, messages, runtime)
        : this.#request(next, consume, input, messages, runtime)
      return {state: next, consume, calls: [], ...(this.#source.port?.input ? {wait: true} : {}), updates: this.#parked(next)}
    }
    if (saved.phase === 'tools') {
      const turn = await admittedTurn(saved.pending!, calls, memory!)
      const before = new Context(saved.context)
      let context = before.append(turn)
      if (this.#content) context = retainContent(context, turn, this.#content, this.#offered(before, permissions, saved.catalogs))
      const outstanding = [...(saved.outstanding ?? []), ...turn.results.flatMap(result => result.outcome.status === 'accepted' ? [result.outcome.content.callId] : [])]
      const next: State = { ...saved, pending: null, notifications: [], outstanding, context: context.state,
        ...(address(context.references) !== address(before.references) ? { contextChanged: true } : {}) }
      // Admission receipts contain no result to reason about. Park this position
      // until a completion or independent user input arrives. An authored transfer
      // still needs this position's output so its successor can run concurrently.
      // Mixed batches expose synchronous results immediately; calls stay exact.
      if (!this.#transfer && turn.results.length && turn.results.every(result => result.outcome.status === 'accepted')
        && !messages.length && !saved.queued?.length)
        return {state: {...next, phase: 'waiting'}, consume, calls: [], ...(this.#source.port?.input ? {wait: true} : {})}
      return this.#request(next, consume, input, messages, runtime)
    }
    // Child completions may arrive during inference or compaction. Record them
    // now; the accepted model request (and any retry) keeps its original inputs.
    const received = results.find(result => result.id === calls.at(-1)?.id)
    if (!received) return {state: saved, consume, calls: []}
    const finish = (outcome: Outcome): Step => ({ state, consume, calls: [], result: outcome })
    if (saved.phase === 'routing') {
      const {routed = [], ...rest} = saved
      const decision = received.outcome.status === 'completed' ? received.outcome.content : null
      if (!isThread(decision)) {
        const notice = received.outcome.status !== 'completed' ? 'Routing this message failed, so answer it here.'
          : isObject(decision) && typeof decision.notice === 'string' ? decision.notice : undefined
        return this.#request({...rest, phase: 'waiting', messages: [...saved.messages, ...routed,
          ...(notice ? [{id: `routing:${received.id}`, content: {notice}}] : [])]}, consume, input, messages, runtime)
      }
      const thread = this.#delegation!
      return {state: {...rest, phase: 'delegation', routed, routing: decision}, consume, again: true,
        calls: [{target: thread.target, permissions: thread.permissions, async: true,
          ...(thread.limits ? {limits: thread.limits} : {}),
          args: {thread: decision.thread, title: decision.title, request: decision.request,
            ...(decision.message === undefined ? {} : {message: decision.message})}}]}
    }
    if (saved.phase === 'configuration') {
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const accepted = {...saved, configuration: received.outcome.content}
      this.#selection(accepted)
      return this.#generate(accepted, consume, input, new Context(saved.context), messages, runtime)
    }
    if (saved.phase === 'compaction') {
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const response = readGeneration(received.outcome.content)
      if (response.status !== 'completed' || response.error || !response.text.trim()) {
        const feedback = (saved.compaction!.feedback ?? 0) + 1
        if (feedback <= generationFeedbackPolicy.max_retries && (response.status === 'completed'
          || response.status === 'incomplete' && (response.incomplete_details?.reason === 'max_output_tokens' || response.error)))
          return this.#compact({...saved, compaction: {...saved.compaction!, feedback}}, consume, input,
            new Context(saved.context), saved.summaryUntil!)
        return finish({status: 'failed', content: 'Context compaction did not produce a complete summary'})
      }
      const fragments = this.#capacity(saved).fragments(summaryInput(new Context(saved.context), saved.summaryUntil!, saved.instructions ?? this.#source.instructions, input))
      const cursor = saved.compaction!
      const fragment = fragments[cursor.part]!
      const offset = cursor.offset + cursor.length!
      const complete = typeof fragment !== 'string' || offset >= fragment.length
      const part = cursor.part + (complete ? 1 : 0)
      const summaryCalls = [...(cursor.calls ?? []), received.id]
      if (part < fragments.length) return this.#compact({...saved, compaction: {part, offset: complete ? 0 : offset, summary: response.text, calls: summaryCalls}}, consume,
        input, new Context(saved.context), saved.summaryUntil!)
      const {compaction: completedCompaction, ...accepted} = saved
      const context = new Context(saved.context).select({start: saved.summaryUntil!, summary: response.text,
        derivation: {source: saved.contextSource!, calls: summaryCalls}})
      return this.#generate(accepted, consume, input, context, messages, runtime)
    }
    if (saved.phase === 'summary') {
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const summary = received.outcome.content
      if (typeof summary !== 'string' || !summary.trim()) return finish({ status: 'failed', content: 'Summary must be nonempty text' })
      const context = new Context(saved.context).select({ start: saved.summaryUntil!, summary,
        derivation: {source: saved.contextSource!, calls: [received.id]} })
      return this.#generate(saved, consume, input, context, messages, runtime)
    }
    if (saved.phase === 'generation') {
      const {model} = this.#selection(saved)
      if (received.outcome.status === 'failed'
        && (received.outcome.content as {error?: {type?: string}} | null)?.error?.type === 'context_length_exceeded'
        && !this.#context) {
        const context = new Context(saved.context)
        const end = this.#source.compaction ? compactUntil(context, this.#source.compaction, true) : this.#capacity(saved).until(context, true)
        // Repairs of one request restart with the next, but a model that calls
        // again for the results a summary dropped overflows again: a builder did
        // so fourteen times in eleven minutes. An overflow is an exchange beyond
        // all headroom, so its repairs are counted for the whole position.
        const overflows = (saved.overflows ?? 0) + 1
        if (overflows > this.#management.compaction.max_attempts) throw repairExhausted(overflows - 1)
        if (end > context.selection.start) {
          const pending = {...saved, overflows, notifications: [], queued: [...(saved.notifications ?? []), ...(saved.queued ?? [])]}
          if (this.#summary || !this.#source.compaction) return this.#compact(pending, consume, input, context, end)
          return this.#generate(pending, consume, input, context.select({start: end}), [], runtime)
        }
      }
      if (received.outcome.status !== 'completed') return finish(received.outcome)
      const response = readGeneration(received.outcome.content)
      const turn = {id: received.id, response,
        ...(saved.notifications?.length ? {notifications: saved.notifications} : {}),
        ...(saved.budget === undefined ? {} : {budget: saved.budget}),
        ...(saved.observation === undefined ? {} : {observation: saved.observation}),
        ...(saved.callModes === undefined ? {} : {callModes: saved.callModes}),
        ...(saved.messages.length ? {messages: saved.messages} : {})}
      const correct = async (reason: string, guidance: string): Promise<Step> => {
        // Exhausted corrections end the position, but with its position and
        // exact input: a reader may continue it deliberately, as a checkpoint.
        if ((saved.feedback ?? 0) >= generationFeedbackPolicy.max_retries)
          return finish({status: 'failed', content: {reason, position: this.#source.definition.name, ...(input === undefined ? {} : {input})}})
        // This is feedback about a received generation, not external input or
        // replay of a tool. Incomplete native continuation never enters Context.
        const feedback: Message = {id: `feedback:${received.id}`, content: {
          notice: reason,
          guidance: `Routine: ${this.#source.definition.name}; model connection: ${model.descriptor.connection}; response call: ${received.id}. Correction attempt ${(saved.feedback ?? 0) + 1} of ${generationFeedbackPolicy.max_retries}. ${guidance} The ordinary shared call, step and deadline limits still apply; this feedback does not renew them.`,
          status: response.status, usage: response.usage,
          ...(response.text.trim() ? {partial_response: response.text} : {}),
        }}
        const next = await this.#request({...saved, feedback: (saved.feedback ?? 0) + 1,
          notifications: [], queued: [...(saved.notifications ?? []), ...(saved.queued ?? [])],
          messages: [...saved.messages, feedback]}, consume, input, messages, runtime)
        return {...next, ...(calls.at(-1)?.output && response.text.trim() ? {updates: [{kind: 'message',
          content: {type: 'response.completed', response: {id: received.id, content: response.text}}}]} : {})}
      }
      if (response.status !== 'tool_calls') {
        if (response.incomplete_details?.reason === 'max_output_tokens') return correct(
          `Model reached its output token limit (${model.settings.max_output_tokens}). No tool calls from the incomplete response were executed.`,
          'Continue from the recorded results of earlier tools. Keep reasoning brief and issue the next small complete tool call or the required final answer. Do not repeat completed actions. Split large work into smaller calls; do not regenerate the whole solution in reasoning.')
        if (response.status === 'incomplete' && response.error) return correct(response.error,
          'The received response had an invalid representation. No tool calls from that response were executed. Use the offered tool-call interface for actions, or return the required final answer. Do not print tool-call markup as text; markup for a tool that is not offered cannot run in any form, because that tool does not exist for this routine: proceed without it, or state the limitation in your final answer. Continue from recorded results without repeating completed actions.')
        if (response.status !== 'completed') return finish({status: 'failed', content: `Generation ${response.status}`})
        if (!response.text.trim()) return correct('Model returned an empty answer without tool calls.',
          'Continue the pending task from the recorded tool results. Return a visible answer or issue the next required tool call. Do not repeat completed actions.')
        if (response.error) return correct(response.error,
          `Return a complete JSON response in the advertised final response format, including its result wrapper when required. Routine value schema: ${JSON.stringify(this.#source.definition.output ?? null)}. The diagnostic describes a representation failure, not a request for new implementation. Correct its named fields and types using the existing recorded results; do not repeat completed actions or return prose outside the JSON value.`)
        let value: Json = response.text
        try {
          if (this.#transfer || !saved.outstanding?.length && !saved.queued?.length && !messages.length) {
            if (this.#source.definition.output !== undefined) value = JSON.parse(response.text) as Json
            validateOutput(this.#source.definition, value)
          }
        } catch (error) { return correct('Model result does not satisfy the routine output schema',
          `Return a complete JSON response in the advertised final response format, including its result wrapper when required. Validation: ${error instanceof Error ? error.message : 'Invalid output'}. Schema: ${JSON.stringify(this.#source.definition.output)}. Use recorded tool results without repeating their actions.`) }
        const {feedback, ...accepted} = saved
        const next = this.#transfer?.(input, value)
        if (next) {
          // Results that arrived after this decision was prepared belong to the
          // next position. Leave them in the invocation inbox, not in lost state.
          // A transferred value is data for the next position. Only text is
          // commentary for a reader of the output port; a structured report is
          // not published as if it were an answer.
          return {...finish({status: 'completed', content: value}), next,
            consume: consume.filter(id => !saved.queued?.some(item => item.id === id)),
            ...(this.#source.port?.output && typeof value === 'string' && value.trim() ? {updates: [{kind: 'message',
              content: {type: 'response.completed', response: {id: received.id, content: value}}}]} : {})}
        }
        if (messages.length || saved.queued?.length) {
          const context = new Context(saved.context).append({...turn, results: []})
          const answered: State = {...accepted, phase: 'waiting', messages: [], notifications: [], context: context.state}
          return { ...this.#routes(messages) ? this.#route(answered, consume, messages, runtime) : await this.#request(answered, consume, input, messages, runtime),
            ...(this.#source.conversation ? { updates: [{ kind: 'message',
              content: { type: 'response.completed', response: { id: received.id, content: value } } }] } : {}) }
        }
        if (this.#source.conversation || saved.outstanding?.length) {
          const context = new Context(saved.context).append({...turn, results: []})
          return { state: { ...accepted, phase: 'waiting', messages: [], notifications: [], context: context.state },
            consume, calls: [], ...(this.#source.port?.input ? {wait: true} : {}),
            ...(this.#source.port?.output && (this.#source.conversation || typeof value === 'string') ? {updates: [{ kind: 'message' as const,
              content: { type: 'response.completed', response: { id: received.id, content: value } } }, ...this.#parked(accepted)]} : {}) }
        }
        return {...finish({ status: 'completed', content: value }),
          ...(this.#source.port?.output && typeof value === 'string' ? {updates: [{kind: 'message',
            content: {type: 'response.completed', response: {id: received.id, content: value}}}]} : {})}
      }
      const offered = this.#offered(new Context(saved.context), permissions, saved.catalogs)
      // A batch larger than the allowance would be refused whole by Control and
      // end the position without a checkpoint. The calls that fit run; the rest
      // are refused like unoffered tools, with the last call kept for the final
      // answer, so the position still reaches its checkpoint.
      const room = Math.max(0, budget.calls - this.#reserve - this.#preparationCalls() - 1)
      let fitting = 0
      const bounded = response.calls.filter(call => call.error === undefined).length > room ? {...turn, response: {...response,
        calls: response.calls.map(call => call.error !== undefined || fitting++ < room ? call : {id: call.id, name: call.name,
          error: `Tool was not executed: this position's allowance has ${budget.calls} call(s) left; final inference, mandatory preparation reads and any successor reserve must still fit, so only ${room} of the proposed calls could run. The earlier calls of this batch ran. Finish with the final answer; the work continues under a new allowance.`})}} : turn
      const executable = bounded.response.calls.filter(call => call.error === undefined)
      if (executable.some(call => !offered.has(call.name) || !Object.hasOwn(saved.callModes ?? {}, call.name)))
        return finish({status: 'failed', content: 'Model requested a tool that was not offered'})
      if (executable.some(call => !allowsTool(saved.toolChoice, call.name)))
        return finish({status: 'failed', content: 'Model requested a tool that is not allowed for this response'})
      const {feedback, ...accepted} = saved
      const next: State = { ...accepted, phase: 'tools', messages: [], pending: bounded }
      if (!executable.length) {
        const context = new Context(saved.context).append(await admittedTurn(next.pending!, calls, memory!))
        return this.#request({ ...next, pending: null, context: context.state }, consume, input, messages, runtime)
      }
      // Prose beside the calls that run is the routine's account of its work for
      // a reader of the port: a progress record, never a completed answer.
      const commentary = this.#source.port?.output ? response.text.trim() : ''
      return { state: next, consume, again: true, calls: executable.map(call => {
        const binding = offered.get(call.name)!
        return { target: binding.target, permissions: binding.permissions,
          ...(binding.async ? {async: true} : {}),
          ...(binding.output ? {output: true} : {}),
          ...(binding.limits ? {limits: binding.limits} : {}),
          ...(call.args === undefined ? {} : { args: call.args }) }
      }), ...(commentary ? {updates: [{kind: 'progress' as const, content: commentary}]} : {}) }
    }
    throw new Error('Invalid routine phase')
  }
}
