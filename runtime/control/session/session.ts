import type {ConfigSource} from '../../config.ts'
import {Budget} from '../../budgets/budget.ts'
import {extractRecordedTokens, TokenBudget} from '../../budgets/token-budget.ts'
import {SessionRefused} from '../session-refused.ts'
import {ObservationRefused} from '../observation-refused.ts'
import {outcomeSchema} from '../outcome.ts'
import {checkExpectedTitle, sessionTitle} from './summary.ts'
import {RecordingJournal, type Recorder, type RecordedFiles} from '../../history/recording.ts'
import {Journal, JournalClosed, type Transition} from '../../history/journal.ts'
import type {Receipt} from '../../history/receipt.ts'
import type {Request} from '../../history/request.ts'
import {type History} from '../../history/history.ts'
import {CommitRefused, frameCustody, type Checkpoint, type Frame, type StateWrite, type Wake} from '../../history/store.ts'
import type {Linker, Loaded} from '../../linking/linker.ts'
import {Binding} from '../../linking/binding.ts'
import {Linkage} from '../../linking/linkage.ts'
import type {ModelKind} from '../../models/kind.ts'
import {defaultModelSlot} from '../call/telemetry.ts'
import {bindingSlotMeta, computeSlotConfiguration, configSchemaOf, configurationOf, deriveSlots, pruneIncompatibleConfig, toSlotConfigMap, validateSlotConfig, type DeferredSlot, type SlotConfiguration, type SessionConfiguration, type SessionConfigureInput, type SessionConfigureRequest, type SessionModelOption, type SessionModelResolver, type SessionModelsView} from './model-slots.ts'
export type {SessionConfiguration, SessionConfigureRequest, SessionModelOption, SessionModelResolver, SessionModelsView}
import {confirmReleases, SessionResources, withCleanupDeadline} from './resources.ts'
import {checkpointCallCapacity, checkpointLimits, readSessionCheckpoint, readSessionLimits, type SessionLimits, sessionCheckpointFormat, sessionMetadata} from './checkpoint.ts'
import {SessionAuthority} from './authority.ts'
import type {SessionBudget, SessionSummary, SessionUsage} from './summary.ts'
import {borrowsInput, readInputId} from '../../io/connection.ts'
import {activeSessionStatuses, callActivity, sessionStatus} from './activity.ts'
import {branchCut, projectBranch, type ForkAdmission} from './branch.ts'
import type {Access, Admission, SessionOrigin} from '../access.ts'
import type {Port} from '../../io/port.ts'
import type {Message} from '../../io/message.ts'
import {Content} from '../../memory/content.ts'
import type {PreparedFile} from '../../memory/file.ts'
import {capture, type Value} from '../../memory/value.ts'
import {Permissions} from '../../permissions/permissions.ts'
import {RunQueue} from '../../scheduler/run-queue.ts'
import type {Scheduler} from '../../scheduler/scheduler.ts'
import {now, type Clock} from '../../time/clock.ts'
import {Call, type CallArgument, type CallView} from '../call/call.ts'
import {callId, primaryCallId} from '../call/id.ts'
import {callStatus, decodeCallFrame, readCallCustody, savedCallOutcome, type CallState, type CallObservation} from '../call/record.ts'
import {narrowState, readChildAccess, type ChildAccess, type StateCapability} from '../call/child-access.ts'
import {Thread, type ThreadView} from '../thread.ts'
import type {ThreadExposure} from '../thread.ts'
import {writeOutput} from '../execution-operations.ts'
import {SuspensionRefused, type BatchWaitOptions, type CallSuspension, type StartSpec} from '../call/suspension.ts'
import {logError, type Logger} from '../../../utils/log.ts'
import {isObject} from '../../../utils/object.ts'

type Selection = Readonly<{binding: Binding; linkage: Linkage; delegated: ChildAccess; permissions: Call['permissions']; stateCapability: StateCapability; captured: Content}>

function journalLimits(limits: SessionLimits) {
  return {pending: Math.min(Number.MAX_SAFE_INTEGER, limits.calls + limits.io.messages + 1), receipts: limits.receipts, contentBytes: limits.valueBytes, records: checkpointLimits(limits)}
}

export type SessionView = Readonly<{id: string; persist: boolean; revision: number; generation: number; deadline: number; permissions: readonly string[];
  callBudget: Readonly<{limit: number; used: number}>; thread: ThreadView}>
export type SessionHandle = Readonly<{
  view: SessionView
  // This attachment ends on unload without a terminal Call outcome. Resume
  // obtains a new attachment to the same durable execution and its completion.
  done: Promise<SessionView>
  interrupt(call?: string): Promise<void>
  stop(): Promise<void>
  readCall(id: string): CallView
  readThread(id: string): ThreadView
  send(value: Value, request: string, files?: readonly PreparedFile[]): Promise<Receipt>
  endInput(): Promise<void>
  observePorts(includeInput: boolean, start?: 'oldest' | 'head'): ReturnType<Call['observePorts']>
  read(signal: AbortSignal, after?: string): Promise<Message>
}>
// Acceptance survives an attachment. A replay on another host or after release
// returns the same receipt without acquiring execution ownership.
export type SessionAdmission = Admission & Readonly<{attachment: SessionHandle | null}>
// The accepted revision, including through nested forks, determines who
// owns an outcome's usage, reconciliation and release.
function inheritedResult(origin?: SessionOrigin, state?: Pick<CallState, 'outcomeRevision'>) {
  return !!origin && state?.outcomeRevision !== undefined && state.outcomeRevision <= origin.revision
}

export type SessionObservation = SessionSummary & Readonly<{call: CallObservation; origin?: SessionOrigin; recordWorkspace?: true; budget?: SessionBudget; usage?: SessionUsage}>

export type Activation = 'suspended' | (Pick<Wake, 'revision' | 'generation'> & Readonly<{custody?: string}>)
export type IdleSessionEntry = Readonly<{selection: SlotConfiguration; baseline: Linkage; position: string | null; recording?: Value}>
export type SessionEntryUpgrade = Readonly<{linkage: Linkage; permissions: readonly string[]; slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>}>

