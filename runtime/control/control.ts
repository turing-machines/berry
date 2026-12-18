import type {ConfigSource} from '../config.ts'
import {State} from '../history/state.ts'
import {ResidentSessions} from './resident-sessions.ts'
import {admissionLimits, checkpointLimits, readRetainedUses, readSessionLimits, executionFrames, publishedRecipient, sessionMetadata, type SessionLimits} from './session/checkpoint.ts'
import {SessionCatalog, type BindingLabels, type HistoryQueries} from './session-catalog.ts'
import type {Linker} from '../linking/linker.ts'
import {Linkage} from '../linking/linkage.ts'
import {capture, type Value} from '../memory/value.ts'
import {Content} from '../memory/content.ts'
import {withAttachments, type Attachments} from '../memory/attachment.ts'
import {PreparedFile} from '../memory/file.ts'
import type {Scheduler} from '../scheduler/scheduler.ts'
import {now, waitUntil, type Clock} from '../time/clock.ts'
import {PortClosed} from '../io/port.ts'
import {Thread} from './thread.ts'
import type {ReadMode} from './execution-operations.ts'
import {failure, type Outcome} from './outcome.ts'
import {Call} from './call/call.ts'
import {callCheckpointBytes, decodeCallFrame} from './call/record.ts'
import {SessionResources, withCleanupDeadline} from './session/resources.ts'
import {configurationFromCheckpoint, resolveSessionModels, resolveSlotConfigureInput} from './session/model-slots.ts'
import {Session, type IdleSessionEntry, type SessionEntryUpgrade, type SessionHandle, type SessionView, type SessionAdmission, type SessionConfiguration, type SessionConfigureRequest, type SessionModelOption, type SessionModelResolver, type SessionModelsView, type SessionObservation, type Activation} from './session/session.ts'
export type {IdleSessionEntry, SessionConfigureRequest, SessionEntryUpgrade, SessionModelOption, SessionModelResolver, SessionModelsView}
import {checkExpectedTitle, sessionTitle} from './session/summary.ts'
import {checkAccessFields, type Access, type ForkPoint} from './access.ts'
import {name} from '../history/name.ts'
import {scopedName} from '../history/scoped-name.ts'
import {type History} from '../history/history.ts'
import {HistoryExpired} from '../history/history-expired.ts'
import {RecordingUnavailable, type Recorder} from '../history/recording.ts'
import {JournalClosed} from '../history/journal.ts'
import {Request} from '../history/request.ts'
import type {Receipt} from '../history/receipt.ts'
import {CapacityExhausted, CommitRefused, frameCustody, statePredicate, type Checkpoint, type Frame, type StateWrite, type WakeCursor, type WakePage} from '../history/store.ts'
import {SuspensionRefused} from './call/suspension.ts'
import {ObservationRefused} from './observation-refused.ts'
import {SessionRefused} from './session-refused.ts'
import {Client, type ClientGrant, type PrepareEntry} from './client.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {Permissions} from '../permissions/permissions.ts'
import {isObject} from '../../utils/object.ts'

export type Limits = SessionLimits & Readonly<{sessions: number; dispatches: number; admission?: Pick<SessionLimits, 'calls' | 'io'>}>

export type PrepareSessionEntry = (entry: IdleSessionEntry, signal: AbortSignal) => Promise<SessionEntryUpgrade | undefined>

export type ControlOptions = Readonly<{
  id: string
  clock: Clock
  limits: Limits
  policy?: ConfigSource
  history?: History
  recorder?: Recorder
  log?: Logger
  // The host supplies fresh names for engine incarnations, anonymous sessions and durable claims.
  identify: () => string
  custody?: string
  releaseSession?: (id: string, signal: AbortSignal) => Promise<void> | undefined
  describeBindings?: BindingLabels
  models?: SessionModelResolver
  refreshEntry?: PrepareSessionEntry
}>

function executionSessionId(id: string, persist: boolean, incarnation: string) {
  return persist ? name(id) : scopedName(incarnation, id)
}

export class Control {
  readonly #incarnation: string
  readonly #clock: Clock
  readonly #linker: Linker
  readonly #scheduler: Scheduler
  readonly #capacity: number
  readonly #limits: SessionLimits
  readonly #admission: SessionLimits
  readonly #policy: ConfigSource | undefined
  readonly #log: Logger | undefined
  readonly #sessions: ResidentSessions
  readonly catalog: SessionCatalog
  readonly #opening = new Map<string, Promise<Session>>()
  readonly #deleting = new Map<string, {result: Promise<void>; settled: Promise<void>}>()
  readonly #history: History | undefined
  readonly #recorder: Recorder | undefined
  readonly #identify: () => string
  readonly #releaseSession: ControlOptions['releaseSession']
  readonly #models: SessionModelResolver | undefined
  readonly #refreshEntry: PrepareSessionEntry | undefined
  readonly #custody: string | undefined
  readonly #uploads = new Set<Promise<unknown>>()
  #closing: Promise<readonly SessionView[]> | undefined
  #drained: PromiseWithResolvers<void> | undefined
  #serving: Promise<void> | undefined
  readonly #lifetime = new AbortController()

