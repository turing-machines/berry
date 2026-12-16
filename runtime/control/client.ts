import {attachmentStream, type Attachments} from '../memory/attachment.ts'
import type {SessionCatalog} from './session-catalog.ts'
import type {SessionPage, SessionQuery} from './session-page.ts'
import type {HistoryPage, HistoryPageOptions} from './history-page.ts'
import type {ContentQuery} from './history-entry.ts'
import type {SearchQuery} from './history-search.ts'
import {ObservationRefused} from './observation-refused.ts'
import {openOutput, type PortObservation} from './session/output.ts'
import {Content} from '../memory/content.ts'
import type {Linkage} from '../linking/linkage.ts'
import type {SessionAdmission, SessionConfiguration, SessionConfigureRequest, SessionModelsView, SessionObservation, SessionHandle} from './session/session.ts'
import {admissionRecord, forkSession, forkSessionCommand, listSessions, readEntries, readSession, readValue, searchEntries, sessionInput, startSession, stopSession, type Admission, startSessionCommand, type Access, type ForkPoint, type ForkSession, type StartSession, type SessionInput} from './access.ts'
import {capture, type Value} from '../memory/value.ts'
import type {Receipt} from '../history/receipt.ts'
import {InvalidCallInput} from '../linking/invalid-call-input.ts'
import {name} from '../history/name.ts'
import {failure} from './outcome.ts'
import {PermissionDenied, Permissions} from '../permissions/permissions.ts'
import {schedulingWeight} from '../scheduler/run-queue.ts'

// Entries are the bindings the caller may start. A composition can use
// additional delegated bindings internally, including its model provider.
export type ClientGrant = Readonly<{scope: string; entries: readonly string[]; permissions: readonly string[]; deadline: number; weight?: number; deleteSessions?: true
  session?: Readonly<{id: string; scope: string}>}>

// An embedding with mutable resources can issue an exact entry grant at
// admission. The client still checks the entry, deadline and delegated subset.
export type PrepareEntry = (
  entry: string,
  signal: AbortSignal,
  options?: Readonly<{models?: StartSession['models']}>,
) => Promise<Readonly<{
  linkage?: Linkage
  permissions: readonly string[]
  slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>
}> | undefined>

// Only these execution operations cross the delegation boundary. In particular
// the consumer cannot access engine shutdown, storage or activation ownership.
interface ExecutionAccess {
  readonly catalog: SessionCatalog
  start(binding: string | Linkage, input: Value, access: Access, attachments?: Attachments, signal?: AbortSignal, options?: {fork?: ForkPoint; entryPermissions?: true; slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>}): Promise<SessionAdmission>
  attach(id: string): Promise<SessionHandle>
  observeActivation(id: string, signal: AbortSignal): Promise<SessionHandle | null>
  send(id: string, input: Value, request: string, attachments?: Attachments, signal?: AbortSignal, thread?: string): Promise<Receipt>
  endInput(id: string): Promise<void>
  interrupt(id: string, call?: string): Promise<void>
  listSessionModels(id: string, signal: AbortSignal): Promise<SessionModelsView>
  configureSession(id: string, update: SessionConfigureRequest, signal: AbortSignal): Promise<SessionConfiguration>
  renameSession(id: string, scope: string, title: string, signal: AbortSignal): Promise<void>
  stopSession(id: string): Promise<void>
  release(id: string, scope: string, signal: AbortSignal): Promise<void>
}

// A host delegates admission and observation, not ownership of the engine.
export class Client {
  readonly runtime: Readonly<{id: string}>
  readonly #execution: ExecutionAccess
  readonly #entries: Permissions
  readonly #permissions: Permissions
  readonly #prepare: PrepareEntry | undefined
  readonly #deadline: number
  readonly #deleteSessions: boolean
  readonly #weight: number | undefined
  readonly #session: ClientGrant['session']
  readonly #scope: string
  readonly #byteLimit: number
  readonly #lifetime = new AbortController()

  constructor(execution: ExecutionAccess, grant: ClientGrant, byteLimit: number, prepare?: PrepareEntry) {
    this.runtime = execution.catalog.runtime
    this.#execution = execution
    this.#prepare = prepare
    this.#permissions = new Permissions(grant.permissions, byteLimit)
    this.#entries = this.#permissions.delegate(grant.entries, byteLimit)
    if (!Number.isFinite(grant.deadline)) throw new Error('Invalid access deadline')
    this.#deadline = grant.deadline
    this.#deleteSessions = grant.deleteSessions === true
    this.#weight = grant.weight === undefined ? undefined : schedulingWeight(grant.weight)
    this.#session = grant.session && {id: name(grant.session.id), scope: name(grant.session.scope)}
    this.#scope = name(grant.scope)
    this.#byteLimit = byteLimit
  }

