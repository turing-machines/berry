import {Content} from '../memory/content.ts'
import {fileByteLimit, PreparedFile, type ByteSource, type FileMetadata} from '../memory/file.ts'
import {CommitRefused, checkEntryCount, type Checkpoint, type EventPage, type EventRange, type Frame, type FrameKey, type Journal, type SessionMetaUpdate, type StateRow, type StateSelection, type StateWrite, type StoredEventInput, type StoredEventRow, type StoreLimits} from './store.ts'
import {captureFrames, checkpointKeys, selectContent, type ReadableHistory} from './history.ts'
import type {Receipt} from './receipt.ts'
import type {BranchBase} from './store.ts'
import type {Request} from './request.ts'
import {StateReader} from './state-reader.ts'
import {partitionPoint} from './ordered-index.ts'
import {compareNames} from './name.ts'

export type JournalCommit = Readonly<{
  base?: BranchBase
  request: string
  revision: number
  generation: number
  claim: boolean
  durableReceipt: boolean
  input?: Content
  inputRef: string | null
  session?: SessionMetaUpdate
  states: readonly StateWrite[]
  stateRows?: readonly Readonly<{namespace: string; row: StateRow}>[]
  frames: readonly Frame[]
  events: readonly StoredEventInput[]
  content: Map<string, Content>
  retained: readonly (Content | PreparedFile)[]
}>

export interface JournalBackend {
  readonly persist: boolean
  readonly readable: ReadableHistory & Pick<import('./history.ts').History, 'read' | 'list'>
  operand(ref: string): Promise<Content>
  matchReceipt(request: Request): Promise<Receipt | null>
  commit(proposal: JournalCommit): Promise<Receipt>
  commitStateRows?(rows: readonly Readonly<{namespace: string; row: StateRow}>[]): void
}

const keyOf = (frame: FrameKey) => frame.entity + '\0' + frame.id

export class ResidentHistory extends StateReader implements ReadableHistory, JournalBackend {
  readonly persist = false
  get readable() {return this}
  readonly #id: string
  readonly limits: StoreLimits
  readonly #frames = new Map<string, Frame>()
  readonly #events: StoredEventRow[] = []
  readonly #states = new Map<string, {revision: number; rows: StateRow[]}>()
  readonly #values = new Map<string, Content>()
  readonly #operands = new Map<string, true | PreparedFile>()
  readonly #receipts = new Map<string, Receipt>()
  readonly #receiptLimit: number
  readonly #contentLimit: number
  #contentBytes = 0
  readonly #prepared = new WeakSet<PreparedFile>()
  #revision = 0
  #generation = 0

  constructor(id: string, limits: StoreLimits, contentLimit: number, receiptLimit: number) {
    super()
    this.#id = id
    this.limits = Object.freeze({...limits})
    this.#contentLimit = contentLimit
    this.#receiptLimit = receiptLimit
  }

  commitStateRows(rows: readonly Readonly<{namespace: string; row: StateRow}>[]) {
    for (const {namespace, row} of rows) {
      let state = this.#states.get(namespace)
      if (!state) this.#states.set(namespace, state = {revision: 0, rows: []})
      const index = partitionPoint(state.rows, other => compareNames(other.key, row.key) < 0)
      if (state.rows[index]?.key === row.key) state.rows[index] = row
      else state.rows.splice(index, 0, row)
      state.revision = row.version
    }
  }

