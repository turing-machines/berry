import {address, compareNames, compareOrdinal, name} from './name.ts'
import {fileByteLimit, fileReader, PreparedFile, type ByteSource, type FileMetadata, type FileReader} from '../memory/file.ts'
import {Content} from '../memory/content.ts'
import {capture, type Value} from '../memory/value.ts'
import {CommitRefused, checkEntryCount, checkWriteEntries, frameEntities, type Store, type StoreLimits, type Change, type StateWrite, type Journal, type Scope, type StateSelection, type Write, type Checkpoint, type Frame, type FrameKey, type FrameSelection, type EventRange, type EventPage, type WakeCursor, type WakePage, type JournalPage, type SessionFilter, compareSessions, sessionPosition, statePredicate} from './store.ts'
import {StateReader} from './state-reader.ts'
import type {Receipt} from './receipt.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {interrupted} from '../../utils/promise.ts'

function confirmedReceipt(request: string, value: Receipt): Receipt {
  const receipt = Object.freeze({...value})
  if (receipt.request !== request) throw new Error('Storage returned a receipt for another request')
  return receipt
}

export type ReadableHistory = Pick<History, 'limits' | 'events' | 'contentByRef' | 'file'> & {
  checkpoint(journal: Journal, limit: number, keys: readonly FrameKey[], signal?: AbortSignal, at?: number): Promise<Checkpoint>
}

export function revision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid storage revision')
  return value
}

export type Mutation = Readonly<{key: string; version: number} & ({value: Value} | {remove: true})>

export function selectContent(refs: Iterable<string>, held: ReadonlyMap<string, Content>, result = new Map<string, Content>()) {
  for (const ref of refs) {
    const value = held.get(ref)
    if (!value) throw new Error('Content is unavailable in this journal')
    result.set(ref, value)
  }
  return result
}

function stateEntryChange(key: string, version: number, content: Content | null): Change {
  return Object.freeze({key: name(key), version: revision(version), content})
}

export function captureMutation(change: Mutation, byteLimit: number): Change {
  if ('value' in change && 'remove' in change) throw new Error('State mutation cannot both write and remove')
  const content = 'value' in change ? new Content(change.value, byteLimit) : null
  if (content === null && (!('remove' in change) || change.remove !== true)) throw new Error('Invalid State mutation')
  return stateEntryChange(change.key, change.version, content)
}

export class History extends StateReader {
  readonly limits: StoreLimits
  readonly #runtime: string
  readonly #store: Store
  readonly #log: Logger | undefined
  readonly #uncertain = new Map<string, Set<string>>()
  readonly #preparedStates = new WeakSet<StateWrite>()

  get runtimeId(): string {return this.#runtime}

  constructor(runtime: string, store: Store, limits: StoreLimits, log?: Logger) {
    super()
    this.#runtime = name(runtime)
    if ([limits.valueBytes, limits.entries].some(value => !Number.isSafeInteger(value) || value < 1)) throw new Error('Invalid History limits')
    if (limits.valueBytes > store.limits.valueBytes || limits.entries > store.limits.entries) throw new Error('History limits exceed storage capacity')
    this.#store = store
    this.limits = Object.freeze({...limits})
    this.#log = log?.scope('history').with({runtimeId: runtime})
    Object.freeze(this)
  }

  prepareState(state: StateWrite): StateWrite {
    if (this.#preparedStates.has(state)) return state
    const {namespace, expected, changes: source, local} = state
    return this.#prepareState(namespace, expected, source.length, i => {
      const {key, version, content} = source[i]!
      return stateEntryChange(key, version, content === null ? null : this.#content(content))
    }, local)
  }

  prepareMutations(namespace: string, expected: number | null, changes: readonly Mutation[]): StateWrite {
    return this.#prepareState(namespace, expected, changes.length, i => captureMutation(changes[i]!, this.limits.valueBytes))
  }

  #prepareState(namespace: string, expected: number | null, length: number, entry: (i: number) => Change, local?: true): StateWrite {
    checkEntryCount(length, this.limits.entries)
    const changes = new Array<Change>(length)
    for (let i = 0; i < length; i++) changes[i] = entry(i)
    changes.sort((a, b) => compareOrdinal(a.key, b.key))
    if (changes.some((change, i) => i > 0 && change.key === changes[i - 1]!.key)) throw new Error('Duplicate State key')
    const prepared = Object.freeze({namespace: name(namespace), ...(local && {local}), expected: expected === null ? null : revision(expected), changes: Object.freeze(changes)})
    this.#preparedStates.add(prepared)
    return prepared
  }