  [startSession.method](command: StartSession<Attachments>, signal?: AbortSignal): Promise<Admission>
  [startSession.method](command: StartSession<Attachments>, signal: AbortSignal | undefined, delivery: {attach: true}): Promise<SessionAdmission>
  async [startSession.method](request: StartSession<Attachments>, signal?: AbortSignal, delivery?: {attach: true}) {
    const accepted = await this.#admit(request, signal)
    return delivery?.attach ? accepted : admissionRecord(accepted)
  }

  async [forkSession.method](id: string, command: ForkSession, signal?: AbortSignal): Promise<Admission> {
    const lifetime = this.#signal(signal)
    lifetime.throwIfAborted()
    if (this.#session) throw new PermissionDenied('A session-scoped connection cannot create a branch')
    const {point, options} = forkSessionCommand(id, capture(command, this.#byteLimit))
    const binding = options.binding !== undefined ? options.binding
      : await this.#execution.catalog.branchEntry(this.#scope, point.session, this.#identity(options.requestId), lifetime)
    return admissionRecord(await this.#admit({...options, binding, input: null, persist: true}, signal, point))
  }

  #identity(request: string) {return new Content({scope: this.#scope, request}, 8192).ref}

  async #admit({files, ...request}: StartSession<Attachments>, signal?: AbortSignal, fork?: ForkPoint) {
    const lifetime = this.#signal(signal)
    lifetime.throwIfAborted()
    const {binding, input, ...options} = startSessionCommand(request)
    this.#entries.check(binding)
    const deadline = options.deadline ?? this.#deadline
    if (!Number.isFinite(deadline) || deadline > this.#deadline) throw new PermissionDenied('Execution exceeds the access deadline')
    // Capture the caller's command before host preparation or recipient lookup yields.
    const command = this.#commandInput(input, files)
    const id = this.#identity(options.requestId)
    const persist = options.recordWorkspace || options.persist
    const requested = options.permissions && [...options.permissions]
    const sendTo = options.sendTo && [...options.sendTo]
    const selected = this.#prepare && await this.#prepare(binding, lifetime, options.models ? {models: options.models} : undefined)
    if (selected?.linkage && selected.linkage.root !== binding) throw new PermissionDenied('Prepared entry differs from the requested binding')
    const granted = selected ? new Permissions(selected.permissions, this.#byteLimit) : this.#permissions
    const permissions = granted.delegate(requested, this.#byteLimit)
    permissions.check(binding)
    const access: Access = {id, scope: this.#scope, permissions: permissions.bindings, deadline,
      ...(persist === undefined ? {} : {persist}),
      ...(options.recordWorkspace && {recordWorkspace: true as const}),
      ...(options.title !== undefined && {title: options.title}),
      ...(sendTo && {sendTo}),
      ...(!fork && this.#deleteSessions && {manageSessions: true as const}),
      ...(this.#weight === undefined ? {} : {weight: this.#weight})}
    // Only the owner's start accepts work. An in-flight request keeps its
    // original receipt even if this client detaches before the reply arrives.
    for (const session of sendTo ?? []) await this.#execution.catalog.check(this.#scope, session, lifetime)
    lifetime.throwIfAborted()
    const startOptions = fork || (selected && requested === undefined) || selected?.slotConfigs
      ? {
        ...(fork && {fork}),
        ...(selected && requested === undefined && {entryPermissions: true as const}),
        ...(selected?.slotConfigs && {slotConfigs: selected.slotConfigs}),
      }
      : undefined
    return this.#execution.start(selected?.linkage ?? binding, command.input, access, command.files, signal && lifetime, startOptions)
  }

  [listSessions.method](query: SessionQuery, signal: AbortSignal): Promise<SessionPage> {
    return this.#observe(signal, active => this.#execution.catalog.list(this.#scope, query, active))
  }

  [readSession.method](id: string, signal?: AbortSignal): Promise<SessionObservation> {
    return this.#observe(signal, active => this.#execution.catalog.read(this.#sessionScope(id), id, active))
  }

  readonly history = {
    [readEntries.method]: (session: string, page: HistoryPageOptions, signal: AbortSignal): Promise<HistoryPage> =>
      this.#observe(signal, active => this.#execution.catalog.history(this.#sessionScope, session, page, active)),
    [searchEntries.method]: (query: SearchQuery, signal: AbortSignal) =>
      this.#observe(signal, active => this.#execution.catalog.search(this.#sessionScope, query, active)),
    [readValue.method]: (query: ContentQuery, signal: AbortSignal, publishedHistoryOnly?: true): Promise<Value> =>
      this.#observe(signal, active => this.#execution.catalog.content(this.#sessionScope, query, active, undefined, publishedHistoryOnly)),
    readFile: (query: ContentQuery, signal: AbortSignal, publishedHistoryOnly?: true) =>
      this.#observe(signal, active => this.#execution.catalog.file(this.#sessionScope, query, active, () => active.throwIfAborted(), publishedHistoryOnly)),
  }

  streamSessionEvents(id: string, options: PortObservation, signal: AbortSignal, attachment?: SessionHandle | null) {
    return this.#observe(signal, active => {
      const selection = {...options}
      return this.#withSession(id, stored => this.#output(id, stored, active, selection, attachment), active, attachment)
    })
  }

  async #output(id: string, stored: boolean, signal: AbortSignal, options?: PortObservation, attachment?: SessionHandle | null) {
    if (attachment === undefined) {
      try {attachment = await this.#execution.attach(id)}
      catch (error) {
        if (!stored || !(error instanceof ObservationRefused) || error.reason !== 'SESSION_INACTIVE') throw error
        attachment = null
      }
    } else if (attachment && attachment.view.id !== id) throw new Error('Output attachment belongs to another session')
    return openOutput({
      readEntries: (session, page, active) => this.#execution.catalog.history(this.#sessionScope, session, page, active, attachment),
      readValue: (query, active) => this.#execution.catalog.content(this.#sessionScope, query, active, attachment),
      read: (session, active) => this.readSession(session, active),
    }, id, signal, stored, attachment, options, stored
      ? () => this.#execution.observeActivation(id, signal)
      : undefined)
  }

  async writeSessionInput(id: string, {files, ...request}: SessionInput<Attachments>, signal?: AbortSignal): Promise<Receipt> {
    const lifetime = this.#signal(signal)
    lifetime.throwIfAborted()
    const {value, requestId, thread} = sessionInput(request)
    const command = this.#commandInput(value, files)
    return this.#withSession(id, () => this.#execution.send(id, command.input, requestId, command.files, signal && lifetime, thread), lifetime)
  }

  async closeSessionInput(id: string): Promise<void> {
    return this.#withSession(id, () => this.#execution.endInput(id))
  }

  async stopCurrentChildCall(id: string, call?: string): Promise<void> {
    return this.#withSession(id, () => this.#execution.interrupt(id, call))
  }

  async listSessionModels(id: string, signal?: AbortSignal): Promise<SessionModelsView> {
    const lifetime = this.#signal(signal)
    return this.#withSession(id, () => this.#execution.listSessionModels(id, lifetime), lifetime)
  }

  async configureSession(id: string, update: SessionConfigureRequest, signal?: AbortSignal): Promise<SessionConfiguration> {
    const lifetime = this.#signal(signal)
    return this.#withSession(id, () => this.#execution.configureSession(id, update, lifetime), lifetime)
  }

  async renameSession(id: string, title: string, signal?: AbortSignal) {
    return this.#execution.renameSession(id, this.#sessionScope(id), title, this.#signal(signal))
  }

  async deleteSession(id: string): Promise<void> {
    if (!this.#deleteSessions) throw new PermissionDenied('Session deletion is outside this grant')
    return this.#execution.release(id, this.#sessionScope(id), this.#lifetime.signal)
  }

  async [stopSession.method](id: string): Promise<void> {
    return this.#withSession(id, () => this.#execution.stopSession(id))
  }

  // Detachment withdraws this client's future requests. Accepted work and its
  // returned Session capabilities belong to their execution owner, not a viewer.
  dispose(): void {
    if (this.#lifetime.signal.aborted) return
    this.#lifetime.abort(new Error('Execution client is detached'))
  }

  #signal(signal?: AbortSignal) {
    return signal ? AbortSignal.any([this.#lifetime.signal, signal]) : this.#lifetime.signal
  }

  #commandInput(value: Value, attachments?: Attachments) {
    try {return {input: capture(value, this.#byteLimit), files: attachments && attachmentStream(attachments)}}
    catch (error) {throw new InvalidCallInput(failure(error), {cause: error})}
  }

  // A response belongs to its observer until delivery. Accepted commands
  // and their receipts have an independent execution lifetime.
  async #observe<T>(signal: AbortSignal | undefined, read: (active: AbortSignal) => Promise<T>) {
    const active = this.#signal(signal)
    active.throwIfAborted()
    const result = await read(active)
    active.throwIfAborted()
    return result
  }

  readonly #sessionScope = (id: string) => this.#session?.id === id ? this.#session.scope : this.#scope

  async #withSession<T>(id: string, run: (persist: boolean) => Promise<T>, signal = this.#lifetime.signal, attachment?: SessionHandle | null) {
    const access = await this.#execution.catalog.check(this.#sessionScope(id), id, signal, undefined, attachment)
    signal.throwIfAborted()
    return run(access.persist)
  }
}

// Wire dispatch must cover every public session operation of the scoped runtime.
export type RuntimeOperation = Exclude<keyof Client, 'history' | 'runtime' | 'dispose'> | `history.${keyof Client['history']}`
