import {sameValue} from '../../../utils/object.ts'
import {callActivity, isBackgroundMaintenance} from '../session/activity.ts'
import {callId, sequenceOf} from './id.ts'
import type {CompactionConfig, ConfigSource} from '../../config.ts'
import type {Binding} from '../../linking/binding.ts'
import type {Contract} from '../../linking/contract.ts'
import {interrupted} from '../../../utils/promise.ts'
import type {Linkage} from '../../linking/linkage.ts'
import {bindingSlotMeta, type SlotConfiguration} from '../session/model-slots.ts'
import type {RetainedUse, SessionResources} from '../session/resources.ts'
import type {CallerGrant} from '../executor.ts'
import {CallBudgetExhausted, type Budget} from '../../budgets/budget.ts'
import {extractRecordedTokens, type TokenBudget} from '../../budgets/token-budget.ts'
import {readInputId} from '../../io/connection.ts'
import {Port, PortClosed, PortFull, PortReadPending, type PortLimits, type PortView, type PortState, type PortChange} from '../../io/port.ts'
import {portMessage, type Message} from '../../io/message.ts'
import {SessionRefused} from '../session-refused.ts'
import {PortWindow} from './port-window.ts'
import {Content} from '../../memory/content.ts'
import {PreparedFile, type ByteSource, type FileMetadata, type FilePart} from '../../memory/file.ts'
import {reference, references, type Reference} from '../../memory/reference.ts'
import {delegated, extendOperands, type Operands} from '../../memory/operands.ts'
import {JournalClosed, type Journal, type Retain, type Transition} from '../../history/journal.ts'
import {Request} from '../../history/request.ts'
import type {Receipt} from '../../history/receipt.ts'
import {type Frame} from '../../history/store.ts'
import {capture, type Value} from '../../memory/value.ts'
import {buildAdmissionEvents, buildEvidenceEvent, buildOutcomeEvents, buildPortEvent, isModelExchangeCall, type CallEventContext, type CallOutcomeLookup} from './events.ts'
import type {Permissions} from '../../permissions/permissions.ts'
import type {RunQueue} from '../../scheduler/run-queue.ts'
import type {Operation} from '../../linking/contract.ts'
import type {Scheduler} from '../../scheduler/scheduler.ts'
import {now, waitUntil, type Clock} from '../../time/clock.ts'
import {Timer, type TimerView} from '../../time/timer.ts'
import {captureSuspension, mapWait, readContinuation, SuspensionRefused, type BatchWaitOptions, type Continuation, type Readiness, type Suspended, type Resumption, type CallSuspension, type StartSpec} from './suspension.ts'
export type ReadMode = 'status' | 'output' | 'wait'
import type {Executor, CallHandle, FileAccess, ForkState} from '../executor.ts'
import type {ChildAccess, StateCapability} from './child-access.ts'
import {captureOutcome, failure, receiptUnavailable, type Outcome} from '../outcome.ts'
import {isProgressNotice} from './notices.ts'
import {defaultModelSlot, type TelemetryNotice} from './telemetry.ts'
import {logError, type Logger, type LogOperation} from '../../../utils/log.ts'
import {callStatus, encodeCallFrame, type CallState, type CallObservation} from './record.ts'
import {canRetry, isRetryNotice} from './notices.ts'

export type CallLimits = Readonly<{cleanupMs: number; valueBytes: number; io: PortLimits; compaction?: CompactionConfig}>
export type CallView = Omit<CallState<Continuation>, 'input' | 'callerPosition' | 'snapshot' | 'fork' | 'admissionWaits' | 'readRefs'> & Readonly<{input: Content; callerPosition?: string; inputQueue: PortView; outputQueue: PortView; children: number; timer: TimerView | null}>
export type CallArgument = Readonly<{value: Value}>