  async accept(journal: Journal, write: Write): Promise<Receipt> {
    const operation = this.#log?.start('history.commit')
    let mayHaveCommitted = false
    try {
      const scope = this.#scope(journal), key = JSON.stringify(scope.journal)
      const request = name(write.request)
      const uncertain = this.#uncertain.get(key)
      mayHaveCommitted = uncertain?.has(request) ?? false
      if (uncertain?.size && !uncertain.has(request)) throw new CommitRefused('Reconcile the uncertain request before accepting dependent writes')
      const expected = write.expected === null ? null : revision(write.expected)
      const generation = revision(write.generation)
      const sourceInput = write.input
      const input = sourceInput === undefined ? undefined : this.#content(sourceInput)
      const claim = write.claim
      if (typeof claim !== 'boolean') throw new Error('Invalid activation claim')
      const base = write.base && Object.freeze({session: name(write.base.session), revision: revision(write.base.revision)})
      if (base && (journal.kind !== 'session' || base.session === journal.id || !base.revision || !claim || expected !== 0 || generation !== 0 || !input || write.states.length))
        throw new CommitRefused('A historical base requires a new durable session')
      checkWriteEntries(write, input, this.limits.entries)
      const states = write.states.map(state => this.prepareState(state)).sort((a, b) => compareOrdinal(a.namespace, b.namespace))
      if (states.some(state => state.local && (journal.kind !== 'session' || state.changes.some(change => !change.content))))
        throw new CommitRefused('Invalid session State mutation')
      if (new Set(states.map(state => state.namespace)).size !== states.length) throw new Error('Duplicate State namespace')
      const frames = captureFrames(write.frames, this.limits.valueBytes, compareOrdinal)
      const events = write.events?.map(ev => Object.freeze({
        kind: name(ev.kind), call: address(ev.call), thread: address(ev.thread),
        parent: ev.parent === null ? null : address(ev.parent),
        ...(ev.primaryIo && {primaryIo: true as const}),
        ...(ev.published && {published: true as const}),
        body: capture(ev.body, this.limits.valueBytes),
        ...(ev.files?.length && {files: Object.freeze(ev.files.map(name))}),
      }))
      const content = write.content.map(value => this.#content(value)).sort((a, b) => compareOrdinal(a.ref, b.ref))
      const contentRefs = content.map(value => value.ref)
      const files = write.files?.map(file => Object.freeze({handle: name(file.handle), root: name(file.root)}))
      const roots = files?.length ? files.map(file => file.root).sort() : undefined
      if (roots) {
        let position = 0
        if (!this.#store.files || roots.some(root => {
          position = contentRefs.indexOf(root, position)
          return position < 0
        })) throw new CommitRefused('Retained file is outside the accepted content')
      }
      const digest = new Content({expected, generation, claim, ...(base && {base}), input: input?.ref ?? null,
        states: states.map(statePredicate),
        frames: frames.map(({content, ...frame}) => ({...frame, ref: content.ref})),
        content: contentRefs,
        ...(roots && {files: roots})},
      this.limits.entries * 8192).ref
      const session = write.session ? Object.freeze({
        ...write.session,
        ...(write.session.createdAt !== undefined && {createdAt: revision(write.session.createdAt)}),
        ...(write.session.updatedAt !== undefined && {updatedAt: write.session.updatedAt === null ? null : revision(write.session.updatedAt)}),
        ...(write.session.wakeAt !== undefined && {wakeAt: write.session.wakeAt === null ? null : revision(write.session.wakeAt)}),
      }) : undefined
      const durableReceipt = Boolean(write.durableReceipt || claim || states.length || input !== undefined)
      const commit = {...scope, request, durableReceipt, expected, generation, claim, digest, ...(base && {base}),
        ...(session && {session}),
        ...(input ? {input} : {}),
        states: Object.freeze(states), frames: Object.freeze(frames),
        ...(events?.length && {events: Object.freeze(events)}),
        content: Object.freeze(content), ...(files?.length && {files})}
      let receipt: Receipt
      try {
        mayHaveCommitted = true
        receipt = confirmedReceipt(request, await this.#store.commit(commit))
      } catch (error) {
        if (!(error instanceof CommitRefused)) {
          const pending = this.#uncertain.get(key) ?? new Set<string>()
          pending.add(request)
          this.#uncertain.set(key, pending)
        }
        throw error
      }
      this.#reconciled(key, request)
      operation?.end('debug', {outcome: 'accepted', revision: receipt.revision, count: frames.length + states.length})
      return receipt
    } catch (error) {
      const failure = mayHaveCommitted || error instanceof CommitRefused ? error
        : new CommitRefused(error instanceof Error ? error.message : 'Invalid History proposal', {cause: error})
      operation?.end('warn', {outcome: failure instanceof CommitRefused ? 'refused' : 'unacknowledged', ...logError(failure)})
      throw failure
    }
  }