  constructor(options: ControlOptions, link: (control: Control, valueBytes: number) => Linker, scheduler: Scheduler, queries: HistoryQueries) {
    const {id, clock, limits, history, log, identify, custody} = options
    if (typeof id !== 'string' || !id) throw new Error('Runtime identity is required')
    this.#capacity = limits.sessions
    if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1) throw new Error('Invalid execution limits')
    this.#sessions = new ResidentSessions()
    this.#log = log?.scope('control').with({runtimeId: id})
    this.#clock = clock
    this.#scheduler = scheduler
    this.#policy = options.policy
    this.#releaseSession = options.releaseSession
    this.#models = options.models
    this.#refreshEntry = options.refreshEntry
    this.#limits = readSessionLimits(limits)
    this.#admission = limits.admission ? readSessionLimits({...this.#limits, calls: limits.admission.calls, io: limits.admission.io}, this.#limits) : this.#limits
    if (history) {
      const required = checkpointLimits(this.#limits, 1)
      if (history.runtimeId !== id || history.limits.entries < required.entries || history.limits.valueBytes < required.valueBytes)
        throw new Error('History scope or checkpoint capacity does not satisfy runtime limits')
    }
    this.#history = history
    this.#recorder = options.recorder
    this.#custody = custody === undefined ? undefined : name(custody)
    if (typeof identify !== 'function') throw new Error('Runtime requires a source of fresh identities')
    this.#identify = () => name(identify())
    this.#incarnation = this.#identify()
    this.catalog = new SessionCatalog(id, this.#incarnation, history, this.#sessions, this.#log, queries, options.describeBindings)
    // Invoke host-supplied bindings only after the execution configuration is valid.
    this.#linker = link(this, this.#limits.valueBytes)
  }

  resident(id: string): Session {
    const session = this.#sessions.get(id)
    if (!session) throw new ObservationRefused('Session is not active', 'SESSION_INACTIVE')
    return session
  }

  get idle(): boolean {return this.#sessions.size === 0 && this.#opening.size === 0 && this.#uploads.size === 0 && this.#deleting.size === 0}
  get #available() {return this.#capacity - this.#sessions.size - this.#opening.size}
  get active(): number {return this.#sessions.size}
  get linker(): Linker {return this.#linker}

  // The trusted host keeps Control. A caller receives only the selected scope
  // and cannot acquire another grant or shut down the engine.
  connect(grant: ClientGrant, prepare?: PrepareEntry): Client {
    return new Client(this, grant, this.#limits.valueBytes, prepare)
  }

  async attach(id: string): Promise<SessionHandle> {
    this.#checkAdmission()
    // Attachment borrows the resident execution. In particular, a known durable
    // identity cannot turn observation into an activation claim or restart.
    return this.catalog.attach(this.resident(id))
  }

  #active(signal?: AbortSignal) {
    return signal ? AbortSignal.any([signal, this.#lifetime.signal]) : this.#lifetime.signal
  }

  observeActivation(id: string, signal: AbortSignal) {
    const lifetime = this.#active(signal)
    return this.#sessions.observe(id, lifetime, async () => !!(await this.read(id, lifetime)).call.outcome)
  }

  async sessionEntry(id: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const resident = this.#sessions.get(id)
    if (resident) {
      const graph = resident.primaryCall.imports
      return {body: graph.resolve(graph.root).body.value, recording: resident.recording}
    }
    const history = this.#storage(id)
    if (!history) return
    const journal = {kind: 'session' as const, id}
    const {frames} = await history.checkpoint(journal, 1, [{entity: 'session', id}], signal)
    if (!frames[0]) return
    const saved = sessionMetadata(frames[0].content.value)
    const ref = saved.activeLinkage ?? saved.linkage
    const graph = Linkage.decode((await history.contentByRef(journal, [ref], signal)).get(ref)!, history.limits.valueBytes)
    const body = graph.bindings.get(graph.root)!.body.$ref
    return {body: (await history.contentByRef(journal, [body], signal)).get(body)!.value, recording: saved.recording}
  }

  // A host reads the same accepted facility State before and after suspension.
  async facilityValues(id: string, scope: string, limit: number, key: string | undefined, signal: AbortSignal): Promise<readonly Value[]> {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid facility read limit')
    const namespace = State.facilityNamespace(id, scope)
    const history = this.#storage(id) ?? this.resident(id).readable
    const page = key === undefined ? await history.list(namespace, null, limit, signal) : await history.read(namespace, [key], signal)
    return page.entries.flatMap(row => row.content === null ? [] : [row.content.value])
  }

  async read(id: string, signal?: AbortSignal): Promise<SessionObservation> {
    return this.catalog.read(null, id, signal)
  }

  async waitSession(scope: string, id: string, afterRevision: number | undefined, signal: AbortSignal,
    until: 'terminal' | 'settled' = 'terminal'): Promise<Readonly<{sessionId: string; revision: number; status: string; outcome: Outcome | null}>> {
    for (;;) {
      signal.throwIfAborted()
      const step = new AbortController()
      const stepSignal = AbortSignal.any([signal, step.signal])
      const resident = this.#sessions.get(id)
      // Register before reading so a transition between read and wait is never lost.
      const pending = resident ? resident.watch(stepSignal) : this.#sessions.observe(id, stepSignal, async () => false)
      void pending.catch(() => {})
      try {
        const view = await this.catalog.read(scope, id, signal)
        const settled = view.call.outcome !== null
          || (until === 'settled' && view.status === 'waiting-for-input' && (afterRevision === undefined || view.revision > afterRevision))
          || (until === 'terminal' && afterRevision !== undefined && view.revision > afterRevision)
        if (settled) {
          return {sessionId: id, revision: view.revision, status: view.status, outcome: view.call.outcome}
        }
        await pending
      } finally {
        step.abort()
      }
    }
  }

  async inspectPrimary(id: string, mode: ReadMode, signal: AbortSignal): Promise<Value> {
    if (mode !== 'status') {
      const active = this.#sessions.get(id)
      if (active) return active.primaryCall.inspect(mode, signal)
    }
    const {call} = await this.read(id, signal)
    if (mode === 'output' || mode === 'wait' && !call.outcome)
      throw new ObservationRefused('Session has no active thread attachment', 'SESSION_INACTIVE')
    return Call.describe(Thread.primaryId(id), call)
  }

  async release(id: string, scope: string | null = null, signal?: AbortSignal): Promise<void> {
    // A stopped host can already have closed its Store. Delegated requests
    // first establish their scope before receiving an admission refusal.
    if (scope === null) this.#checkAdmission()
    const resident = this.#sessions.get(id)
    let access = await this.catalog.check(scope, id, signal, resident?.persist ? undefined : 'session')
    signal?.throwIfAborted()
    this.#checkAdmission()
    const history = this.#storage(id)
    if (!history) {
      if (resident) await Control.#stop(resident)
      return
    }
    if (resident?.persist) {
      const call = resident.primaryCall.observation
      if (call.outcome) {
        // The public outcome may precede the physical cleanup receipt.
        const stop = new AbortController()
        try {
          await Promise.race([resident.done, waitUntil(this.#clock, now(this.#clock) + this.#limits.cleanupMs, stop.signal)])
        } finally {stop.abort()}
      } else {
        // A durable wait has the same deletion semantics before and after
        // automatic parking. The session checks every child under its journal.
        await Control.#stop(resident)
      }
      access = await this.catalog.check(scope, id, signal, 'session')
    }
    if (access.expired) return
    const custody = access.checkpoint
    const session = custody?.frames.find(frame => frame.entity === 'session' && frame.id === id)
    if (!custody || !session) throw SessionRefused.active()
    const pending = this.#deleting.get(id)
    if (pending) return pending.result
    this.#checkAdmission()
    const result = Promise.withResolvers<void>()
    const settled = this.#expire(history, session, custody, access.scope ?? null, result.reject).then(result.resolve, error => {
      this.#log?.emit('warn', 'session.delete.failed', () => ({rootId: id, ...logError(error)}))
      result.reject(error)
    }).finally(() => {
      this.#deleting.delete(id)
      this.#confirmDrain()
    })
    this.#deleting.set(id, {result: result.promise, settled})
    return result.promise
  }

  #withdraw(session: Frame, status: 'deleting' | 'released'): Frame {
    if (this.#sessions.get(session.id) || this.#opening.has(session.id)) throw SessionRefused.active()
    let {content} = session
    if (session.status === 'owned') {
      // Only the supervisor that joined its previous incarnation can retire a failed recovery.
      if (frameCustody(session) !== this.#custody || !isObject(content.value)) throw SessionRefused.active()
      const {custody: _, ...metadata} = content.value
      content = new Content(metadata, content.bytes)
    } else if (session.status !== 'suspended') throw SessionRefused.active()
    return {...session, status, deadline: null, content}
  }

  async #closeRetained(history: History, session: Frame, frames: readonly Frame[], refuse?: (error: unknown) => void) {
    const {id} = session
    const uses = await readRetainedUses(id, session.content, frames, history, this.#linker, this.#lifetime.signal)
    await withCleanupDeadline(this.#clock, this.#limits.cleanupMs, async (stop, deadline) => {
      const cleanup = new SessionResources(id).close(uses, true, stop, this.#releaseSession)
      if (!cleanup) return
      try {await Promise.race([cleanup, deadline])} catch (cause) {
        if (!refuse) throw cause
        this.#log?.emit('warn', 'session.release.unconfirmed', () => ({rootId: id, ...logError(cause)}))
        refuse(new SessionRefused('Resource release is unconfirmed. Retry deletion of this session.',
          'SESSION_RELEASE_UNCONFIRMED', {cause}))
        // A timeout may answer the caller but cannot release the deletion slot.
        await cleanup
      }
    })
  }

  async #expire(history: History, session: Frame, custody: Checkpoint, owner: string | null, refuse: (error: unknown) => void) {
    const {id} = session
    let {revision} = custody
    if (session.status !== 'released') {
      const journal = {kind: 'session' as const, id}
      // Withdraw the wake before touching resources. A lost reply leaves the same cleanup retryable.
      if (session.status !== 'deleting') {
        const receipt = await history.accept(journal, {expected: revision, generation: custody.generation,
          claim: false, request: 'delete/' + revision, frames: [this.#withdraw(session, 'deleting')],
          session: {updatedAt: null}, states: [], content: []})
        revision = receipt.revision
      }
      const checkpoint = await history.checkpoint(journal, 'complete', 'call', this.#lifetime.signal)
      if (checkpoint.revision !== revision) throw new CommitRefused('Journal revision conflict')
      await this.#closeRetained(history, session, checkpoint.frames, refuse)
    }
    const metadata = sessionMetadata(session.content.value)
    if (metadata.origin && metadata.recording !== undefined) {
      if (!this.#recorder) throw new CommitRefused('Recorded session resource owner is unavailable')
      await this.#recorder.discard(id, metadata.recording)
    }
    await history.release(id, revision, owner)
    this.#sessions.notify(id, null)
  }

  start(binding: string | Linkage, input: Value, access: Access, attachments?: Attachments, signal?: AbortSignal,
    options?: {state?: StateWrite; fork?: ForkPoint; entryPermissions?: true; slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>}): Promise<SessionAdmission> {
    try {
      const fork = options?.fork && capture(options.fork, this.#limits.valueBytes) as ForkPoint
      const state = options?.state
      const slotConfigs = options?.slotConfigs
      // Reserve identity before supplied values/clock can reenter start. Refused
      // work may leave an unused identity, never a duplicate admitted Session.
      checkAccessFields(access)
      const persist = access.persist === undefined ? false : access.persist
      if (typeof persist !== 'boolean') throw new Error('Invalid execution durability')
      if (access.recordWorkspace !== undefined && (!persist || access.recordWorkspace !== true || !this.#recorder || fork))
        throw new CommitRefused('Recording requires persistence and a host recorder')
      if (fork && (!persist || state || attachments || !access.scope)) throw new Error('Invalid branch admission')
      if (state && !persist) throw new Error('A conditional State write requires durable admission')
      if (persist && !this.#history) throw new Error('Durable execution requires storage')
      if (persist && access.id === undefined) throw new Error('Durable admission requires a stable session identity')
      const id = access.id === undefined ? this.#identify() : executionSessionId(access.id, persist, this.#incarnation)
      const authority = capture({...access, persist}, this.#limits.valueBytes) as Access
      const {id: _, persist: durable = false, ...grant} = authority
      const permissions = new Permissions(grant.permissions, this.#limits.valueBytes)
      const proposal = state && this.#history?.prepareState(state)
      // Admission fingerprints reference the captured argument. Its full body is
      // retained once by the Call, not copied into a second command payload.
      const admit = (value: Value, files: readonly PreparedFile[]) => {
        const captured = new Content(value, this.#limits.valueBytes)
        // An embedding owner may supply an exact unpublished closure. Replaying
        // that admission must match its bytes even when the entry name is equal.
        // The receipt hash retains its original storage encoding across public field renames.
        const request = new Content({binding: typeof binding === 'string' ? binding : binding.root,
          ...(typeof binding !== 'string' && {linkage: binding.content.ref}), input: captured.ref, access: {...grant, persistent: durable, permissions: permissions.bindings},
          ...(slotConfigs && {slotConfigs}), ...(fork && {fork}),
          ...(proposal && {state: statePredicate(proposal)}),
          ...(files.length && {files: files.map(file => file.content.ref)})}, this.#limits.valueBytes + 8192)
        return this.#start(id, binding, captured, authority, request, files, proposal, options?.entryPermissions, slotConfigs, fork, signal)
      }
      return attachments ? this.#files(id, input, attachments, signal, admit, persist ? this.#history : undefined) : admit(input, [])
    } catch (error) {
      // Synchronous validation precedes submission, so the parent can reclaim
      // its reservation. A rejected submission promise keeps its own evidence.
      this.#log?.emit('warn', 'session.refused', () => ({outcome: 'refused', ...logError(error)}))
      return Promise.reject(new CommitRefused(failure(error), {cause: error}))
    }
  }

  async #start(id: string, binding: string | Linkage, input: Content, access: Access, request: Content, files: readonly PreparedFile[], state?: StateWrite, entryPermissions?: true,
    slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>, fork?: ForkPoint, signal?: AbortSignal): Promise<SessionAdmission> {
    this.#checkAdmission()
    const history = access.persist ? this.#history : undefined
    if (history && this.#sessions.admissions.has(id))
      throw new SessionRefused('Session identity has a different admission. Use a new request ID or repeat the original request.', 'REQUEST_CONFLICT')
    const acceptedReceipt = () => this.#receipt(id, request, history, entryPermissions)
    let receipt = await acceptedReceipt()
    if (receipt) {
      const session = this.#sessions.get(id)
      return Object.freeze({sessionId: id, receipt, attachment: session ? this.catalog.attach(session) : null})
    }
    let attachment: SessionHandle | null = null
    try {
      const opening = this.#opening.get(id)
      if (opening) attachment = this.catalog.attach(await opening)
      else {
        // Keep original identities for this engine's lifetime. Exhaustion
        // refuses new work; evicting a receipt would silently allow reexecution.
        // Each admitted session needs one receipt. Reserving a receipt must
        // allow the configured resident slots to be filled by a single burst.
        if (!history && this.#sessions.admissions.size + this.#opening.size >= Math.max(this.#capacity, this.#limits.receipts)) {
          throw new CommitRefused('Session receipt capacity is exhausted')
        }
        const session = await this.#open(id, async retainRollback => {
          const linkage = typeof binding === 'string' ? this.#linker.link(binding) : binding
          const grant = this.#policy ? admissionLimits(this.#limits, this.#policy.current.config) : this.#admission
          if (fork && history) {
            const active = this.#active(signal)
            const source = await this.catalog.check(access.scope!, fork.session, active)
            if (source.expired) throw source.expired
            if (!source.persist) SessionRefused.fork('Only durable sessions have historical checkpoints.')
            return Session.restore(id, this.#linker, this.#scheduler, this.#clock, grant, () => this.#checkAdmission(),
              retainRollback, history, active, this.#log?.with({rootId: id}), this.#identify(), undefined, this.#custody,
              this.#policy, this.#models?.refresh, this.#recorder, {point: fork, request, linkage, access, slotConfigs})
          }
          const accepted = await Session.open(id, linkage, input, access, this.#scheduler, this.#clock, grant,
            () => this.#checkAdmission(), request, history, this.#log?.with({rootId: id}), history ? this.#identify() : undefined, files, this.#custody, state, this.#policy, slotConfigs, this.#models?.refresh,
            access.recordWorkspace && this.#recorder ? {owner: this.#recorder, signal: this.#active(signal)} : undefined)
          receipt = accepted.receipt
          if (!history) {
            const {scope, creator} = accepted.session.access
            this.#sessions.admissions.set(id, {receipt, ...(scope && {scope}), ...(creator && {creator})})
          }
          return accepted.session
        })
        attachment = this.catalog.attach(session)
      }
    } catch (error) {
      // Another owner may have accepted the same session, or this owner's reply
      // may be lost. Observing admission never retries a claim or starts a body.
      const accepted = await acceptedReceipt()
      if (!accepted && error instanceof RecordingUnavailable)
        throw new SessionRefused('Cannot record the workspace. Check that it is readable, stable and contains only regular files and directories.', 'RECORDING_UNAVAILABLE', {cause: error})
      if (!accepted) throw error
      return Object.freeze({sessionId: id, receipt: accepted, attachment: null})
    }
    receipt ??= await acceptedReceipt()
    if (!receipt) throw new Error('Session admission receipt is unavailable')
    return Object.freeze({sessionId: id, receipt, attachment})
  }

  async #receipt(id: string, input: Content, history: History | undefined, entryPermissions?: true): Promise<Receipt | null> {
    // Session admission is its first journal fact. Read that indexed position,
    // not the current checkpoint or the session's executable dependencies.
    const first = history ? await history.admissionReceipt({kind: 'session', id})
      : this.#sessions.admissions.get(id)?.receipt
    if (!first) return null
    let match = first.input === input.ref
    if (!match && first.input && history && entryPermissions) {
      // The host chose the default grant at acceptance. Losing access to an
      // unrelated binding may change today's grant, never the first receipt.
      // Only compare the original grant here. Never reuse it for new work.
      const accepted = (await history.contentByRef({kind: 'session', id}, [first.input])).get(first.input)!.value
      const candidate = input.value
      if (isObject(accepted) && isObject(accepted.access) && Array.isArray(accepted.access.permissions)
        && isObject(candidate) && isObject(candidate.access) && Array.isArray(candidate.access.permissions)) {
        const original = new Set(accepted.access.permissions)
        if (candidate.access.permissions.every(binding => original.has(binding)))
          match = new Content({...candidate, access: {...candidate.access, permissions: accepted.access.permissions}}, history.limits.valueBytes).ref === first.input
      }
    }
    if (!match) {
      throw new SessionRefused('Session identity has a different admission. Use a new request ID or repeat the original request.', 'REQUEST_CONFLICT')
    }
    return Object.freeze({request: first.request, revision: first.revision, input: first.input})
  }

  resume(id: string, expected?: Activation, signal?: AbortSignal): Promise<SessionHandle> {
    const active = this.#active(signal)
    return this.#resume(id, expected, active).then(session => this.catalog.attach(session))
  }

  // A supervisor calls this before opening admission, only after joining its
  // previous physical owner. Other supervisors have different custody identities.
  async recoverOwned(signal: AbortSignal): Promise<void> {
    if (!this.#history || !this.#custody) throw new Error('Recovery requires supervised durable custody')
    return Control.recoverOwned(this.#history, this.#custody, this.#active(signal),
      (id, head, active) => this.#resume(id, head, active))
  }

  static async recoverOwned(history: History, custody: string, signal: AbortSignal,
    recover: (id: string, head: Exclude<Activation, 'suspended'>, signal: AbortSignal) => Promise<unknown>): Promise<void> {
    let after = ''
    for (;;) {
      const page = await history.owned(after, custody, signal)
      for (const head of page) {
        signal.throwIfAborted()
        // Another activation may already have replaced the observed journal head.
        try {await recover(head.id, {revision: head.revision, generation: head.generation, custody}, signal)}
        catch (error) {
          if (!(error instanceof CommitRefused)) throw error
          const current = await history.checkpoint({kind: 'session', id: head.id}, 1, [{entity: 'session', id: head.id}], signal)
          if (!current.frames[0] || frameCustody(current.frames[0]) === custody) throw error
        }
        after = head.id
      }
      if (page.length < history.limits.entries) return
    }
  }

  #resume(id: string, expected?: Activation, signal = this.#lifetime.signal): Promise<Session> {
    try {
      const history = this.#storage(id)
      if (!history) throw new Error('Recovery requires durable execution')
      // Capture a wake's observation before asynchronous opening. An explicit
      // recovery without a predicate remains separate from automatic delivery.
      const observed = expected === undefined || expected === 'suspended' ? expected
        : Object.freeze({revision: expected.revision, generation: expected.generation, ...(expected.custody && {custody: expected.custody})})
      if (observed && observed !== 'suspended' && [observed.revision, observed.generation].some(value => !Number.isSafeInteger(value) || value < 1)) {
        throw new Error('Invalid activation observation')
      }
      return this.#open(id, retainRollback => Session.restore(id, this.#linker, this.#scheduler, this.#clock, this.#limits,
        () => this.#checkAdmission(), retainRollback, history, signal, this.#log?.with({rootId: id}), this.#identify(), observed, this.#custody, this.#policy, this.#models?.refresh, this.#recorder))
    } catch (error) {return Promise.reject(error)}
  }

  async suspend(id: string): Promise<SessionView> {
    this.#checkAdmission()
    await this.#opening.get(id)
    return this.resident(id).suspend()
  }

  // The host can park durable waits before testing idleness. Admission stays
  // open until the host also agrees to release its own resources.
  async suspendWaiting(signal: AbortSignal, keepWarmMs = 0): Promise<void> {
    for (const session of [...this.#sessions.values()]) {
      if (signal.aborted) return
      // Keep a live reader attached while there is room for another admission.
      if (keepWarmMs && this.#available > 0 && session.primaryCall.observed) continue
      try {
        if (session.suspensionDeadline() > now(this.#clock) + keepWarmMs) await session.suspend()
      } catch (error) {if (!(error instanceof SuspensionRefused)) throw error}
    }
  }

  async send(id: string, value: Value, requestId: string, attachments?: Attachments, signal?: AbortSignal, thread?: string): Promise<Receipt> {
    const history = this.#storage(id)
    let recipient = id
    if (thread !== undefined) {
      const resident = this.#sessions.get(id)
      if (resident) recipient = resident.publishedInput(thread)
      else {
        recipient = history ? await publishedRecipient(history, id, thread, signal) : Thread.input()
      }
    }
    const send = (input: Value, files: readonly PreparedFile[]) => this.#send(id, recipient, input, requestId, files, signal)
    return attachments ? this.#files(id, value, attachments, signal, send, history) : send(value, [])
  }

  async #files<T>(id: string, input: Value, attachments: Attachments, signal: AbortSignal | undefined,
    accept: (input: Value, files: readonly PreparedFile[]) => Promise<T>, history: History | undefined): Promise<T> {
    this.#checkAdmission()
    if (!signal) throw new Error('File upload requires a cancellation boundary')
    const active = this.#active(signal)
    if (this.#uploads.size >= this.#capacity) throw new CapacityExhausted('File upload capacity is exhausted')
    const upload = withAttachments(input, attachments, this.#limits.valueBytes, active,
        (file, ram) => history ? history.prepareFile({kind: 'session', id}, file.source, file, active)
          : PreparedFile.capture(file.source, file, ram, active), accept)
    this.#uploads.add(upload)
    try {return await upload} finally {this.#uploads.delete(upload)}
  }

  async #send(id: string, recipient: string, value: Value, requestId: string, files: readonly PreparedFile[], signal?: AbortSignal): Promise<Receipt> {
    const request = new Request(recipient, requestId, value, this.#limits.valueBytes, files)
    this.#checkAdmission()
    const history = this.#storage(id)
    const deliver = () => this.#deliver(id, async session => {
      if (recipient !== id) return session.call(recipient).acceptInput(request)
      const idle = this.#refreshEntry && session.idleEntry()
      const upgrade = idle && await this.#refreshEntry!(idle, this.#active(signal))
      return session.acceptInput(request, upgrade && {expected: idle.selection, ...upgrade})
    })
    if (!history) return deliver()
    const journal = {kind: 'session' as const, id}
    let receipt: Receipt | null
    try {
      receipt = await request.receipt(history, journal)
      if (!receipt) {
        if (recipient !== id && !this.#sessions.get(id)) {
          const frame = (await executionFrames(history, journal, 'call', [recipient], this.#lifetime.signal)).get(recipient)?.frame
          if (frame && decodeCallFrame(frame, history.limits.valueBytes).outcome) throw new PortClosed()
        }
        return await deliver()
      }
    } catch (error) {
      if (error instanceof CommitRefused) throw error
      // Input can already be durable when delivery or its receipt read fails.
      // Reconcile the exact operand without opening a session or sending again.
      receipt = await request.receipt(history, journal)
      if (!receipt) throw error
    }
    return receipt
  }

  endInput(id: string): Promise<void> {
    return this.#deliver(id, session => session.primaryCall.endInput())
  }

  async interrupt(id: string, call?: string): Promise<void> {
    return this.#deliver(id, session => session.primaryCall.interrupt(call))
  }

  async listSessionModels(id: string, signal: AbortSignal): Promise<SessionModelsView> {
    const resident = this.#sessions.get(id)
    let configuration: SessionConfiguration | undefined = resident?.configuration
    if (!configuration && this.#history) {
      const checkpoint = await this.#history.checkpoint({kind: 'session', id}, 1, [{entity: 'session', id}], signal)
      const frame = checkpoint.frames.find(f => f.entity === 'session')
      if (frame) configuration = configurationFromCheckpoint(sessionMetadata(frame.content.value))
    }
    return resolveSessionModels(configuration, resident?.deferredSlots, this.#models, signal)
  }

  async renameSession(id: string, scope: string, value: string, signal: AbortSignal, expected?: string | null): Promise<void> {
    const title = sessionTitle(value, true)
    const resident = this.#sessions.get(id)
    if (resident) {
      await this.catalog.check(scope, id, signal)
      this.#checkAdmission()
      try {return await resident.rename(title, expected)} catch (error) {if (!(error instanceof JournalClosed)) throw error}
    }
    const {checkpoint, expired} = await this.catalog.check(scope, id, signal, 'session')
    if (expired) throw expired
    this.#checkAdmission()
    const frame = checkpoint?.frames[0], history = this.#storage(id)
    if (!history || !checkpoint || !frame || !isObject(frame.content.value) || !['suspended', 'released'].includes(frame.status ?? ''))
      throw new CommitRefused('Session ownership changed during rename')
    checkExpectedTitle(frame.content.value.title, expected)
    if (frame.content.value.title === title) return
    const content = new Content({...frame.content.value, title}, history.limits.valueBytes)
    await history.accept({kind: 'session', id}, {expected: checkpoint.revision, generation: checkpoint.generation,
      claim: false, request: 'rename/' + checkpoint.revision + '/' + content.ref, frames: [{...frame, content}], states: [], content: []})
  }

  async configureSession(id: string, update: SessionConfigureRequest, signal: AbortSignal): Promise<SessionConfiguration> {
    return this.#deliver(id, async session =>
      session.configure(await resolveSlotConfigureInput(update, slot => session.modelSlot(slot), session.deferredSlots, this.#models, signal)))
  }

  async stopSession(id: string): Promise<void> {
    try {
      return await this.#deliver(id, session => session.primaryCall.cancel())
    } catch (error) {
      // A parked or orphaned session whose retained model or binding disappeared
      // after a runtime upgrade cannot resume, but must still stop durably.
      if (error instanceof SessionRefused || error instanceof ObservationRefused || error instanceof CommitRefused
        || error instanceof HistoryExpired || this.#sessions.get(id) || this.#opening.has(id)) throw error
      await this.#cancelParked(id)
    }
  }

  async #cancelParked(id: string): Promise<void> {
    this.#checkAdmission()
    const history = this.#storage(id)
    if (!history) throw new ObservationRefused('Session is not active', 'SESSION_INACTIVE')
    const signal = this.#lifetime.signal
    const checkpoint = await history.checkpoint({kind: 'session', id}, 'complete', undefined, signal)
    const session = checkpoint.frames.find(frame => frame.entity === 'session' && frame.id === id)
    if (!session) throw new ObservationRefused('Session is unavailable', 'SESSION_NOT_FOUND')
    if (session.status === 'released' || session.status === 'deleting') return
    const released = this.#withdraw(session, 'released')
    const callFrames = checkpoint.frames.filter(frame => frame.entity === 'call')
    await this.#closeRetained(history, session, callFrames)
    const nullValue = new Content(null, this.#limits.valueBytes)
    const stoppedAt = now(this.#clock)
    const outcomeRevision = checkpoint.revision + 1
    const frames: Frame[] = [released]
    for (const frame of callFrames) {
      const body = frame.content.value as Record<string, Value>
      const hasOutcome = body.outcome != null
      if (hasOutcome && body.release === 'released') continue
      const next: Record<string, Value> = {
        ...body,
        cancellation: body.cancellation ?? 'cancelled',
        outcome: hasOutcome ? body.outcome! : {status: 'cancelled', value: nullValue.ref},
        ...(!hasOutcome && {outcomeRevision, endedAt: stoppedAt}),
        release: 'released',
      }
      delete next.suspension
      const content = new Content(next, callCheckpointBytes(this.#limits.valueBytes))
      frames.push({...frame, status: hasOutcome ? frame.status : 'cancelled', content})
    }
    await history.accept({kind: 'session', id}, {
      expected: checkpoint.revision, generation: checkpoint.generation, claim: false,
      request: 'cancel/' + checkpoint.revision, frames, states: [], content: [nullValue],
      session: {status: 'cancelled', updatedAt: stoppedAt},
    })
    this.#sessions.notify(id, null)
  }

  // Commands target the logical session across unloads. Attaching an observer
  // only borrows a resident handle and never claims ownership of execution.
  async #deliver<T>(id: string, accept: (session: Session) => Promise<T>): Promise<T> {
    this.#checkAdmission()
    let session: Session | undefined
    const deliver = async () => {
      session = this.#sessions.get(id) ?? await (this.#opening.get(id) ?? this.#resume(id, 'suspended'))
      return accept(session)
    }
    try {
      return await deliver()
    } catch (error) {
      if (!(error instanceof JournalClosed) || !session) throw error
      // Only this positive local refusal permits rerouting. A storage timeout
      // may already have accepted input and is never blindly retried here.
      await session.suspend()
      this.#checkAdmission()
      return deliver()
    }
  }

  pending(after: WakeCursor | null, limit: number, signal?: AbortSignal, through = after?.at ?? now(this.#clock)): Promise<WakePage> {
    if (!this.#history) return Promise.reject(new Error('Pending durable work requires storage'))
    // Read-only observation remains usable after execution shutdown. The host
    // supplies placement and explicitly resumes selected work through admission.
    return this.#history.pending(through, after, limit, signal)
  }

  // An embedding host explicitly supplies the service lifetime and polling
  // bound. Stopping this loop stops delivery, not the sessions it admitted.
  run(options: Readonly<{intervalMs?: number; signal: AbortSignal}>): Promise<void> {
    try {
      this.#checkAdmission()
      if (!this.#history) throw new Error('Durable work delivery requires storage')
      if (this.#serving) throw new Error('Durable work delivery is already running')
      const {intervalMs, signal} = options
      if (intervalMs === undefined ? !this.#policy : !Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new Error('Invalid delivery interval')
      const active = this.#active(signal)
      // Register the service before the first clock or storage callback can reenter.
      this.#serving = Promise.resolve().then(() => this.#serve(intervalMs, active)).finally(() => {this.#serving = undefined})
      return this.#serving
    } catch (error) {return Promise.reject(error)}
  }

  async #serve(interval: number | undefined, signal: AbortSignal): Promise<void> {
    try {
      while (!signal.aborted) {
        const changed = this.#policy?.changed
        const intervalMs = this.#policy?.current.config.wakeIntervalMs ?? interval!
        // Only the bounded resident set is examined. Retained sessions are
        // discovered by the indexed pending query, never by a catalog scan.
        await this.suspendWaiting(signal, intervalMs)
        const capacity = this.#available
        if (!signal.aborted && capacity > 0) {
          const page = await this.pending(null, Math.min(capacity, this.#history!.limits.entries), signal)
          for (const wake of page.entries) {
            if (signal.aborted) break
            try {
              await this.#resume(wake.session, wake, signal)
            }
            catch (error) {
              // A repeated/stale hint or capacity race grants no new ownership.
              // Unknown storage failures stop delivery; they are not retried.
              if (!(error instanceof CommitRefused)) throw error
            }
          }
        }
        if (!signal.aborted) {
          const wake = changed ? AbortSignal.any([signal, changed]) : signal
          try {await waitUntil(this.#clock, now(this.#clock) + intervalMs, wake)}
          catch (error) {if (!wake.aborted) throw error}
        }
      }
    } catch (error) {
      if (!signal.aborted || (error !== signal.reason && !(error instanceof Error && error.name === 'AbortError' && error.cause === signal.reason))) {
        this.#log?.emit('error', 'control.delivery.failed', () => logError(error))
        throw error
      }
    }
  }

  #open(id: string, create: (retainRollback: (receipt: Promise<void>) => void) => Promise<Session>): Promise<Session> {
    this.#checkAdmission()
    if (this.#sessions.get(id) || this.#opening.has(id)) throw new SessionRefused('This session is already active.', 'SESSION_ACTIVE')
    if (this.#available <= 0) throw new CapacityExhausted('Session capacity is exhausted')
    const opening = Promise.withResolvers<Session>()
    this.#opening.set(id, opening.promise)
    let rollback: Promise<void> | undefined
    void Promise.resolve().then(() => create(receipt => {rollback = receipt})).then(session => {
      this.#opening.delete(id)
      // No callback runs between the capacity check and publication of the
      // complete Session. External execution starts through the scheduler.
      this.#sessions.add(session)
      // Resolve admission before scheduling execution. The embedding caller
      // can attach its observer or request cancellation with the accepted handle.
      opening.resolve(session)
      session.run(() => {
        this.#sessions.delete(id)
        this.#confirmDrain()
        this.#log?.emit('info', 'session.released', {rootId: id, active: this.active})
      }, this.#releaseSession)
      this.#log?.emit('info', 'session.opened', {rootId: id, active: this.active, mode: session.persist ? 'durable' : 'volatile'})
    }).catch(error => {
      // A refused restore may still own a native scope. Its admission can
      // report the failure now, but only the physical receipt frees the slot.
      if (rollback) void rollback.then(() => {this.#opening.delete(id); this.#confirmDrain()},
        cause => this.#log?.emit('error', 'session.rollback.failed', () => ({rootId: id, ...logError(cause)})))
      else this.#opening.delete(id)
      this.#log?.emit('warn', 'session.refused', () => ({rootId: id, outcome: 'refused', ...logError(error)}))
      opening.reject(error)
    })
    return opening.promise
  }

  #checkAdmission(): void {
    // One fence covers primary and child calls, including reentrant proposals
    // from a different Session whose abort callback has not run yet.
    if (this.#closing) throw new CommitRefused('Control is closed')
  }

  #storage(id: string): History | undefined {
    return this.#sessions.admissions.has(id) ? undefined : this.#history
  }

  close(): Promise<readonly SessionView[]> {
    if (this.#closing) return this.#closing
    // Install shutdown ownership before abort listeners can reenter close/start.
    const closed = Promise.withResolvers<readonly SessionView[]>()
    this.#closing = closed.promise
    this.#lifetime.abort(new Error('Control is closed'))
    const delivery = this.#serving
    // Every accepted opening publishes before dispatch. Join it at the fence
    // so its stop report survives release while other admissions are pending.
    const openings = [...this.#opening.values()]
    const reports = Promise.all([
      ...Array.from(this.#sessions.values(), Control.#stop),
      ...openings.map(opening => opening.then(Control.#stop, () => null)),
    ])
    void reports.catch(() => {})
    void Promise.allSettled([...openings, ...Array.from(this.#deleting.values(), deletion => deletion.settled), ...this.#uploads, ...(delivery ? [delivery] : [])]).then(async () => {
      const views = await reports
      // Only refused admissions with outstanding rollback can remain here.
      await Promise.all(this.#opening.values())
      return views.filter(view => view !== null)
    }).then(closed.resolve, closed.reject)
    this.#log?.emit('info', 'control.closing', {active: this.active})
    return this.#closing
  }

  static async #stop(session: Session): Promise<SessionView> {
    if (session.persist) {
      try {return await session.suspend()}
      catch (error) {
        if (!(error instanceof SuspensionRefused)) throw error
        // Host shutdown never cancels a durable session. A finished session
        // completes its release; active native work detaches cleanly so the
        // next host recovers it through the same crash-recovery path.
        if (session.primaryCall.observation.outcome) return session.done
        return session.detach()
      }
    }
    await session.stop()
    return session.done
  }

  // The shutdown report may already describe a missed deadline. Suppliers
  // remain owned until the last borrower physically releases its reservation.
  async whenReleased(): Promise<void> {
    if (!this.#closing) throw new Error('Release requires a closing runtime')
    await this.#closing.catch(() => {})
    if (!this.idle) await (this.#drained ??= Promise.withResolvers<void>()).promise
  }

  #confirmDrain() {if (this.#drained && this.idle) this.#drained.resolve()}
}