export class Call implements RetainedUse {
  readonly #permissions: Permissions
  #budget: Budget
  get budget(): Budget {return this.#budget}
  readonly tokenBudget: TokenBudget
  readonly stateCapability: StateCapability
  readonly #renewInput: boolean
  readonly #effects: boolean
  readonly deadline: number
  #state: CallState
  #argument: CallArgument
  readonly #journal: Journal
  readonly #access: ChildAccess
  readonly #input: Port
  readonly #output: Port
  readonly #inputOwner: Call
  readonly #publisher: Call
  readonly #window: PortWindow | undefined
  #ownerReader: ReturnType<PortWindow['reader']> | undefined
  readonly #admitted: Binding
  readonly #scope: string | undefined
  readonly #threadId: string
  readonly #clock: Clock
  readonly #parent: Call | null
  readonly #scheduler: Scheduler
  readonly #linkage: Linkage
  readonly #selection: () => SlotConfiguration
  readonly #sessionLinkage: Linkage
  readonly #resources: () => SessionResources
  readonly #queue: RunQueue
  readonly #admit: (parent: Call, binding: string, input: Value, access: ChildAccess, suspension?: CallSuspension) => Promise<Call>
  readonly #admitBatch: (parent: Call, calls: readonly StartSpec[], continuation: Content, options?: BatchWaitOptions) => Promise<readonly Call[]>
  readonly #child: (id: string) => Call
  readonly #callOutcome: CallOutcomeLookup
  readonly #threadPublished: (threadId: string) => Readonly<{call: string}> | null
  readonly #primaryInput: () => Value
  readonly #onEnd: (() => void) | undefined
  readonly #onInput: ((value: Value, change: Transition<void>) => Transition<void>) | undefined
  readonly #onOutcome: ((outcome: Outcome) => void) | undefined
  #restoredChildren: Call[] | undefined
  readonly #children = new Set<Call>()
  #childrenDone: ReturnType<typeof Promise.withResolvers<void>> | undefined
  readonly #limits: Required<CallLimits>
  readonly #policy: ConfigSource | undefined
  readonly #log: Logger | undefined
  #operation: LogOperation | undefined
  readonly #abort = new AbortController()
  readonly #signal: AbortSignal
  readonly #interrupted = Promise.withResolvers<void>()
  #running: Promise<void> | undefined
  #timer: Timer | undefined
  #timerSequence = 0
  #native = 0
  #inExecute = false
  #writing = false
  #reading = false
  #waitingForInput = false
  readonly #onWaitInput: (() => void) | undefined
  #stopping: Promise<void> | undefined
  #streamTarget: Call | undefined
  #stream: AbortController | undefined
  #streamOffset = 0
  #ephemeralSelected: string | undefined
  readonly #restored: boolean
  #unconfirmedRelease: boolean

  // Across handoff a running native body has an unknown effect. A later
  // definite observation resolves that uncertainty while preserving the first outcome.
  static uncertain(state: Pick<CallObservation, 'outcome' | 'phase' | 'evidence'>): boolean {
    if (!state.outcome) return state.phase === 'running'
    return state.outcome.status === 'unknown' && (!state.evidence || state.evidence.status === 'unknown')
  }

  static observe(state: CallObservation): CallObservation {
    const {id, createdAt, binding, phase, suspension, outcome, evidence, cancellation, release, error, cleanup} = state
    return Object.freeze({id, createdAt, binding, phase, suspension: suspension && {wait: suspension.wait}, outcome, evidence, cancellation, release, error, cleanup})
  }

  // Failure, cancellation and uncertainty carry evidence outside the declared
  // output schema. A late completion obeys the original output contract.
  static checkOutcome(outcome: Outcome | null, contract: Contract): void {
    if (outcome?.status === 'completed') contract.output(outcome.value)
  }

  // Single owner of background-maintenance lifetime attachment: a background
  // internal maintenance call started by a child turn attaches to that turn's
  // enclosing caller so it survives turn completion while remaining bound to
  // the session/orchestrator lifetime.
  static lifetimeOwner<T>(
    state: Readonly<{background?: boolean; internal?: true}>,
    parent: T | null,
    parentOf: (owner: T) => T | null,
  ): T | null {
    return isBackgroundMaintenance(state) && parent !== null ? parentOf(parent) ?? parent : parent
  }

  // Single owner of background-child observation/wait authorization: a caller
  // owns its own background children, and an unbroken chain of exact forks
  // inherits background internal maintenance calls started by its origin.
  static ownsBackground(
    ownerId: string,
    child: Readonly<{parent: string | null; background: boolean; internal?: true}>,
    forkOrigin: (id: string) => Readonly<{exact: boolean; call: string}> | undefined,
  ): boolean {
    if (!child.background) return false
    if (child.parent === ownerId) return true
    if (!child.internal) return false
    const seen = new Set<string>([ownerId])
    for (let current = ownerId; ;) {
      const origin = forkOrigin(current)
      if (!origin?.exact || seen.has(origin.call)) return false
      if (child.parent === origin.call) return true
      seen.add(origin.call)
      current = origin.call
    }
  }

  constructor(options: Readonly<{scope?: string; id: string; threadId: string; binding: Binding; input: CallArgument;
    parent: Call | null; permissions: Permissions; budget: Budget; tokenBudget: TokenBudget; stateCapability: StateCapability; renewInput: boolean; deadline: number; clock: Clock; limits: Required<CallLimits>; log: Logger | undefined;
    scheduler: Scheduler; queue: RunQueue; journal: Journal; access: ChildAccess; state?: CallState; background: boolean;
    linkage: Linkage; selection: () => SlotConfiguration; resources: () => SessionResources; policy?: ConfigSource | undefined;
    callerInput: boolean; callerOutput: boolean; inputPort?: Port; outputPort?: Port; timerSequence?: number; effects?: boolean;
    admit: (parent: Call, binding: string, input: Value, access: ChildAccess, suspension?: CallSuspension) => Promise<Call>;
    admitBatch: (parent: Call, calls: readonly StartSpec[], continuation: Content, options?: BatchWaitOptions) => Promise<readonly Call[]>;
    callOutcome: CallOutcomeLookup;
    threadPublished: (threadId: string) => Readonly<{call: string}> | null;
    primaryInput: () => Value;
    onInput?: (value: Value, change: Transition<void>) => Transition<void>;
    onWaitInput?: () => void;
    child: (id: string) => Call; onEnd?: () => void; onOutcome?: (outcome: Outcome) => void}>) {
    const {id, threadId, binding, input, parent, permissions, budget, tokenBudget, stateCapability, deadline, clock, limits, scheduler, queue, admit, admitBatch} = options
    this.#sessionLinkage = parent ? parent.#sessionLinkage : options.linkage
    this.#limits = limits
    this.#argument = input
    this.#state = options.state ?? Object.freeze({id, parent: parent?.id ?? null, background: options.background, binding: binding.id,
      ...(budget.inputRevision && {admissionInput: budget.inputRevision}),
      ...(options.linkage !== this.#sessionLinkage && {linkage: options.linkage.content.ref}),
      createdAt: Math.floor(now(clock)), admittedRevision: options.journal.revision + 1,
      input: this.input.ref, operands: parent ? delegated(this.input.value, parent.#state.operands) : {},
      phase: 'ready', suspension: null, outcome: null, evidence: null, cancellation: null,
      release: 'pending', error: null, cleanup: null})
    this.#journal = options.journal
    this.#signal = this.#journal.residentSignal(this.#abort.signal)
    this.#restored = options.state !== undefined
    this.#unconfirmedRelease = options.state !== undefined && (options.state.outcome !== null || options.state.cancellation !== null)
    this.#access = options.access
    this.#child = options.child
    this.#callOutcome = options.callOutcome
    this.#threadPublished = options.threadPublished
    this.#primaryInput = options.primaryInput
    this.#onInput = options.onInput
    this.#onWaitInput = options.onWaitInput
    this.#onEnd = options.onEnd
    this.#onOutcome = options.onOutcome
    this.#timerSequence = options.timerSequence ?? 0
    this.#admitted = binding
    // Shared diagnostic fields retain native identities: rootId is the Session,
    // executionId is its Thread, and callId identifies this Step.
    this.#log = options.log?.scope('call').with({executionId: threadId, callId: id, parentCallId: parent?.id, targetId: binding.id})
    this.#scope = options.scope
    this.#threadId = threadId
    this.deadline = deadline
    this.#permissions = permissions
    this.#budget = budget
    this.tokenBudget = tokenBudget
    this.stateCapability = stateCapability
    this.#renewInput = options.renewInput
    this.#effects = options.effects ?? true
    this.#parent = parent
    this.#scheduler = scheduler
    this.#linkage = options.linkage
    this.#selection = options.selection
    this.#resources = options.resources
    this.#queue = queue
    this.#admit = admit
    this.#admitBatch = admitBatch
    this.#clock = clock
    if (options.state && !!options.state.fork !== !!options.access.fork) throw new Error('Invalid retained context fork')
    if (options.access.fork) this.#inherit(options.access.fork)
    this.#policy = options.policy
    this.#input = options.inputPort ?? new Port(limits.io, limits.valueBytes)
    this.#output = options.outputPort ?? new Port(limits.io, limits.valueBytes)
    // Borrow the endpoint, never its queue lifetime. Only the owner closes it.
    this.#inputOwner = parent && options.callerInput ? parent.#inputOwner : this
    this.#publisher = parent && options.callerOutput ? parent.#publisher : this
    if (!parent) {
      const lifetime = new AbortController().signal
      this.#window = new PortWindow(this.#journal.activationId, limits.io, max => this.#dequeueOutputBatch(max, lifetime), this.#log)
      for (const item of this.#output.state.values) this.#window.append('output', item)
      if (this.#output.state.ended) this.#window.end()
    } else if (options.state?.background && (!options.state.outcome || options.state.release === 'pending')) {
      // Restore independent children before their lifetime owner resumes. Fresh admissions start them directly.
      const owner = this.#lifetimeOwner
      if (owner) (owner.#restoredChildren ??= []).push(this)
    }
  }

  get view(): CallView {
    const {callerPosition, snapshot: _snapshot, fork: _fork, admissionWaits: _, readRefs: _reads, ...state} = this.#state
    return Object.freeze({...state, input: this.input, ...(callerPosition && {callerPosition: callerPosition.ref}), suspension: this.#suspension, inputQueue: this.#input.view, outputQueue: this.#output.view,
      children: this.#children.size, timer: this.#timer?.view ?? null})
  }

  get #suspension(): Suspended | null {
    const saved = this.#state.suspension
    return saved && {wait: saved.wait, continuation: readContinuation(saved.continuation.value)}
  }

  get #attempt(): number {return this.#state.retry?.attempt ?? 1}
  get createdAt(): number {return this.#state.createdAt}
  // Only the live catalog subscribes, after admission and before dispatch.
  get status(): string {
    return !this.#state.outcome && !this.#state.cancellation && this.#waitingForInput ? 'waiting-for-input' : callStatus(this.#state)
  }
  get activity() {return callActivity(this.id, this.status, this.#state)}
  releaseRetained(signal: AbortSignal, sessionEnded: boolean, threadEnded = false): Promise<void> | undefined {
    if (this.#state.phase === 'ready' || !this.#effects) return
    // A supplier can throw before returning its receipt. The session must
    // still request release from every other admitted owner.
    try {
      return this.#binding.releaseRetained?.({id: this.id, sessionId: this.#journal.sessionId, threadId: this.#threadId,
        input: this.input.value, outcome: this.#state.outcome, sessionEnded, ...(threadEnded && {threadEnded})}, signal)
    } catch (error) {return Promise.reject(error)}
  }
  get id(): string {return this.#state.id}
  get binding(): string {return this.#admitted.id}
  get permissions() {return this.#parent ? this.#permissions : this.#selection().authority.permissions}
  get #binding() {return this.#parent ? this.#admitted : this.imports.resolve(this.binding)}
  get imports(): Linkage {
    const {active} = this.#selection()
    return active !== this.#sessionLinkage && active.get(this.binding) ? active : this.#linkage
  }
  get input(): Content {
    if (this.#argument instanceof Content) return this.#argument
    return this.#argument = new Content(this.#argument.value, this.#limits.valueBytes)
  }
  get signal(): AbortSignal {return this.#signal}
  get linkage(): Linkage {return this.#linkage}
  get threadId(): string {return this.#threadId}
  get observation(): CallObservation {return Call.observe(this.#state)}
  get #lifetimeOwner(): Call | null {
    return Call.lifetimeOwner(this.#state, this.#parent, owner => owner.#parent)
  }

  get caller(): Call {
    if (!this.#parent) throw new Error('Operation requires a calling routine')
    return this.#parent
  }

  get toolNames(): readonly string[] {return this.#binding.toolNames}

  #isDescendantOf(ancestor: Call): boolean {
    for (let cursor = this.#parent; cursor; cursor = cursor.#parent) {
      if (cursor === ancestor) return true
    }
    return false
  }

  #inherit(access: NonNullable<ChildAccess['fork']>): void {
    if (!this.#parent) throw new Error('Context fork requires a calling routine')
    const select = this.#binding.executor.fork
    if (!select) throw new Error('Target routine does not support context fork')
    const origin = this.#child(access.call)
    if (!origin.#isDescendantOf(this.#parent)) throw new Error('Fork source call is outside the calling routine’s subtree')
    const saved = this.#state.fork?.value as ForkState | undefined
    const selected = select(saved ?? {
      snapshot: origin.#forkSnapshot(),
      exact: access.mode !== 'portable' && this.binding === origin.binding
        && this.#linkage.content.ref === origin.#linkage.content.ref
        && sameValue(this.permittedTools(this.permissions), origin.permittedTools(origin.permissions))
        && sameValue(this.#access.config ?? {}, origin.#access.config ?? {}),
    }, access.turns)
    const fork = selected === saved ? this.#state.fork! : new Content(selected, this.#limits.valueBytes)

    // A settled source is immutable and can supply the same closure on recovery.
    // For a source still live at admission only the recorded grants are valid.
    const {outcomeRevision, operands} = origin.#state
    const inherit = !saved || outcomeRevision !== undefined && outcomeRevision < this.#state.admittedRevision
    this.#state = Object.freeze({...this.#state, fork, operands: inherit
      ? extendOperands(this.#state.operands, delegated(selected.snapshot, operands)) : this.#state.operands})
  }

  #forkSnapshot(): Value {
    let snapshot: Value | null = null
    if (this.#state.snapshot) snapshot = this.#state.snapshot.value
    else if (this.#state.phase === 'waiting' && !this.#state.outcome && this.#binding.executor.snapshot) {
      snapshot = this.#binding.executor.snapshot(this.#binding.body, this.input.value, this.#suspension?.continuation ?? null)
    }
    if (snapshot === null) throw new Error('Source call has no forkable generation snapshot')
    return snapshot
  }

  permittedTools(permissions: Permissions): readonly string[] {
    const linkage = this.imports
    return this.toolNames.filter(name => {
      const id = this.#binding.target(name)
      return permissions.bindings.includes(id) && linkage.get(id)?.available
    })
  }

  target(name?: string, permissions = this.permissions): Binding {
    if (name !== undefined && !this.toolNames.includes(name))
      throw new Error(`Operation ${JSON.stringify(name)} is outside the callable imports. Available binding IDs: ` + JSON.stringify(this.permittedTools(permissions)))
    const binding = name === undefined ? this.#binding : this.imports.import(this.binding, name)
    permissions.check(binding.id)
    return binding
  }

  operations(names = this.permittedTools(this.permissions)): readonly Operation[] {
    const selected = capture(names, this.#limits.valueBytes)
    if (!Array.isArray(selected) || selected.some(id => typeof id !== 'string')) throw new Error('Invalid operation selection')
    const operations = [...new Set(selected as readonly string[])].map(id => {
      const binding = this.imports.import(this.binding, id)
      this.permissions.check(binding.id)
      return {...binding.operation, id}
    })
    const result = capture(operations, this.#limits.valueBytes)
    return result as readonly Operation[]
  }

  ownedCall(id: string): Call {
    const child = this.#child(id)
    const names = Object.keys(this.#binding.imports).filter(name => this.#binding.target(name) === child.binding)
    const tools = this.toolNames
    if (child.#parent !== this || child.threadId === this.threadId && (!names.length || names.some(name => !tools.includes(name))))
      throw new Error('Call is outside the calling routine’s owned tools')
    return child
  }

  async inspect(mode: ReadMode, signal: AbortSignal): Promise<Value> {
    if (mode === 'output') return this.read(signal)
    if (mode === 'wait') await interrupted(this.settled(), signal)
    return Call.describe(this.threadId, this.#state)
  }

  static describe(thread: string, state: CallObservation) {
    return {call: state.id, thread, status: callStatus(state), current: Call.#current(state), outcome: state.outcome}
  }

  async reserve(calls: number) {
    const budget = await this.#journal.accept(() => {
      this.checkOpen()
      const budget = this.budget
      budget.check(calls)
      const change = this.#prepare({delegatedCalls: (this.#state.delegatedCalls ?? 0) + calls})
      return {frames: change.frames, apply: () => {budget.consume(calls); change.apply(); return budget}}
    })
    let settled = false
    return {calls, settle: (used: number) => this.#journal.accept(() => {
      if (settled || !Number.isSafeInteger(used) || used < 0 || used > calls) throw new Error('Invalid call reservation settlement')
      const unused = calls - used, change = this.#prepare({delegatedCalls: this.#state.delegatedCalls! - unused})
      return {frames: change.frames, apply: () => {settled = true; budget.refund(unused); change.apply()}}
    })}
  }

  suspensionDeadline(): number | null {
    if (this.#state.outcome && this.#state.release === 'released') return null
    if (this.#state.phase === 'ready' && !this.#state.cancellation && !this.#state.outcome)
      return this.#state.retry?.at ?? 0
    const wait = this.#state.suspension?.wait
    if (this.#state.phase !== 'waiting' || !wait || this.#state.outcome || this.#state.cancellation || this.#native) {
      throw new SuspensionRefused('Session has native or unfinished release obligations')
    }
    // A returned continuation already relinquished the native body. The
    // Session checks every descendant; waiting on a child does not hide its use.
    if (wait.operation === 'timer.delay') return Math.max(0, Math.min(this.deadline, wait.timer.deadline))
    if (wait.operation === 'call.start' || wait.operation === 'call.batch' && !wait.wait || wait.operation === 'call.read' || wait.operation === 'io.write') return 0
    if (wait.operation === 'ready') return wait.selected !== null ? 0 : wait.choices.reduce((at, choice) => Math.min(at, this.#readyAt(choice)), this.deadline)
    if ((wait.operation === 'call' || wait.operation === 'call.wait' || wait.operation === 'call.batch') && wait.interruptible && this.#selectableInput()?.view.messages) return 0
    if (wait.operation === 'call.batch' && (wait.ids.every(id => this.#child(id).#state.outcome !== null)
      || wait.ids.some(id => this.#child(id).#output.view.messages > 0))) return 0
    if (wait.operation === 'call.wait' && (wait.selected !== null
      || (wait.all
        ? wait.calls.every(call => this.#child(call.id).#state.outcome !== null)
          || wait.calls.some(call => call.output && this.#child(call.id).#output.view.messages > 0)
        : wait.calls.some(call => this.#child(call.id).#hasResult(!!call.output))))) return 0
    if (wait.operation === 'call') {
      const child = this.#child(wait.id)
      if (child.#hasResult(!!wait.io?.output)) return 0
    }
    const input = this.#inputOwner.#input.view
    if (wait.operation === 'io.poll') return 0
    if (wait.operation === 'io.read' && (wait.message || input.messages || input.ended)) return 0
    return this.deadline
  }

  #hasResult(includeOutput: boolean): boolean {
    return this.#state.outcome !== null || includeOutput && this.#output.view.messages > 0
  }

  settled(): Promise<void> {return this.#running ?? Promise.resolve()}

  async send(value: Value, requestId: string, files: readonly PreparedFile[] = []): Promise<Receipt> {
    // The primary input is addressed by its Session. Child inputs retain their
    // own Call scope, so identical producer IDs cannot collide across recipients.
    return this.acceptInput(new Request(this.#parent ? this.id : this.#journal.sessionId, requestId, value, this.#limits.valueBytes, files))
  }

  async acceptInput(request: Request, onInput = this.#onInput): Promise<Receipt> {
    request.checkLimit(this.#limits.valueBytes)
    const receipt = await this.#journal.command(request, () => {
      if (this.#state.outcome && !this.#parent) throw SessionRefused.finished(this.#state.outcome.status)
      if (this.#state.outcome || this.#state.cancellation || this.#abort.signal.aborted) throw new PortClosed()
      if (this.#inputOwner !== this) throw new Error('Call reads from its parent. Send input to the port owner.')
      const change = this.#enqueue('input', request.body)
      const nextOperands = extendOperands(this.#state.operands, extendOperands(fileOperands(request.files), delegated(request.body.value, this.#parent ? this.#parent.#state.operands : {})))
      const grant = this.#acceptOperands(nextOperands)
      const accepted: Transition<void> = {
        frames: [this.#port('input', change.state), ...grant.frames],
        events: [this.#portEvent('input', request.body, nextOperands)],
        retained: request.files,
        apply: () => {change.apply(); grant.apply()},
      }
      return onInput ? onInput(request.body.value, accepted) : accepted
    })
    return receipt
  }
  async endInput(): Promise<void> {
    await this.#journal.accept(() => ({frames: this.#input.view.ended ? [] : [this.#port('input', {...this.#input.state, ended: true})], apply: () => this.#input.end()}))
  }
  #enqueue(type: 'input' | 'output', content: Content) {
    const change = (type === 'input' ? this.#input : this.#output).enqueue(content)
    const window = this.#window
    if (!window) return change
    return {state: change.state, apply: () => {change.apply(); window.append(type, change.state.values.at(-1)!)}}
  }

  get observed() {return this.#observers.observed}
  get #observers(): PortWindow {return this.#window ?? this.#parent!.#observers}

  observePorts(includeInput = false, notices = false, start?: 'oldest' | 'head') {
    if (!this.#window) throw new Error('Only the primary call has external observers')
    const reader = this.#window.reader(includeInput, notices, start)
    return {get position() {return reader.position}, read: (signal: AbortSignal, after?: string) =>
      reader.read(this.#journal.residentSignal(signal), after)}
  }

  notifyTelemetry(notice: TelemetryNotice) {
    this.#window?.notifyTelemetry(notice)
  }

  async read(signal: AbortSignal): Promise<Message> {
    // A parent consumes its child call's port. A separately opened session's
    // primary thread can also have external attachments observing that output.
    if (this.#parent) return this.#dequeueOutput(signal)
    const message = await (this.#ownerReader ??= this.observePorts()).read(signal)
    return message.done ? message : {done: false, value: message.value}
  }

  async #dequeueOutputBatch(maxCount: number, signal: AbortSignal): Promise<number> {
    signal = this.#journal.residentSignal(signal)
    for (;;) {
      const count = await this.#journal.accept<number | null>(() => {
        signal.throwIfAborted()
        const change = this.#output.dequeueBatch(maxCount)
        if (!change) return {frames: [], apply: () => null}
        if ('content' in change) return {frames: [], apply: () => 0}
        return {activity: false, frames: [this.#port('output', change.state)], apply: () => {change.apply(); return change.count}}
      }, {coalesce: true})
      if (count !== null) return count
      await this.#output.wait(signal)
    }
  }

  #notifyStream(delta: string): void {
    // A competing wait can temporarily remove the route to the observer.
    const offset = this.#streamOffset
    this.#streamOffset += delta.length
    let cursor: Call | undefined = this
    while (cursor) {
      if (cursor.#window) {
        cursor.#window.notifyStream((this.#stream ??= new AbortController()).signal, delta, offset)
        return
      }
      cursor = cursor.#streamTarget ?? (cursor.#publisher !== cursor ? cursor.#parent ?? undefined : undefined)
    }
  }

  #clearAttempt(): void {
    this.#observers.clearAttempt(this.id, this.#stream?.signal)
    this.#stream = undefined
    this.#streamOffset = 0
  }

  async #dequeueOutput(signal: AbortSignal, accept?: (message: Message, content: Content | null) => Transition<void>): Promise<Message> {
    signal = this.#journal.residentSignal(signal)
    for (;;) {
      const message = await this.#journal.accept<Message | null>(() => {
        signal.throwIfAborted()
        const change = this.#output.dequeue()
        if (!change) return {frames: [], apply: () => null}
        const received = portMessage(change.content)
        const next = accept?.(received, change.content)
        const frames = change.content === null ? [] : [this.#port('output', change.state)]
        return {activity: false, frames: [...frames, ...next?.frames ?? []], apply: () => {if (change.content !== null) change.apply(); next?.apply(); return received}}
      }, {coalesce: true})
      if (message) return message
      await this.#output.wait(signal)
    }
  }

  // An interruption addresses one admitted child. A delayed command for an
  // earlier exchange can never cancel a later exchange on this same port.
  static #current(state: CallObservation): string | null {
    const wait = state.suspension?.wait
    return !state.outcome && wait?.operation === 'call' ? wait.id : null
  }

  async interrupt(id?: string): Promise<void> {
    if (this.#state.outcome) {
      if (id !== undefined) throw new SessionRefused('That child call is no longer the current work.', 'CALL_NOT_CURRENT')
      return
    }
    const wait = this.#state.suspension?.wait
    if (id !== undefined) {
      let child: Call | undefined
      try {child = this.#child(id)} catch {}
      const activeChild = !!child && this.#children.has(child) && child.#state.background
        && !child.#state.outcome && child.binding !== readInputId
      const waiting = wait?.operation === 'call' && wait.id === id || activeChild
      if (!waiting) throw new SessionRefused('That child call is no longer the current work.', 'CALL_NOT_CURRENT')
      await child!.cancel()
      return
    }
    const targets = new Set<Call>()
    if (wait?.operation === 'call') {
      try {const child = this.#child(wait.id); if (!child.#state.outcome) targets.add(child)} catch {}
    }
    for (const child of this.#children) {
      if (child.#state.background && !isBackgroundMaintenance(child.#state) && !child.#state.outcome && child.binding !== readInputId) targets.add(child)
    }
    if (targets.size) await Promise.all([...targets].map(child => child.cancel()))
  }

  cancel(reason: 'cancelled' | 'deadline' = 'cancelled'): Promise<void> {
    if (this.#journal.closed) return Promise.reject(new JournalClosed())
    if (this.#stopping) return this.#stopping
    if (this.#state.release === 'released') {
      // Recovery may still be observing an unknown outcome after the original
      // body released. Stop that owned query without rewriting its old result.
      this.#abort.abort(new Error(reason))
      return Promise.resolve()
    }
    const stopped = Promise.withResolvers<void>()
    this.#stopping = stopped.promise
    const accepted = this.#change({cancellation: reason})
    const error = new Error(reason)
    // Fence new work immediately; only the returned receipt confirms durable
    // cancellation. Reentrant callers join the same request before listeners run.
    this.#abort.abort(error)
    void accepted.then(async () => {
      this.#interrupted.resolve()
      this.#end(error)
      this.#log?.emit('debug', 'call.cancelled', {reason})
      await Promise.all([...this.#children].map(child => child.cancel(reason)))
    }).then(stopped.resolve, stopped.reject)
    return stopped.promise
  }

  detach(): void {
    const error = new Error('Host is closing')
    this.#abort.abort(error)
    this.#end(error)
    this.#interrupted.resolve()
  }

  checkOpen(): void {
    for (let call: Call | null = this; call; call = call.#lifetimeOwner) {
      call.#signal.throwIfAborted()
      // Closing an owned timer may synchronously reenter through its supplied
      // clock before AbortSignal listeners run. The accepted fence already wins.
      if (call.#state.cancellation) throw new Error(call.#state.cancellation)
      if (call.#state.outcome) throw new Error('Call is complete')
    }
  }

  run(released?: () => void): Promise<void> {
    if (!this.#running) {
      const owner = this.#lifetimeOwner
      // Calls and spawned thread roots join the same ownership tree. Attach
      // before dispatch so an immediate return/cancel cannot orphan either.
      if (owner) {
        if (!owner.#children.size) owner.#childrenDone = Promise.withResolvers<void>()
        owner.#children.add(this)
      }
      const finish = () => {
        if (this.#state.outcome && !this.#journal.closed) this.#onEnd?.()
        released?.()
        if (owner) {
          owner.#children.delete(this)
          if (!owner.#children.size) {
            owner.#childrenDone?.resolve()
            owner.#childrenDone = undefined
          }
        }
      }
      // Reattach accepted independent children synchronously so an immediate
      // cancellation after restore propagates to every restored child.
      if (this.#restoredChildren) {
        const children = this.#restoredChildren
        this.#restoredChildren = undefined
        for (const child of children) void child.run().catch(() => {})
      }
      this.#running = Promise.resolve().then(() => this.#run(finish)).catch(error => {
        // Host shutdown can unload a restored Call while its initial deadline
        // cancellation is awaiting acceptance. The sealed journal proves that
        // cancellation was not accepted; finish only this resident attachment.
        if (!(error instanceof JournalClosed) || !this.#journal.closed) throw error
        this.#operation?.end('debug', {phase: 'suspended'})
        finish()
      })
    }
    return this.#running
  }

  get #pure() {return Boolean(this.#binding.executor.proposalsOnly || this.#binding.executor.observation)}
  get #mayExecute() {return this.#effects || !!this.#binding.executor.proposalsOnly}

  #release(signal: AbortSignal) {
    if (this.#mayExecute) return this.#binding.executor.release?.(this.#abort.signal, signal, this.input.value)
  }

  async #run(released: () => void): Promise<void> {
    if (this.#journal.closed) {released(); return}
    this.#operation = this.#log?.start('call.outcome')
    try {
      if (!this.#state.outcome && now(this.#clock) >= this.deadline) await this.cancel('deadline')
    } catch (error) {
      await this.#change({error: failure(error)})
      await this.#accept({status: 'failed', value: null})
    }
    if (this.#state.outcome || this.#state.cancellation) {
      if (!this.#state.outcome) await this.#accept({status: this.#state.cancellation!, value: null})
      if (this.#unconfirmedRelease) {
        try {
          // Only an unresolved release needs a new observation. A fresh host
          // cannot certify physical cleanup performed by its predecessor.
          const {release, cleanup} = this.#state
          if (release === 'pending' || release === 'failed' && cleanup === null)
            await this.#change({release: 'failed', cleanup: cleanup ?? 'Previous resource release is unconfirmed'})
        } finally {
          this.#end()
          released()
        }
        return
      }
      const wait = this.#state.suspension?.wait
      if (wait?.operation === 'call' || wait?.operation === 'call.start') {
        const waiting = this.#child(wait.id)
        if (!waiting.#state.outcome || waiting.#state.release === 'pending') void waiting.run().catch(() => {})
      }
      if (this.#childrenDone) {
        if (this.#state.cancellation) await Promise.all([...this.#children].map(child => child.cancel(this.#state.cancellation!)))
        const cleanupStop = new AbortController()
        const settled = await Promise.race([
          this.#childrenDone.promise.then(() => true),
          waitUntil(this.#clock, now(this.#clock) + this.#limits.cleanupMs, cleanupStop.signal).then(() => false, () => false),
        ])
        cleanupStop.abort()
        if (!settled) {
          await this.#unconfirmed('Execution, child work or resource release did not settle before cleanup deadline')
          this.#end()
          released()
          return
        }
      }
      await this.#finish(released)
      return
    }

    const deadlineStop = new AbortController()
    void waitUntil(this.#clock, this.deadline, deadlineStop.signal).then(() => this.cancel('deadline'), error => {
      if (!deadlineStop.signal.aborted) {
        void this.#change({error: failure(error)}).then(() => this.cancel()).catch(() => {})
      }
    }).catch(() => {})
    // One measured Call spans all of its continuations. The shared logger
    // carries trace context through child operations without owning execution.
    const execute = () => this.#execute()
    let executionFailure: {error: unknown} | undefined
    const execution = (this.#operation ? this.#operation.run(execute) : execute()).catch(error => {
      // Failed persistence cannot skip physical cleanup or turn an uncommitted
      // result into success. Stop local work, release owned uses, then reject.
      executionFailure = {error}
      this.#abort.abort(error)
      this.#end()
    })
    await Promise.race([execution, this.#interrupted.promise])
    deadlineStop.abort()
    if (this.#journal.closed) {
      const cleanupStop = new AbortController()
      const releaseStop = new AbortController()
      const localRelease = this.#native || this.#inExecute || this.#state.phase === 'running'
        ? Promise.resolve().then(() => this.#release(releaseStop.signal)).catch(() => {})
        : undefined
      await Promise.race([
        Promise.all([execution, localRelease]),
        waitUntil(this.#clock, now(this.#clock) + this.#limits.cleanupMs, cleanupStop.signal).catch(() => {}),
      ])
      cleanupStop.abort()
      releaseStop.abort()
      this.#operation?.end('debug', {phase: 'suspended'})
      released()
      return
    }
    if (this.#state.phase === 'ready' && !this.#childrenDone && !this.#inExecute) {
      await execution
      if (executionFailure) {released(); throw executionFailure.error}
      await this.#finish(released)
      return
    }

    const releaseStop = new AbortController()
    let confirmed = false
    const release = Promise.resolve().then(() => this.#release(releaseStop.signal)).then(() => {
      confirmed = true
    }, async error => {
      await this.#change({release: 'failed', cleanup: failure(error)})
      this.#log?.emit('error', 'call.release.failed', () => logError(error))
    })
    const joined = Promise.all([execution, release, this.#childrenDone?.promise]).then(async () => {
      if (confirmed) await this.#finish(released)
    })
    const cleanupStop = new AbortController()
    // Read the supplied clock inside the promise boundary too: a clock failure
    // must report uncertainty rather than strand the caller's completion wait.
    const cleanup = Promise.resolve().then(() => waitUntil(this.#clock,
      now(this.#clock) + this.#limits.cleanupMs, cleanupStop.signal)).then(async () => {
      releaseStop.abort(new Error('Cleanup deadline reached'))
      await this.#unconfirmed('Execution, child work or resource release did not settle before cleanup deadline')
    }, async error => {
      if (!cleanupStop.signal.aborted) {
        releaseStop.abort(error)
        await this.#unconfirmed(failure(error))
      }
    })
    try {
      await Promise.race([joined, cleanup])
      if (executionFailure) throw executionFailure.error
    } finally {
      cleanupStop.abort()
      if (!confirmed) releaseStop.abort(new Error('Resource release was not confirmed'))
    }
  }

  async #execute(): Promise<void> {
    let phase: 'activate' | 'execute' | 'continuation' | 'wait' = 'wait'
    let operation: Suspended['wait']['operation'] | undefined = this.#state.phase === 'waiting' ? this.#state.suspension?.wait.operation : undefined
    try {
      if (this.#state.phase === 'waiting') await this.#continue()
      else if (!this.#state.retry || this.#state.phase !== 'ready') await this.#resume()
      for (;;) {
        operation = undefined
        if (this.#state.phase === 'ready' && this.#state.retry) {
          // The accepted retry already names its next attempt and absolute time.
          // Restart waits on that accepted decision without issuing a Call timer.
          const retry = this.#state.retry
          const wait = () => waitUntil(this.#clock, retry.at, this.#signal)
          const withdraw = isRetryNotice(retry) ? this.#observers.retry(retry) : undefined
          try {await (this.#log?.measure('call.retry.wait', {attempt: retry.attempt}, wait) ?? wait())}
          finally {withdraw?.()}
          await this.#resume()
        }
        // Cancellation can win after the scheduling promise resolved. Fence
        // dispatch again at the actual boundary with the supplied executor.
        if (now(this.#clock) >= this.deadline) await this.cancel('deadline')
        this.checkOpen()
        if (!this.#mayExecute) {
          phase = 'activate'
          this.#log?.emit('warn', 'call.refused', {outcome: 'refused', phase: 'activate'})
          throw new Error('Branch stopped before a possible external effect. Grant allowEffects to execute this binding.')
        }
        this.#log?.emit('trace', 'call.dispatch', {sequence: this.#attempt})
        this.checkOpen()
        // Only executors that may perform external effects need a pre-dispatch
        // running barrier so crash recovery can mark their outcome unknown.
        if (!this.#pure) {
          await this.#journal.accept(() => {
            this.checkOpen()
            return this.#prepare({phase: 'running'})
          }, {coalesce: true})
        }
        this.checkOpen()
        if (this.#binding.resource) {
          phase = 'activate'
          const recheck = await this.#binding.authorize?.(this.#sessionLinkage.root, this.#signal)
          this.checkOpen()
          recheck?.()
          await this.#resources().open(this.#binding.resource, this.#signal)
          this.checkOpen()
          recheck?.()
        }
        phase = 'execute'
        const result = await this.#dispatch()
        if ('retryAt' in result) {
          // A reader may already hold this draft even if it never sees the retry notice.
          this.#stream?.abort()
          this.#clearAttempt()
          const attempt = this.#attempt + 1
          const retry = Object.freeze({attempt, at: result.retryAt, ...(result.reason !== undefined && {reason: result.reason})})
          // No authored code ran while admission was blocked. Only dispatched
          // attempts consume the retry allowance. Both waits use the same journal.
          const mode = result.retryMode ?? 'temporary'
          const admissionWaits = (this.#state.admissionWaits ?? 0) + (mode === 'admission' ? 1 : 0)
          if (!canRetry(attempt, retry.at, this.deadline, admissionWaits, mode) || mode === 'admission' && retry.at <= now(this.#clock)) {
            const {outcome, bytes} = captureOutcome({status: 'failed', value: result.failure}, this.#limits.valueBytes)
            await this.#accept(outcome, bytes)
            break
          }
          this.#checkSuspension()
          if (retry.reason !== undefined && !isRetryNotice(retry)) throw new Error('Invalid public retry reason')
          phase = 'wait'
          await this.#journal.accept(() => {
            this.checkOpen()
            return this.#prepare({phase: 'ready', retry, ...(admissionWaits && {admissionWaits})})
          }, {coalesce: true})
          continue
        }
        if ('state' in result) {
          // Only a supplied State binding proposes this operation. Control
          // checks the original activation again after reading its namespace.
          phase = 'continuation'
          await this.#journal.state(this.stateCapability.namespace, this.stateCapability.writable, result.state, this.#limits.valueBytes, value => {
            this.checkOpen()
            this.#binding.contract.output(value)
            let endedAt: number | undefined
            try {endedAt = now(this.#clock)} catch {}
            const outcome: Outcome = {status: 'completed', value}
            const change = this.#prepare({outcome, ...(endedAt !== undefined && {endedAt}), release: 'released', suspension: null})
            return {...change, events: this.#outcomeEvents(outcome, endedAt)}
          })
          this.#operation?.end('debug', {outcome: 'completed'})
          break
        }
        if ('status' in result) {
          const {outcome, bytes} = captureOutcome(result, this.#limits.valueBytes)
          await this.#accept(outcome, bytes)
          break
        }
        if (this.#binding.executor.observation) throw new Error('An observation executor cannot suspend')
        const {continuation: next, wait} = captureSuspension(result, this.#limits.valueBytes)
        const continuation = new Content(next, this.#limits.valueBytes)
        this.#checkSuspension()
        // A valid returned continuation relinquishes this body's live uses.
        // Refusing its next admission is a definite failure, not an uncertain
        // external execution. Earlier accepted effects retain their own Calls.
        phase = 'continuation'
        this.checkOpen()
        if (wait.operation === 'call.batch') {
          operation = wait.operation
          await this.#admitBatch(this, wait.calls, continuation, {
            ...(wait.wait && {wait: wait.wait}),
            ...(wait.interruptible && {interruptible: true}),
          })
        } else if (wait.operation === 'call' || wait.operation === 'call.start') {
          operation = wait.operation
          await this.#admit(this, wait.binding, wait.input, wait.access ?? {}, {continuation, wait})
        } else if (wait.operation === 'io.write') {
          operation = wait.operation
          await this.#publisher.#writeOutput(wait.value, () => this.checkOpen(), () => this.#resume(), this.#signal,
            () => this.#prepare({phase: 'waiting', suspension: {continuation, wait: {operation: 'io.write'}}}))
        } else if (wait.operation === 'call.read') {
          operation = wait.operation
          const child = this.#ownedBackground(wait.id)
          await child.#dequeueOutput(this.#signal, (message, content) => {
            this.checkOpen()
            return this.#prepare({phase: 'waiting', ...this.#remember(wait, content),
              suspension: {continuation, wait: {operation: 'call.read', id: child.id, message}}})
          })
        } else if (wait.operation === 'io.poll') {
          operation = wait.operation
          await this.#pollInput(continuation, !!wait.sealIfEmpty)
        } else {
          const pending: Suspended['wait'] = wait.operation === 'timer.delay'
            ? Object.freeze({operation: 'timer.delay', timer: Timer.next(this.#timerSequence, this.#clock, wait.ms)})
            : wait.operation === 'call.wait' || wait.operation === 'ready' ? {...wait, selected: null} : Object.freeze({...wait, message: null})
          operation = pending.operation
          const owned = mapWait(pending, id => this.#ownedBackground(id).id, time => time)
          await this.#change({phase: 'waiting', suspension: Object.freeze({continuation, wait: owned})})
        }
        phase = 'wait'
        this.#log?.emit('trace', 'call.suspended', {operation})
        await this.#continue()
      }
    } catch (error) {
      if (this.#journal.closed) return
      // An aborted model stream produced no accepted proposal. An interrupted
      // tool may already have performed its effect, even on the same signal.
      if (this.#stopping && error === this.#abort.signal.reason && isModelExchangeCall(this.#eventContext())) {
        await this.#stopping
        return await this.#accept({status: this.#state.cancellation!, value: null})
      }
      const reason = failure(error)
      await this.#change({error: reason})
      const status = phase === 'execute' && !this.#pure ? 'unknown' : this.#state.cancellation ?? 'failed'
      if (status !== 'cancelled' && !this.#state.cancellation) this.#log?.emit('error', 'call.failed', () => ({phase, ...(operation && {operation}), ...logError(error)}))
      await this.#accept({status,
        value: phase === 'activate' || (phase === 'execute' || phase === 'continuation') && this.#pure && !this.#state.cancellation || !this.#state.cancellation && (error instanceof CallBudgetExhausted || phase === 'wait' && error instanceof PortReadPending)
          ? {error: reason} : null})
    } finally {
      if (!this.#journal.closed) {
        this.#end()
        await Promise.all([...this.#children].map(child => child.cancel()))
      }
    }
  }

  async #continue(): Promise<void> {
    const wait = this.#state.suspension!.wait
    if (wait.operation === 'call.batch') {
      for (const id of wait.ids) void this.#ownedBackground(id).run().catch(() => {})
      if (wait.wait === 'all') {
        await this.#firstResult({
          operation: 'call.wait', all: true, selected: null,
          ...(wait.interruptible && {interruptible: true}),
          calls: wait.ids.map(id => ({id, output: true as const})),
        })
      }
      await this.#resume()
    } else if (wait.operation === 'call.start') {
      void this.#ownedBackground(wait.id).run().catch(() => {})
      await this.#resume()
    } else if (wait.operation === 'ready') {
      if (wait.selected === null) {
        const stopped = new AbortController(), signal = AbortSignal.any([this.#signal, stopped.signal])
        // With no intervening await, probe before registering. Repeated
        // observers of the same port share its single readiness notification.
        let selected = wait.choices.findIndex(choice => this.#readyAt(choice) <= now(this.#clock))
        if (selected < 0) {
          const ports = new Map<Port, Promise<void>>()
          const pending = wait.choices.map(async (choice, index) => {
            if (choice.operation === 'call.wait') await this.#observeChild(this.#ownedBackground(choice.id), false, signal)
            else {
              const port = choice.operation === 'io.read' ? this.#inputOwner.#input : this.#ownedBackground(choice.id).#output
              let ready = ports.get(port)
              if (!ready) {ready = port.wait(signal); ports.set(port, ready)}
              await ready
            }
            return index
          })
          try {selected = await Promise.race(pending)}
          finally {stopped.abort(); await Promise.allSettled(pending)}
        }
        await this.#change({suspension:{continuation:this.#state.suspension!.continuation, wait:{...wait, selected}}})
      }
      await this.#resume()
    } else if (wait.operation === 'call.wait') await this.#select(wait)
    else if (wait.operation === 'call') {
      if (wait.interruptible) {
        if (await this.#firstResult(wait) === null) {
          // The port retains the update until the superseded foreground call settles.
          const child = this.#child(wait.id)
          await child.cancel()
          await child.run()
          await this.#pollInput(this.#state.suspension!.continuation, false)
        }
      } else await this.#observeChild(this.#child(wait.id), !!wait.io?.output, this.#signal)
      await this.#resume()
    }
    else if (wait.operation === 'timer.delay') await this.#wait(wait.timer, () => this.#resume())
    else if (wait.operation !== 'io.read' || wait.message) await this.#resume()
    else await this.#readInput(() => this.#resume(), wait)
  }

  #readyAt(choice: Readiness): number {
    if (choice.operation === 'call.wait') return this.#ownedBackground(choice.id).#state.outcome ? 0 : Infinity
    const port = choice.operation === 'io.read' ? this.#inputOwner.#input : this.#ownedBackground(choice.id).#output
    return port.view.messages || port.view.ended ? 0 : Infinity
  }

  // Neither a retry nor a returned continuation can reconstruct an outstanding native stack.
  #checkSuspension(): void {
    if ([...this.#children].some(child => !child.#state.background) || this.#native || this.#timer)
      throw new Error('Cannot suspend with pending native work')
  }

  #pollInput(continuation: Content, sealIfEmpty: boolean) {
    return this.#journal.accept(() => {
      this.checkOpen()
      const source = this.#inputOwner
      const poll = source.#reading ? undefined : source.#input.poll(sealIfEmpty && source === this)
      const values = poll?.values.map(item => item.value) ?? []
      const changed = poll && (values.length > 0 || poll.state.ended !== source.#input.view.ended)
      return this.#receive(changed ? poll : undefined, values.length ? values : undefined,
        {phase: 'waiting', suspension: {continuation, wait: {operation: 'io.poll', values}}})
    })
  }

  async #select(wait: Extract<Suspended['wait'], {operation: 'call.wait'}>): Promise<void> {
    if (wait.selected !== null) {
      await this.#join(this.#ownedBackground(wait.selected), () => this.#resume())
      return
    }
    const selected = await this.#firstResult(wait)
    if (selected === null) {
      await this.#pollInput(this.#state.suspension!.continuation, false)
      await this.#resume()
      return
    }
    if (this.#binding.executor.proposalsOnly) {
      this.#ephemeralSelected = selected
    } else {
      await this.#journal.accept(() => {
        this.checkOpen()
        return this.#prepare({suspension: {continuation: this.#state.suspension!.continuation, wait: {...wait, selected}}})
      })
    }
    await this.#resume()
  }

  #selectableInput(): Port | undefined {
    const source = this.#inputOwner
    if (source.#reading || source.#input.view.waiting) return
    // A child borrowing this port has first claim, even before it starts reading.
    for (const child of this.#children) if (child.#inputOwner === source && !child.#state.outcome) return
    return source.#input
  }

  async #firstResult(wait: Extract<Suspended['wait'], {operation: 'call' | 'call.wait'}>): Promise<string | null> {
    const port = wait.interruptible ? this.#selectableInput() : undefined
    const calls = wait.operation === 'call' ? [{id: wait.id, ...(wait.io?.output && {output: true as const})}] : wait.calls
    // Validate ownership on resumption as well as admission, even if input is already ready.
    const children = calls.map(({id, output}) => ({child: wait.operation === 'call' ? this.#child(id) : this.#ownedBackground(id), output}))
    if (port?.view.messages) return null
    const stop = new AbortController(), signal = AbortSignal.any([this.#signal, stop.signal])
    const pending = children.map(async ({child, output}) => {
      await this.#observeChild(child, !!output, signal)
      return child.id
    })
    try {
      // An already cancelled port throws synchronously. Register it before
      // creating an aggregate that would otherwise reject without an observer.
      const input = port && !port.view.ended ? port.wait(signal).then(() => null) : undefined
      const settled = wait.operation === 'call.wait' && wait.all
        ? Promise.all(pending).then(ids => ids[0]!)
        : Promise.race(pending)
      if (!input) return await settled
      const selected = await Promise.race([settled, input])
      return selected === null && !port?.view.messages ? await settled : selected
    } finally {
      stop.abort()
      await Promise.allSettled(pending)
    }
  }

  async #observeChild(child: Call, output: boolean, signal: AbortSignal) {
    const done = child.run()
    void done.catch(() => {})
    if (output) await this.#forward(child, signal)
    await interrupted(done, signal)
  }

  async #forward(child: Call, signal: AbortSignal): Promise<void> {
    child.#streamTarget = this
    try {
      for (;;) {
        const view = child.#output.view
        if (!view.messages) {
          if (view.ended) break
          await child.#output.wait(signal)
          continue
        }
        const step = await this.#journal.accept<
          {status: 'eof' | 'empty'} | {status: 'blocked'; content: Content} | {status: 'forwarded'}
        >(() => {
          this.checkOpen()
          signal.throwIfAborted()
          const transfer = child.#output.transferTo(this.#output)
          if (!transfer) return {frames: [], apply: () => ({status: 'empty'})}
          if ('content' in transfer) return {frames: [], apply: () => ({status: 'eof'})}
          if ('blocked' in transfer) return {frames: [], apply: () => ({status: 'blocked', content: transfer.blocked})}
          let operands: Readonly<Record<string, 'file' | readonly string[]>> = {}
          if (this.#parent) {
            for (const item of transfer.values) {
              const refs = delegated(item.value, this.#state.operands)
              if (Object.keys(refs).length) operands = extendOperands(operands, refs)
            }
          }
          const grant = this.#parent && Object.keys(operands).length ? this.#parent.#acceptOperands(operands) : undefined
          // Consumption and publication commit together. A crash cannot lose a
          // dequeued fragment or publish it twice when the continuation resumes.
          const nextOperands = Object.keys(operands).length ? extendOperands(this.#state.operands, operands) : this.#state.operands
          return {
            frames: [child.#port('output', transfer.source.state), this.#port('output', transfer.target.state), ...grant?.frames ?? []],
            events: transfer.values.map(item => this.#portEvent('output', item, nextOperands)),
            apply: () => {
              transfer.source.apply()
              transfer.target.apply()
              grant?.apply()
              if (this.#window) for (const item of transfer.values) this.#window.append('output', item)
              return {status: 'forwarded'}
            },
          }
        }, {coalesce: true})
        if (step.status === 'eof') break
        if (step.status === 'empty') await child.#output.wait(signal)
        else if (step.status === 'blocked') await this.#output.writable(step.content, signal)
        await this.#resume()
      }
    } finally {
      if (child.#streamTarget === this) child.#streamTarget = undefined
    }
  }

  #callerGrant(check: () => void): CallerGrant {
    // Narrowed allowances belong to their original Call. Resubmitting under
    // a fresh allowance must never restore a consumed budget.
    const call = this
    // Observation of the effective binding set cannot extend a deadline or
    // reserve calls. An independent future admission needs a placement grant.
    return {get linkage() {
      check()
      return {root: call.#sessionLinkage.root, imports: call.#parent ? call.#parent.#binding.imports : {}}
    }, get identity() {
      check()
      let owner: Call = call
      while (owner.#parent && owner.#parent.budget.sharesAllowance(owner.budget)) owner = owner.#parent
      return new Content([call.permissions.bindings, call.deadline, owner.id], call.#limits.valueBytes).ref
    }, observe: async (query, outer) => {
      check()
      const observer = outer ? call.#parent : call
      if (!observer || outer && !observer.#access.caller) throw new Error('Caller observation was not delegated')
      const parent = observer.#parent
      if (!call.#binding.executor.readsCaller || !parent || !parent.#binding.executor.observe)
        throw new Error('Caller has no readable context at this admission')
      const position = observer.#state.callerPosition ? readContinuation(observer.#state.callerPosition.value) : null
      return parent.#binding.executor.observe(parent.#binding.body, parent.input.value, position, query,
        (id, tools = Object.keys(parent.#binding.imports), privateImports = []) => {
          const result = parent.#toolOutcome(id, tools, privateImports, observer.#state.admittedRevision)
          if (result === undefined) throw new Error('Result is outside the caller context')
          return result
        }, (name, before, hidden) => parent.#listToolOutcomes(observer, name, before, hidden))
    }, resolve: (name: string) => {
      check()
      if (!this.#parent) throw new Error('A caller import is required')
      const target = this.#parent.target(name, this.permissions)
      return {id: target.id, validate: (input: Value) => target.contract.readInput(input)}
    }}
  }

  // Dispatch and recovery identify the package that opened this session, even
  // when a nested call executes another package's routine or a shared resource.
  #identity() {
    const graph = this.#parent ? this.#linkage : this.imports
    const {packageOrigin} = graph.resolve(graph.root).definition
    return {attempt: this.#attempt, sessionId: this.#journal.sessionId, threadId: this.#threadId, ...(packageOrigin && {packageOrigin})}
  }

  #ownedState(check: () => void) {
    const scope = this.#binding.executor.stateScope
    return scope === undefined ? undefined : this.#journal.ownedState(scope, this.#limits.valueBytes, check)
  }

  async #dispatch(): ReturnType<Executor['execute']> {
    let active = true
    let files: AbortController | undefined
    const yielded = () => new Error('Execution has yielded')
    const check = () => {
      this.checkOpen()
      if (!active) throw yielded()
    }
    const effect = () => {
      check()
      if (this.#binding.executor.proposalsOnly) throw new Error('This executor must yield its operation before dispatch')
      if (this.#binding.executor.observation) throw new Error('An observation executor cannot perform stateful operations')
    }
    const resume = async () => {await this.#resume(); check()}
    const execution = this.#state.tool ? this.#log?.start('tool.execute', {attempt: this.#attempt}) : undefined
    this.#inExecute = true
    try {
      if (execution) check()
      const ownedState = this.#ownedState(effect)
      const sessionConfig = this.#selection().slotConfigs.get(bindingSlotMeta(this.#binding)?.slot ?? defaultModelSlot)
      return await this.#binding.executor.execute(Object.freeze({id: this.#state.id, ...(this.#parent && {parentId: this.#parent.id}), ...this.#identity(), remainingCalls: this.budget.remaining,
        now: now(this.#clock), deadline: this.deadline, remainingTimeMs: Math.max(0, Math.floor(this.deadline - now(this.#clock))),
        ...(this.#log && {log: this.#log}),
        ...(sessionConfig && {sessionConfig}),
        ...(this.#access.config && {config: this.#access.config}),
        ...(this.#state.fork && {fork: this.#state.fork.value as ForkState}),
        compaction: this.#policy?.current.config.compaction ?? this.#limits.compaction,
        ...(ownedState && {ownedState}),
        callerGrant: this.#callerGrant(check),
        use: resource => {effect(); return this.#resources().open(resource, this.#signal)},
        ...(this.#scope && {scope: this.#scope}), body: this.#binding.body, contract: this.#binding.contract.definition,
        content: Object.freeze({...this.#files(() => {check(); return this.#state.operands}), resolve: async (ref: string) => {
          check()
          if (!Object.hasOwn(this.#state.operands, ref)) throw new Error('Content is outside the delegated operands')
          const value = (await this.#journal.operand(ref)).value
          check()
          return value
        }, retain: this.#retainOperand(effect, () => (files ??= new AbortController()).signal), read: (ref: string) => {
          check()
          return this.#binding.read(ref)
        }}),
        input: this.input.value, signal: this.#abort.signal, valueBytes: this.#limits.valueBytes,
        continuation: this.#suspension?.continuation ?? null, resumption: this.#resumption(),
        call: (target: string, input: Value, access: ChildAccess = {}) => {
          effect()
          return this.#track(this.#admit(this, target, input, access).then(async child => {
            // Attach owned work before scheduling the caller. If it returns or
            // is cancelled before receiving the handle, the child is still joined.
            void child.run().catch(() => {})
            await resume()
            return this.#handle(child, check, resume)
          }))
        },
        operation: Object.freeze({linkage: this.imports.content.ref, list: (bindings?: readonly string[]) => {
          check()
          return this.operations(bindings)
        }}),
        timer: Object.freeze({delay: (ms: number) => {
          effect()
          return this.#track(this.#wait(Timer.next(this.#timerSequence, this.#clock, ms), resume))
        }}),
        completed: (id: string, mode: 'drained' | 'settled') => {
          check()
          const child = this.#ownedBackground(id)
          return mode !== 'settled' && child.#output.view.messages ? null : child.#state.outcome
        },
        pendingInput: !this.#inputOwner.#reading && this.#inputOwner.#input.view.messages > 0,
        progress: update => {
          if (!active || this.#abort.signal.aborted || this.#journal.closed) return
          const notice = {call: this.id, ...update}
          if (isProgressNotice(notice)) this.#observers.notifyProgress(notice)
        },
        stream: delta => {
          if (!active || typeof delta !== 'string' || !delta || this.#abort.signal.aborted || this.#journal.closed) return
          this.#notifyStream(delta)
        },
        io: Object.freeze({...this.#priorReads(check), read: () => {
          effect()
          return this.#track(this.#readInput(resume))
        }, write: (value: Value) => {
          effect()
          return this.#track(this.#publisher.#writeOutput(value, check, resume, this.#signal))
        }})}))
    } finally {
      // Old callbacks cannot publish or admit work after this body returned.
      this.#inExecute = false
      active = false
      files?.abort(yielded())
      execution?.end('debug')
    }
  }

  // Output and the receiver's authority to read its operands are accepted together.
  #prepareOutput(content: Content): Transition<void> {
    const put = this.#enqueue('output', content)
    const grant = this.#parent && this.#parent.#acceptOperands(delegated(content.value, this.#state.operands))
    return {
      frames: [this.#port('output', put.state), ...grant?.frames ?? []],
      events: [this.#portEvent('output', content)],
      apply: () => {put.apply(); grant?.apply()},
    }
  }

  async #writeOutput(input: Value, check: () => void, resume: () => Promise<void>, signal: AbortSignal, accept?: () => Transition<void>): Promise<void> {
    // One bounded pending value per Call, not an unbounded queue of promises
    // beside the bounded Port. Publish ownership before capturing caller data.
    if (this.#writing) throw new Error('Call already has pending output')
    this.#writing = true
    let waiting: LogOperation | undefined
    try {
      const content = new Content(input, Math.min(this.#limits.valueBytes, this.#limits.io.bytes))
      for (;;) {
        try {
          await this.#journal.accept(() => {
            check()
            const write = this.#prepareOutput(content), next = accept?.()
            if (!next) return write
            return {frames: [...write.frames, ...next.frames],
              events: [...write.events ?? [], ...next.events ?? []],
              apply: () => {write.apply(); next.apply()}}
          })
          break
        } catch (error) {
          if (!(error instanceof PortFull)) throw error
          waiting ??= this.#log?.start('output.wait')
          // Never hold session acceptance while waiting for its consumer: that
          // consumer must commit dequeue through the very same owner.
          await this.#output.writable(content, signal)
          await resume()
        }
      }
      waiting?.end('trace', {outcome: 'completed'})
    } catch (error) {
      this.#endWait(waiting, error)
      throw error
    } finally {this.#writing = false}
  }

  #endWait(operation: ReturnType<Logger['start']> | undefined, error: unknown): void {
    const outcome = this.#state.cancellation ?? (error instanceof JournalClosed ? 'suspended' : 'failed')
    operation?.end(outcome === 'failed' ? 'warn' : 'debug', {outcome})
  }

  #join(child: Call, resume: () => Promise<void>): Promise<Outcome> {
    const result = child.run().then(async () => {
      await resume()
      return child.#state.outcome!
    })
    // Child state and cleanup remain owned even if the body omits its await.
    // The returned promise still rejects for a consumer; it cannot crash the
    // coordinating process as an unobserved rejection during parent shutdown.
    void result.catch(() => {})
    return result
  }

  #handle(child: Call, check: () => void, resume: () => Promise<void>): CallHandle {
    let waiting: Promise<Outcome> | undefined
    // The handle carries no independent execution state or ID-based authority. Reads
    // consume the child's existing Port; returning the parent fences the handle.
    return Object.freeze({id: child.id, wait: () => {
      check()
      return waiting ??= this.#track(this.#join(child, resume))
    }, read: (signal: AbortSignal) => {
      check()
      return this.#track(child.read(AbortSignal.any([signal, this.#signal])).then(async message => {
        await resume()
        return message
      }))
    }})
  }

  #retainOperand(check: () => void, fileSignal: () => AbortSignal) {
    const journal = this.#journal, owner = this
    async function retain(value: Value): Promise<Reference>
    async function retain(source: ByteSource, metadata: FileMetadata, signal: AbortSignal): Promise<FilePart>
    function retain(input: Value | ByteSource, metadata?: FileMetadata, signal?: AbortSignal): Promise<Reference | FilePart> {
      return owner.#track(accept(input, metadata, signal))
    }
    async function accept(input: Value | ByteSource, metadata?: FileMetadata, signal?: AbortSignal): Promise<Reference | FilePart> {
      check()
      owner.permissions.check('content_retain')
      const target = owner.#binding.id === 'content_retain' ? owner.#binding
        : Object.values(owner.#binding.imports).includes('content_retain') && owner.#linkage.resolve('content_retain')
      if (!target) throw new Error('Content retention was not delegated to this binding')
      const recheck = await target.authorize?.(owner.#sessionLinkage.root, owner.#signal)
      check()
      const selected = metadata ? await journal.prepareFile(input as ByteSource, metadata, AbortSignal.any([owner.#signal, fileSignal(), signal!]))
        : new Content(input, owner.#limits.valueBytes)
      try {
        const grant = selected instanceof PreparedFile ? 'file' : references(selected.value)
        if (grant !== 'file' && grant.some(ref => !Object.hasOwn(owner.#state.operands, ref)))
          throw new Error('Referenced content is outside the delegated operands')
        const ref = selected instanceof PreparedFile ? selected.content.ref : selected.ref
        await journal.accept(() => {
          check()
          recheck?.()
          signal?.throwIfAborted()
          const change = owner.#acceptOperands({[ref]: grant})
          return {...change, retained: [selected]}
        })
        return selected instanceof PreparedFile ? selected.part : reference(ref)
      } finally {if (selected instanceof PreparedFile) await selected.discard()}
    }
    return retain
  }

  #acceptOperands(supplied: Operands) {
    const operands = extendOperands(this.#state.operands, supplied)
    return operands === this.#state.operands ? {frames: [], apply() {}} : this.#prepare({operands})
  }

  #resumption(): Resumption | null {
    const wait = this.#state.suspension?.wait
    if (!wait) return null
    if (wait.operation === 'ready') {
      if (wait.selected === null) throw new Error('No operation is ready')
      return {operation: 'ready', selected: wait.selected}
    }
    if (wait.operation === 'call.start') return Object.freeze({operation: wait.operation, id: wait.id})
    if (wait.operation === 'call.batch') return Object.freeze({operation: wait.operation, ids: wait.ids})
    if (wait.operation === 'timer.delay') return Object.freeze({operation: wait.operation})
    if (wait.operation === 'io.poll' || wait.operation === 'io.write' || wait.operation === 'call.read') return wait
    if (wait.operation === 'io.read') {
      if (!wait.message) throw new Error('Input has not arrived')
      return Object.freeze({operation: wait.operation, message: wait.message})
    }
    const id = wait.operation === 'call.wait' ? (wait.selected ?? this.#ephemeralSelected) : wait.id
    if (!id) throw new Error('Child has not been selected')
    const {outcome, snapshot} = this.#child(id).#state
    if (!outcome) throw new Error('Child has not settled')
    return Object.freeze({operation: wait.operation, id, outcome, ...(snapshot && {forkable: true as const})})
  }

  #ownedBackground(id: string): Call {
    const child = this.#child(id)
    // A known identity is not a capability to join another flow's work.
    if (!Call.ownsBackground(this.id, child.#state, current => {
      const call = this.#child(current)
      const fork = call.#state.fork?.value as ForkState | undefined
      return fork && call.#access.fork ? {exact: fork.exact, call: call.#access.fork.call} : undefined
    })) throw new Error('Call is not an independently started child')
    return child
  }

  // A receive commits the queue, the reader's operands and its continuation
  // together. Only real primary input renews the connected calling chain.
  #receive(port: PortChange | undefined, value: Value | undefined, update?: Partial<CallState>): Transition<void> {
    const source = this.#inputOwner
    const revision = value !== undefined && !source.#parent && source.#renewInput ? this.#journal.revision + 1 : 0
    const input = revision ? source.budget.nextInput(revision) : undefined
    const operands = value === undefined || source === this ? this.#state.operands
      : extendOperands(this.#state.operands, delegated(value, source.#state.operands))
    const changes = update || revision || operands !== this.#state.operands
      ? [this.#prepare({...update, operands, ...(revision && {activeInput: revision})})] : []
    const lineage = [this as Call]
    if (input) for (let caller = this.#parent; caller && caller.threadId === this.threadId && caller.#inputOwner === source; caller = caller.#parent) {
      lineage.push(caller)
      changes.push(caller.#prepare({activeInput: revision}))
    }
    return {frames: [...(port ? [source.#port('input', port.state)] : []), ...changes.flatMap(item => item.frames)], apply: () => {
      port?.apply()
      for (const change of changes) change.apply()
      if (input) for (const call of lineage) call.#budget = call.budget.forInput(input)
    }}
  }

  // The port has already committed this content. Record only its identity in
  // the same transition that consumes it, without delegating a content grant.
  #remember(wait: {remember?: true}, content: Content | null) {
    return wait.remember && content ? {readRefs: Object.freeze([...(this.#state.readRefs ?? []), content.ref])} : {}
  }

  #priorReads(check: () => void) {
    const refs = this.#state.readRefs
    if (!refs) return {}
    return {previous: Object.freeze({length: refs.length, read: async (index: number) => {
      check()
      if (!Number.isSafeInteger(index) || index < 0 || index >= refs.length) throw new Error('Unknown consumed message')
      const ref = refs[index]!
      const values = await this.#journal.readable.contentByRef({kind: 'session', id: this.#journal.sessionId}, [ref], this.#signal)
      check()
      return values.get(ref)!.value
    }})}
  }

  #readInput(resume: () => Promise<void>, suspended?: {remember?: true}): Promise<Message> {
    const source = this.#inputOwner
    if (source.#reading) return Promise.reject(new PortReadPending())
    source.#reading = true
    const operation = this.#log?.start('input.wait', {sourceId: source.id})
    // Port consumption publishes the accepted frame synchronously, before a
    // sender's diagnostic callback or a promise continuation can observe it.
    const consume = async (): Promise<Message> => {
      const setWaiting = (next: boolean) => {
        if (this.#waitingForInput === next) return
        this.#waitingForInput = next
        this.#onWaitInput?.()
      }
      try {
        for (;;) {
          const message = await this.#journal.accept(() => {
            this.checkOpen()
            const change = source.#input.dequeue()
            if (!change) return {frames: [], apply: () => null}
            const message = portMessage(change.content)
            const receipt = this.#receive(change.content ? change : undefined, change.content?.value, suspended
              ? {...this.#remember(suspended, change.content), suspension: {continuation: this.#state.suspension!.continuation, wait: {operation: 'io.read', message}}} : undefined)
            return {frames: receipt.frames, apply: () => {receipt.apply(); return message}}
          })
          if (message) return message
          setWaiting(true)
          await source.#input.wait(this.#signal)
          setWaiting(false)
        }
      } finally {
        setWaiting(false)
      }
    }
    const reading = consume().finally(() => {source.#reading = false}).then(async message => {
      operation?.end('trace', {outcome: 'completed', revision: this.budget.inputRevision})
      await resume()
      return message
    }).catch(error => {
      this.#endWait(operation, error)
      throw error
    })
    void reading.catch(() => {})
    return reading
  }

  #track<T>(pending: Promise<T>): Promise<T> {
    this.#native++
    // A resolved Port read may still be awaiting scheduling. Checking only the
    // empty Port or live children would falsely declare that stack relinquished.
    const settled = pending.finally(() => {this.#native--})
    void settled.catch(() => {})
    return settled
  }

  async #resume(): Promise<void> {
    const waiting = this.#state.tool && this.#operation
    const start = waiting ? waiting.durationMs : 0
    await this.#scheduler.wait(this.#queue, this.#threadId, this.#signal)
    if (waiting) this.#log?.emit('debug', 'tool.scheduled', {queueMs: waiting.durationMs - start})
    this.permissions.check(this.#binding.id)
    if (now(this.#clock) >= this.deadline) await this.cancel('deadline')
    this.checkOpen()
  }

  #wait(view: TimerView, resume: () => Promise<void>): Promise<void> {
    this.checkOpen()
    if (this.#timer) throw new Error('Call already has a pending timer')
    const timer = this.#timer = new Timer(view)
    this.#timerSequence = view.id
    const operation = this.#log?.start('timer.delay', {sequence: timer.view.id})
    const waiting = timer.wait(this.#clock, this.#signal).then(() => {
      operation?.end('trace', {outcome: 'completed'})
      // Observation may reenter cancellation. Scheduling performs the final
      // execution fence after logging, before handing control back to the body.
      return resume()
    }).catch(error => {
      this.#endWait(operation, error)
      throw error
    }).finally(() => {
      if (this.#timer === timer) this.#timer = undefined
    })
    // An omitted await does not detach a timer from its Call's lifetime.
    void waiting.catch(() => {})
    return waiting
  }

  #listToolOutcomes(observer: Call, name: string, before: string | undefined, hidden: readonly string[]) {
    if (!this.toolNames.includes(name)) throw new Error('Binding is outside the caller context')
    const boundary = before ? this.#child(before) : observer
    if (boundary.#state.admittedRevision > observer.#state.admittedRevision || boundary.#state.admittedRevision <= this.#state.admittedRevision)
      throw new Error('Invalid receipt cursor')
    const session = this.#journal.sessionId
    let sequence = sequenceOf(boundary.id)
    const items = []
    // Dense admission numbers page the pinned interval without a second transcript.
    for (let scanned = 0; sequence > 1 && scanned < 128 && items.length < 8; scanned++) {
      const child = this.#child(callId(session, --sequence))
      if (child === this) {sequence = 0; break}
      const outcome = this.#toolOutcome(child.id, [name], hidden, observer.#state.admittedRevision)
      if (outcome) items.push({call: child.id, input: child.input.value, status: outcome.status})
    }
    return {items, next: sequence > 1 ? callId(session, sequence) : null}
  }

  #toolOutcome(id: string, tools: readonly string[], privateImports: readonly string[], before?: number): Outcome | null | undefined {
    let child: Call
    try {child = this.#child(id)} catch {return undefined}
    const matches = (name: string) => this.#binding.target(name) === child.binding
    if (!tools.some(matches) || privateImports.some(matches)) return undefined
    // Rebuilding a provider prefix changes no grants. Only an unbroken
    // chain of exact forks can delegate a receipt from an earlier caller.
    let owner: Call = this
    while (child.#parent !== owner) {
      const fork = owner.#state.fork?.value as ForkState | undefined
      if (!fork?.exact || !owner.#binding.executor.forkResult?.(fork.snapshot, id)) return undefined
      owner = this.#child(owner.#access.fork!.call)
    }
    if (before !== undefined) {
      if (child.#state.admittedRevision >= before) return undefined
      if (child.#state.outcomeRevision === undefined || child.#state.outcomeRevision >= before) return null
    }
    return child.#state.outcome
  }

  async #accept(outcome: Outcome, bytes?: number): Promise<void> {
    // Completion and late evidence obey the same pinned result contract.
    // Refusal does not undo a dispatched effect or authorize its repetition.
    Call.checkOutcome(outcome, this.#binding.contract)
    let accepted = Object.freeze(outcome)
    const original = await this.#journal.accept(() => {
      const {suspension, cancellation} = this.#state
      if (!this.#state.outcome && cancellation === 'cancelled' && accepted.status === 'cancelled' && suspension && this.#binding.executor.interruption) {
        // Project only accepted facts at the cancellation boundary. A projection
        // failure cannot turn cancellation into completion or repeat an effect.
        try {
          const value = this.#binding.executor.interruption(this.#binding.body, this.#suspension!, (id, tools, hidden) => this.#toolOutcome(id, tools, hidden) ?? null)
          const projected = captureOutcome({status: 'cancelled', value}, this.#limits.valueBytes)
          accepted = projected.outcome
          bytes = projected.bytes
        } catch {}
      }
      if (!this.#state.outcome) {
        let endedAt: number | undefined
        try {endedAt = now(this.#clock)} catch {}
        let snapshot: Content | undefined
        if (this.#binding.executor.snapshot) {
          try {
            // On termination the child can no longer consume its own inbox.
            // A committed read can still be waiting for its continuation.
            const wait = this.#suspension?.wait
            const pending = wait?.operation === 'io.poll' ? wait.values
              : wait?.operation === 'io.read' && wait.message && !wait.message.done ? [wait.message.value] : []
            const captured = this.#binding.executor.snapshot(this.#binding.body, this.input.value, this.#suspension?.continuation ?? null,
              pending.concat(this.#input.state.values.map(item => item.value)))
            if (captured !== null) snapshot = new Content(captured, this.#limits.valueBytes)
          } catch (error) {
            if (accepted.status === 'completed') throw error
          }
        }
        const autoRelease = !this.#binding.executor.release && !this.#childrenDone && accepted.status !== 'unknown'
        const change = this.#prepare({outcome: accepted, ...(autoRelease && {release: 'released'}), ...(endedAt !== undefined && {endedAt}), ...(snapshot && {snapshot}), suspension: accepted.status === 'unknown' ? this.#state.suspension : null})
        const grant = this.#parent && !this.#parent.#state.outcome ? this.#parent.#acceptOperands(delegated(accepted.value, this.#state.operands)) : undefined
        const events = this.#outcomeEvents(accepted, endedAt)
        return {frames: [...change.frames, ...grant?.frames ?? []], events, apply: () => {change.apply(); grant?.apply(); return true}}
      }
      const change = this.#state.outcome.status === 'unknown' ? this.#prepare({evidence: accepted}) : null
      const events = change ? [this.#evidenceEvent(accepted)] : []
      return {frames: change?.frames ?? [], events, apply: () => {change?.apply(); return false}}
    }, !this.#children.size && !this.#binding.executor.interruption && !this.#binding.executor.snapshot ? {coalesce: true} : undefined)
    if (original) {
      this.#clearAttempt()
      // Record primary token usage only at the leaf Call that produced it.
      // Any parent forwarding a descendant's outcome already has recorded=true
      // from that descendant rolling up, preventing double-counting.
      const tokens = !this.tokenBudget.recorded ? extractRecordedTokens(accepted.value) : null
      if (tokens) this.tokenBudget.record(tokens)
      if (this.#parent) this.#observers.notifyActivity()
      this.#onOutcome?.(accepted)
      this.#operation?.end(accepted.status === 'completed' || accepted.status === 'cancelled' ? 'debug' : 'warn',
        {outcome: accepted.status, bytes})
    }
    // Late confirmation belongs to the original call and cannot rewrite an
    // outcome already observed by a client. No implicit retry obtains it.
    else if (this.#state.outcome?.status === 'unknown') {
      this.#log?.emit('info', 'call.evidence', {outcome: accepted.status})
    }
  }

  #files(authorized: () => Operands): FileAccess {
    return Object.freeze({open: async (ref: string, signal: AbortSignal) => {
      const authorize = () => {
        signal.throwIfAborted()
        if (authorized()[ref] !== 'file') throw new Error('File is outside the delegated operands')
      }
      authorize()
      return this.#journal.file(ref, authorize)
    }})
  }

  reconcile(): Promise<void> | undefined {
    if (!this.#restored || !this.#effects || !Call.uncertain(this.#state) || sameValue(this.#state.evidence, receiptUnavailable)) return
    if (this.#binding.available && this.#binding.executor.lookup) return this.#lookup(this.#binding.executor.lookup)
  }

  async #lookup(lookup: NonNullable<Executor['lookup']>): Promise<void> {
    const operation = this.#log?.start('call.lookup')
    const stop = new AbortController(), timer = new AbortController()
    const signal = AbortSignal.any([stop.signal, this.#signal])
    let observation: ReturnType<typeof captureOutcome> | null
    try {
      signal.throwIfAborted()
      const deadline = now(this.#clock) + this.#limits.cleanupMs
      const expired = waitUntil(this.#clock, deadline, AbortSignal.any([timer.signal, signal])).then(() => {
        const error = new Error('Outcome lookup deadline reached')
        stop.abort(error)
        throw error
      })
      const observed = Promise.resolve().then(() => {
        signal.throwIfAborted()
        // An effect may have received other files while it ran. Only grants
        // reachable from its original arguments can authenticate that request.
        const operands = delegated(this.input.value, this.#state.operands)
        const ownedState = this.#ownedState(() => signal.throwIfAborted())
        return lookup(this.id, this.input.value, signal, {
          ...this.#identity(), content: this.#files(() => {signal.throwIfAborted(); return operands}),
          ...(ownedState && {readState: (key: string) => ownedState(key, entry => ({result: entry.value}))}),
        })
      })
      const result = await Promise.race([observed, expired])
      observation = result === null ? null : captureOutcome(result, this.#limits.valueBytes)
    } catch (error) {
      operation?.end('warn', {outcome: 'unknown', ...logError(error)})
      return
    } finally {
      timer.abort()
      stop.abort(new Error('Outcome lookup ended'))
    }
    // A read cannot rewrite the original unknown decision or certify release
    // of an old native use. Confirmed evidence uses the same acceptance owner
    // as a late executor reply; storage failures must still reject recovery.
    try {
      if (observation?.outcome.status === 'unknown' && (this.#state.release !== 'released' || !sameValue(observation.outcome, receiptUnavailable))) observation = null
      if (observation) await this.#accept(observation.outcome, observation.bytes)
      operation?.end(observation ? 'debug' : 'warn', {outcome: observation?.outcome.status ?? 'unknown'})
    } catch (error) {
      operation?.end('error', {outcome: 'unacknowledged', ...logError(error)})
      throw error
    }
  }

  async #unconfirmed(message: string): Promise<void> {
    if (!this.#state.outcome) await this.#accept({status: 'unknown', value: null})
    if (this.#state.release !== 'released' && !this.#state.cleanup) await this.#change({cleanup: message})
    this.#log?.emit('warn', 'call.release.unconfirmed', {outcome: 'unknown'})
  }

  async #finish(released: () => void): Promise<void> {
    try {if (this.#state.release !== 'released') await this.#change({release: 'released'})}
    finally {
      // Resident capacity follows confirmed physical release even if its
      // persistence receipt is lost; that loss still rejects completion.
      this.#clearAttempt()
      this.#end()
      released()
    }
  }

  #end(reason?: Error): void {
    this.#input.end()
    this.#output.end()
    this.#window?.end()
    this.#timer?.close(reason)
  }

  prepareBatchWait(continuation: Content, ids: readonly string[], options?: BatchWaitOptions): Transition<void> {
    const waiting = this.#prepare({phase: 'waiting', suspension: {continuation, wait: {
      operation: 'call.batch', ids: Object.freeze([...ids]),
      ...(options?.wait && {wait: options.wait}),
      ...(options?.interruptible && {interruptible: true}),
    }}})
    return {frames: waiting.frames, apply: () => {waiting.apply(); this.#observers.notifyActivity()}}
  }

  // Child admission and the parent's continuation are one journal decision.
  prepareAdmission(name: string | undefined, issuer: Call | undefined, files: readonly PreparedFile[], suspension?: CallSuspension | Readonly<{continuation: Content}>): Transition<void> {
    const parent = this.#parent
    const callerPosition = suspension && (this.#access.caller || this.#binding.executor.readsCaller) ? suspension.continuation : undefined
    const wait = suspension && 'wait' in suspension ? suspension.wait : undefined
    const isTool = Boolean(name && parent && parent.#binding.declaredTools?.includes(name))
    const toolName = isTool && name && name !== this.#binding.id ? name : undefined
    const internal = wait?.operation === 'call' || wait?.operation === 'call.start' ? wait.internal : undefined
    const admittedOperands = files.length ? extendOperands(this.#state.operands, fileOperands(files)) : this.#state.operands
    const {events, inputRef, inputEncoding, content} = buildAdmissionEvents(this.#eventContext(isTool, !!internal, admittedOperands, internal ?? toolName), this.input)
    const initial = this.#prepare({input: inputRef, ...(inputEncoding && {inputEncoding}), ...(issuer && {issuer: issuer.id}), ...(isTool && {tool: true}),
      ...(toolName !== undefined && {toolName}),
      ...(internal && {internal: true}),
      ...(files.length && {operands: admittedOperands}), ...(callerPosition && {callerPosition})}, content)
    const retained = callerPosition && !this.#journal.persist ? [...files, callerPosition] : files
    if (!wait || !parent) return {...initial, events, retained}
    const suspendedWait: Suspended<Content>['wait'] = wait.operation === 'call'
      ? {operation: 'call', id: this.id, ...(wait.io && {io: wait.io}),
        ...(wait.interruptible && {interruptible: true})}
      : {operation: 'call.start', id: this.id}
    const waiting = parent.#prepare({phase: 'waiting', suspension: {continuation: suspension!.continuation, wait: suspendedWait}})
    return {frames: [...initial.frames, ...waiting.frames], events, retained, apply: () => {initial.apply(); waiting.apply(); this.#observers.notifyActivity()}}
  }

  // Only live calls acquire execution in a branch. Settled calls, threads
  // and port queues are read directly from the immutable predecessor.
  prepareBranch(): Transition<void> {
    if (this.#state.outcome) throw new Error('Cannot claim a settled call')
    const announce = this.#state.phase === 'ready' && !this.#state.suspension
    const entry = announce ? buildAdmissionEvents(this.#eventContext(), this.input) : undefined
    const change = this.#prepare(entry ? {input: entry.inputRef, ...(entry.inputEncoding && {inputEncoding: entry.inputEncoding})} : {}, entry?.content)
    return entry ? {...change, events: entry.events} : change
  }

  // A lost native stack can have effects. A saved wait survives unless its parent ended.
  prepareRecovery(parentEnded: boolean): Transition<void> | null {
    const {phase, outcome} = this.#state
    if (outcome || (phase !== 'running' && !parentEnded)) return null
    // A proposal lost its computations, but has no external dispatch to
    // reconcile. The original wait still identifies its exact accepted reply.
    if (this.#pure && !parentEnded && !this.#state.cancellation) return null
    const uncertain = phase === 'running' && !this.#pure
    const recovered: Outcome = {status: uncertain ? 'unknown' : this.#state.cancellation ?? 'cancelled', value: null}
    const transition = this.#prepare({outcome: recovered,
      cleanup: uncertain ? 'Previous native execution was lost' : null})
    const events = this.#outcomeEvents(recovered, undefined)
    return uncertain ? {...transition, events, apply: () => {this.#unconfirmedRelease = true; transition.apply()}} : {...transition, events}
  }

  #eventContext(
    isTool = Boolean(this.#state.tool),
    isInternal = Boolean(this.#state.internal),
    operands: Operands = this.#state.operands,
    name: string | undefined = this.#state.toolName,
  ): CallEventContext {
    return {
      id: this.id,
      threadId: this.#threadId,
      parentId: this.#parent?.id ?? null,
      parentIsRoot: Boolean(this.#parent && this.#parent.#parent === null),
      bindingId: this.#binding.id,
      contract: this.#binding.contract.definition,
      parentImports: this.#parent ? this.#parent.#binding.imports : undefined,
      createdAt: this.#state.createdAt,
      isTool,
      isInternal,
      name,
      byteLimit: this.#journal.readable.limits.valueBytes,
      operands,
      publishedThreadCall: this.#threadPublished(this.#threadId)?.call ?? null,
      callOutcome: this.#callOutcome,
      primaryInput: this.#primaryInput,
    }
  }

  #portEvent(direction: 'input' | 'output', content: Content, operands: Operands = this.#state.operands) {
    return buildPortEvent(this.#eventContext(undefined, undefined, operands), direction, content, operands)
  }

  #outcomeEvents(outcome: Outcome, endedAt: number | undefined) {
    return buildOutcomeEvents(this.#eventContext(), outcome, endedAt)
  }

  #evidenceEvent(evidence: Outcome) {
    return buildEvidenceEvent(this.#eventContext(), evidence)
  }

  #prepare(update: Partial<CallState>, content?: readonly Content[]): Transition<void> {
    if (update.outcome && !this.#state.outcome) update = {...update, outcomeRevision: this.#journal.revision + 1}
    const state = Object.freeze({...this.#state, ...update})
    const wait = update.phase === 'waiting' ? update.suspension?.wait : null
    const timer = wait?.operation === 'timer.delay' ? wait.timer : null
    return {frames: [retain => {
      content?.forEach(retain)
      return encodeCallFrame(state, {thread: this.#threadId, deadline: this.deadline, retainsResource: this.#effects && !!this.#binding.releaseRetained,
        imports: this.#binding.imports, parentImports: this.#parent ? this.#parent.#binding.imports : undefined,
        access: this.#access, timerSequence: timer?.id ?? this.#timerSequence}, retain, this.#limits.valueBytes, this.#callOutcome)
    }], apply: () => {
      this.#ephemeralSelected = undefined
      this.#state = state
      if (timer) this.#timerSequence = timer.id
    }}
  }

  #port(direction: 'input' | 'output', state: PortState) {
    return (retain: Retain): Frame => ({entity: 'port', id: `${this.id}/${direction}`, status: state.ended ? 'ended' : 'open', deadline: null,
      content: new Content({ended: state.ended, refs: state.values.map(retain)}, Port.checkpointBytes(this.#limits.io))})
  }

  #change(update: Partial<CallState>): Promise<void> {
    return this.#journal.accept(() => this.#prepare(update), {coalesce: true})
  }
}

function fileOperands(files: readonly PreparedFile[]): Operands {
  return Object.fromEntries(files.map(file => [file.content.ref, 'file']))
}