  async release(session: string, expected: number, owner: string | null): Promise<void> {
    const scope = this.#scope({kind: 'session', id: session})
    await this.#store.release(scope, revision(expected), owner)
    this.#log?.emit('debug', 'history.released', {rootId: session, revision: expected})
  }

  async receipt(journal: Journal, request: string): Promise<Receipt | null> {
    const scope = this.#scope(journal)
    const found = await this.#store.receipt(scope, name(request))
    const receipt = found && confirmedReceipt(request, found)
    if (receipt) this.#reconciled(JSON.stringify(scope.journal), request)
    return receipt
  }

  async admissionReceipt(journal: Journal, signal?: AbortSignal): Promise<Receipt | null> {
    signal?.throwIfAborted()
    const scope = this.#scope(journal)
    const found = await interrupted(this.#store.admissionReceipt(scope), signal)
    if (found) this.#reconciled(JSON.stringify(scope.journal), found.request)
    return found && Object.freeze({...found})
  }

  async stateVersion(journal: Journal, atRevision: number, namespace: string, key: string, signal?: AbortSignal): Promise<number | null> {
    signal?.throwIfAborted()
    const scope = this.#scope(journal)
    return interrupted(this.#store.stateVersion(scope, revision(atRevision), name(namespace), name(key)), signal)
  }

  async checkpoint(journal: Journal, limit: number | 'complete', selection?: FrameSelection, signal?: AbortSignal, at?: number): Promise<Checkpoint> {
    signal?.throwIfAborted()
    const size = limit === 'complete' ? this.limits.entries : limit
    checkEntryCount(size, this.limits.entries)
    const selected = typeof selection === 'string' ? frameEntity(selection) : selection && checkpointKeys(selection, size)
    const scope = this.#scope(journal)
    const complete = limit === 'complete' && !Array.isArray(selected)
    if (at !== undefined && (!Number.isSafeInteger(at) || at < 1 || journal.kind !== 'session')) throw new CommitRefused('Invalid checkpoint revision')
    let page = await interrupted(this.#store.checkpoint(scope, size, selected, complete ? null : undefined, at), signal)
    if (at !== undefined && at !== page.revision) throw new CommitRefused('Historical checkpoint is unavailable')
    const {revision, generation} = page
    let {updatedAt, sessionStatus} = page
    const frames: Frame[] = []
    for (;;) {
      for (const frame of page.frames) frames.push(Object.freeze({...frame, content: this.#content(frame.content)}))
      if (!complete || page.frames.length !== size) break
      const {entity, id} = frames.at(-1)!
      page = await interrupted(this.#store.checkpoint(scope, size, selected, {entity, id}, at), signal)
      if (page.revision !== revision || page.generation !== generation) throw new CommitRefused('Checkpoint changed during recovery')
      if (page.frames.at(-1)?.entity === entity && page.frames.at(-1)?.id === id) throw new Error('Checkpoint cursor did not advance')
      updatedAt ??= page.updatedAt
      sessionStatus ??= page.sessionStatus
    }
    return Object.freeze({revision, generation, ...(sessionStatus !== undefined && {sessionStatus}), ...(updatedAt !== undefined && {updatedAt}), frames: Object.freeze(frames)})
  }

  async events(journal: Journal, range: EventRange, signal?: AbortSignal): Promise<EventPage> {
    signal?.throwIfAborted()
    checkEntryCount(range.limit, this.limits.entries)
    const scope = this.#scope(journal)
    return interrupted(this.#store.events(scope, Object.freeze({...range,
      ...(range.kinds && {kinds: Object.freeze([...range.kinds])})})), signal)
  }

  prepareFile(journal: Journal, source: ByteSource, metadata: FileMetadata, signal: AbortSignal): Promise<PreparedFile> {
    const scope = this.#scope(journal), storage = this.#store.files
    if (!storage) throw new Error('This store cannot retain byte streams')
    return PreparedFile.capture(source, metadata, fileByteLimit, signal, () => storage.stage(scope))
  }

  async file(journal: Journal, ref: string, check: () => void, signal?: AbortSignal): Promise<FileReader> {
    check()
    const storage = this.#store.files, scope = this.#scope(journal)
    if (!storage) throw new Error('Retained file data is unavailable')
    const content = (await this.contentByRef(scope.journal, [ref], signal)).get(ref)
    return fileReader(content!.value, range => storage.page(scope, ref, range), check, signal)
  }

  async contentByRef(journal: Journal, references: Iterable<string>, signal?: AbortSignal): Promise<Map<string, Content>> {
    signal?.throwIfAborted()
    const scope = this.#scope(journal), refs = Array.from(new Set(references), name)
    const read = async () => {
      const result = new Map<string, Content>()
      for (let i = 0; i < refs.length; i += this.limits.entries) {
        signal?.throwIfAborted()
        const selected = Object.freeze(refs.slice(i, i + this.limits.entries))
        const batch = await interrupted(this.#store.content(scope, selected), signal)
        if (batch.length > selected.length) throw new Error('Invalid stored content batch')
        const held = new Map<string, Content>()
        for (const item of batch) {
          const content = this.#content(item)
          held.set(content.ref, content)
        }
        selectContent(selected, held, result)
      }
      return result
    }
    return this.#log ? this.#log.measure('history.content', {
      count: refs.length, ...(scope.journal.kind === 'session' && {rootId: scope.journal.id}),
    }, read) : read()
  }

  async pending(at: number, after: WakeCursor | null, limit: number, signal?: AbortSignal): Promise<WakePage> {
    signal?.throwIfAborted()
    checkEntryCount(limit, this.limits.entries)
    revision(at)
    if (after && (after.runtime !== this.#runtime || after.at !== at || revision(after.deadline) > at || !name(after.session))) {
      throw new Error('Pending-work cursor does not match its scope or time predicate')
    }
    const page = await interrupted(this.#store.pending(this.#runtime, at, after && Object.freeze({...after}), limit), signal)
    return Object.freeze({entries: Object.freeze(page.entries.map(entry => Object.freeze({...entry}))),
      next: page.next && Object.freeze({...page.next})})
  }

  async sessions(selection: SessionFilter, limit: number, signal: AbortSignal): Promise<JournalPage> {
    checkEntryCount(limit, this.limits.entries)
    signal.throwIfAborted()
    const filter = Object.freeze({...selection, ...(selection.bindings && {bindings: Object.freeze([...selection.bindings])}),
      ...(selection.after && {after: Object.freeze({...selection.after})})})
    const page = await interrupted(this.#store.sessions(this.#runtime, filter, limit), signal)
    let last = filter.after
    if (page.items.length > limit || page.more && page.items.length !== limit) throw new Error('Invalid stored session page')
    for (const item of page.items) {
      const position = sessionPosition(item, filter.sort)
      if (!name(item.id) || last && compareSessions(last, position) >= 0
        || filter.idPrefix !== undefined && !item.id.startsWith(filter.idPrefix)
        || filter.status && item.status !== filter.status || revision(item.createdAt) < (filter.since ?? 0)
        || !name(item.status) || revision(item.revision) < 1 || revision(item.generation) < 1) throw new Error('Invalid retained session head')
      last = position
    }
    return page
  }

  async owned(after: string, custody: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const page = await interrupted(this.#store.owned(this.#runtime, after, this.limits.entries, name(custody)), signal)
    if (page.length > this.limits.entries) throw new Error('Invalid supervised session page')
    for (const head of page) {
      if (compareNames(name(head.id), after) <= 0 || revision(head.revision) < 1 || revision(head.generation) < 1)
        throw new Error('Invalid supervised session')
      after = head.id
    }
    return page
  }

  protected async rows(namespace: string, selection: StateSelection, signal?: AbortSignal, session?: string) {
    const {revision, entries: found} = await interrupted(this.#store.snapshot({runtime: this.#runtime, namespace, ...(session && {session})}, selection), signal)
    const entries = found.map(row => Object.freeze({...row, content: this.#content(row.content)}))
    return {revision, entries}
  }
  #content(value: Content): Content {
    return Content.verify(value, this.limits.valueBytes)
  }
  #scope(journal: Journal): Scope {
    if (journal.kind !== 'runtime' && journal.kind !== 'session') throw new Error('Invalid journal kind')
    return Object.freeze({runtime: this.#runtime, journal: Object.freeze({kind: journal.kind, id: name(journal.id)})})
  }
  #reconciled(key: string, request: string): void {
    const pending = this.#uncertain.get(key)
    if (pending?.delete(request)) this.#log?.emit('info', 'history.reconciled')
    if (!pending?.size) this.#uncertain.delete(key)
  }
}

function frameEntity(entity: Frame['entity']): Frame['entity'] {
  if (!frameEntities.includes(entity)) throw new Error('Invalid execution entity')
  return entity
}

function checkedFrame<T extends FrameKey>(frame: T): T {
  frameEntity(frame.entity)
  address(frame.id)
  return Object.freeze(frame)
}

function frameKey({entity, id}: FrameKey): FrameKey {
  return checkedFrame({entity, id})
}

function orderFrames<T extends FrameKey>(frames: T[], compareIds: typeof compareOrdinal, duplicate: string): T[] {
  frames.sort((a, b) => compareOrdinal(a.entity, b.entity) || compareIds(a.id, b.id))
  if (frames.some((f, i) => i > 0 && f.entity === frames[i - 1]!.entity && f.id === frames[i - 1]!.id)) throw new Error(duplicate)
  return frames
}

export function captureFrames(frames: readonly Frame[], byteLimit: number, compareIds: typeof compareOrdinal): Frame[] {
  return orderFrames(frames.map(frame => {
    const {entity, id, status, deadline, content} = frame
    return checkedFrame({entity, id, status: status === null ? null : name(status),
      deadline: deadline === null ? null : revision(deadline), content: Content.verify(content, byteLimit)})
  }), compareIds, 'Duplicate execution frame')
}

export function checkpointKeys(selection: readonly FrameKey[], limit: number): readonly FrameKey[] {
  checkEntryCount(selection.length, limit)
  return Object.freeze(orderFrames(selection.map(frameKey), compareNames, 'Duplicate checkpoint frame'))
}