  async matchReceipt(request: Request): Promise<Receipt | null> {
    const matched = request.match(this.#receipts.get(request.id) ?? null)
    if (!matched && this.#receipts.size >= this.#receiptLimit) throw new CommitRefused('Request receipt capacity is exhausted')
    return matched
  }

  async commit(proposal: JournalCommit): Promise<Receipt> {
    this.append(proposal.frames, proposal.events, proposal.content, proposal.retained, proposal.generation + Number(proposal.claim))
    const receipt = Object.freeze({request: proposal.request, revision: proposal.revision, input: proposal.inputRef})
    if (proposal.durableReceipt && !proposal.claim && !proposal.states.length) this.#receipts.set(proposal.request, receipt)
    return receipt
  }

  protected rows(namespace: string, selection: StateSelection) {
    const state = this.#states.get(namespace)
    if (!state) return {revision: 0, entries: []}
    const {revision, rows} = state
    if ('keys' in selection) {
      const entries = selection.keys.flatMap(key => {
        const row = rows[partitionPoint(rows, other => compareNames(other.key, key) < 0)]
        return row?.key === key ? [row] : []
      })
      return {revision, entries}
    }
    const {after, limit} = selection
    const start = after === null ? 0 : partitionPoint(rows, row => compareNames(row.key, after) <= 0)
    return {revision, entries: rows.slice(start, start + limit)}
  }

  append(frames: readonly Frame[], events: readonly StoredEventInput[], content: Map<string, Content>, retained: readonly (Content | PreparedFile)[], generation: number) {
    const captured = captureFrames(frames, this.limits.valueBytes, compareNames)
    content.forEach((item, ref) => {
      const value = Content.verify(item, this.limits.valueBytes)
      if (ref !== value.ref) throw new Error('Content identity mismatch')
      if (value !== item) content.set(ref, value)
    })
    if (retained.length) this.#retain(retained, content)
    const rev = ++this.#revision
    for (const frame of captured) {
      this.#frames.set(keyOf(frame), frame)
      this.#values.set(frame.content.ref, frame.content)
    }
    for (const value of content.values()) this.#values.set(value.ref, value)
    for (const ev of events) {
      this.#events.push(Object.freeze({
        eventId: this.#events.length + 1,
        revision: rev,
        kind: ev.kind,
        call: ev.call,
        thread: ev.thread,
        parent: ev.parent,
        primaryIo: !!ev.primaryIo,
        published: !!ev.published,
        body: ev.body,
        ...(ev.files?.length && {files: ev.files}),
      }))
    }
    this.#generation = generation
  }

  #retain(retained: readonly (Content | PreparedFile)[], content: ReadonlyMap<string, Content>) {
    let bytes = this.#contentBytes
    const added = new Map<string, true | PreparedFile>()
    const transfer = new Set<PreparedFile>()
    for (const item of retained) {
      const ref = item instanceof PreparedFile ? item.content.ref : item.ref
      if (item instanceof PreparedFile && this.#prepared.has(item) && !transfer.has(item)) {
        transfer.add(item)
        bytes -= item.part.bytes
      }
      const value = content.get(ref)
      if (!value) throw new Error('Retained operand is outside the accepted content')
      const held = added.get(ref) ?? this.#operands.get(ref)
      if (held === undefined || held === true && item instanceof PreparedFile) {
        bytes += (held === undefined ? value.bytes : 0) + (item instanceof PreparedFile ? item.part.bytes : 0)
        added.set(ref, item instanceof PreparedFile ? item : true)
      }
    }
    this.#checkCapacity(bytes)
    for (const file of transfer) this.#prepared.delete(file)
    for (const [ref, operand] of added) this.#operands.set(ref, operand)
    this.#contentBytes = bytes
  }

  #checkCapacity(bytes: number) {
    if (bytes > this.#contentLimit) throw new CommitRefused('Volatile retained content capacity is exhausted')
  }

  #check(journal: Journal, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (journal.kind !== 'session' || journal.id !== this.#id) throw new Error('History belongs to another session')
  }

  async events(journal: Journal, range: EventRange, signal?: AbortSignal): Promise<EventPage> {
    this.#check(journal, signal)
    checkEntryCount(range.limit, this.limits.entries)
    const kinds = range.kinds?.length ? new Set(range.kinds) : undefined
    const out: StoredEventRow[] = []
    if (range.atEvent !== undefined) {
      const row = this.#events[range.atEvent - 1]
      if (row && row.revision <= range.throughRevision && this.#matches(row, range, kinds)) out.push(row)
      return {events: out, more: false}
    }
    if (range.descending) {
      const start = range.afterEvent !== undefined ? Math.min(this.#events.length - 1, range.afterEvent - 2) : this.#events.length - 1
      for (let i = start; i >= 0; i--) {
        const row = this.#events[i]!
        if (row.revision > range.throughRevision) continue
        if (range.afterRevision !== undefined && row.revision <= range.afterRevision) break
        if (!this.#matches(row, range, kinds)) continue
        if (out.length === range.limit) return {events: out, more: true}
        out.push(row)
      }
    } else {
      const start = range.afterEvent !== undefined ? Math.max(0, range.afterEvent) : 0
      for (let i = start; i < this.#events.length; i++) {
        const row = this.#events[i]!
        if (row.revision > range.throughRevision) break
        if (range.afterRevision !== undefined && row.revision <= range.afterRevision) continue
        if (!this.#matches(row, range, kinds)) continue
        if (out.length === range.limit) return {events: out, more: true}
        out.push(row)
      }
    }
    return {events: out, more: false}
  }

  #matches(row: StoredEventRow, range: EventRange, kinds?: ReadonlySet<string>): boolean {
    if (range.publishedOnly && !row.published) return false
    if (kinds && !kinds.has(row.kind)) return false
    if (range.primaryPortsOnly && (row.kind === 'io.input' || row.kind === 'io.output') && !row.primaryIo) return false
    return true
  }

  async checkpoint(journal: Journal, limit: number, keys: readonly FrameKey[], signal?: AbortSignal): Promise<Checkpoint> {
    this.#check(journal, signal)
    checkEntryCount(limit, this.limits.entries)
    return {revision: this.#revision, generation: this.#generation,
      frames: checkpointKeys(keys, limit).flatMap(key => this.#frames.get(keyOf(key)) ?? [])}
  }

  async contentByRef(journal: Journal, refs: Iterable<string>, signal?: AbortSignal) {
    this.#check(journal, signal)
    return selectContent(refs, this.#values)
  }

  async operand(ref: string): Promise<Content> {
    if (!this.#operands.has(ref)) throw new Error('Retained operand is unavailable')
    return this.#values.get(ref)!
  }

  async prepareFile(journal: Journal, source: ByteSource, metadata: FileMetadata, signal: AbortSignal): Promise<PreparedFile> {
    this.#check(journal, signal)
    let held = 0, file: PreparedFile | undefined
    const reserve = (bytes: number) => {
      this.#checkCapacity(this.#contentBytes + bytes)
      this.#contentBytes += bytes
      held += bytes
    }
    const release = () => {
      if (!file || this.#prepared.delete(file)) this.#contentBytes -= held
    }
    try {
      file = await PreparedFile.capture(source, metadata, fileByteLimit, signal, undefined, {reserve, release})
      this.#prepared.add(file)
      return file
    } catch (error) {release(); throw error}
  }

  async file(journal: Journal, ref: string, check: () => void, signal?: AbortSignal) {
    this.#check(journal, signal)
    check()
    const file = this.#operands.get(ref)
    if (!(file instanceof PreparedFile)) throw new Error('Retained file is unavailable')
    return file.open(check, signal)
  }
}
