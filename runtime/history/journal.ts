import {Content} from '../memory/content.ts'
import {PreparedFile, type ByteSource, type FileMetadata, type FileReader} from '../memory/file.ts'
import {name} from './name.ts'
import {captureMutation, type History, type ReadableHistory} from './history.ts'
import {ResidentHistory, type JournalBackend, type JournalCommit} from './resident-history.ts'
import {State, type StateDecision, type StateEntry, type StateOperation} from './state.ts'
import {capture, type Value} from '../memory/value.ts'
import {CommitRefused, writesSessionCalls, type BranchBase, type Change, type Frame, type SessionMetaUpdate, type StateRow, type StateWrite, type StoredEventInput, type StoreLimits} from './store.ts'
import type {Request} from './request.ts'
import type {RecordingJournal} from './recording.ts'
import type {Receipt} from './receipt.ts'

// Frames and events reference immutable blobs by plain SHA-256 content ref.
export type Retain = (item: Readonly<{value: Value}>) => string
export type Transition<T> = Readonly<{
  base?: BranchBase
  frames: readonly ((retain: Retain) => Frame)[]
  events?: readonly ((retain: Retain) => StoredEventInput)[]
  session?: SessionMetaUpdate
  content?: readonly Content[]
  activity?: number | false
  states?: readonly StateWrite[]
  retained?: readonly (Content | PreparedFile)[]
  apply(): T
}>

class DurableBackend implements JournalBackend {
  readonly persist = true
  readonly #scope: Readonly<{kind: 'session'; id: string}>
  readonly #history: History
  readonly #onFailure: (error: unknown) => void

  constructor(scope: Readonly<{kind: 'session'; id: string}>, history: History, onFailure: (error: unknown) => void) {
    this.#scope = scope
    this.#history = history
    this.#onFailure = onFailure
  }

