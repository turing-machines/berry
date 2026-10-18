import { hasKeys, isObject } from '../../utils/object.ts'
import { errorDiagnostic } from '../../utils/error.ts'
import { History, contentRoot, type Transaction } from '../history/history.ts'
import { State, stateChange } from '../history/state.ts'
import { address, encode, immutable, parse, type Json } from '../memory/value.ts'
import { utf8Length } from '../../utils/utf8.ts'
import { Retained } from '../memory/retained.ts'
import { prepareValues, UnresolvedContentReference } from '../memory/memory.ts'
import {readCall, readOutcome, outcomeReference, type Call, type Outcome, type OutcomeReference, type Target} from './call.ts'
import { until, type Clock } from './clock.ts'
import { eventJson, readEvent, validateReconciliation, type Event } from './events.ts'
import { Execution, executionPermissions, executionStatus, type ExecutionDetails, type ExecutionView } from './execution.ts'
import { Executions } from './executions.ts'
import { childLimits, validateLimits, type Limits } from './limits.ts'
import { type Step, type Binding } from './step.ts'
import { Bindings } from './bindings.ts'
import { executionObservation } from './observation.ts'
import { validateDefinition, validateInput, validateOutput } from './tool-definition.ts'
import type { ToolResult, RetryRequest } from './tool.ts'
import {retryDelay} from './retry.ts'
import { appendMessage, consumeMessages, portRecord, validateMessage, messageProvenance, type Message, type Port, type PortRecord, type PortState, type Update } from '../ports/port.ts'
import { Subscription } from '../ports/subscription.ts'
import { Subscriptions } from '../ports/subscriptions.ts'
import type { BundleLimits } from '../memory/bundle.ts'
import {Logger, logError} from '../../utils/log.ts'

const failure = (content: Json): Outcome => ({ status: 'failed', content })
type Program = Extract<Binding, {step: unknown}>
// Internal wakeup topic; execution, call and port ids are slash-separated paths.
const PROGRESS = 'progress'

export class AdmissionClosed extends Error {
  constructor() {super('Machine admission is closed for host shutdown')}
}

// A known refusal before any thread input is committed. Transport/storage
// failures remain unclassified and must not be reported as safe refusals.
export class ThreadInputRefusal extends Error {}

export class ThreadBusy extends Error {
  constructor() {super('Thread is busy; conditional background input was not admitted')}
}

export class Control {
  readonly #log: Logger
  readonly queries: Readonly<Pick<Executions, 'list' | 'request' | 'first' | 'latest' | 'thread' | 'session' | 'threads' | 'observe' | 'atCall' | 'owner' | 'activity' | 'events' | 'messages' | 'messageReferences' | 'recentMessages' | 'inputReceipt'>>
  readonly #history: History
  readonly #clock: Clock
  readonly #bindings: Bindings
  readonly #executions: Executions
  readonly #usage = new Map<string, { calls: number; steps: number }>()
  readonly #inFlight = new Map<string, AbortController>()
  readonly #computing = new Map<string, { execution: ExecutionView; retained: Retained; computed?: () => Step }>()
  readonly #unresolved = new Set<string>()
  readonly #released = new Set<string>()
  readonly #receivers = new Map<string, { resolve: (message: Message) => void; reject: (error: Error) => void }>()
  readonly #subscriptions = new Subscriptions()
  readonly #unwatchBindings: () => void
  readonly #capacity: number
  #pumping: Promise<void> | undefined
  #rerun: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #closed = false
  #quiescing = false
  #fault: unknown = null
  #published: number
  #checkpointed = false

  private constructor(history: History, bindings: Bindings, clock: Clock, capacity: number, log: Logger) {
    this.#log = log.scope('control').with({machineId: history.machineId})
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error('Invalid machine concurrency')
    this.#history = history
    this.#clock = clock
    this.#published = history.generation
    const queries = this.#executions = new Executions(history, clock, signal => this.#next(signal))
    this.queries = Object.freeze({ list: queries.list.bind(queries), request: queries.request.bind(queries),
      first: queries.first.bind(queries), latest: queries.latest.bind(queries), thread: queries.thread.bind(queries),
      session: queries.session.bind(queries), threads: queries.threads.bind(queries), observe: queries.observe.bind(queries),
      atCall: queries.atCall.bind(queries), owner: queries.owner.bind(queries), activity: queries.activity.bind(queries), events: queries.events.bind(queries),
      messages: queries.messages.bind(queries), messageReferences: queries.messageReferences.bind(queries), recentMessages: queries.recentMessages.bind(queries), inputReceipt: queries.inputReceipt.bind(queries) })
    this.#capacity = capacity
    this.#bindings = bindings
    this.#unwatchBindings = bindings.watch(() => this.#progressed())
  }

  // What a checkpoint holds and how Control replays History after it. Change it
  // with any change to the fold: the events it accepts, the projection it
  // builds, or the encoding of a checkpoint.
  static readonly fold = address({control: 2})

  // A checkpoint is a cache of the fold at a revision, never a second record:
  // one that does not apply is discarded and History is replayed in full.
  static async open(history: History, bindings: Bindings, clock: Clock, capacity: number, log = Logger.silent(),
    checkpoint?: Readonly<{revision: number; fold: string; bytes: Uint8Array}>): Promise<Control> {
    if (checkpoint) {
      if (checkpoint.fold === Control.fold && checkpoint.revision >= history.generation && checkpoint.revision <= history.revision) try {
        return await Control.#open(history, bindings, clock, capacity, log, checkpoint)
      } catch (error) {log.scope('control').emit('warn', 'control.checkpoint-discarded', logError(error))}
      else log.scope('control').emit('info', 'control.checkpoint-discarded', {revision: checkpoint.revision, fold: checkpoint.fold === Control.fold})
    }
    return Control.#open(history, bindings, clock, capacity, log)
  }