export class Session {
  get id(): string {return this.#journal.sessionId}

  get access() {return this.#selection.authority.value}

  #title: string | undefined
  #selection: SlotConfiguration
  readonly #current = () => this.#selection
  readonly #refresh: SessionModelResolver['refresh']
  get #primary(): Thread {return this.#threads.get(Thread.primaryId(this.id))!}
  readonly #linkage: Linkage
  #resources?: SessionResources
  readonly #uses = () => this.#resources ??= new SessionResources(this.id)
  readonly #scheduler: Scheduler
  readonly #queue: RunQueue
  readonly #clock: Clock
  readonly #limits: Required<SessionLimits>
  readonly #policy: ConfigSource | undefined
  readonly #journal: Journal
  readonly #checkAdmission: () => void
  readonly #log: Logger | undefined
  readonly #calls = new Map<string, Call>()
  readonly #unfinished = new Set<Call>()
  #status: string | undefined
  readonly #watchers = new Set<() => void>()
  readonly #threads = new Map<string, Thread>()
  readonly #custody: string | undefined
  readonly #done = Promise.withResolvers<SessionView>()
  #released = false
  #origin: SessionOrigin | undefined
  #program: Content | undefined
  #resolveHandle: (id: string) => string = id => id
  #suspending: Promise<SessionView> | undefined
  #detaching: Promise<SessionView> | undefined
  #unload: Loaded['close']

  watch(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const waiting = Promise.withResolvers<void>()
    const wake = () => waiting.resolve()
    const onAbort = () => waiting.reject(signal.reason)
    this.#watchers.add(wake)
    signal.addEventListener('abort', onAbort, {once: true})
    return waiting.promise.finally(() => {
      this.#watchers.delete(wake)
      signal.removeEventListener('abort', onAbort)
    })
  }

  #notifyWatchers() {
    for (const wake of this.#watchers) wake()
  }

  private constructor(selection: SlotConfiguration, linkage: Linkage, scheduler: Scheduler, clock: Clock,
    limits: Required<SessionLimits>, checkAdmission: () => void, journal: Journal, log?: Logger, custody?: string, policy?: ConfigSource, refresh?: SessionModelResolver['refresh']) {
    this.#journal = journal
    journal.statusProvider = frames => {
      const byId = new Map(frames.filter(f => f.entity === 'call').map(f => [f.id, f]))
      const fromFrame = (f: Frame) => {
        const body = f.content.value as Record<string, Value>
        return callActivity(f.id, f.status ?? 'ready', {
          parent: (body.parent as string | null) ?? null,
          binding: String(body.binding),
          ...(body.background === true && {background: true}),
          ...(body.internal === true && {internal: true}),
          ...(body.retry !== undefined && {retry: body.retry}),
          ...(body.suspension !== undefined && {suspension: body.suspension as {wait: {operation: string; id?: string; io?: {input?: unknown}}} | null}),
        })
      }
      const active = (call: Call) => {
        const f = byId.get(call.id)
        return f ? fromFrame(f) : call.activity
      }
      const primary = this.#primary?.root
      const primaryFrame = primary ? byId.get(primary.id) : frames.find(f => f.entity === 'call' && (f.content.value as Record<string, Value>).parent === null)
      const primaryAct = primary ? active(primary) : primaryFrame ? fromFrame(primaryFrame) : null
      if (!primaryAct) return 'ready'
      const activities: ReturnType<typeof callActivity>[] = []
      const seen = new Set<string>()
      for (const call of this.#unfinished) {
        seen.add(call.id)
        activities.push(active(call))
      }
      for (const [id, f] of byId) {
        if (!seen.has(id)) activities.push(fromFrame(f))
      }
      return sessionStatus(primaryAct, activities)
    }
    journal.onChange = (callsChanged, frames) => {
      const previous = this.#status
      if (callsChanged) {
        this.#status = undefined
        for (const frame of frames) if (frame.entity === 'call') {
          const call = this.#calls.get(frame.id)!
          if (activeSessionStatuses.some(status => status === frame.status)) this.#unfinished.add(call)
          else this.#unfinished.delete(call)
        }
      }
      if (callsChanged && this.#calls.size) {
        const next = this.status
        if (next !== previous) this.#publishTelemetry()
      }
      this.#notifyWatchers()
    }
    this.#custody = custody
    this.#linkage = linkage
    this.#selection = selection
    this.#refresh = refresh
    this.#scheduler = scheduler
    this.#clock = clock
    this.#limits = limits
    this.#policy = policy
    this.#checkAdmission = checkAdmission
    this.#log = log
    this.#queue = new RunQueue(selection.authority.value.weight ?? 1)
    // An unloaded attachment may have no observer. The original promise still
    // rejects for callers; it never reports a suspended Call as completed.
    void this.done.catch(() => {})
  }

  static async open(id: string, linkage: Linkage, input: Content, access: Access, scheduler: Scheduler, clock: Clock,
    limits: SessionLimits, checkAdmission: () => void, request: Content, history?: History, log?: Logger, claim?: string, files: readonly PreparedFile[] = [], custody?: string, state?: StateWrite, policy?: ConfigSource,
    slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>, refresh?: SessionModelResolver['refresh'],
    recording?: {owner: Recorder; signal: AbortSignal}): Promise<Readonly<{session: Session; receipt: Receipt}>> {
    if (access.calls !== undefined) {
      if (!Number.isSafeInteger(access.calls) || access.calls < 1 || access.calls > limits.calls) throw new Error('Invalid session call allowance')
      limits = {...limits, calls: access.calls}
    }
    const selection = deriveSlots(linkage, linkage, new SessionAuthority(access, limits.valueBytes), toSlotConfigMap(slotConfigs))
    const session = new Session(selection, linkage, scheduler, clock, readSessionLimits(limits), checkAdmission,
      new Journal(id, () => now(clock), journalLimits(limits), history, 0, 0, claim), log, history ? custody : undefined, policy, refresh)
    for (const [slot, cfg] of selection.slotConfigs) {
      const target = selection.target.get(slot)
      if (target) validateSlotConfig(target, cfg)
    }
    session.#title = access.title === undefined ? sessionTitle(input.value) : sessionTitle(access.title, true)
    if (recording) {
      const resource = await recording.owner.start(linkage.resolve(linkage.root).body.value, recording.signal)
      session.#journal.record(new RecordingJournal(resource, log))
    }
    const {receipt} = await session.#journal.claim(() => ({
      ...session.#prepare(Thread.primaryId(id), null, linkage.root, session.#select(null, linkage.root, input, {}), undefined, files),
      ...(state && {states: [state]}),
    }), request, recording?.signal)
    return {session, receipt}
  }

  // A candidate can inspect retained session state without supplying live
  // bindings or claiming custody. Activation uses the same checkpoint reader.
  static async inspect(id: string, history: History, maximum: SessionLimits, signal: AbortSignal) {
    const scope = {kind: 'session' as const, id}
    const checkpoint = await history.checkpoint(scope, 'complete', undefined, signal)
    if (checkpoint.frames.some(frame => frame.entity === 'session' && frame.id === id && frame.status === 'deleting')) {
      const callFrames = checkpoint.frames.filter(frame => frame.entity === 'call')
      const uncertain = callFrames.filter(frame => Call.uncertain(readCallCustody(frame.id, frame.content)))
      return {pendingLinkages: [], uncertainCalls: uncertain.length}
    }
    const {graphs, calls, origin} = await readSessionCheckpoint(id, checkpoint, history, maximum, signal)
    const linkages = [...graphs.values()].map(graph => ({bindings: graph.bindings}))
    let uncertainCalls = 0
    for (const {record} of calls.values()) if (!inheritedResult(origin, record) && Call.uncertain(record)) uncertainCalls++
    return {pendingLinkages: calls.get(primaryCallId(id))!.record.outcome ? [] : linkages, uncertainCalls}
  }

  static async observeCheckpoint(id: string, history: History, checkpoint: Checkpoint, signal?: AbortSignal) {
    const callId = primaryCallId(id)
    const frame = checkpoint.frames.find(frame => frame.entity === 'call')
    if (!frame || !checkpoint.sessionStatus) {
      if (!checkpoint.revision) throw new ObservationRefused('Session observation is unavailable', 'SESSION_INACTIVE')
      throw new Error('Session observation is unavailable')
    }
    const saved = sessionMetadata(checkpoint.frames.find(frame => frame.entity === 'session')?.content.value)
    const {title, usage} = saved
    const call = decodeCallFrame(frame, history.limits.valueBytes)
    if (call.id !== callId || call.parent !== null
      || call.thread !== Thread.primaryId(id)) throw new Error('Retained primary Call identity mismatch')
    const outcomeRefs = [call.outcome, call.evidence].flatMap(item => item ? [item.value] : [])
    const values = outcomeRefs.length ? await history.contentByRef({kind: 'session', id}, outcomeRefs, signal) : new Map<string, Content>()
    const observation: SessionObservation = Object.freeze({id, persist: true, createdAt: call.createdAt, updatedAt: checkpoint.updatedAt ?? null, revision: checkpoint.revision, generation: checkpoint.generation, status: checkpoint.sessionStatus,
      ...(title && {title}), binding: call.binding, ...(saved.origin && {origin: saved.origin}), ...(saved.recording !== undefined && {recordWorkspace: true as const}), ...(usage && {usage}),
      call: Call.observe({...call, outcome: savedCallOutcome(call.outcome, values), evidence: savedCallOutcome(call.evidence, values)})})
    return {observation, saved}
  }

  get updatedAt() {return this.#journal.updatedAt === null ? null : Math.max(this.createdAt, this.#journal.updatedAt)}
  get createdAt(): number {return this.primaryCall.createdAt}
  get primaryCall(): Call {return this.#primary.root}
  *#activities() {for (const call of this.#unfinished) yield call.activity}
  get status(): string {return this.#status ??= sessionStatus(this.primaryCall.activity, this.#activities())}
  get summary(): SessionSummary {
    return Object.freeze({id: this.id, ...(this.#title && {title: this.#title}), persist: this.persist, updatedAt: this.updatedAt, revision: this.#journal.revision,
      generation: this.#journal.generation, createdAt: this.primaryCall.createdAt, status: this.status, binding: this.primaryCall.binding})
  }

  get #usage(): SessionUsage | undefined {
    const tokens = this.#primary?.root.tokenBudget
    if (!tokens?.recorded) return undefined
    const {inputTokens, outputTokens, cachedTokens, lastInputTokens, lastInputCapacity} = tokens.used
    return Object.freeze({inputTokens, outputTokens, cachedTokens, lastInputTokens,
      ...(lastInputCapacity !== undefined && {lastInputCapacity})})
  }

  get observation(): SessionObservation {
    const {limit, used} = this.primaryCall.budget
    const budget: SessionBudget = Object.freeze({limit, used, remaining: Math.max(0, limit - used)})
    const usage = this.#usage
    return Object.freeze({...this.summary, call: this.primaryCall.observation, budget, ...(this.#origin && {origin: this.#origin}),
      ...(this.recording !== undefined && {recordWorkspace: true as const}), ...(usage && {usage})})
  }

  modelSlot(slot?: string): Readonly<{kind: ModelKind; hasOriginal: boolean}> | undefined {
    const {kind, original, primary} = this.#selection
    const target = slot ?? primary ?? defaultModelSlot
    const slotKind = kind.get(target)
    return slotKind ? {kind: slotKind, hasOriginal: original.has(target)} : undefined
  }

  get deferredSlots(): Readonly<{primary: string | undefined; slots: readonly DeferredSlot[]}> {
    const {primary, deferred} = this.#selection
    return {primary, slots: deferred}
  }

  get configuration(): SessionConfiguration {
    return configurationOf(this.#selection)
  }

  #publishTelemetry(): void {
    const {limit, used} = this.primaryCall.budget
    const budget: SessionBudget = Object.freeze({limit, used, remaining: Math.max(0, limit - used)})
    const usage = this.#usage
    const cfg = this.configuration
    this.primaryCall.notifyTelemetry(Object.freeze({
      status: this.status,
      budget,
      ...(usage && {usage}),
      ...(cfg.model && {model: cfg.model}),
      ...(cfg.config && {config: cfg.config}),
      ...(cfg.slots && {slots: cfg.slots}),
    }))
  }

  async rename(title: string, expected?: string | null) {
    await this.#journal.accept(() => {
      if (this.#released) throw new JournalClosed()
      checkExpectedTitle(this.#title, expected)
      if (this.#title === title) return {frames: [], apply() {}}
      return {activity: false, frames: [this.#frame('owned', null, title)], apply: () => {this.#title = title}}
    })
  }

  async configure(update: SessionConfigureInput): Promise<SessionConfiguration> {
    await this.#journal.accept(() => {
      this.#checkAdmission()
      const outcome = this.primaryCall.observation.outcome
      if (outcome) throw SessionRefused.finished(outcome.status)
      const next = computeSlotConfiguration(this.#linkage, this.#selection, update, this.#limits.valueBytes)
      return this.#update(next, this.#title)
    })
    return this.configuration
  }

  idleEntry(): IdleSessionEntry | undefined {
    const root = this.primaryCall
    const {suspension, inputQueue} = root.view
    if (this.status !== 'waiting-for-input' || !suspension || inputQueue.messages
      || [...this.#unfinished].some(call => call !== root && call.binding !== readInputId)) return undefined
    return {
      selection: this.#selection,
      baseline: this.#linkage,
      position: suspension.continuation.position,
      ...(this.recording !== undefined && {recording: this.recording}),
    }
  }

  acceptInput(request: Request, upgrade?: Readonly<{expected: SlotConfiguration} & SessionEntryUpgrade>): Promise<Receipt> {
    return this.primaryCall.acceptInput(request, (value, change) => this.#onPrimaryInput(value, change, upgrade))
  }

  #adoptEntry({expected, linkage, permissions, slotConfigs}: Readonly<{expected: SlotConfiguration} & SessionEntryUpgrade>): SlotConfiguration {
    const current = this.#selection
    const root = this.primaryCall
    if (current !== expected || !this.idleEntry()) return current
    const active = linkage.content.ref === this.#linkage.content.ref ? this.#linkage : linkage
    const entry = active.resolve(active.root)
    if (active.root !== root.binding || !entry.contract.acceptsRetained(root.target().contract)) return current
    const authority = current.authority.withPermissions(permissions, this.#limits.valueBytes)
    if (!authority.permissions.bindings.includes(active.root)) return current
    const merged = new Map(toSlotConfigMap(slotConfigs))
    for (const [slot, cfg] of current.slotConfigs) merged.set(slot, cfg)
    const next = deriveSlots(this.#linkage, active, authority, merged)
    const cleaned = new Map<string, Readonly<Record<string, Value>>>()
    for (const [slot, cfg] of merged) {
      const target = next.target.get(slot)
      const pruned = target && pruneIncompatibleConfig(target, cfg)
      if (pruned) cleaned.set(slot, pruned)
    }
    return cleaned.size === merged.size && [...cleaned].every(([slot, cfg]) => merged.get(slot) === cfg)
      ? next : deriveSlots(this.#linkage, active, authority, cleaned)
  }

  #onPrimaryInput(value: Value, change: Transition<void>, upgrade?: Readonly<{expected: SlotConfiguration} & SessionEntryUpgrade>): Transition<void> {
    // A new turn at an idle boundary can adopt the active package deployment
    // and operator connection. Retained calls keep their admitted graphs.
    let next = upgrade ? this.#adoptEntry(upgrade) : this.#selection
    if (this.#refresh) {
      const {target, views} = next
      for (const [slot, binding] of target) {
        const model = !views[slot]?.pinned && this.#refresh(binding)
        if (model && ![...this.#unfinished].some(call => bindingSlotMeta(call.linkage.resolve(call.binding))?.slot === slot))
          next = computeSlotConfiguration(this.#linkage, next, {slot, model, preserveSource: true}, this.#limits.valueBytes)
      }
    }
    return this.#update(next, this.#title ?? sessionTitle(value), change)
  }

  #update(next: SlotConfiguration, title: string | undefined, input?: Transition<void>): Transition<void> {
    const changed = next !== this.#selection
    if (input && !changed && title === this.#title) return input
    return {
      ...(input ?? {activity: false}),
      frames: [...input?.frames ?? [], this.#frame('owned', null, title, next)],
      ...(next.active !== this.#selection.active && {content: next.active.values}),
      apply: () => {
        this.#title = title
        this.#selection = next
        input?.apply()
        if (changed) this.#publishTelemetry()
      },
    }
  }

  static async restore(id: string, linker: Linker, scheduler: Scheduler, clock: Clock, limits: SessionLimits,
    checkAdmission: () => void, retainRollback: (receipt: Promise<void>) => void, history: History, signal: AbortSignal, log?: Logger, claim?: string,
    expected?: Activation, custody?: string, policy?: ConfigSource, refresh?: SessionModelResolver['refresh'], recorder?: Recorder, fork?: ForkAdmission): Promise<Session> {
    const scope = {kind: 'session' as const, id: fork?.point.session ?? id}
    const cut = fork && await branchCut(history, fork.point, signal)
    const source = cut?.source ?? id
    const checkpoint = cut?.checkpoint ?? await history.checkpoint(scope, 'complete', undefined, signal)
    const metadata = checkpoint.frames.find(frame => frame.entity === 'session' && frame.id === source)
    if (!metadata) throw new Error('Session checkpoint is unavailable')
    if (metadata.status === 'deleting') throw new CommitRefused('Session deletion is in progress')
    // A wake is only a hint. Do not turn a stale observation into a fresh claim
    // of somebody else's live work. Journal CAS fences changes after this read.
    const released = expected && expected !== 'suspended' ? expected.custody : undefined
    if (expected && ((released ? frameCustody(metadata) !== released
      : metadata.status !== 'suspended') || (expected !== 'suspended'
      && (checkpoint.revision !== expected.revision || checkpoint.generation !== expected.generation)))) {
      // Delivery to a finished primary call is definitive. A stale custody
      // observation for an unfinished session remains a fencing conflict.
      if (expected === 'suspended') {
        const primary = checkpoint.frames.find(frame => frame.entity === 'call' && frame.id === primaryCallId(id))
        const outcome = outcomeSchema.properties.status.enum.find(status => status === primary?.status)
        if (outcome) throw SessionRefused.finished(outcome)
      }
      throw new CommitRefused('Activation observation is no longer current')
    }
    // These are our hash-verified internal frames, not a public authored format.
    // Constructors revalidate executable bindings, authority and resource bounds.
    const saved = await readSessionCheckpoint(source, checkpoint, history, limits, signal, {linker, scheduler}, scope)
    const branch = fork && cut && projectBranch(saved, fork, cut, id, Math.floor(now(clock)))
    const {limits: retainedLimits, retained, activeGraph, title, slotConfigs, authority, calls, ports, threads,
      origin, program, lineage} = branch ?? saved
    const releases: NonNullable<Loaded['close']>[] = []
    const unload = (signal: AbortSignal) => confirmReleases(releases.map(close => close(signal)))
    try {
      const restoredGraphs = new Map<string, Linkage>()
      if (branch) restoredGraphs.set(retained.content.ref, branch.linkage)
      const loadedBindings = new Map<string, Binding>()
      const updates = new Map<string, Binding>()
      const restoreGraph = async (graph: typeof retained) => {
        const hit = restoredGraphs.get(graph.content.ref)
        if (hit) return hit
        const opened = await linker.restore(graph, saved.contents, signal, close => releases.push(close),
          graph === activeGraph ? updates : undefined, loadedBindings)
        restoredGraphs.set(graph.content.ref, opened)
        return opened
      }
      const linkage = await restoreGraph(retained)
      const previous = await restoreGraph(activeGraph)
      const activeLinkage = updates.size ? Linkage.prepare(previous.root, {get: id => updates.get(id) ?? previous.get(id)},
        retainedLimits.valueBytes).capture() : previous
      const session = new Session(deriveSlots(linkage, activeLinkage, authority, toSlotConfigMap(slotConfigs)), linkage, scheduler, clock, retainedLimits, checkAdmission,
        new Journal(id, () => now(clock), journalLimits(retainedLimits), history,
          checkpoint.revision, checkpoint.generation, claim, checkpoint.updatedAt ?? null), log, custody, policy, refresh)
      session.#title = title
      session.#origin = origin
      session.#program = program
      session.#resolveHandle = lineage.destination(id)
      for (const {record, input, budget, tokenBudget, stateCapability, permissions, graph} of calls.values()) {
        const {thread, access, timerSequence, deadline, retainsResource: _, ...state} = record
        const parent = record.parent === null ? null : session.#calls.get(record.parent)!
        let active = parent?.linkage ?? linkage
        if (graph.content.ref !== active.content.ref) {
          active = await restoreGraph(graph)
        }
        const binding = active.get(record.binding)!
        const wait = record.parent && calls.get(record.parent)?.record.suspension?.wait
        const call = session.#construct(thread, parent, binding, input, permissions, budget, tokenBudget, stateCapability, deadline, access, state.background,
          !!(wait && wait.operation === 'call' && wait.id === record.id && wait.io?.input),
          active, state, ports.get(`${record.id}/input`), ports.get(`${record.id}/output`), timerSequence)
        session.#calls.set(call.id, call)
        if (!state.outcome) session.#unfinished.add(call)
      }
      if (releases.length) session.#unload = unload
      // Replay token usage bottom-up (children before parents) so leaf calls
      // record once and parents forwarding a child outcome never double-count.
      for (const {record, tokenBudget} of [...calls.values()].reverse()) {
        if (!record.outcome || inheritedResult(origin, record) || tokenBudget.recorded) continue
        const tokens = extractRecordedTokens(record.outcome.value)
        if (tokens) tokenBudget.record(tokens)
      }
      for (const [threadId, value] of threads) {
        session.#threads.set(threadId, new Thread(value.parent, session.#calls.get(value.call)!, value.expose))
      }
      if (saved.recording !== undefined) {
        const root = RecordingJournal.saved(source, checkpoint.frames, !!branch)
        if (!recorder || !root) SessionRefused.fork('No consistent resource snapshot at this position.')
        const files: RecordedFiles = {root, open: (ref, stop) => history.file(scope, ref, () => stop.throwIfAborted(), stop)}
        const resource = branch ? await recorder.fork(id, files, signal) : await recorder.resume(saved.recording, files, signal)
        session.#journal.record(new RecordingJournal(resource, log, root, branch ? undefined : checkpoint.frames))
      } else if (branch && recorder?.required(linkage.resolve(linkage.root).body.value, linkage.bindings.keys())) {
        SessionRefused.fork('No recorded workspace at this position. Start the source session with recordWorkspace.')
      }
      if (branch) {
        try {await session.#acceptBranch(branch.origin, branch.request, signal)}
        catch (error) {
          if (session.recording !== undefined) {
            // A lost admission reply may already own the checkout. Only this
            // activation's receipt can keep this attempt's private resource.
            try {
              if (error instanceof CommitRefused || !await history.receipt({kind: 'session', id}, session.#journal.activationId))
                await recorder!.discard(id, session.recording)
            } catch (cleanup) {throw new AggregateError([error, cleanup], 'Branch resource release is unconfirmed')}
          }
          throw error
        }
        session.#publishTelemetry()
        return session
      }
      // A saved native stack cannot be resumed. Preserve its original Call with
      // an unknown outcome; only committed explicit waits are executable again.
      await session.#journal.claim(() => {
        checkAdmission()
        signal.throwIfAborted()
        const terminal = new Set<string>()
        const changes: Transition<void>[] = []
        for (const {record} of calls.values()) {
          const owner = Call.lifetimeOwner(record, record.parent, id => calls.get(id)?.record.parent ?? null)
          const change = session.#calls.get(record.id)!.prepareRecovery(owner !== null && terminal.has(owner))
          if (change) changes.push(change)
          if (record.outcome || change) terminal.add(record.id)
        }
        return {...(changes.length === 0 && {activity: false as const}),
          frames: [session.#frame('owned', null), ...changes.flatMap(change => change.frames)],
          ...(activeLinkage !== previous && {content: activeLinkage.values}),
          events: changes.flatMap(change => change.events ?? []),
          apply: () => {for (const change of changes) change.apply()}}
      })
      log?.emit('info', 'session.restored', {revision: session.#journal.revision, generation: session.#journal.generation, count: calls.size})
      session.#publishTelemetry()
      return session
    } catch (error) {
      if (releases.length) {
        try {await withCleanupDeadline(clock, retainedLimits.cleanupMs, (signal, deadline) => {
          const receipt = unload(signal)
          retainRollback(receipt)
          return Promise.race([receipt, deadline])
        })}
        catch (cleanup) {throw new AggregateError([error, cleanup], 'Session restoration and release failed')}
      }
      throw error
    }
  }

  async #acceptBranch(origin: SessionOrigin, request: Content, signal: AbortSignal) {
    const operation = this.#log?.start('session.fork')
    try {
      await this.#journal.claim(() => {
        this.#checkAdmission()
        signal.throwIfAborted()
        const calls = [...this.#unfinished].map(call => call.prepareBranch())
        return {
          base: origin,
          activity: this.createdAt,
          content: this.#program ? [this.#program, ...this.#linkage.values] : this.#linkage.values,
          frames: [this.#frame('owned', null), ...calls.flatMap(change => change.frames),
            ...(origin.mode === 'call' ? [this.#threadFrame(this.#primary)] : [])],
          events: calls.flatMap(change => change.events ?? []),
          apply: () => {for (const change of calls) change.apply()},
        }
      }, request, signal)
      operation?.end('info', {revision: this.#journal.revision, count: this.#calls.size, outcome: 'accepted', mode: origin.mode})
    } catch (error) {
      operation?.end('warn', {outcome: 'refused', ...logError(error)})
      throw error
    }
  }

  get recording(): Value | undefined {return this.#journal.recording}
  get persist(): boolean {return this.#journal.persist}
  get done(): Promise<SessionView> {return this.#done.promise}
  get readable() {return this.#journal.readable}
  get view(): SessionView {
    return Object.freeze({id: this.id, persist: this.persist, revision: this.#journal.revision, generation: this.#journal.generation,
      deadline: this.#selection.authority.value.deadline, permissions: this.#selection.authority.permissions.bindings,
      callBudget: Object.freeze({limit: this.primaryCall.budget.limit, used: this.primaryCall.budget.used}), thread: this.#primary.view})
  }
  get handle(): SessionHandle {
    const session = this
    let reader: ReturnType<Call['observePorts']> | undefined
    const output = () => reader ??= session.primaryCall.observePorts()
    return Object.freeze<SessionHandle>({get view() {return session.view}, done: this.done,
      interrupt: (id?: string) => session.primaryCall.interrupt(id), stop: () => session.stop(), readCall: (id: string) => session.call(id).view, readThread: (id: string) => session.readThread(id),
      send: (value: Value, request: string, files?: readonly PreparedFile[]) => session.primaryCall.send(value, request, files), endInput: () => session.primaryCall.endInput(),
      observePorts: (includeInput, start) => session.primaryCall.observePorts(includeInput, true, start),
      read: async (signal: AbortSignal, after?: string) => {
        const message = await output().read(signal, after)
        return message.done ? message : {done: false as const, value: message.value}
      }})
  }
  stop(): Promise<void> {return this.primaryCall.cancel()}
  readThread(id: string): ThreadView {
    const thread = this.#threads.get(id)
    if (!thread) throw new Error('Unknown thread')
    return thread.view
  }
  select(binding: Binding): Linkage {
    const source = this.#selection.active.get(binding.id) ? this.#selection.active : this.#linkage
    return source.select(binding.id, this.#limits.valueBytes)
  }
  maySendTo(session: string): boolean {return this.#selection.authority.value.sendTo?.includes(session) === true}

  #threadFrame(thread: Thread) {
    return () => ({entity: 'thread' as const, id: thread.root.threadId, status: null, deadline: null,
      content: new Content(thread.record, this.#limits.valueBytes)})
  }

  publishThread(owner: Call, id: string, expose: ThreadExposure): Promise<void> {
    return this.#journal.accept(() => {
      owner.checkOpen()
      const thread = this.ownedThread(owner, id)
      id = thread.root.threadId
      if (thread.record.expose === expose) return {frames: [], apply() {}}
      if (thread.record.expose) throw new Error('Thread was published with another exposure')
      const published = new Thread(thread.record.parent, thread.root, expose)
      return {
        frames: [this.#threadFrame(published)],
        events: [() => ({
          kind: 'thread.published',
          call: thread.root.id,
          thread: id,
          parent: null,
          published: true,
          body: {expose, status: callStatus(thread.root.observation)},
        })],
        apply: () => {this.#threads.set(id, published)},
      }
    })
  }

  publishedInput(id: string): string {return Thread.input(this.#threads.get(id)?.record)}

  ownedThread(owner: Call, id: string): Thread {
    const thread = this.#threads.get(this.#resolveHandle(id))
    if (!thread || thread.root.view.parent !== owner.id) throw new Error('Thread is outside the calling routine’s children')
    return thread
  }

  call(id: string): Call {
    const call = this.#calls.get(id)
    if (!call) throw new Error('Unknown call')
    return call
  }
  run(released: () => void, releaseSession?: (id: string, signal: AbortSignal) => Promise<void> | undefined): void {
    // Evidence belongs to the original Call even after its parent has finished.
    // Reconcile every restored uncertainty without restarting any child body.
    const observations = [...this.#calls.values()].flatMap(call => call.reconcile() ?? [])
    const reconciled = Promise.allSettled(observations)
    let releasing: Promise<void> | undefined
    const release = () => {
      // Files and implementations outlive every native borrower. An uncertain
      // Call release keeps its loaded scope held, just as it keeps capacity held.
      // This callback may arrive after the original outcome report has settled.
      releasing ??= reconciled.then(async results => {
        const stop = new AbortController()
        const sessionEnded = !!this.primaryCall.observation.outcome
        if (sessionEnded && releaseSession) this.#uses()
        const cleanup = this.#resources?.close(this.#journal.closed ? [] : this.#calls.values(), sessionEnded, stop.signal, releaseSession)
        const finish = async () => {
          if (cleanup) await cleanup
          // Earlier borrowers can settle after the report deadline. The
          // supplier then receives its own live signal to release its scope.
          if (this.#unload) await withCleanupDeadline(this.#clock, this.#limits.cleanupMs, this.#unload)
          // An unload already relinquished custody in its checkpoint.
          if (this.persist && !this.#journal.closed && this.primaryCall.observation.outcome)
            await this.#journal.accept(() => ({activity: false, frames: [this.#frame('released', null)], apply: () => {this.#released = true}}))
          released()
          this.#notifyWatchers()
          for (const result of results) if (result.status === 'rejected') throw result.reason
        }
        const finished = finish()
        if (!cleanup && !this.#unload) return finished
        return withCleanupDeadline(this.#clock, this.#limits.cleanupMs, (_, deadline) => Promise.race([finished, deadline]), stop)
      })
      void releasing.catch(error => this.#log?.emit('error', 'session.release.failed', () => logError(error)))
    }
    void this.primaryCall.run(release).then(async () => {
      await releasing
      if (this.#journal.closed) throw new JournalClosed()
      return this.view
    }, async error => {
      try {await releasing} catch (cleanup) {throw new AggregateError([error, cleanup], 'Execution and binding release failed')}
      throw error
    }).then(this.#done.resolve, this.#done.reject)
  }

  suspensionDeadline(): number {
    if (!this.persist) throw new SuspensionRefused('Suspension requires durable execution')
    let deadline = this.#selection.authority.value.deadline
    for (const call of this.#calls.values()) {
      const pending = call.suspensionDeadline()
      if (pending !== null) deadline = Math.min(deadline, pending)
    }
    if (this.primaryCall.observation.outcome) throw new SuspensionRefused('Session is already complete')
    return deadline
  }

  suspend(): Promise<SessionView> {
    if (this.#suspending) return this.#suspending
    const suspended = Promise.withResolvers<SessionView>()
    this.#suspending = suspended.promise
    void this.#journal.accept(() => {
      const deadline = this.suspensionDeadline()
      return {activity: false, frames: [this.#frame('suspended', deadline)], apply: () => {
        // Seal after durable acknowledgement, in the same publication turn.
        // Queued input either precedes this decision or receives definite refusal.
        this.#journal.close()
      }}
    }).then(async () => {
      await Promise.all([...this.#calls.values()].map(call => call.settled()))
      try {await this.done} catch (error) {if (!(error instanceof JournalClosed)) throw error}
      this.#log?.emit('info', 'session.suspended', {revision: this.#journal.revision, generation: this.#journal.generation})
      suspended.resolve(this.view)
    }).catch(error => {
      if (!this.#journal.closed) this.#suspending = undefined
      if (!(error instanceof SuspensionRefused)) this.#log?.emit('warn', 'session.suspend.failed', () => logError(error))
      suspended.reject(error)
    })
    return suspended.promise
  }

  detach(): Promise<SessionView> {
    if (this.#detaching) return this.#detaching
    const detached = Promise.withResolvers<SessionView>()
    this.#detaching = detached.promise
    // Seal the journal before aborting local work so host shutdown never writes
    // a terminal cancellation to a durable session with in-flight native calls.
    this.#journal.close()
    for (const call of this.#calls.values()) call.detach()
    void Promise.all([...this.#calls.values()].map(call => call.settled())).then(async () => {
      try {await this.done} catch (error) {if (!(error instanceof JournalClosed)) throw error}
      this.#log?.emit('info', 'session.detached', {revision: this.#journal.revision, generation: this.#journal.generation})
      detached.resolve(this.view)
    }, detached.reject)
    return detached.promise
  }

  #frame(status: 'owned' | 'suspended' | 'released', deadline: number | null, title = this.#title,
    {authority, active, slotConfigs, primary, views} = this.#selection): () => Frame {
    // This projection describes activation ownership, not Session outcome.
    // Thread/Call state remains the sole authority for execution completion.
    // Canonical storage sorts object keys. Preserve the graph's choice of
    // primary slot without copying its model or configuration.
    const usage = this.#usage
    return () => ({entity: 'session', id: this.id, status, deadline,
      content: new Content({
        format: sessionCheckpointFormat,
        ...(this.recording !== undefined && {recording: this.recording}),
        ...(this.#program && {program: this.#program.ref}),
        ...(this.#origin && {origin: this.#origin, stateRoot: this.primaryCall.stateCapability.namespace}),
        ...(title && {title}), access: authority.value,
        limits: this.#limits,
        linkage: this.#linkage.content.ref,
        ...(active !== this.#linkage && {activeLinkage: active.content.ref}),
        ...(slotConfigs.size && {slotConfigs: Object.fromEntries(slotConfigs)}),
        ...(primary && primary !== defaultModelSlot && {primarySlot: primary}),
        ...(Object.keys(views).length > 0 && {slots: views}),
        ...(usage && {usage}),
        ...(status === 'owned' && this.#custody && {custody: this.#custody}),
      }, this.#limits.valueBytes)})
  }

  async spawn(issuer: Call) {
    const operand = issuer.input
    const {access} = operand.value as {access?: ChildAccess}
    const root = await this.#admit(undefined, issuer.caller, issuer.binding, operand, access ?? {}, undefined, issuer)
    void root.run().catch(() => {})
    return {thread: root.threadId, call: root.id}
  }

  async #admit(threadId: string | undefined, parent: Call | null, bindingId: string, input: Content, access: ChildAccess,
    suspension?: CallSuspension, issuer?: Call): Promise<Call> {
    try {
      this.#checkAdmission()
      const selected = this.#select(parent, bindingId, input, readChildAccess(capture(access, this.#limits.valueBytes)), issuer)
      let admission = selected
      if (issuer) {
        if (!parent) throw new Error('A thread spawn requires a direct caller')
        const operand = input.value as Readonly<{routine?: string; input: Value}>
        const binding = parent.target(operand.routine, selected.permissions)
        admission = {...selected, binding, captured: new Content(operand.input, this.#limits.valueBytes)}
      }
      return await this.#journal.accept(() => this.#prepare(threadId ?? Thread.identify(this.id, this.#threads.size + 1),
        parent, bindingId, admission, suspension, [], issuer))
    } catch (error) {
      this.#log?.emit('warn', 'call.refused', () => ({executionId: threadId, parentCallId: parent?.id, outcome: 'refused', ...logError(error)}))
      throw error
    }
  }

  async #admitBatch(threadId: string, parent: Call, specs: readonly StartSpec[], continuation: Content, options?: BatchWaitOptions): Promise<readonly Call[]> {
    try {
      this.#checkAdmission()
      const selections = specs.map(spec => ({
        bindingId: spec.binding,
        selected: this.#select(parent, spec.binding, new Content(spec.input, this.#limits.valueBytes),
          readChildAccess(capture(spec.access ?? {}, this.#limits.valueBytes))),
      }))
      return await this.#journal.accept(() => {
        this.#checkAdmission()
        parent.checkOpen()
        const admittedAt = now(this.#clock)
        parent.budget.check(selections.length)
        if (this.persist && this.#unfinished.size + selections.length > checkpointCallCapacity(this.readable.limits.entries))
          throw new Error('Session checkpoint capacity is exhausted by unfinished calls')
        const prepared: {call: Call; budget: Budget; initial: Transition<void>}[] = []
        const extraContent: Content[] = []
        const frames: Transition<void>['frames'][number][] = []
        const events: NonNullable<Transition<void>['events']>[number][] = []
        const retained: (Content | PreparedFile)[] = []
        for (let i = 0; i < selections.length; i++) {
          const {bindingId, selected} = selections[i]!
          if (selected.delegated.fork) throw new Error('Batch admission does not support context fork')
          const item = this.#prepareCall(threadId, parent, bindingId, selected, admittedAt, {continuation}, [], undefined, true, i)
          frames.push(...item.initial.frames)
          if (item.initial.events) events.push(...item.initial.events)
          if (item.initial.retained) retained.push(...item.initial.retained)
          if (item.linkage !== parent.linkage) extraContent.push(...item.linkage.values)
          prepared.push(item)
        }
        const ids = prepared.map(item => item.call.id)
        const waiting = parent.prepareBatchWait(continuation, ids, options)
        frames.push(...waiting.frames)
        return {
          frames,
          ...(events.length && {events}),
          ...(extraContent.length && {content: extraContent}),
          ...(retained.length && {retained}),
          apply: () => {
            for (const item of prepared) {
              item.budget.consume()
              item.initial.apply()
              this.#calls.set(item.call.id, item.call)
            }
            waiting.apply()
            this.#publishTelemetry()
            return prepared.map(item => item.call)
          },
        }
      })
    } catch (error) {
      this.#log?.emit('warn', 'call.refused', () => ({executionId: threadId, parentCallId: parent.id, outcome: 'refused', ...logError(error)}))
      throw error
    }
  }

  #select(parent: Call | null, bindingId: string, captured: Content, delegated: ChildAccess, issuer?: Call): Selection {
    const linkage = parent?.imports ?? this.#selection.active
    if (parent && delegated.permissions !== undefined) delegated = {...delegated,
      permissions: delegated.permissions.map(name => linkage.import(parent.binding, name).id)}
    let basePermissions = issuer?.permissions ?? parent?.permissions ?? this.#selection.authority.permissions
    if (parent && linkage === this.#selection.active && linkage !== this.#linkage && basePermissions !== this.#selection.authority.permissions) {
      const extra: string[] = []
      for (const [slot, {id: origTarget}] of this.#selection.original) {
        const activeTarget = this.#selection.target.get(slot)?.id
        if (activeTarget && activeTarget !== origTarget
          && basePermissions.bindings.includes(origTarget)
          && this.#selection.authority.permissions.bindings.includes(activeTarget)
          && !basePermissions.bindings.includes(activeTarget)
          && !extra.includes(activeTarget)) {
          extra.push(activeTarget)
        }
      }
      if (extra.length) basePermissions = new Permissions([...basePermissions.bindings, ...extra], this.#limits.valueBytes)
    }
    const binding = parent && !issuer ? linkage.import(parent.binding, bindingId) : linkage.resolve(bindingId)
    if (parent && delegated.deny !== undefined) {
      const parentImports = linkage.resolve(parent.binding).imports
      const childImports = binding.imports
      const resolved = delegated.deny.map(name => {
        if (Object.hasOwn(parentImports, name)) return parentImports[name]!
        if (Object.hasOwn(childImports, name)) return childImports[name]!
        if (basePermissions.bindings.includes(name)) return name
        const dotted = name.replaceAll('_', '.')
        if (basePermissions.bindings.includes(dotted)) return dotted
        return name
      })
      delegated = {...delegated, deny: resolved}
    }
    const permissions = basePermissions.delegate(delegated.permissions, this.#limits.valueBytes).without(delegated.deny, this.#limits.valueBytes)
    if (!issuer) permissions.check(binding.id)
    const baseState: StateCapability = issuer ? issuer.stateCapability
      : parent ? parent.stateCapability : Object.freeze({namespace: this.id, writable: true})
    const stateCapability = narrowState(baseState, delegated.state)
    if (isObject(captured.value) && isObject(captured.value.config) && configSchemaOf(binding)) {
      const rawConfig = captured.value.config as Readonly<Record<string, Value>>
      const pruned = pruneIncompatibleConfig(binding, rawConfig)
      if (JSON.stringify(rawConfig) !== JSON.stringify(pruned ?? {})) {
        captured = new Content({...captured.value, config: pruned ?? {}}, this.#limits.valueBytes)
      }
    }
    return {linkage, permissions, delegated, binding, stateCapability, captured}
  }

  #prepareCall(
    threadId: string,
    parent: Call | null,
    bindingId: string,
    selected: Selection,
    admittedAt: number,
    suspension?: CallSuspension | Readonly<{continuation: Content}>,
    files: readonly PreparedFile[] = [],
    issuer?: Call,
    batch = false,
    sequenceOffset = 0,
  ) {
    const source = issuer ?? parent, {delegated, stateCapability, linkage, permissions, binding} = selected
    let {captured} = selected
    const budget = source ? source.budget.delegate(delegated.calls) : new Budget(this.#limits.calls)
    const tokenBudget = source ? source.tokenBudget.delegate() : new TokenBudget()
    const inheritedDeadline = source?.deadline ?? this.#selection.authority.value.deadline
    const requestedDeadline = delegated.deadline ?? inheritedDeadline
    if (!Number.isSafeInteger(requestedDeadline) || requestedDeadline > inheritedDeadline || requestedDeadline <= admittedAt) {
      throw new Error('Deadline must be in the future and within its parent deadline')
    }
    // Resolve a relative bound once inside acceptance. Recovery uses this saved
    // absolute deadline; neither suspension nor a restart replenishes time.
    const deadline = delegated.timeout === undefined ? requestedDeadline
      : Math.min(requestedDeadline, Math.floor(admittedAt + delegated.timeout))
    budget.check()
    const argument = binding.contract.readInput(captured.value)
    if (argument !== captured.value) {
      captured = new Content(argument, this.#limits.valueBytes)
      if (binding.contract.definition.input === null) files = []
    }
    const wait = suspension && 'wait' in suspension ? suspension.wait : undefined
    const background = batch || issuer !== undefined || wait?.operation === 'call.start'
    const lendInput = !batch && !!(wait?.operation === 'call' && wait.io?.input)
    const call = this.#construct(threadId, parent, binding, captured, permissions, budget, tokenBudget, stateCapability, deadline, delegated,
      background, lendInput, linkage, undefined, undefined, undefined, undefined, sequenceOffset)
    const initial = call.prepareAdmission(issuer ? undefined : bindingId, issuer, files, suspension)
    return {call, budget, linkage, initial}
  }

  #prepare(threadId: string, parent: Call | null, bindingId: string, selected: Selection,
    suspension?: CallSuspension, files: readonly PreparedFile[] = [], issuer?: Call): Transition<Call> {
    issuer?.checkOpen()
    if (this.persist && this.#unfinished.size >= checkpointCallCapacity(this.readable.limits.entries))
      throw new Error('Session checkpoint capacity is exhausted by unfinished calls')
    this.#checkAdmission()
    parent?.checkOpen()
    const {call, budget, linkage, initial} = this.#prepareCall(threadId, parent, bindingId, selected, now(this.#clock), suspension, files, issuer)
    const thread = !parent || issuer ? new Thread(parent?.threadId ?? null, call) : null
    const frames = [...initial.frames]
    if (thread) frames.push(this.#threadFrame(thread))
    if (!parent) frames.push(this.#frame('owned', null))
    return {...initial, frames, ...(!parent && {activity: call.createdAt}),
      ...(linkage !== parent?.linkage && {content: linkage.values}), apply: () => {
      budget.consume()
      initial.apply()
      this.#calls.set(call.id, call)
      if (thread) this.#threads.set(threadId, thread)
      this.#publishTelemetry()
      return call
    }}
  }

  #construct(threadId: string, parent: Call | null, binding: Binding, input: CallArgument, permissions: Permissions, budget: Budget,
    tokenBudget: TokenBudget, stateCapability: StateCapability,
    deadline: number, access: ChildAccess, background: boolean, lendInput: boolean, linkage: Linkage, state?: CallState,
    inputPort?: Port, outputPort?: Port, timerSequence?: number, sequenceOffset = 0): Call {
    const id = callId(this.id, this.#calls.size + 1 + sequenceOffset)
    if (binding.releaseRetained) this.#uses()
    return new Call({id, ...(this.access.scope && {scope: this.access.scope}), threadId, parent,
      ...(!parent && {onInput: (value: Value, change: Transition<void>) => this.#onPrimaryInput(value, change)}),
      onWaitInput: () => {
        const previous = this.#status
        this.#status = undefined
        const next = this.status
        if (previous !== undefined && next !== previous) {
          this.#publishTelemetry()
        }
        this.#notifyWatchers()
      },
      renewInput: this.#selection.authority.value.creator === undefined,
      effects: !this.#origin || this.#origin.allowEffects === true && !inheritedResult(this.#origin, state),
      callerInput: borrowsInput(binding.id, lendInput), callerOutput: binding.id === writeOutput.id,
      binding, input, permissions, budget, tokenBudget, stateCapability, deadline, access, background, clock: this.#clock, limits: this.#limits,
      log: this.#log, scheduler: this.#scheduler, queue: this.#queue, journal: this.#journal, policy: this.#policy,
      linkage, selection: this.#current, resources: this.#uses,
      ...(state ? {state} : {}), ...(inputPort ? {inputPort} : {}), ...(outputPort ? {outputPort} : {}),
      ...(timerSequence === undefined ? {} : {timerSequence}),
      child: id => this.call(this.#resolveHandle(id)),
      callOutcome: id => this.#calls.get(this.#resolveHandle(id))?.observation.outcome ?? null,
      threadPublished: tid => {const t = this.#threads.get(this.#resolveHandle(tid)); return t?.record.expose ? {call: t.root.id} : null},
      primaryInput: () => this.primaryCall.input.value,
      ...(parent && threadId !== parent.threadId && {onEnd: () => this.#releaseThread(threadId)}),
      onOutcome: () => this.#publishTelemetry(),
      admit: (owner, target, value, delegated, suspension) => this.#admit(threadId, owner, target,
        new Content(value, this.#limits.valueBytes), delegated, suspension),
      admitBatch: (owner, specs, continuation, options) => this.#admitBatch(threadId, owner, specs, continuation, options)})
  }

  #releaseThread(threadId: string): void {
    if (!this.#resources || this.#journal.closed) return
    const stop = new AbortController(), pending: Promise<void>[] = []
    for (const call of this.#calls.values()) {
      if (call.threadId !== threadId) continue
      const receipt = call.releaseRetained(stop.signal, false, true)
      if (receipt) pending.push(receipt)
    }
    if (!pending.length) return
    void withCleanupDeadline(this.#clock, this.#limits.cleanupMs,
      () => Promise.allSettled(pending).then(() => {}), stop)
      .catch(error => this.#log?.emit('warn', 'thread.release.failed', () => logError(error)))
  }
}