  get readable() {return this.#history}

  async operand(ref: string): Promise<Content> {
    return (await this.#history.contentByRef(this.#scope, [ref])).get(ref)!
  }

  matchReceipt(request: Request): Promise<Receipt | null> {
    return request.receipt(this.#history, this.#scope)
  }

  async commit(proposal: JournalCommit): Promise<Receipt> {
    try {
      return await this.#history.accept(this.#scope, {
        request: proposal.request,
        durableReceipt: proposal.durableReceipt,
        expected: proposal.base ? 0 : proposal.revision - 1,
        ...(proposal.base && {base: proposal.base}),
        generation: proposal.generation,
        claim: proposal.claim,
        ...(proposal.session && {session: proposal.session}),
        ...(proposal.input && {input: proposal.input}),
        states: proposal.states,
        frames: proposal.frames,
        ...(proposal.events.length && {events: proposal.events}),
        content: [...proposal.content.values()],
        files: proposal.retained.flatMap(value => value instanceof PreparedFile && value.handle ? [{root: value.content.ref, handle: value.handle}] : []),
      })
    } catch (error) {
      if (error instanceof CommitRefused) throw error
      const original = await this.#history.receipt(this.#scope, proposal.request).catch(() => null)
      if (!original) {this.#onFailure(error); throw error}
      return original
    }
  }
}

export class JournalClosed extends CommitRefused {
  constructor() {super('Session activation has been unloaded')}
}

type PendingAccept = {
  readonly kind: 'accept'
  readonly coalesce: boolean
  readonly prepare: () => Transition<unknown>
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
}
type PendingExclusive = {
  readonly kind: 'exclusive'
  readonly run: () => Promise<unknown>
  readonly resolve: (value: unknown) => void
  readonly reject: (error: unknown) => void
}
type QueueItem = PendingAccept | PendingExclusive

function isEmptyTransition(transition: Transition<unknown>): boolean {
  return !transition.frames.length && !transition.events?.length && !transition.content?.length
    && !transition.states?.length && !transition.retained?.length && !transition.session
}

function canCoalesce(transition: Transition<unknown>): boolean {
  return !transition.base && !transition.states?.length && !transition.session && !transition.retained?.length
}

function frameKey(frame: Frame): string {return `${frame.entity}\0${frame.id}`}

export class Journal {
  readonly #scope: Readonly<{kind: 'session'; id: string}>
  readonly #backend: JournalBackend
  get readable(): ReadableHistory & Pick<History, 'read' | 'list'> {return this.#backend.readable}
  readonly #capacity: number
  readonly #acceptedRefs = new Set<string>()
  readonly #claim: string | undefined
  #revision: number
  #generation: number
  readonly #now: () => number
  #updatedAt: number | null
  #recording?: RecordingJournal
  onChange: ((callsChanged: boolean, frames: readonly Frame[]) => void) | undefined
  statusProvider: ((frames: readonly Frame[]) => string) | undefined
  #pending = 0
  readonly #queue: QueueItem[] = []
  #draining = false
  #failure: Readonly<{error: unknown}> | undefined
  readonly #activation: AbortController | undefined

  constructor(id: string, now: () => number, limits: Readonly<{pending: number; receipts: number; contentBytes?: number; records?: StoreLimits}>, history?: History, revision = 0, generation = 0, claim?: string, updatedAt: number | null = null) {
    this.#now = now
    this.#updatedAt = updatedAt
    this.#scope = Object.freeze({kind: 'session', id})
    if (history) this.#backend = new DurableBackend(this.#scope, history, error => {this.#failure = {error}})
    else {
      if (!limits.records) throw new Error('Resident journal limits are required')
      this.#backend = new ResidentHistory(id, limits.records, limits.contentBytes ?? 0, limits.receipts)
    }
    this.#activation = history ? new AbortController() : undefined
    this.#capacity = limits.pending
    this.#revision = revision
    this.#generation = generation
    if (history && !claim) throw new Error('Activation identity is required')
    this.#claim = claim === undefined ? undefined : `claim/${new Content(claim, 8192).ref}`
  }

  get updatedAt() {return this.#updatedAt}
  get sessionId(): string {return this.#scope.id}
  get activationId() {return this.#claim ?? 'session/' + this.#scope.id}
  get revision(): number {return this.#revision}
  get generation(): number {return this.#generation}
  get persist(): boolean {return this.#backend.persist}
  get recording(): Value | undefined {return this.#recording?.pin}
  record(resource: RecordingJournal) {
    if (!this.persist || this.#recording) throw new Error('Expected a single recording per durable activation')
    this.#recording = resource
  }
  get closed(): boolean {return this.#activation?.signal.aborted ?? false}
  close(): void {
    if (!this.#activation) throw new CommitRefused('Suspension requires durable execution')
    this.#activation.abort(new JournalClosed())
  }

  residentSignal(signal: AbortSignal): AbortSignal {
    return this.#activation ? AbortSignal.any([signal, this.#activation.signal]) : signal
  }

  // Callers that set coalesce:true assert that prepare()/apply() depend only on
  // the (entity, id) frames they emit, never on session-global counters or budgets.
  accept<T>(prepare: () => Transition<T>, options?: Readonly<{coalesce?: true}>): Promise<T> {
    return this.#push({kind: 'accept', coalesce: Boolean(options?.coalesce), prepare}) as Promise<T>
  }

  async prepareFile(source: ByteSource, metadata: FileMetadata, signal: AbortSignal): Promise<PreparedFile> {
    return (this.#backend.readable as History | ResidentHistory).prepareFile(this.#scope, source, metadata, signal)
  }

  operand(ref: string): Promise<Content> {
    return this.#backend.operand(ref)
  }

  async file(ref: string, check: () => void): Promise<FileReader> {
    return this.#backend.readable.file(this.#scope, ref, check)
  }

  claim<T>(prepare: () => Transition<T>, input?: Content, signal?: AbortSignal): Promise<Readonly<{value: T; receipt: Receipt}>> {
    return this.#enqueue(() => this.#commit(prepare(), true, input, undefined, signal))
  }

  state(namespace: string, writable: boolean, operation: StateOperation, byteLimit: number, finish: (result: Value) => Transition<void>): Promise<void> {
    if ('cas' in operation) {
      if (!writable) return Promise.reject(new CommitRefused('State namespace is read-only'))
      const mutation = captureMutation({key: operation.key, version: operation.expectedVersion, value: operation.value}, byteLimit)
      return this.#updateState(namespace, mutation.key, entry => {
        if (entry.version !== mutation.version) {
          return {change: null, finish: () => finish({committed: false, entry})}
        }
        return {change: mutation, finish: accepted => finish({committed: true, entry: accepted})}
      })
    }
    const isWrite = 'value' in operation
    if (isWrite && !writable) return Promise.reject(new CommitRefused('State namespace is read-only'))
    const change = isWrite ? captureMutation(operation, byteLimit) : null
    return this.#updateState(namespace, name(operation.key), entry =>
      ({change, finish: accepted => finish(change ? {version: accepted.version} : entry)}))
  }

  ownedState(scope: string, byteLimit: number, check: () => void) {
    let namespace: string | undefined
    return (key: string, decide: StateDecision) => {
      namespace ??= State.facilityNamespace(this.#scope.id, scope)
      return this.#updateState(namespace, name(key), entry => {
        check()
        const decision = decide(entry), result = capture(decision.result, byteLimit)
        const change = decision.replacement !== undefined ? captureMutation({key, version: entry.version, value: decision.replacement}, byteLimit) : null
        return {change, finish: () => ({frames: [], apply: () => result})}
      }, false)
    }
  }

  #updateState<T>(namespace: string, key: string, prepare: (entry: StateEntry) => Readonly<{
    change: Change | null; finish(accepted: StateEntry): Transition<T>
  }>, local = true): Promise<T> {
    return this.#enqueue(async () => {
      const saved = await this.readable.read(namespace, [key], undefined, local ? this.sessionId : undefined)
      const entry = State.entry(saved.entries[0]!)
      const {change, finish} = prepare(entry)
      if (!change) {
        const transition = finish(entry)
        return transition.frames.length ? (await this.#commit(transition, false)).value : transition.apply()
      }
      const updated: StateRow = State.replacement(entry, saved.revision, change)
      const transition = finish(State.entry(updated))
      return (await this.#commit({...transition,
        states: [{namespace, expected: saved.revision, changes: [change], ...(local && {local: true as const})}],
        apply: () => {
          this.#backend.commitStateRows?.([{namespace, row: updated}])
          return transition.apply()
        }}, false)).value
    })
  }

  command(request: Request, prepare: () => Transition<void>): Promise<Receipt> {
    return this.#enqueue(async () => {
      const original = await this.#backend.matchReceipt(request)
      if (original) return original
      return (await this.#commit(prepare(), false, request.input, request.id)).receipt
    })
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return this.#push({kind: 'exclusive', run: operation}) as Promise<T>
  }

  #push(entry: {kind: 'accept'; coalesce: boolean; prepare: () => Transition<unknown>} | {kind: 'exclusive'; run: () => Promise<unknown>}): Promise<unknown> {
    if (this.#pending >= this.#capacity) return Promise.reject(new CommitRefused('Session acceptance capacity is exhausted'))
    this.#pending++
    const deferred = Promise.withResolvers<unknown>()
    this.#queue.push({...entry, resolve: deferred.resolve, reject: deferred.reject})
    if (!this.#draining) {
      this.#draining = true
      queueMicrotask(() => {void this.#drain()})
    }
    return deferred.promise
  }

  async #drain(): Promise<void> {
    try {
      while (this.#queue.length) {
        const first = this.#queue.shift()!
        if (first.kind === 'exclusive') await this.#runExclusive(first)
        else await this.#runAcceptBatch(first)
      }
    } finally {
      this.#draining = false
      if (this.#queue.length) {
        this.#draining = true
        queueMicrotask(() => {void this.#drain()})
      }
    }
  }

  async #runExclusive(item: PendingExclusive): Promise<void> {
    try {
      this.#activation?.signal.throwIfAborted()
      if (this.#failure) throw this.#failure.error
      const value = await item.run()
      this.#pending--
      item.resolve(value)
    } catch (error) {
      this.#pending--
      item.reject(error)
    }
  }

  async #runAcceptBatch(first: PendingAccept): Promise<void> {
    let firstTransition: Transition<unknown>
    try {
      this.#activation?.signal.throwIfAborted()
      if (this.#failure) throw this.#failure.error
      firstTransition = first.prepare()
    } catch (error) {
      this.#pending--
      first.reject(error)
      return
    }
    if (isEmptyTransition(firstTransition)) {
      try {
        const value = firstTransition.apply()
        this.#pending--
        first.resolve(value)
      } catch (error) {
        this.#pending--
        first.reject(error)
      }
      return
    }
    if (!first.coalesce || this.#recording || !canCoalesce(firstTransition)
      || this.#queue[0]?.kind !== 'accept' || !this.#queue[0].coalesce) {
      try {
        const value = (await this.#commit(firstTransition, false)).value
        this.#pending--
        first.resolve(value)
      } catch (error) {
        this.#pending--
        first.reject(error)
      }
      return
    }
    // Coalesce queued disjoint call-local transitions into one atomic revision.
    const limits = this.readable.limits
    const content = new Map<string, Content>()
    let frames: Frame[]
    let events: StoredEventInput[]
    let updatedAt = this.#activity(firstTransition.activity)
    const seenFrames = new Set<string>()
    try {
      for (const item of firstTransition.content ?? []) content.set(item.ref, item)
      const retain = this.#retain(content, undefined, limits.valueBytes)
      frames = firstTransition.frames.map(snapshot => snapshot(retain))
      events = firstTransition.events ? firstTransition.events.map(build => build(retain)) : []
      for (const frame of frames) seenFrames.add(frameKey(frame))
    } catch (error) {
      this.#pending--
      first.reject(error)
      return
    }
    const batch: {item: PendingAccept; apply: () => unknown}[] = [{item: first, apply: firstTransition.apply}]
    while (this.#queue[0]?.kind === 'accept' && this.#queue[0].coalesce) {
      const next = this.#queue[0]
      let nextTransition: Transition<unknown>
      let nextFrames: Frame[]
      let nextEvents: StoredEventInput[]
      const nextContent = new Map<string, Content>()
      try {
        nextTransition = next.prepare()
        if (isEmptyTransition(nextTransition) || !canCoalesce(nextTransition)) break
        for (const item of nextTransition.content ?? []) {
          if (!content.has(item.ref)) nextContent.set(item.ref, item)
        }
        const nextRetain: Retain = item => {
          const value = item instanceof Content ? item : new Content(item.value, limits.valueBytes)
          if (!this.#acceptedRefs.has(value.ref) && !content.has(value.ref) && !nextContent.has(value.ref)) {
            nextContent.set(value.ref, value)
          }
          return value.ref
        }
        nextFrames = nextTransition.frames.map(snapshot => snapshot(nextRetain))
        nextEvents = nextTransition.events ? nextTransition.events.map(build => build(nextRetain)) : []
      } catch {
        break
      }
      if (frames.length + nextFrames.length + content.size + nextContent.size + events.length + nextEvents.length > limits.entries) break
      const nextKeys = new Set<string>()
      let conflict = false
      for (const frame of nextFrames) {
        const key = frameKey(frame)
        if (seenFrames.has(key) || nextKeys.has(key)) {conflict = true; break}
        nextKeys.add(key)
      }
      if (conflict) break
      this.#queue.shift()
      for (const key of nextKeys) seenFrames.add(key)
      for (const [ref, item] of nextContent) content.set(ref, item)
      frames.push(...nextFrames)
      events.push(...nextEvents)
      updatedAt = this.#mergeActivity(updatedAt, this.#activity(nextTransition.activity))
      batch.push({item: next, apply: nextTransition.apply})
    }
    try {
      const {value: settled} = await this.#commitPrepared({
        states: [],
        retained: [],
        frames,
        events,
        content,
        updatedAt,
        apply: () => batch.map(entry => {
          try {return {ok: true as const, value: entry.apply()}}
          catch (error) {return {ok: false as const, error}}
        }),
      }, false)
      for (let i = 0; i < batch.length; i++) {
        this.#pending--
        const result = settled[i]!
        if (result.ok) batch[i]!.item.resolve(result.value)
        else batch[i]!.item.reject(result.error)
      }
    } catch (error) {
      for (const entry of batch) {
        this.#pending--
        entry.item.reject(error)
      }
    }
  }

  #activity(at: number | false | undefined): number | null | undefined {
    if (at === false) return undefined
    try {
      const time = at ?? Math.floor(this.#now())
      return Number.isSafeInteger(time) && time >= 0 ? Math.max(this.#updatedAt ?? 0, time) : null
    } catch {return null}
  }

  #mergeActivity(current: number | null | undefined, next: number | null | undefined): number | null | undefined {
    if (next === undefined) return current
    if (next === null) return current === undefined ? null : current
    return typeof current === 'number' ? Math.max(current, next) : next
  }

  #retain(content: Map<string, Content>, storedInputRef: string | undefined, valueBytes: number): Retain {
    return item => {
      const value = item instanceof Content ? item : new Content(item.value, valueBytes)
      if (value.ref !== storedInputRef && !this.#acceptedRefs.has(value.ref) && !content.has(value.ref)) {
        content.set(value.ref, value)
      }
      return value.ref
    }
  }

  async #commit<T>(transition: Transition<T>, claim: boolean, input?: Content, requestId?: string, signal?: AbortSignal): Promise<Readonly<{value: T; receipt: Receipt}>> {
    const limits = this.readable.limits
    const storedInput = input && this.persist ? Content.verify(input, limits.valueBytes) : undefined
    const retained = transition.retained ?? []
    const content = new Map<string, Content>()
    for (const item of transition.content ?? []) content.set(item.ref, item)
    for (const item of retained) {
      const value = item instanceof PreparedFile ? item.content : item
      content.set(value.ref, value)
    }
    const retain = this.#retain(content, storedInput?.ref, limits.valueBytes)
    const frames = transition.frames.map(snapshot => snapshot(retain))
    const events = transition.events ? transition.events.map(build => build(retain)) : []
    return this.#commitPrepared({
      ...(transition.base && {base: transition.base}),
      ...(transition.session && {session: transition.session}),
      states: transition.states ?? [],
      retained,
      frames,
      events,
      content,
      updatedAt: this.#activity(transition.activity),
      apply: transition.apply,
    }, claim, input, storedInput, requestId, signal)
  }

  async #commitPrepared<T>(
    prepared: Readonly<{
      base?: BranchBase
      session?: SessionMetaUpdate
      states: readonly StateWrite[]
      retained: readonly (Content | PreparedFile)[]
      frames: Frame[]
      events: readonly StoredEventInput[]
      content: Map<string, Content>
      updatedAt: number | null | undefined
      apply(): T
    }>,
    claim: boolean,
    input?: Content,
    storedInput?: Content,
    requestId?: string,
    signal?: AbortSignal,
  ): Promise<Readonly<{value: T; receipt: Receipt}>> {
    if (this.#revision === Number.MAX_SAFE_INTEGER) throw new CommitRefused('Journal revisions are exhausted')
    const inputRef = storedInput?.ref ?? input?.ref ?? null
    const revision = this.#revision + 1
    const request = requestId ?? (claim && this.#claim ? this.#claim : `${this.#generation}/${revision}`)
    const limits = this.readable.limits
    const {frames, events, content, retained, updatedAt} = prepared
    const callsChanged = writesSessionCalls(this.#scope, frames)
    const nextStatus = callsChanged && !prepared.session?.status ? this.statusProvider?.(frames) : undefined
    const sessionUpdate: SessionMetaUpdate | undefined = prepared.session || updatedAt !== undefined || nextStatus !== undefined
      ? {...prepared.session, ...(nextStatus !== undefined && {status: nextStatus}), ...(updatedAt !== undefined && {updatedAt})}
      : undefined
    const recording = this.#recording && await this.#recording.prepare(this.sessionId, frames, !!events.length, claim,
      (data, metadata, stop) => this.prepareFile(data, metadata, stop), signal ? this.residentSignal(signal) : this.#activation!.signal)
    if (recording?.file) content.set(recording.file.content.ref, recording.file.content)
    const proposal: JournalCommit = {
      ...(prepared.base && {base: prepared.base}),
      request,
      revision,
      generation: this.#generation,
      claim,
      durableReceipt: Boolean(requestId || claim || prepared.states.length),
      ...(storedInput && {input: storedInput}),
      inputRef,
      ...(sessionUpdate && {session: sessionUpdate}),
      states: prepared.states,
      frames,
      events,
      content,
      retained: recording?.file ? [...retained, recording.file] : retained,
    }
    let receipt: Receipt
    try {
      signal?.throwIfAborted()
      receipt = await this.#backend.commit(proposal)
    } finally {if (recording?.discard) await recording.discard()}
    if (receipt.revision !== revision || receipt.input !== inputRef)
      throw new CommitRefused('Accepted receipt does not match this transition')
    if (storedInput) this.#acceptedRefs.add(storedInput.ref)
    for (const ref of content.keys()) this.#acceptedRefs.add(ref)
    while (this.#acceptedRefs.size > limits.entries) this.#acceptedRefs.delete(this.#acceptedRefs.values().next().value!)
    this.#revision = revision
    if (claim) this.#generation++
    recording?.accept()
    const value = prepared.apply()
    const moved = updatedAt !== undefined && updatedAt !== this.#updatedAt
    if (updatedAt !== undefined) this.#updatedAt = updatedAt
    if (moved || callsChanged) this.onChange?.(callsChanged, frames)
    return {value, receipt}
  }
}