  static async #open(history: History, bindings: Bindings, clock: Clock, capacity: number, log: Logger,
    checkpoint?: Readonly<{revision: number; bytes: Uint8Array}>): Promise<Control> {
    const control = new Control(history, bindings, clock, capacity, log)
    const started = log.time()
    try {await control.#restore(checkpoint)}
    catch (error) {
      control.#unwatchBindings()
      control.#log.emit('error', 'control.restore', {...logError(error), outcome: 'failed', durationMs: log.elapsed(started)}); throw error
    }
    control.#log.emit('info', 'control.restore', {outcome: 'completed', durationMs: log.elapsed(started), revision: history.revision,
      generation: history.generation, ...(checkpoint ? {checkpoint: checkpoint.revision} : {}), active: control.#executions.active.size, pending: control.#unresolved.size, capacity})
    return control
  }

  // A snapshot taken at close lets the next opening fold only the suffix after
  // it. One is saved when an owner opened without its section, or once the
  // suffix outgrows max(64, revision/32) commits, so its size stays a bounded
  // multiple of the commits it saves replaying. It is a cache: a failed save is
  // logged and the next opening replays History.
  async #snapshot(): Promise<void> {
    const history = this.#history
    // An owner that replayed History instead of its section, after a fold
    // change or without one, saves a snapshot it can open from next time.
    const current = this.#checkpointed && State.restored(history)
    if (!history.available || history.revision <= history.generation
      || current && history.revision - history.snapshotted < Math.max(64, history.revision >> 5)) return
    try {await history.saveSnapshot(new Map([['state', State.section(history)], ['control', this.checkpoint()]]))}
    catch (error) {this.#log.emit('warn', 'control.snapshot-failed', logError(error))}
  }

  // The fold as of the last revision Control published.
  checkpoint(): Readonly<{revision: number; fold: string; bytes: Uint8Array}> {
    return Object.freeze({revision: this.#published, fold: Control.fold,
      bytes: new TextEncoder().encode(JSON.stringify({executions: this.#executions.snapshot(), usage: [...this.#usage], unresolved: [...this.#unresolved]}))})
  }

  async #restore(checkpoint?: Readonly<{revision: number; bytes: Uint8Array}>): Promise<void> {
    const history = this.#history
    if (checkpoint) {
      const {executions, usage, unresolved} = parse(new TextDecoder().decode(checkpoint.bytes)) as {executions: Json; usage: readonly [string, {calls: number; steps: number}][]; unresolved: readonly string[]}
      this.#executions.restore(executions)
      for (const [id, item] of usage) this.#usage.set(id, {...item})
      for (const id of unresolved) this.#unresolved.add(id)
      this.#published = checkpoint.revision
      this.#checkpointed = true
    }
    // Read a group ahead of its ordered application. Storage round trips
    // overlap without changing event order, temporal references or effects;
    // at most 32 reads are in flight, well within History's read capacity.
    let reading = 0
    const waiting: (() => void)[] = []
    const value = async (ref: string): Promise<Json> => {
      while (reading >= 32) await new Promise<void>(resolve => waiting.push(resolve))
      reading++
      try {return await history.value(ref)}
      finally {reading--; waiting.shift()?.()}
    }
    // The fold reads every commit after the checkpoint, or all of them.
    await history.hydrate(this.#published)
    for (let first = this.#published; first < history.revision; first += 64) {
      const values = new Map<string, Promise<Json>>()
      const group = await Promise.all(Array.from({length: Math.min(64, history.revision - first)}, async (_, offset) => {
        const commit = history.at(first + offset)
        const exists = (ref: string): void => {
          if (!history.has(ref, commit.sequence + 1)) throw new Error('Event references a value not yet committed')
        }
        const read = (ref: string): Promise<Json> => {
          exists(ref)
          if (!values.has(ref)) values.set(ref, value(ref))
          return values.get(ref)!
        }
        const events: Event[] = []
        for (const value of commit.events) if (contentRoot(value) === undefined && stateChange(value) === undefined) {
          events.push(await readEvent(value, read))
        }
        // Port quotas use the indexed size of each message; restoring a port
        // reads none of its message values.
        const size = (ref: string): number => {exists(ref); return history.size(ref)}
        return {commit, events, read, exists, size}
      }))
      for (const {commit, events, read, exists, size} of group)
        this.#publish(events, await this.#prepare(events, read, exists, size, true), commit.sequence)
    }
    for (const view of this.executions) this.#execution(view.id).seal()
  }

  get machineId(): string { return this.#history.machineId }
  get available(): boolean { return !this.#closed && !this.#quiescing && this.#fault === null && this.#history.available }
  get quiescing(): boolean {return this.#quiescing}
  get revision(): number { return this.#history.revision }
  get generation(): number { return this.#history.generation }
  head(revision?: number): string { return this.#history.head(revision) }
  get executions(): readonly ExecutionView[] { return this.#executions.all() }
  get targets() { return this.#bindings.targets }
  supply(bindings: readonly Binding[]): void {
    this.#available()
    this.#bindings.prepare(bindings)()
    this.#subscriptions.notify('machine')
  }
  hasTarget(target: Target): boolean { return this.#bindings.get(target) !== undefined }
  supportsSourceUpdate(target: Target, fresh = false): boolean {
    const binding = this.#bindings.get(target)?.implementation
    return !!binding && 'step' in binding && !!binding.resume && (binding.sourceUpdates === true || fresh && binding.sourceUpdates === 'fresh')
  }
  tools(target: Target): readonly string[] | undefined {
    const binding = this.#bindings.get(target)?.implementation
    return binding && 'step' in binding ? binding.tools : undefined
  }
  canResume(id: string): boolean { return this.#continuation(this.view(id)) !== undefined }
  watch(notify: (error?: Error) => void): () => void {
    this.#available()
    return this.#subscriptions.watch('machine', notify)
  }
  get unresolvedCalls() {
    return [...this.#unresolved].map(id => {
      const executionId = this.#executions.owner(id)!
      return Object.freeze({ executionId, call: this.view(executionId).calls.find(call => call.id === id)!, inFlight: this.#inFlight.has(id) })
    })
  }
  view(id: string): ExecutionView
  view(id: string, revision: number): Promise<ExecutionView>
  view(id: string, revision?: number): ExecutionView | Promise<ExecutionView> {
    return revision === undefined ? this.#execution(id).view : this.#executions.at(id, revision)
  }

  value(ref: string): Promise<Json> { return this.#history.value(ref) }
  replacement(...args: Parameters<History['replacement']>) {return this.#history.replacement(...args)}
  outcome(value: OutcomeReference): Promise<Outcome> { return readOutcome(value, ref => this.value(ref)) }
  async details(id: string): Promise<ExecutionDetails> {
    const view = this.view(id), calls = []
    let bytes = 0
    const read = async (ref: string) => {
      const value = await this.value(ref)
      bytes += Buffer.byteLength(JSON.stringify(value))
      if (bytes > 16 * 1024 * 1024) throw new Error('Execution detail allowance exceeded; use paged observations')
      return value
    }
    for (const call of view.calls) calls.push(await readCall(call, read))
    return immutable({...view, calls, outcome: view.outcome ? await readOutcome(view.outcome, read) : null})
  }
  #operands(view: ExecutionView): string[] {
    return view.calls.flatMap(call => [...(call.outcome ? [call.outcome.value.$ref] : []), ...call.attempts?.map(attempt => attempt.outcome.value.$ref) ?? []])
  }
  // The caller supplies a retained execution view, including its exact position.
  // Interpret state only through that accepted implementation, never a newer one.
  async describeState(view: ExecutionView): Promise<Json> {
    const program = this.#program(view)
    if (!program) throw new Error('Recorded state implementation is unavailable or changed')
    if (!program.describeState) throw new Error('This implementation has no public state description')
    const retained = this.#retained(view.state === null ? [] : [view.state])
    return immutable(await program.describeState(view.state === null ? null : await retained.memory.get(view.state), retained.reader))
  }

  // The exact recorded program of an execution's current position, when this
  // host supplies it. Its absence describes the host, never the work: Control
  // neither substitutes another implementation nor records an outcome for it.
  #program(view: ExecutionView): Program | undefined {
    const target = view.position?.target ?? view.target, configured = this.#bindings.get(target)
    return configured && address(configured.target) === address(target) && 'step' in configured.implementation ? configured.implementation : undefined
  }

  #retained(roots: readonly string[]): Retained {
    const revision = this.revision
    return new Retained(async ref => {
      if (!this.#history.has(ref, revision)) throw new Error('Content is outside the captured history')
      return this.value(ref)
    }, ref => this.#history.has(ref, revision), roots)
  }
  admit(bytes: Uint8Array): Promise<string> { this.#available(); return this.#history.admit(bytes) }
  retain(value: Json): Promise<string> {this.#available(); return this.#history.retain(value)}
  export(root?: string, allowance?: BundleLimits): Promise<Uint8Array> { return this.#history.export(root, allowance) }
  exportStream(root?: string, allowance?: BundleLimits): AsyncIterableIterator<Uint8Array> { return this.#history.exportStream(root, allowance) }

  async send(id: string, message: Message): Promise<number> {
    return (await this.sendBatch(id, [message]))[0]!
  }

  async sendBatch(id: string, messages: readonly Message[]): Promise<readonly number[]> {
    const held = immutable(messages)
    return this.#history.transaction(async transaction => {
      const sequences = await this.#messages(transaction, id, held, 'input')
      await this.#deliverInput(transaction, id)
      return sequences
    })
  }

  // Deliver to a thread through its existing continuation chain. Search
  // retained port receipts before selecting/resuming work: a lost reply must
  // never turn one input into another message on a later continuation.
  // Several messages are admitted together: the thread takes them in one turn.
  // The receipt is the last message's.
  async sendThread(threadId: string, message: Message | readonly Message[], limits: Limits, signal?: AbortSignal,
    admission?: Readonly<{permissions?: readonly string[]; target?: Target; idle?: boolean; check(transaction: Transaction): void | Promise<void>}>): Promise<Readonly<{executionId: string; sequence: number}>> {
    const batch: readonly Message[] = immutable(Array.isArray(message) ? message : [message]), given = immutable(limits)
    const ceiling = admission?.permissions && immutable(admission.permissions), check = admission?.check.bind(admission)
    const target = admission?.target && immutable(admission.target), idle = admission?.idle
    if (!batch.length || batch.length > 16 || new Set(batch.map(item => item.id)).size !== batch.length) throw new Error('Thread input is one to sixteen distinct messages')
    for (const item of batch) validateMessage(item, false)
    return this.#history.transaction(async transaction => {
      this.#available()
      signal?.throwIfAborted()
      const initial = this.view(threadId)
      if (initial.parentCallId !== null || initial.previousExecutionId !== undefined || !initial.target.port?.input) throw new ThreadInputRefusal('Thread input requires a thread with an input port')
      let id = threadId
      for (;;) {
        const execution = this.view(id), records = batch.map(held => portRecord(execution.ports[id]!, 'input', held.id))
        if (records.some(Boolean)) {
          if (records.some((prior, index) => !prior || prior.content !== address(batch[index]!.content)
            || address(messageProvenance(prior)) !== address(messageProvenance(batch[index]!)))) throw new Error('Conflicting thread message identity')
          return {executionId: id, sequence: records.at(-1)!.sequence}
        }
        const next = this.#executions.next(id)
        if (!next) break
        id = next
      }
      await check?.(transaction)
      const latest = this.view(id)
      if (latest.closed) throw new ThreadInputRefusal('Thread is closed')
      if (target && address(latest.target) !== address(target)) throw new ThreadInputRefusal('Thread input binding changed')
      if (idle && executionStatus(latest) === 'running') throw new ThreadBusy()
      // Retained observers and actions keep their original ceiling. A trusted
      // owner may explicitly admit input under the current conversation grant;
      // merely following a stable thread ID never broadens old authority.
      if (latest.permissions.some(permission => !(ceiling ?? initial.permissions).includes(permission)))
        throw new ThreadInputRefusal('Thread input binding or authority changed')
      validateLimits(given, this.#clock.now())
      // Work that another execution's message continues spends that
      // execution's allowance; only a host's own input brings a fresh one.
      const sender = batch.find(item => item.source && 'execution' in item.source)?.source as Readonly<{execution: string}> | undefined
      if (latest.outcome) id = await this.#resume(transaction, id, given, undefined, undefined, sender ? this.view(sender.execution).allowance : undefined)
      signal?.throwIfAborted()
      const sequence = (await this.#messages(transaction, id, batch, 'input')).at(-1)!
      await this.#deliverInput(transaction, id)
      return {executionId: id, sequence}
    })
  }

  #page(id: string, after: number, limit: number) {
    const { execution, call, port } = this.#endpoint(id)
    if (!Number.isSafeInteger(after) || after < 0 || after > port.records.length
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 128) throw new Error('Invalid port page')
    const records = port.records.slice(after, after + limit)
    const cursor = records.at(-1)?.sequence ?? after
    return immutable({ records, cursor, more: cursor < port.records.length, outcome: call ? call.outcome : execution.outcome })
  }

  async read(id: string, after = 0, limit = 64) {
    const page = this.#page(id, after, limit)
    const records = []
    for (const record of page.records) records.push({ ...record, at: this.#executions.portTime(id, record.sequence), content: await this.value(record.content) })
    return immutable({ ...page, records, outcome: page.outcome ? await this.outcome(page.outcome) : null })
  }

  subscribe(id: string, options: Readonly<{ signal: AbortSignal; after?: number; limit?: number }>) {
    this.#available()
    const after = options.after ?? 0, limit = options.limit ?? 64
    this.#page(id, after, limit)
    const deadline = this.#endpoint(id).execution.limits.deadline
    return new Subscription(async cursor => {
      this.#available()
      const { execution, call } = this.#endpoint(id)
      if (!execution.outcome && !call?.outcome && deadline <= this.#clock.now()) {
        await this.#history.transaction(async transaction => {
          if (!this.view(execution.id).outcome) await this.#finishTree(transaction, execution.id, { status: 'deadline', content: 'Execution deadline reached during port observation' })
        })
      }
      return this.read(id, cursor, limit)
    }, notify => this.#subscriptions.watch(id, notify), async signal => {
      while (deadline > this.#clock.now()) {
        signal.throwIfAborted()
        await this.#clock.wait(Math.max(1, deadline - this.#clock.now()), signal)
      }
    }, options.signal, after).stream
  }

  // A new thread: the primary thread of a new session, or one spawned inside
  // the session of its parent thread.
  async start(targetId: string, input: Json | undefined, permissions: readonly string[], limits: Limits, requestId?: string, origin?: Json,
    admission?: Readonly<{signal?: AbortSignal; check(transaction: Transaction): void | Promise<void>}>): Promise<string> {
    const held = immutable({ permissions, limits, ...(origin === undefined ? {} : {origin}) })
    const value = input === undefined ? undefined : immutable(input)
    const check = admission?.check.bind(admission), signal = admission?.signal
    return this.#history.transaction(transaction => this.#start(transaction, targetId, value, held.permissions, held.limits, requestId, held.origin, undefined,
      async transaction => {signal?.throwIfAborted(); await check?.(transaction); signal?.throwIfAborted()}))
  }

  // An execution spawns a thread in its own thread's session. The thread runs
  // that thread's agent under its grant and draws on the allowance the spawning
  // work runs under: a session's threads share one budget, as a process's
  // threads share its resources.
  spawn(callerId: string, requestId: string, admission?: Readonly<{signal?: AbortSignal; check(transaction: Transaction, permissions: readonly string[]): void | Promise<void>}>): Promise<string> {
    const check = admission?.check.bind(admission), signal = admission?.signal
    return this.#history.transaction(async transaction => {
      this.#available()
      const caller = this.view(callerId), parent = this.#executions.thread(callerId)
      const spawner = this.view(this.#executions.latest(parent)), target = spawner.position?.target ?? spawner.target
      if (!target.port?.input) throw new Error('Only a thread with an input port can spawn threads')
      const permissions = executionPermissions(spawner)
      return this.#start(transaction, target.id, undefined, permissions, this.view(caller.allowance).limits, requestId, undefined, parent,
        async transaction => {signal?.throwIfAborted(); await check?.(transaction, permissions); signal?.throwIfAborted()}, caller.allowance)
    })
  }

  async resume(id: string, limits: Limits, permissions?: readonly string[], replacement?: Readonly<{
    target: Target; origin: Json; expected?: string; resetState?: true; input?: Json; check(transaction: Transaction): void
  }>): Promise<string> {
    const held = immutable(limits), grants = permissions === undefined ? undefined : immutable(permissions)
    const selected = replacement && immutable({target: replacement.target, origin: replacement.origin,
      ...(replacement.expected === undefined ? {} : {expected: replacement.expected}),
      ...(replacement.resetState ? {resetState: true as const} : {}),
      ...(replacement.input === undefined ? {} : {input: replacement.input})})
    if (selected?.input !== undefined && !selected.resetState) throw new Error('Replacement input requires an explicitly fresh source continuation')
    const check = replacement?.check.bind(replacement)
    return this.#history.transaction(transaction => {
      check?.(transaction)
      return this.#resume(transaction, id, held, grants, selected)
    })
  }

  async #start(transaction: Transaction, targetId: string, input: Json | undefined, permissions: readonly string[], limits: Limits, requestId?: string, origin?: Json,
    parentThreadId?: string, check?: (transaction: Transaction) => Promise<void>, allowance?: string): Promise<string> {
    this.#available()
    const target = this.#bindings.get(targetId)?.target
    if (!target || target.kind !== 'step') throw new Error('Startup requires a configured step binding')
    validateInput(target.definition, input)
    if (requestId !== undefined) {
      if (typeof requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(requestId)) throw new Error('Invalid start request ID')
      const prior = this.#executions.request(requestId)
      if (prior) {
        const execution = this.view(prior)
        if (address(execution.target) !== address(target) || execution.input !== (input === undefined ? null : address(input))
          || address(execution.permissions) !== address(permissions) || (execution.origin === undefined) !== (origin === undefined)
          || execution.parentThreadId !== parentThreadId
          || address(execution.origin ?? null) !== address(origin ?? null)
          || (['calls', 'steps', 'concurrency'] as const).some(key => execution.limits[key] !== limits[key])) {
          throw new Error('Conflicting start request identity')
        }
        return prior
      }
    }
    await check?.(transaction)
    const now = this.#clock.now()
    validateLimits(limits, now)
    if (new Set(permissions).size !== permissions.length || permissions.some(id => !this.#bindings.has(id))) {
      throw new Error('Invalid execution permissions')
    }
    const id = `${this.machineId}/execution/${this.revision}`
    await this.#commit(transaction, [{ type: 'execution.started', executionId: id, at: now, target, input: input === undefined ? null : address(input),
      rootId: id, parentCallId: null, permissions, limits,
      ...(requestId === undefined ? {} : { requestId }), ...(origin === undefined ? {} : {origin}),
      ...(parentThreadId === undefined ? {} : {parentThreadId}), ...(allowance === undefined ? {} : {allowance}) }], input === undefined ? [] : [input])
    return id
  }

  // The binding selects retained state. A terminal execution is never reopened,
  // and its effects are never dispatched again. One predecessor has one successor.
  async #resume(transaction: Transaction, id: string, given: Limits, permissions?: readonly string[], replacement?: Readonly<{target: Target; origin: Json; expected?: string; resetState?: true; input?: Json}>,
    allowance?: string): Promise<string> {
    this.#available()
    const limits = allowance === undefined ? given : this.view(allowance).limits
    const previous = this.view(id)
    const existing = this.#executions.next(id)
    if (existing) {
      const successor = this.view(existing)
      if (replacement && (successor.resetState !== replacement.resetState || address(successor.target) !== address(replacement.target)
        || address(successor.origin ?? null) !== address(replacement.origin) || address(successor.permissions) !== address(permissions ?? null)
        || replacement.input !== undefined && successor.input !== address(replacement.input))) {
        throw new Error('Execution already has a different continuation')
      }
      return existing
    }
    if (replacement?.expected !== undefined && address(previous) !== replacement.expected)
      throw new Error('Conversation advanced before the reviewed configuration could apply')
    const binding = this.#continuation(previous, permissions !== undefined, replacement?.target)
    const idleUpdate = replacement !== undefined && executionStatus(previous) === 'idle'
    if (!previous.outcome && !idleUpdate || !binding
      || permissions === undefined && address(binding.target) !== address(previous.position?.target ?? previous.target)) throw new Error('Execution does not support continuation')
    // Retire an idle segment only after the replacement has accepted its state.
    // Cancellation is a lifecycle receipt, not an invented agent result. No
    // running call, pending input or unconsumed result can cross this boundary.
    const outcome: Outcome = previous.outcome ? await this.outcome(previous.outcome) : {status: 'cancelled', content: {reason: 'configuration-applied-at-idle-boundary'}}
    const granted = permissions ?? executionPermissions(previous)
    if (new Set(granted).size !== granted.length || granted.some(id => !this.#bindings.has(id))) throw new Error('Invalid continuation permissions')
    if (replacement?.resetState && (previous.calls.some(call => !call.outcome) || previous.inbox.length
      || previous.ports[id]?.pending.length || !this.supportsSourceUpdate(binding.target, true)))
      throw new Error('Fresh conversation state requires settled work and a supported explicit source update')
    const originalInput = previous.position ? previous.position.input : previous.input
    const input = replacement?.input !== undefined ? replacement.input : originalInput === null ? undefined : await this.value(originalInput)
    const inputRef = input === undefined ? null : address(input)
    const content = this.#retained([previous.state, originalInput, ...this.#operands(previous)].filter(ref => ref !== null))
    if (input !== undefined) content.memory.put(input)
    const retained = replacement?.resetState || previous.state === null ? null : await content.memory.get(previous.state)
    const messages = await this.#pending(previous.ports[id]!)
    validateInput(binding.target.definition, input)
    const at = this.#clock.now()
    validateLimits(limits, at)
    const state = await binding.resume({ state: retained, input, outcome, memory: content.memory, permissions: granted,
      budget: Object.freeze({ calls: limits.calls, steps: limits.steps, time_ms: limits.deadline - at }),
      calls: previous.calls.slice(previous.position?.offset ?? 0),
      background: previous.calls.slice(0, previous.position?.offset ?? 0),
      notifications: await Promise.all(previous.inbox.filter(id => previous.calls.slice(0, previous.position?.offset ?? 0).some(call => call.id === id)).map(async id => ({id, outcome: await this.outcome(previous.calls.find(call => call.id === id)!.outcome!)}))),
      results: await Promise.all(previous.inbox.filter(id => previous.calls.slice(previous.position?.offset ?? 0).some(call => call.id === id)).map(async id => ({ id, outcome: await this.outcome(previous.calls.find(call => call.id === id)!.outcome!) }))),
      messages })
    const next = `${this.machineId}/execution/${this.revision}`
    await this.#commit(transaction, [
      ...(idleUpdate ? [{type: 'execution.completed' as const, executionId: id, at, outcome}] : []),
      { type: 'execution.started', executionId: next, at, target: binding.target, input: inputRef,
        rootId: next, parentCallId: null, previousExecutionId: id, permissions: granted, limits,
        ...(allowance === undefined ? {} : {allowance}), ...(replacement?.resetState ? {resetState: true as const} : {}),
        ...(replacement ? {origin: replacement.origin} : {}) },
      { type: 'execution.stepped', executionId: next, at, state: address(state), consume: [], calls: [], wait: true },
    ], [...content.values, ...(input === undefined ? [] : [input]), state])
    return next
  }

  #continuation(previous: ExecutionView, replacement = false, selected?: Target) {
    const target = previous.position?.target ?? previous.target
    // A conversation's next program may describe itself differently; it must
    // still receive and answer as the conversation does. Input is revalidated.
    if (selected && (!!selected.port?.input !== !!target.port?.input || !!selected.port?.output !== !!target.port?.output))
      throw new Error('Updated continuation requires the same port directions')
    const binding = selected ? this.#bindings.get(selected) : this.#bindings.get(target) ?? (replacement ? this.#bindings.get(target.id) : undefined)
    if (previous.parentCallId !== null || previous.closed || !previous.target.port?.input || !binding?.target.port?.input
      || 'tool' in binding.implementation || !binding.implementation.resume) return undefined
    return {target: binding.target, resume: binding.implementation.resume}
  }

  // One bounded reconciliation pass; accepted continuation lives in history.
  // The returned pass always starts after this call, so it observes every
  // change made before it; callers during a running pass share one rerun.
  pump(): Promise<void> {
    if (this.#pumping) return this.#rerun ??= this.#pumping.finally(() => {this.#rerun = undefined}).then(() => this.pump())
    this.#pumping = this.#pump().finally(() => { this.#pumping = undefined })
    return this.#pumping
  }

  async #pump(): Promise<void> {
    this.#available()
    for (const id of [...this.#executions.active]) {
      await this.#history.transaction(async transaction => {
        this.#available()
        let execution = this.#execution(id)
        if (execution.view.outcome) return
        if (execution.view.limits.deadline <= this.#clock.now()) {
          await this.#finishTree(transaction, id, { status: 'deadline', content: 'Execution deadline reached' })
          return
        }
        // Accepted work waits for its exact program: while this host lacks it,
        // the execution keeps its calls, input and results unchanged. Only an
        // explicit end, its own deadline or a reviewed continuation finishes it.
        const program = this.#program(execution.view)
        if (!program) return
        for (const call of execution.view.calls) {
          if (call.dispatched && !call.outcome && !this.#inFlight.has(call.id)) {
            if (call.target && this.#bindings.preparing(call.target)) continue
            const binding = call.target && this.#bindings.get(call.target)
            if (binding && address(binding.target) === address(call.target) && 'tool' in binding.implementation && binding.implementation.tool.recover) {
              // The unresolved attempt still holds its execution's capacity.
              if (!this.#admits(execution.view)) continue
              if (this.#usage.get(execution.view.allowance)!.calls >= execution.view.limits.calls) {
                await this.#settle(transaction, call.id, {status: 'unknown', content: 'Call recovery requires remaining shared call allowance'}, false)
              } else await this.#dispatch(transaction, execution.view, call, call.args === null ? undefined : await this.value(call.args), true)
            } else await this.#settle(transaction, call.id, { status: 'unknown', content: 'Dispatch was recorded but no result was committed' }, false)
          }
        }
        execution = this.#execution(id)
        const pending = this.#computing.get(id)
        if (pending && !pending.computed) return
        this.#computing.delete(id)
        // A proposal computed from an older view is discarded and planned
        // again from the current one in this pass; no later poll replans it.
        if (pending?.computed && execution.view === pending.execution) await this.#advance(transaction, execution.view, program, pending.computed, pending.retained)
        else if (execution.ready) await this.#advance(transaction, execution.view, program)
      })
    }
    for (const id of [...this.#executions.active]) {
      // A waiting execution's planned calls wait with it. Dispatching them would
      // act for a program this host does not hold; refusing them would record
      // this host's absence of a Tool as the call's outcome.
      if (!this.#program(this.#execution(id).view)) continue
      // One admission covers every call the execution has proposed: calls of
      // one step are independent by construction and never wait for each other.
      let admitted = false
      for (const planned of this.#execution(id).view.calls) {
        if (planned.outcome || planned.childId || planned.dispatched || this.#inFlight.has(planned.id)) continue
        if (planned.target && this.#bindings.preparing(planned.target)) continue
        const args = planned.args === null ? undefined : await this.value(planned.args)
        const available = await this.#history.transaction(async transaction => {
          this.#available()
          const execution = this.#execution(id).view
          const call = execution.calls.find(value => value.id === planned.id)!
          if (execution.outcome || call.outcome || call.dispatched || this.#inFlight.has(call.id) || execution.limits.deadline <= this.#clock.now()) return true
          if (!this.#admits(execution, admitted)) return false
          admitted = true
          await this.#dispatch(transaction, execution, call, args)
          this.#executions.requeue(id)
          return true
        })
        // A later call cannot overtake a blocked earlier call merely because an
        // acknowledgement released a slot between the two admission attempts.
        if (!available) break
      }
    }
  }

  async run(id: string, signal?: AbortSignal): Promise<Outcome> {
    for (;;) {
      this.#available()
      const execution = this.view(id)
      if (execution.outcome) return this.outcome(execution.outcome)
      if (signal?.aborted) await this.cancel(id)
      // The next pass follows a change of its inputs, the earliest active
      // deadline or cancellation. Waiting is registered before this pass, so a
      // change during it is never lost.
      const pass = new AbortController()
      signal?.addEventListener('abort', () => pass.abort(), {once: true, signal: pass.signal})
      const deadline = Math.min(...[...this.#executions.active].map(active => this.view(active).limits.deadline))
      void until(this.#clock, deadline, pass.signal).then(() => pass.abort(), () => {})
      const next = this.#next(pass.signal)
      try {
        await this.pump()
        const outcome = this.view(id).outcome
        if (outcome) return this.outcome(outcome)
        await next
      } finally {pass.abort()}
    }
  }

  // Resolves at the next change of any reconciliation input: an accepted
  // commit, a settled proposal, a released IO slot or a binding. It also
  // resolves when `signal` aborts or Control stops. Registration is synchronous,
  // so a caller that has just read state cannot miss the change that follows.
  #next(signal: AbortSignal): Promise<void> {
    const {promise, resolve} = Promise.withResolvers<void>(), done = new AbortController()
    const release = this.#subscriptions.watch(PROGRESS, () => resolve())
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), {once: true, signal: done.signal})
    return promise.finally(() => {release(); done.abort()})
  }
  #progressed(): void { this.#subscriptions.notify(PROGRESS) }

  cancel(id: string): Promise<void> {
    return this.#history.transaction(async transaction => {
      this.#available()
      if (!this.view(id).outcome) await this.#finishTree(transaction, id, { status: 'cancelled', content: 'Execution cancelled; external effects may remain unresolved' })
    })
  }

  // Closing a thread ends its current work and every later input. Closing a
  // session's primary thread closes the session, each of its threads with it;
  // any other thread closes alone, as threads it spawned belong to the session.
  closeThread(id: string): Promise<void> {
    return this.#history.transaction(async transaction => {
      this.#available()
      if (this.#executions.thread(id) !== id) throw new Error('Close requires a thread ID')
      const at = this.#clock.now(), events: Event[] = []
      await this.#closeEvents(this.view(id).parentThreadId === undefined ? this.#executions.threads(id) : [id],
        {status: 'cancelled', content: 'Thread closed; external effects may remain unresolved'}, events, at)
      if (!events.length) return
      await this.#commit(transaction, events)
      for (const event of events) if (event.type === 'call.completed') this.#inFlight.get(event.callId)?.abort()
    })
  }

  async #closeEvents(threads: readonly string[], outcome: Outcome, events: Event[], at: number): Promise<void> {
    for (const thread of threads) {
      const latest = this.view(this.#executions.latest(thread))
      if (latest.closed || events.some(event => event.type === 'thread.closed' && event.executionId === latest.id)) continue
      if (!latest.outcome && !events.some(event => event.type === 'execution.completed' && event.executionId === latest.id))
        await this.#terminationEvents(latest, outcome, events, at)
      events.push({type: 'thread.closed', executionId: latest.id, at})
    }
  }

  // A response and its background work have different lifetimes. The binding
  // owns its continuation state; Control alone settles calls and admits the
  // transition. No call is aborted until that entire transition is durable.
  interrupt(id: string): Promise<void> {
    return this.#history.transaction(async transaction => {
      this.#available()
      const execution = this.view(id)
      if (execution.outcome) return
      if (!execution.target.port?.input) throw new Error('Response interruption requires an input port')
      const pending = execution.ports[id]!.pending
      const foreground = execution.calls.filter(call => !call.async && !call.outcome)
      const outcome: Outcome = {status: 'cancelled', content: 'Response interrupted; background work remains active and external effects may remain unresolved'}
      // Without its program, as without an interrupt method, nothing can retain
      // a stopped response's state: stopping is then an explicit cancellation.
      const binding = this.#program(execution)
      if (!binding?.interrupt) {
        if (execution.calls.some(call => call.async && !call.outcome)) throw new Error('This program cannot interrupt a response while retaining background work')
        await this.#finishTree(transaction, id, {status: 'cancelled', content: 'Response interrupted; external effects may remain unresolved'})
        return
      }
      if (execution.waitingInput && !execution.again && !pending.length && !execution.inbox.length && !foreground.length) return
      const at = this.#clock.now(), events: Event[] = []
      for (const call of foreground) {
        if (call.childId) await this.#terminationEvents(this.view(call.childId), outcome, events, at)
        else events.push({type: 'call.completed', executionId: id, callId: call.id, outcome, at, observed: false})
      }
      const calls = execution.calls.map(call => foreground.includes(call) ? {...call, outcome: outcomeReference(outcome)} : call)
      const consumed = [...execution.inbox, ...foreground.map(call => call.id)]
      const offset = execution.position?.offset ?? 0
      const inputRef = execution.position ? execution.position.input : execution.input
      const retained = this.#retained([execution.state, inputRef, ...this.#operands(execution)].filter(ref => ref !== null))
      retained.memory.put(outcome)
      const messages = await this.#pending(execution.ports[id]!, pending)
      const usage = this.#usage.get(execution.allowance)!
      const proposed = immutable(await binding.interrupt({
        permissions: executionPermissions(execution),
        state: execution.state === null ? null : await retained.memory.get(execution.state),
        input: inputRef === null ? undefined : await retained.memory.get(inputRef), memory: retained.memory, outcome,
        calls: calls.slice(offset), background: calls.slice(0, offset), messages,
        results: await Promise.all(calls.slice(offset).filter(call => consumed.includes(call.id)).map(async call => ({id: call.id, outcome: await readOutcome(call.outcome!, ref => retained.memory.get(ref))}))),
        notifications: await Promise.all(calls.slice(0, offset).filter(call => consumed.includes(call.id)).map(async call => ({id: call.id, outcome: await readOutcome(call.outcome!, ref => retained.memory.get(ref))}))),
        budget: {calls: Math.max(0, execution.limits.calls - usage.calls), steps: Math.max(0, execution.limits.steps - usage.steps),
          time_ms: Math.max(0, execution.limits.deadline - at)},
      }))
      if (Object.keys(proposed).some(key => key !== 'state' && key !== 'updates')) throw new Error('Invalid response interruption')
      const updates = this.#updates(execution, proposed.updates, this.revision)
      events.push({type: 'execution.stepped', executionId: id, at, state: address(proposed.state), consume: consumed,
        consumeMessages: pending, calls: [], wait: true, again: false})
      events.push(...updates.map(message => ({type: 'port.message' as const, executionId: id, at, portId: id, message})))
      await this.#commit(transaction, events, [...retained.values, proposed.state, ...proposed.updates?.map(update => update.content) ?? []])
      this.#computing.delete(id)
      for (const event of events) if (event.type === 'call.completed') this.#inFlight.get(event.callId)?.abort()
    })
  }

  #updates(execution: ExecutionView, updates: readonly Update[] | undefined, revision: number): PortRecord[] {
    if (updates === undefined) return []
    let port = execution.ports[execution.id]
    if (!Array.isArray(updates) || !port || !execution.target.port?.output) throw new Error('Execution has no output port')
    return updates.map((update, slot) => {
      if (!update || !hasKeys(update, ['content', 'kind'])) throw new Error('Invalid output update')
      const message = {id: `${execution.id}/message/${revision}/${slot}`, ...update}
      validateMessage(message, true)
      const record: PortRecord = {sequence: port!.records.length + 1, id: message.id, direction: 'output', kind: update.kind, content: address(update.content)}
      port = appendMessage(port!, execution.target.port!, record, utf8Length(encode(update.content)))
      return record
    })
  }

  cancelCall(id: string): Promise<void> {
    return this.#history.transaction(async transaction => {
      this.#available()
      const owner = this.#executions.owner(id)
      if (!owner) throw new Error('Unknown call')
      const call = this.view(owner).calls.find(call => call.id === id)!
      if (call.outcome) return
      const outcome: Outcome = {status: 'cancelled', content: 'Call cancelled; external effects may remain unresolved'}
      if (call.childId) await this.#finishTree(transaction, call.childId, outcome)
      else {
        await this.#settle(transaction, id, outcome, false)
        this.#inFlight.get(id)?.abort()
      }
    })
  }

  // The owner accepts releasing accounting after checking the external system.
  // This is not evidence of a Tool result and must never replay its effect.
  reconcile(callId: string, reason: string): Promise<void> {
    return this.#history.transaction(async transaction => {
      this.#available()
      validateReconciliation(reason)
      const executionId = this.#executions.owner(callId)
      if (!executionId) throw new Error('Unknown call')
      const call = this.view(executionId).calls.find(call => call.id === callId)!
      if (call.reconciliation) {
        if (call.reconciliation.reason !== reason) throw new Error('Call was reconciled with a different reason')
        return
      }
      if (this.#inFlight.has(callId)) throw new Error('Cannot reconcile a Tool still running in this process')
      if (!this.#unresolved.has(callId)) throw new Error('Call has no unresolved attempt')
      const at = this.#clock.now(), events: Event[] = []
      if (!call.outcome) events.push({ type: 'call.completed', executionId, callId, at, observed: false,
        outcome: { status: 'unknown', content: 'Dispatch was recorded but no result was committed' } })
      events.push({ type: 'call.reconciled', executionId, callId, at, reason })
      await this.#commit(transaction, events)
    })
  }

  // An idle port is retained unchanged; pending input, computation, descendants
  // or uncertain effects are work. Shutdown admission requires none of it.
  get idle(): boolean {
    if (this.#inFlight.size || this.#computing.size || this.#unresolved.size) return false
    for (const id of this.#executions.active) if (executionStatus(this.view(id)) !== 'idle') return false
    return true
  }

  // Inspection and admission exclusion share History's ordered transaction.
  // Only reopening the host reopens admission.
  quiesce(generation: number, releasable: () => boolean = () => true): Promise<boolean> {
    return this.#history.transaction(async () => {
      if (!Number.isSafeInteger(generation) || generation !== this.generation)
        throw new Error('Machine generation changed before shutdown admission')
      if (this.#quiescing) return true
      this.#available()
      if (!this.idle || !releasable()) return false
      this.#quiescing = true
      return true
    })
  }

  close(finalize?: () => Promise<void>, release?: () => Promise<void>): Promise<void> {
    if (this.#closing) return this.#closing
    const closing = Promise.withResolvers<void>()
    this.#closing = closing.promise
    this.#closed = true
    this.#unwatchBindings()
    this.#computing.clear()
    this.#subscriptions.close(new Error('Machine closed during port subscription'))
    for (const controller of this.#inFlight.values()) controller.abort()
    // Admission is closed before an owner captures its final durable setup.
    // The capture runs behind accepted writes, while addressed reads remain live.
    void (async () => {
      // Admission and dispatch stop first. Owned resources may still retain
      // termination receipts in State before History captures and closes.
      const errors: unknown[] = []
      try {await release?.()} catch (error) {errors.push(error)}
      try {await this.#history.close(async () => {await finalize?.(); await this.#snapshot()})} catch (error) {errors.push(error)}
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, 'Machine cleanup is unconfirmed')
    })().then(closing.resolve, closing.reject)
    return this.#closing
  }

  // A continued execution may still own resources started before its pause.
  // Traverse only its explicit predecessor chain; current grants still filter it.
  *#observationCalls(execution: ExecutionView): Iterable<Call> {
    let current: ExecutionView | undefined = execution
    while (current) {
      for (let index = current.calls.length - 1; index >= 0; index--) yield current.calls[index]!
      current = current.previousExecutionId ? this.view(current.previousExecutionId) : undefined
    }
  }

  async #advance(transaction: Transaction, execution: ExecutionView, program: Program, computed?: () => Step, retained?: Retained): Promise<void> {
    const target = execution.position?.target ?? execution.target
    const permissions = executionPermissions(execution)
    const offset = execution.position?.offset ?? 0
    const usage = this.#usage.get(execution.allowance)!
    if (usage.steps >= execution.limits.steps) {
      await this.#finishTree(transaction, execution.id, failure('Shared step allowance exhausted'))
      return
    }
    const expected = this.revision
    const inputRef = execution.position ? execution.position.input : execution.input
    retained ??= this.#retained([execution.state, inputRef, ...this.#operands(execution)].filter(ref => ref !== null))
    let step: Step
    const updates: PortRecord[] = []
    try {
      const inbox = execution.ports[execution.id]
      const messages = computed || !inbox ? [] : await this.#pending(inbox)
      const state = computed || execution.state === null ? null : await retained.memory.get(execution.state)
      const input = computed || inputRef === null ? undefined : await retained.memory.get(inputRef)
      this.#available()
      const at = this.#clock.now()
      const started = this.#log.time()
      let proposal: Step | Promise<Step>
      const observed = (outcome: string) => this.#log.emit(outcome === 'completed' ? 'debug' : 'warn', 'step.proposed', {
        executionId: execution.id, targetId: address(target), durationMs: this.#log.elapsed(started), outcome})
      try {proposal = computed ? computed() : program.step(Object.freeze({ state, input, memory: retained.memory, permissions, calls: execution.calls.slice(offset),
        background: execution.calls.slice(0, offset),
        notifications: await Promise.all(execution.inbox.filter(id => execution.calls.slice(0, offset).some(call => call.id === id)).map(async id => ({id, outcome: await this.outcome(execution.calls.find(call => call.id === id)!.outcome!)}))),
        observation: executionObservation(execution, target => {
          const bound = this.#bindings.get(target)
          return bound && 'tool' in bound.implementation && bound.implementation.tool.observe
            && address(bound.target) === address(target) ? bound.implementation.tool : undefined
        }, at, this.#observationCalls(execution)),
        budget: Object.freeze({ calls: Math.max(0, execution.limits.calls - usage.calls),
          steps: Math.max(0, execution.limits.steps - usage.steps), time_ms: Math.max(0, execution.limits.deadline - at) }),
        results: immutable(await Promise.all(execution.inbox.filter(id => execution.calls.slice(offset).some(call => call.id === id)).map(async id => ({ id, outcome: await this.outcome(execution.calls.find(call => call.id === id)!.outcome!) })))),
        messages: immutable(messages) }))}
      catch (error) {if (!computed) observed('failed'); throw error}
      if (proposal instanceof Promise) {
        // One proposal belongs to this execution, not to the shared pump or
        // journal queue. Only a later admission pass can accept its result.
        const pending: { execution: ExecutionView; retained: Retained; computed?: () => Step } = { execution, retained }
        this.#computing.set(execution.id, pending)
        const failed = (error: unknown): void => {observed('failed'); pending.computed = () => { throw error } }
        void proposal.then(value => {
          try { const held = immutable(value); pending.computed = () => held; observed('completed') }
          catch (error) { failed(error) }
        }, failed).finally(() => this.#progressed())
        return
      }
      if (!computed) observed('completed')
      step = immutable(proposal)
      if (!Array.isArray(step.calls) || !Array.isArray(step.consume)) throw new Error('Invalid step proposal')
      if (Object.keys(step).some(key => !['state', 'consume', 'calls', 'result', 'consumeMessages', 'updates', 'wait', 'again', 'next'].includes(key))
        || new Set(step.consume).size !== step.consume.length || step.consume.some(id => !execution.inbox.includes(id))) {
        throw new Error('Invalid result consumption')
      }
      let port = execution.ports[execution.id]
      if (step.again !== undefined && typeof step.again !== 'boolean') throw new Error('Invalid step continuation')
      if (step.wait !== undefined && typeof step.wait !== 'boolean' || step.wait && !execution.target.port?.input) throw new Error('Invalid input wait')
      if (step.consumeMessages !== undefined) {
        if (!port) throw new Error('Execution has no input port')
        port = consumeMessages(port, step.consumeMessages)
      }
      if (step.wait && (execution.ports[execution.id]?.pending.length ?? 0) > 0 && !step.consumeMessages?.length) {
        throw new Error('Input wait must consume available input')
      }
      updates.push(...this.#updates(execution, step.updates, expected))
      for (const request of step.calls) {
        if (!request || !(typeof request.target === 'string' || isObject(request.target))
          || Object.keys(request).some(key => !['target', 'args', 'permissions', 'output', 'async', 'limits'].includes(key))
          || request.output !== undefined && typeof request.output !== 'boolean'
          || request.async !== undefined && typeof request.async !== 'boolean'
          || (request.permissions !== undefined && (!Array.isArray(request.permissions)
            || request.permissions.some((id: unknown) => typeof id !== 'string')))) throw new Error('Invalid call request')
      }
      for (const request of step.calls) if (request.limits !== undefined) childLimits(request.limits, execution.limits, this.#clock.now())
      if (usage.calls + step.calls.length > execution.limits.calls) throw new Error('Shared call allowance exhausted')
      if (step.next && (!step.result || step.result.status !== 'completed')) throw new Error('Transfer requires a successful local result')
      if (step.result) {
        this.#validateOutcome(step.result)
        if (step.again || step.wait || step.calls.length > 0 || step.result.status === 'completed' && execution.calls.some(call => !call.outcome && (!step.next || !call.async))) throw new Error('Cannot return with open calls or input wait')
        if (step.result.status === 'completed' && !step.next && execution.inbox.some(id => !step.consume.includes(id)
          && execution.calls.slice(0, offset).some(call => call.id === id))) throw new Error('Cannot finish before consuming inherited call results')
        if (step.result.status === 'completed') validateOutput(target.definition, step.result.content)
      }
      if (step.next) {
        if (Object.keys(step.next).some(key => !['target', 'args', 'permissions'].includes(key))) throw new Error('Invalid transfer')
        const next = this.#bindings.describe(step.next.target)
        const grants = step.next.permissions ?? permissions
        if (!next || next.kind !== 'step' || !permissions.includes(next.id) || new Set(grants).size !== grants.length
          || grants.some(id => !permissions.includes(id))) throw new Error('Transfer target or permissions unavailable')
        if (next.port && (!execution.target.port || next.port.input && !execution.target.port.input || next.port.output && !execution.target.port.output)) throw new Error('Transfer requires compatible invocation ports')
        validateInput(next.definition, step.next.args)
      }
      if (!step.result && !step.again && !step.wait && step.calls.length === 0 && execution.calls.every(call => call.outcome)) {
        throw new Error('Step has no continuation or pending call')
      }
    } catch (error) {
      if (expected !== this.revision) throw new Error('Stale step proposal')
      this.#log.emit('warn', 'step.admission', {executionId: execution.id, rootId: execution.rootId,
        targetId: address(target), revision: expected, phase: 'proposal', outcome: 'refused', ...logError(error)})
      await this.#finishTree(transaction, execution.id, failure(`Program proposed an invalid transition: ${error instanceof Error
        ? error.message.slice(0, 2048) : 'Step threw a non-Error value'}`))
      return
    }
    if (expected !== this.revision) throw new Error('Stale step proposal')
    if (execution.limits.deadline <= this.#clock.now()) {
      await this.#finishTree(transaction, execution.id, { status: 'deadline', content: 'Deadline reached during step computation' })
      return
    }
    const at = this.#clock.now()
    const calls: Call[] = []
    const followups: Event[] = []
    const values: Json[] = [...retained.values, step.state, ...(step.updates ?? []).map(update => update.content)]
    for (const [slot, request] of step.calls.entries()) {
      const id = `${this.machineId}/call/${expected}/${slot}`
      const target = this.#bindings.describe(request.target) ?? null
      let rejection: string | null = null
      const grants: readonly string[] = request.permissions ?? permissions
      try {
        if (!target || !permissions.includes(target.id)) throw new Error('Target is unavailable or not granted')
        if (new Set(grants).size !== grants.length || grants.some(id => !permissions.includes(id))) {
          throw new Error('Child permissions exceed the caller')
        }
        validateInput(target.definition, request.args)
        if (request.output && (!target.port?.output || !execution.target.port?.output)) throw new Error('Output forwarding requires both output ports')
      } catch (error) {
        rejection = `Call was rejected before dispatch: ${error instanceof Error ? error.message : 'Invalid call'}`
      }
      const childId = rejection === null && target?.kind === 'step' ? `${id}/execution` : null
      const call: Call = { id, target, args: request.args === undefined ? null : address(request.args), childId, dispatched: false, outcome: null,
        ...(rejection !== null ? {rejected: true} : {}), ...(request.async ? {async: true} : {}),
        ...(rejection === null && request.output ? { output: true } : {}) }
      calls.push(call)
      if (request.args !== undefined) values.push(request.args)
      if (rejection) followups.push({ type: 'call.completed', executionId: execution.id, callId: id, at, outcome: failure(rejection), observed: false })
      // A child with limits of its own becomes the allowance of its subtree; any other child shares the caller's.
      if (childId && target) followups.push({ type: 'execution.started', executionId: childId, at, target,
        input: call.args, rootId: execution.rootId, parentCallId: id, permissions: grants,
        ...(request.limits === undefined ? { limits: execution.limits, allowance: execution.allowance }
          : { limits: childLimits(request.limits, execution.limits, at), allowance: childId }) })
    }
    const events: Event[] = [{ type: 'execution.stepped', executionId: execution.id, at, state: address(step.state), consume: step.consume, calls,
      ...(step.consumeMessages === undefined ? {} : { consumeMessages: step.consumeMessages }),
      ...(step.again === undefined ? {} : { again: step.again }),
      ...(step.wait === undefined ? {} : { wait: step.wait }) }, ...followups,
    ...updates.map(message => ({ type: 'port.message' as const, executionId: execution.id, at, portId: execution.id, message }))]
    if (step.next) {
      const next = this.#bindings.describe(step.next.target)!
      if (step.next.args !== undefined) values.push(step.next.args)
      events.push({type: 'execution.advanced', executionId: execution.id, at, target: next,
        input: step.next.args === undefined ? null : address(step.next.args), permissions: step.next.permissions ?? permissions,
        offset: execution.calls.length, outcome: step.result!})
    } else if (step.result) await this.#terminationEvents(execution, step.result, events, at)
    try { await this.#commit(transaction, events, values, expected) }
    catch (error) {
      if (this.#fault !== null) throw error
      this.#log.emit('warn', 'step.admission', {executionId: execution.id, rootId: execution.rootId,
        targetId: address(target), revision: expected, phase: 'output', outcome: 'refused', ...logError(error),
        ...(error instanceof UnresolvedContentReference ? {reason: 'unresolved-content-reference', valueId: error.ref} : {})})
      await this.#finishTree(transaction, execution.id, failure('Program output could not be admitted'))
    }
    for (const event of events) if (event.type === 'call.completed' && !event.observed) this.#inFlight.get(event.callId)?.abort()
  }

  async #dispatch(transaction: Transaction, execution: ExecutionView, call: Call, args: Json | undefined, recovering = false, waited = false): Promise<void> {
    const binding = call.target ? this.#bindings.get(call.target) : undefined
    if (!binding || !call.target || address(binding.target) !== address(call.target)
      || !('tool' in binding.implementation) || !execution.permissions.includes(binding.target.id)) {
      this.#log.emit('warn', 'call.admission', {executionId: execution.id, callId: call.id, outcome: 'refused', reason: 'binding-unavailable'})
      await this.#settle(transaction, call.id, failure({reason: 'resource_unavailable',
        ...(call.target ? {target: call.target.id} : {}),
        message: 'Recorded tool binding is unavailable or changed. This admission dispatched no external operation; earlier uncertain attempts remain unconfirmed.'}), false)
      return
    }
    const controller = new AbortController()
    if (!recovering && !waited && call.retry && call.retry.at > this.#clock.now()) {
      // The accepted retry has not dispatched. A restart preserves its original
      // absolute wait; cancellation needs no external reconciliation for it.
      this.#inFlight.set(call.id, controller)
      void this.#clock.wait(call.retry.at - this.#clock.now(), controller.signal).then(() => {
        if (this.#closed || controller.signal.aborted) return
        return this.#history.transaction(async next => {
          const current = this.view(execution.id), pending = current.calls.find(item => item.id === call.id)!
          if (current.outcome || pending.outcome || controller.signal.aborted) return
          if (current.limits.deadline <= this.#clock.now()) {
            await this.#finishTree(next, current.id, {status: 'deadline', content: 'Execution deadline reached during resource retry wait'})
            return
          }
          if (!this.#admits(current)) return
          await this.#dispatch(next, current, pending, args, false, true)
        })
      }).catch(error => {
        if (!this.#closed && !controller.signal.aborted) {
          this.#fault = error; this.#subscriptions.close(new Error('Resource retry wait failed', {cause: error}))
        }
      }).finally(() => {if (this.#inFlight.get(call.id) === controller) {this.#inFlight.delete(call.id); this.#progressed()}})
      return
    }
    await this.#commit(transaction, [{ type: recovering ? 'call.recovering' : 'call.dispatched', executionId: execution.id, callId: call.id, at: this.#clock.now() }])
    if (this.#closed) return
    this.#inFlight.set(call.id, controller)
    const observing = recovering || call.retry?.mode === 'recover'
    const started = this.#log.time()
    let work: Promise<ToolResult | undefined>
    try {
      const tool = binding.implementation.tool
      const retained = this.#retained(call.args === null ? [] : [call.args])
      if (execution.limits.deadline > this.#clock.now() && call.args !== null) await retained.memory.get(call.args)
      const authority = execution.position && execution.calls.findIndex(item => item.id === call.id) < execution.position.offset
        ? executionPermissions(await this.queries.atCall(call.id)) : executionPermissions(execution)
      // Loading cold operands can outlive host withdrawal. Retain the original
      // dispatch fact, but never begin an operation from that closed owner.
      controller.signal.throwIfAborted()
      // Both persistence and cold content reads can consume the allowance.
      if (execution.limits.deadline <= this.#clock.now()) {
        const outcome: Outcome = {status: 'deadline', content: 'Deadline elapsed before invoking the tool'}
        await this.#finishTree(transaction, execution.id, outcome)
        // Skipping recovery cannot establish what the original attempt did.
        if (!recovering) await this.#commit(transaction, [{type: 'call.observed', executionId: execution.id, callId: call.id, at: this.#clock.now(), outcome}])
        this.#inFlight.delete(call.id)
        this.#progressed()
        return
      }
      work = (observing ? tool.recover! : tool.execute)(args, { id: call.id, signal: controller.signal, memory: retained.reader, permissions: authority,
        ...(call.attempts?.length ? {attempt: {id: call.retry!.operation, number: call.attempts.length}} : {}),
        ...(call.target.port ? { port: this.#port(call.id, controller.signal, call.attempts?.length), output: call.output === true } : {}) })
    } catch (error) { work = Promise.reject(error) }
    let observed = !observing
    let retry: RetryRequest | undefined
    let phase: 'execute' | 'recover' | 'validate_result' = observing ? 'recover' : 'execute'
    void Promise.resolve(work).then(result => {
      if (observing && result === undefined) return {status: 'unknown' as const, content: 'Tool could not establish the interrupted call outcome'}
      phase = 'validate_result'
      if (result === undefined) throw new Error('Invalid tool result')
      const copy = immutable(result)
      if (!hasKeys(copy, ['content', 'isError'], ['retry']) || typeof copy.isError !== 'boolean') throw new Error('Invalid tool result')
      if (copy.retry !== undefined) {
        if (!copy.isError) throw new Error('A successful resource result cannot request retry')
        retryDelay(call.id, copy.retry, 1)
        retry = copy.retry
      }
      if (!copy.isError) validateOutput(binding.target.definition, copy.content)
      // A returned value must have a complete retained closure before it can
      // count as a valid observation. Use Memory's admission law, including
      // for error results, so a broken reference is an uncertain Tool outcome.
      prepareValues([copy.content], ref => this.#history.has(ref))
      observed = true
      return { status: copy.isError ? 'failed' as const : 'completed' as const, content: copy.content }
    }).catch((error): Outcome => ({ status: 'unknown', content: { error: {
      type: 'tool_exception', phase, message: 'Tool did not provide a valid result; external outcome is unknown',
      cause: errorDiagnostic(error),
    } } })).then(outcome => {
      this.#log.emit(outcome.status === 'completed' ? 'info' : 'warn', 'tool.observed', {executionId: execution.id,
        callId: call.id, durationMs: this.#log.elapsed(started), outcome: outcome.status, recovering: observing,
        attempt: (call.attempts?.length ?? 0) + 1})
      if (!this.#closed && this.#fault === null) return this.#history.transaction(transaction => this.#settle(transaction, call.id, outcome, observed, retry))
    }).catch(error => { this.#fault = error; this.#subscriptions.close(new Error('Control stopped after a storage failure', { cause: error })) }).finally(() => {
      if (call.target?.port) controller.abort()
      this.#inFlight.delete(call.id)
      this.#progressed()
    })
  }

  #endpoint(id: string) {
    const execution = this.view(this.#executions.has(id) ? id : this.#executions.owner(id) ?? '')
    const call = id === execution.id ? undefined : execution.calls.find(call => call.id === id && !call.childId)
    const definition = id === execution.id ? execution.target.port : call?.target?.port
    const port = Object.hasOwn(execution.ports, id) ? execution.ports[id] : undefined
    if (!definition || !port) throw new Error('Endpoint has no declared port')
    return { execution, call, definition, port }
  }

  async #portOpen(transaction: Transaction, id: string) {
    this.#available()
    const endpoint = this.#endpoint(id)
    if (endpoint.execution.outcome || endpoint.call?.outcome) throw new Error('Port is closed')
    if (endpoint.execution.limits.deadline <= this.#clock.now()) {
      await this.#finishTree(transaction, endpoint.execution.id, { status: 'deadline', content: 'Execution deadline reached during port IO' })
      throw new Error('Port deadline reached')
    }
    return endpoint
  }

  async #messages(transaction: Transaction, id: string, messages: readonly (Message | (Message & Update))[], direction: 'input' | 'output'): Promise<readonly number[]> {
    this.#available()
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 128) throw new Error('Invalid port batch size')
    const copies = immutable(messages)
    const { execution, definition } = this.#endpoint(id)
    let { port } = this.#endpoint(id)
    const events: Event[] = [], values: Json[] = [], sequences: number[] = []
    for (const copy of copies) {
      validateMessage(copy, direction === 'output')
      const kind = 'kind' in copy ? copy.kind : 'message'
      const ref = address(copy.content)
      const prior = portRecord(port, direction, copy.id)
      if (prior) {
        if (prior.kind !== kind || prior.content !== ref || address(messageProvenance(prior)) !== address(messageProvenance(copy))) throw new Error('Conflicting port message identity')
        sequences.push(prior.sequence)
        continue
      }
      await this.#portOpen(transaction, id)
      const record: PortRecord = { sequence: port.records.length + 1, id: copy.id, direction, kind, content: ref, ...messageProvenance(copy) }
      port = appendMessage(port, definition, record, utf8Length(encode(copy.content)))
      events.push({ type: 'port.message', executionId: execution.id, at: this.#clock.now(), portId: id, message: record })
      values.push(copy.content)
      sequences.push(record.sequence)
    }
    if (events.length) await this.#commit(transaction, events, values)
    return Object.freeze(sequences)
  }

  #port(id: string, signal: AbortSignal, attempt?: number): Port {
    signal.addEventListener('abort', () => {
      this.#receivers.get(id)?.reject(new Error('Port receiver closed'))
      this.#receivers.delete(id)
    }, { once: true })
    const emitBatch = async (messages: readonly (Message & Update)[]): Promise<readonly number[]> => {
      this.#available()
      // One logical Port retains every attempt. Namespace repeat-local output
      // identities without exposing a second Port or changing caller authority.
      const held = immutable(attempt ? messages.map(message => ({...message,
        id: address({attempt, id: message.id})})) : messages)
      return this.#history.transaction(transaction => {
        if ((this.#endpoint(id).call?.attempts?.length ?? 0) !== (attempt ?? 0)) throw new Error('Resource attempt output is closed')
        return this.#messages(transaction, id, held, 'output')
      })
    }
    return Object.freeze({
      emit: async (message: Message & Update) => (await emitBatch([message]))[0]!,
      emitBatch,
      receive: async (): Promise<Message> => {
        this.#available()
        const accepted = await this.#history.transaction(async transaction => {
          const { definition } = await this.#portOpen(transaction, id)
          if (!definition.input || signal.aborted) throw new Error('Port input is closed')
          if (this.#receivers.has(id)) throw new Error('Only one pending port receive is allowed')
          const message = await this.#takeInput(transaction, id)
          signal.throwIfAborted()
          if (message) return { message: Promise.resolve(message) }
          const pending = new Promise<Message>((resolve, reject) => { this.#receivers.set(id, { resolve, reject }) })
          // Cancellation can arrive before the caller receives the waiter.
          void pending.catch(() => {})
          return { message: pending }
        })
        return accepted.message
      },
    })
  }

  async #takeInput(transaction: Transaction, id: string): Promise<Message | null> {
    const { execution, call, port } = await this.#portOpen(transaction, id)
    if (!call?.dispatched) throw new Error('Input delivery requires a dispatched Tool')
    const next = port.pending[0]
    if (next === undefined) return null
    const record = portRecord(port, 'input', next)!
    const content = await this.value(record.content)
    await this.#commit(transaction, [{ type: 'port.consumed', executionId: execution.id, at: this.#clock.now(), portId: id, messages: [next] }])
    await this.#portOpen(transaction, id)
    return Object.freeze({ id: next, content, ...messageProvenance(record) })
  }

  // The input messages a program receives: each pending record with its
  // content and the provenance its admitting host stated.
  async #pending(port: PortState, ids: readonly string[] = port.pending): Promise<Message[]> {
    return Promise.all(ids.map(async messageId => {
      const record = portRecord(port, 'input', messageId)!
      return {id: messageId, content: await this.value(record.content), ...messageProvenance(record)}
    }))
  }

  async #deliverInput(transaction: Transaction, id: string): Promise<void> {
    const receiver = this.#receivers.get(id)
    if (!receiver || !this.#endpoint(id).port.pending.length) return
    this.#receivers.delete(id)
    try {
      const message = await this.#takeInput(transaction, id)
      if (!message) throw new Error('Port receiver woke without input')
      receiver.resolve(message)
    } catch (error) { receiver.reject(error instanceof Error ? error : new Error('Port input delivery failed')) }
  }

  async #settle(transaction: Transaction, callId: string, outcome: Outcome, observed: boolean, retry?: RetryRequest): Promise<void> {
    const owner = this.#executions.owner(callId)
    if (!owner) throw new Error('Unknown call')
    const call = this.view(owner).calls.find(item => item.id === callId)!
    const at = this.#clock.now()
    if (!call.outcome && observed && this.view(owner).limits.deadline <= at) {
      await this.#finishTree(transaction, owner, { status: 'deadline', content: 'Execution deadline reached before result acceptance' })
      await this.#commit(transaction, [{ type: 'call.observed', executionId: owner, callId, outcome, at }])
      return
    }
    if (call.outcome) {
      if (observed) await this.#commit(transaction, [{ type: 'call.observed', executionId: owner, callId, outcome, at }])
      return
    }
    if (retry && observed && outcome.status === 'failed') {
      const execution = this.view(owner), delay = retryDelay(callId, retry, (call.attempts?.length ?? 0) + 1)
      const binding = call.target && this.#bindings.get(call.target)
      const canRecover = binding && 'tool' in binding.implementation && binding.implementation.tool.recover
      if ((retry.mode !== 'recover' || canRecover) && delay !== undefined && at + delay < execution.limits.deadline
        && this.#usage.get(execution.allowance)!.calls < execution.limits.calls) {
        await this.#commit(transaction, [{type: 'call.retrying', executionId: owner, callId, outcome, delay_ms: delay, at,
          ...(retry.mode ? {mode: retry.mode} : {})}])
        return
      }
      // A failed observation is not a settled external operation. Preserve the
      // original reservation if cancellation or an allowance ends observation.
      if (retry.mode === 'recover') observed = false
    }
    await this.#commit(transaction, [{ type: 'call.completed', executionId: owner, callId, outcome, at, observed }])
  }

  async #finishTree(transaction: Transaction, id: string, outcome: Outcome): Promise<void> {
    const events: Event[] = []
    const at = this.#clock.now()
    await this.#terminationEvents(this.view(id), outcome, events, at)
    await this.#commit(transaction, events)
    for (const event of events) if (event.type === 'call.completed') this.#inFlight.get(event.callId)?.abort()
  }

  // A deadline closes the whole tree, yet each program in it ends with its own
  // checkpoint: the position it was at and that position's exact input, so
  // that a caller can continue the same work under another allowance. Open
  // Tool calls keep the plain outcome; their effects are uncertain, not resumable.
  async #terminationEvents(execution: ExecutionView, outcome: Outcome, events: Event[], at: number): Promise<void> {
    for (const call of execution.calls) {
      if (call.outcome) continue
      if (call.childId) await this.#terminationEvents(this.view(call.childId), outcome, events, at)
      else events.push({type: 'call.completed', executionId: execution.id, callId: call.id, at, outcome, observed: false})
    }
    this.#completionEvents(execution, await this.#checkpoint(execution, outcome), events, at)
    // A session lives while its primary thread can continue. Its end closes the
    // session's other threads, as a process's exit ends all of its threads.
    const thread = this.#executions.first(execution.id)
    if (execution.parentCallId === null && this.view(thread).parentThreadId === undefined && !this.#continuation(execution))
      await this.#closeEvents(this.#executions.threads(thread).filter(id => id !== thread),
        {status: 'cancelled', content: 'Session ended; external effects may remain unresolved'}, events, at)
  }

  async #checkpoint(execution: ExecutionView, outcome: Outcome): Promise<Outcome> {
    if (outcome.status !== 'deadline' || typeof outcome.content !== 'string') return outcome
    const target = execution.position?.target ?? execution.target
    if (target.kind !== 'step') return outcome
    const input = execution.position ? execution.position.input : execution.input
    return {status: 'deadline', content: immutable({reason: outcome.content, position: target.definition.name,
      ...(input === null ? {} : {input: await this.#history.value(input)})})}
  }

  #completionEvents(execution: ExecutionView, outcome: Outcome, events: Event[], at: number): void {
    events.push({ type: 'execution.completed', executionId: execution.id, outcome, at })
    if (execution.parentCallId) {
      const owner = this.#executions.owner(execution.parentCallId)!
      events.push({ type: 'call.completed', executionId: owner, callId: execution.parentCallId, outcome, at, observed: false })
    }
  }

  async #commit(transaction: Transaction, events: readonly Event[], values: readonly Json[] = [], expected = this.revision): Promise<void> {
    this.#available()
    const payloads: Json[] = [...values, ...events.flatMap(event => 'outcome' in event ? [event.outcome as Json] : [])]
    const added = new Map(payloads.map(value => [address(value), immutable(value)]))
    const read = async (ref: string): Promise<Json> => added.has(ref) ? added.get(ref)! : this.value(ref)
    const exists = (ref: string): void => {
      if (!added.has(ref) && !this.#history.has(ref)) throw new Error(`Unknown value: ${ref}`)
    }
    const size = (ref: string): number => added.has(ref) ? utf8Length(encode(added.get(ref)!)) : this.#history.size(ref)
    const frozen = immutable(this.#forward(events))
    const projections = await this.#prepare(frozen, read, exists, size)
    try { await transaction.commit(expected, frozen.map(eventJson), payloads) }
    catch (error) {
      // History distinguishes refusal before append from uncertain storage IO.
      // Invalid content cannot stop unrelated work or poison later admission.
      if (!this.#history.available) {
        this.#log.emit('error', 'control.storage-failed', {...logError(error), outcome: 'unknown', revision: this.revision})
        this.#fault = error
        this.#subscriptions.close(new Error('Control stopped after a storage failure; reopen to reconcile', { cause: error }))
      }
      throw error
    }
    this.#publish(frozen, projections)
    // Only newly acknowledged commits produce operational events. Restoration
    // uses #publish directly and cannot look like another dispatch or success.
    for (const event of frozen) this.#log.emit(event.type === 'execution.stepped' || event.type.startsWith('port.') ? 'debug'
      : 'outcome' in event && ['failed', 'unknown', 'deadline'].includes(event.outcome.status) ? 'warn' : 'info', event.type, () => ({
        executionId: event.executionId, revision: this.revision - 1,
        ...('callId' in event ? {callId: event.callId} : {}),
        ...('outcome' in event ? {outcome: event.outcome.status} : {}),
        ...('observed' in event ? {observed: event.observed} : {}),
        ...(event.type === 'execution.started' ? {rootId: event.rootId, parentCallId: event.parentCallId ?? undefined,
          targetId: address(event.target)} : {}),
        ...(event.type === 'execution.stepped' ? {count: event.calls.length} : {}),
        ...(event.type === 'call.retrying' ? {delayMs: event.delay_ms, mode: event.mode ?? 'execute'} : {}),
      }))
    this.#log.emit('debug', 'control.capacity', {active: this.#executions.active.size, pending: this.#unresolved.size,
      count: this.#inFlight.size, capacity: this.#capacity})
    for (const session of new Set(frozen.flatMap(event => event.type === 'thread.closed' ? [this.#executions.session(event.executionId)] : [])))
      if (!this.#released.has(session) && this.view(this.#executions.latest(session)).closed)
        void this.#release(session).catch(error => this.#log.emit('warn', 'control.release-failed', {session, ...logError(error)}))
  }

  // What the calls of a closed session left running ends with it, as its
  // services do. Work that merely finished keeps what it published for later
  // use. A host that stops first leaves each such effect to its own fixed
  // lifetime; durable services are reconciled by Hosting.
  async #release(session: string): Promise<void> {
    this.#released.add(session)
    for (const thread of this.#executions.threads(session)) for (const callId of this.#executions.threadCalls(thread)) {
      const call = this.view(this.#executions.owner(callId)!).calls.find(item => item.id === callId)
      const binding = call?.outcome && call.target ? this.#bindings.get(call.target) : undefined
      if (!binding || address(binding.target) !== address(call!.target!) || !('tool' in binding.implementation)) continue
      await binding.implementation.tool.release?.(callId).catch(error => this.#log.emit('warn', 'control.release-failed', {callId, ...logError(error)}))
    }
  }

  // Forward only explicitly connected output. Source and destinations commit
  // together; no observer, background relay or independently writable cursor.
  // A forwarded copy names its origin: the execution that published the record
  // and the call it came through, so that a reader can tell its own model's
  // words from a connected child's without decoding record identities.
  #forward(events: readonly Event[]): readonly Event[] {
    const expanded: Event[] = []
    const sequences = new Map<string, number>()
    for (const event of events) {
      expanded.push(event)
      if (event.type !== 'port.message' || event.message.direction !== 'output') continue
      sequences.set(event.portId, event.message.sequence)
      let source = event
      for (;;) {
        const execution = this.view(source.executionId)
        const callId = source.portId === execution.id ? execution.parentCallId : source.portId
        if (!callId) break
        const owner = this.view(this.#executions.owner(callId)!)
        const call = owner.calls.find(call => call.id === callId)!
        if (!call.output) break
        const port = owner.ports[owner.id]!
        const message: PortRecord = { ...source.message, id: `${source.portId}/output/${source.message.sequence}`,
          sequence: (sequences.get(owner.id) ?? port.records.length) + 1,
          source: source.message.source ?? { execution: source.executionId, thread: this.#executions.thread(source.executionId), call: callId } }
        // Full quota validation follows in #prepare, before any append.
        sequences.set(owner.id, message.sequence)
        source = { type: 'port.message', executionId: owner.id, portId: owner.id, at: event.at, message }
        expanded.push(source)
      }
    }
    return expanded
  }

  async #prepare(events: readonly Event[], read: (ref: string) => Promise<Json>, exists: (ref: string) => void, size: (ref: string) => number, replay = false): Promise<Map<string, Execution>> {
    const changed = new Map<string, Execution>()
    const unresolved = replay ? this.#unresolved : new Set(this.#unresolved)
    for (const event of events) {
      if (!replay) await readEvent(eventJson(event), read)
      if (event.type === 'call.reconciled' && !unresolved.has(event.callId)) throw new Error('Call has no unresolved attempt')
      if (event.type === 'call.dispatched') unresolved.add(event.callId)
      else if (event.type === 'call.retrying' && event.mode !== 'recover' || event.type === 'call.reconciled' || event.type === 'call.observed'
        || event.type === 'call.completed' && event.observed) unresolved.delete(event.callId)
      if ('outcome' in event) this.#validateOutcome(event.outcome)
      if (event.type === 'execution.started') {
        if (this.#executions.has(event.executionId) || changed.has(event.executionId)) throw new Error('Duplicate execution')
        if (event.resetState !== undefined && (event.resetState !== true || event.previousExecutionId === undefined)) throw new Error('State reset requires an explicit continuation')
        if (event.origin !== undefined && event.parentCallId !== null) throw new Error('Only a root execution may declare origin')
        if (event.parentThreadId !== undefined) {
          const parent = changed.get(event.parentThreadId)?.view ?? this.#executions.get(event.parentThreadId)?.view
          if (event.parentCallId !== null || event.previousExecutionId !== undefined || !parent || parent.parentCallId !== null
            || parent.previousExecutionId !== undefined || this.view(this.#executions.latest(parent.id)).closed) throw new Error('A thread is spawned by an open thread')
        }
        // A root draws on another allowance only as a spawned thread of the same
        // session or as a continuation that another execution's message causes.
        if (event.parentCallId === null && event.allowance !== undefined && event.allowance !== event.executionId) {
          const owner = changed.get(event.allowance)?.view ?? this.#executions.get(event.allowance)?.view
          if (!owner || owner.allowance !== owner.id || event.parentThreadId === undefined && event.previousExecutionId === undefined
            || event.parentThreadId !== undefined && this.#executions.session(owner.id) !== this.#executions.session(event.parentThreadId))
            throw new Error('A root draws only on an existing allowance of its own session or of the work that continues it')
        }
        if (event.previousExecutionId !== undefined) {
          const previous = changed.get(event.previousExecutionId)?.view ?? this.#executions.get(event.previousExecutionId)?.view
          if (!previous?.outcome || previous.parentCallId !== null || event.parentCallId !== null
            || event.rootId !== event.executionId || event.requestId !== undefined
            || (previous.position?.target ?? previous.target).id !== event.target.id && (event.origin === undefined
              || address((previous.position?.target ?? previous.target).definition) !== address(event.target.definition)
              || address(previous.target.port ?? null) !== address(event.target.port ?? null))
            || previous.target.kind !== 'step' || event.target.kind !== 'step'
            || !previous.target.port?.input || !event.target.port?.input
            || (previous.position ? previous.position.input : previous.input) !== event.input && !(event.resetState && event.origin !== undefined)
            || this.#executions.next(event.previousExecutionId) !== undefined
            || [...changed.values()].some(execution => execution.view.previousExecutionId === event.previousExecutionId)) {
            throw new Error('Invalid execution continuation')
          }
        }
        if (event.requestId !== undefined && (typeof event.requestId !== 'string' || !/^[a-zA-Z0-9._:-]{1,128}$/.test(event.requestId)
          || event.parentCallId !== null || event.rootId !== event.executionId || this.#executions.request(event.requestId)
          || [...changed.values()].some(execution => execution.view.requestId === event.requestId))) throw new Error('Invalid or duplicate start receipt')
        validateDefinition(event.target.definition)
        if (event.input !== null) exists(event.input)
        changed.set(event.executionId, new Execution(event, replay))
      } else {
        let execution = changed.get(event.executionId)
        if (!execution) {
          execution = replay ? this.#execution(event.executionId) : new Execution(this.view(event.executionId))
          changed.set(event.executionId, execution)
        }
        await execution.apply(event, read, exists, size)
      }
    }
    return changed
  }

  #publish(events: readonly Event[], changed: ReadonlyMap<string, Execution>, sequence = this.revision - 1): void {
    this.#executions.publish(events, changed, sequence)
    this.#published = sequence + 1
    for (const event of events) {
      if (event.type === 'execution.started') {
        if ((event.allowance ?? event.rootId) === event.executionId) this.#usage.set(event.executionId, { calls: 0, steps: 0 })
      } else if (event.type === 'execution.stepped') {
        const usage = this.#usage.get(this.view(event.executionId).allowance)!
        usage.steps++
        usage.calls += event.calls.length
      } else if (event.type === 'execution.completed') {
        this.#computing.delete(event.executionId)
      } else if (event.type === 'call.recovering' || event.type === 'call.retrying') {
        this.#usage.get(this.view(event.executionId).allowance)!.calls++
        if (event.type === 'call.retrying' && event.mode !== 'recover') this.#unresolved.delete(event.callId)
      }
      else if (event.type === 'call.dispatched') this.#unresolved.add(event.callId)
      else if (event.type === 'call.reconciled' || event.type === 'call.observed' || (event.type === 'call.completed' && event.observed)) this.#unresolved.delete(event.callId)
    }
    const endpoints = new Set(events.flatMap(event => event.type === 'port.message' ? [event.portId]
      : event.type === 'call.completed' ? [event.callId] : event.type === 'execution.completed' ? [event.executionId] : []))
    for (const id of endpoints) this.#subscriptions.notify(id)
    this.#subscriptions.notify('machine')
    this.#progressed()
  }

  // Executions hold capacity, not their individual calls. An execution holds
  // it while any of its attempts is dispatched or unresolved, including work
  // still physically running after cancellation or lost with its owner. The
  // allowance's `concurrency` and the machine capacity bound how many
  // executions hold capacity at once; one already holding it is admitted.
  // Each live attempt or retry wait can need one History admission to record
  // its outcome, so they stay within half of that bounded queue and output,
  // input and lifecycle commits always fit beside them.
  #admits(execution: ExecutionView, admitted = false): boolean {
    if (this.#inFlight.size >= this.#history.capacity / 2) return false
    if (admitted) return true
    const holders = new Set([...this.#inFlight.keys()].filter(id => this.view(this.#executions.owner(id)!).calls.find(call => call.id === id)!.dispatched)
      .concat([...this.#unresolved]).map(id => this.#executions.owner(id)!))
    return holders.has(execution.id) || holders.size < this.#capacity
      && [...holders].filter(id => this.view(id).allowance === execution.allowance).length < execution.limits.concurrency
  }

  #execution(id: string): Execution {
    const execution = this.#executions.get(id)
    if (!execution) throw new Error(`Unknown execution: ${id}`)
    return execution
  }

  #validateOutcome(outcome: Outcome): void {
    immutable(outcome)
    if (!outcome || !hasKeys(outcome, ['content', 'status'])) throw new Error('Outcome must contain exactly status and content')
    const statuses = ['completed', 'failed', 'cancelled', 'deadline', 'unknown']
    if (!statuses.includes(outcome.status)) throw new Error(`Outcome status must be one of: ${statuses.join(', ')}`)
  }

  #available(): void {
    if (this.#quiescing) throw new AdmissionClosed()
    if (this.#closed) throw new Error('Control is closed')
    if (this.#fault !== null) throw new Error('Control stopped after a storage failure; reopen to reconcile', { cause: this.#fault })
    if (!this.#history.available) throw new Error('History is unavailable; reopen to reconcile')
  }
}
