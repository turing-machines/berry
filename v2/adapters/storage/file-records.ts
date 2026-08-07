import { appendFile, mkdir, open, readFile, stat, truncate, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

import {
  blockId,
  decodeBlock,
  headName,
  refName,
  type Block,
  type BlockId,
  type HeadName,
  type RefName,
} from '../../core/block.ts'
import { canonicalJson, isRecord, json, parseJson, type JsonValue } from '../../core/codec.ts'
import { invariant } from '../../core/fault.ts'
import { firstParentReaches, validateAppend } from '../../core/graph.ts'
import { Head, headState, type HeadAdvance, type HeadChange, type HeadState } from '../../core/head.ts'
import { applyRef, validateRefResult, type RefState } from '../../core/ref.ts'
import {
  createSnapshot,
  type RecordCommit,
  type RecordSnapshot,
  type RecordStore,
} from '../../ports/record-store.ts'

type StoreState = Readonly<{
  version: number
  blocks: ReadonlyMap<BlockId, Block>
  refs: ReadonlyMap<RefName, RefState>
  heads: ReadonlyMap<HeadName, HeadState>
  appliedRefs: ReadonlySet<BlockId>
}>

const HEADER = canonicalJson({ berry: 'records', version: 1 })

export class FileRecords implements RecordStore {
  readonly file: string
  readonly lock: string

  private state: StoreState = emptyState()
  private serial: Promise<void> = Promise.resolve()
  private readonly views = new WeakMap<RecordSnapshot, StoreState>()

  constructor(file: string) {
    this.file = file
    this.lock = `${file}.lock`
  }

  async snapshot(): Promise<RecordSnapshot> {
    await this.serial
    await this.withFileLock(() => this.reload())
    const token = createSnapshot()
    this.views.set(token, this.state)
    return token
  }

  async getBlock(at: RecordSnapshot, id: BlockId): Promise<Block | undefined> {
    return this.view(at).blocks.get(blockId(id))
  }

  async getRef(at: RecordSnapshot, name: RefName): Promise<RefState | undefined> {
    return this.view(at).refs.get(refName(name))
  }

  async getHead(at: RecordSnapshot, name: HeadName): Promise<HeadState | undefined> {
    return this.view(at).heads.get(headName(name))
  }

  async *listHeads(at: RecordSnapshot): AsyncIterable<HeadState> {
    const heads = [...this.view(at).heads.values()].sort((left, right) => Buffer.compare(Buffer.from(left.name), Buffer.from(right.name)))
    yield* heads
  }

  async commit(change: RecordCommit): Promise<void> {
    const work = this.serial.then(() => this.withFileLock(async () => {
      await this.reload()
      const next = applyCommit(this.state, change)
      const entry = canonicalJson(json(encodeCommit(change)))
      await appendFile(this.file, `${entry}\n`, { encoding: 'utf8', mode: 0o600 })
      const handle = await open(this.file, 'r')
      try {
        await handle.sync()
      } finally {
        await handle.close()
      }
      this.state = next
    }))
    this.serial = work.catch(() => undefined)
    return work
  }

  private view(token: RecordSnapshot): StoreState {
    const state = this.views.get(token)
    invariant(state !== undefined, 'foreign_snapshot')
    return state
  }

  private async reload(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true })
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error) {
      if (!isCode(error, 'ENOENT')) throw error
      await appendFile(this.file, `${HEADER}\n`, { encoding: 'utf8', mode: 0o600 })
      this.state = emptyState()
      return
    }

    const lines = text.split('\n')
    let state = emptyState()
    let offset = 0
    let sawHeader = false
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!
      const width = Buffer.byteLength(line) + (index < lines.length - 1 ? 1 : 0)
      if (line.length === 0) {
        offset += width
        continue
      }
      let value: JsonValue
      try {
        value = parseJson(line)
      } catch (error) {
        const hasLaterContent = lines.slice(index + 1).some((item) => item.length > 0)
        if (hasLaterContent) throw error
        await truncate(this.file, offset)
        break
      }
      if (!sawHeader) {
        invariant(canonicalJson(value) === HEADER, 'foreign_record_store')
        sawHeader = true
      } else {
        state = applyCommit(state, decodeCommit(value))
      }
      offset += width
    }
    invariant(sawHeader, 'missing_record_header')
    this.state = state
  }

  private async withFileLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.file), { recursive: true })
    let handle
    for (;;) {
      try {
        handle = await open(this.lock, 'wx', 0o600)
        await handle.writeFile(canonicalJson({ pid: process.pid, created: Date.now() }))
        await handle.sync()
        break
      } catch (error) {
        if (!isCode(error, 'EEXIST')) throw error
        await this.clearStaleLock()
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
    try {
      return await operation()
    } finally {
      await handle.close()
      await unlink(this.lock).catch(() => undefined)
    }
  }

  private async clearStaleLock(): Promise<void> {
    try {
      const value = parseJson(await readFile(this.lock, 'utf8'))
      if (isRecord(value) && Number.isSafeInteger(value.pid) && typeof value.pid === 'number') {
        try {
          process.kill(value.pid, 0)
          return
        } catch (error) {
          if (isCode(error, 'ESRCH')) {
            await unlink(this.lock).catch(() => undefined)
            return
          }
          return
        }
      }
    } catch {
      // A live owner may be between exclusive creation and writing its record.
    }
    try {
      const info = await stat(this.lock)
      if (Date.now() - info.mtimeMs > 30_000) await unlink(this.lock).catch(() => undefined)
    } catch (error) {
      if (!isCode(error, 'ENOENT')) throw error
    }
  }
}

function applyCommit(current: StoreState, change: RecordCommit): StoreState {
  const accepted = validateAppend(current.blocks, change.blocks)
  const blocks = new Map(current.blocks)
  for (const block of accepted) blocks.set(block.id, block)

  const refs = new Map(current.refs)
  const appliedRefs = new Set(current.appliedRefs)
  const names = new Set<RefName>()
  for (const id of change.applyRefs) {
    invariant(!appliedRefs.has(id), 'ref_result_already_applied')
    const result = blocks.get(id)
    invariant(result !== undefined, 'missing_ref_result')
    const record = validateRefResult(result, (target) => blocks.get(target))
    invariant(!names.has(record.name), 'duplicate_ref_change')
    names.add(record.name)
    const next = applyRef(refs, record, id)
    refs.clear()
    for (const [name, state] of next) refs.set(name, state)
    appliedRefs.add(id)
  }

  const heads = new Map(current.heads)
  const changedHeads = new Set<HeadName>()
  for (const headChange of change.headChanges) {
    invariant(!changedHeads.has(headChange.name), 'duplicate_head_change')
    changedHeads.add(headChange.name)
    for (const id of headChange.enqueue ?? []) invariant(blocks.has(id), 'dangling_head_input')
    if (headChange.advance !== undefined) invariant(blocks.has(headChange.advance.nextTip), 'dangling_head_tip')
    if (headChange.create !== undefined) invariant(blocks.has(headChange.create.tip), 'dangling_head_tip')
    const prior = heads.get(headChange.name)
    if (prior !== undefined && headChange.advance !== undefined) {
      invariant(firstParentReaches(blocks, headChange.advance.nextTip, headChange.advance.expectedTip), 'head_advance_off_path')
    }
    const next = prior === undefined ? Head.create(headChange) : new Head(prior).apply(headChange)
    heads.set(headChange.name, next)
  }

  return Object.freeze({
    version: current.version + 1,
    blocks,
    refs,
    heads,
    appliedRefs,
  })
}

function encodeCommit(change: RecordCommit): JsonValue {
  return {
    blocks: change.blocks as unknown as JsonValue,
    applyRefs: change.applyRefs,
    headChanges: change.headChanges as unknown as JsonValue,
  }
}

function decodeCommit(value: JsonValue): RecordCommit {
  invariant(isRecord(value), 'invalid_record_commit')
  invariant(Array.isArray(value.blocks) && Array.isArray(value.applyRefs) && Array.isArray(value.headChanges), 'invalid_record_commit')
  return Object.freeze({
    blocks: Object.freeze(value.blocks.map(decodeBlock)),
    applyRefs: Object.freeze(value.applyRefs.map((id) => (invariant(typeof id === 'string', 'invalid_apply_ref'), blockId(id)))),
    headChanges: Object.freeze(value.headChanges.map(decodeHeadChange)),
  })
}

function decodeHeadChange(value: JsonValue): HeadChange {
  invariant(isRecord(value) && typeof value.name === 'string', 'invalid_head_change')
  const result: {
    name: HeadName
    create?: HeadState
    advance?: HeadAdvance
    enqueue?: readonly BlockId[]
    interrupt?: boolean
    close?: boolean
  } = { name: headName(value.name) }
  if (Object.hasOwn(value, 'create')) result.create = decodeHeadState(value.create)
  if (Object.hasOwn(value, 'advance')) {
    invariant(isRecord(value.advance), 'invalid_head_advance')
    invariant(typeof value.advance.expectedTip === 'string' && typeof value.advance.nextTip === 'string', 'invalid_head_advance')
    invariant(typeof value.advance.expectedEpoch === 'number' && typeof value.advance.dequeueCount === 'number', 'invalid_head_advance')
    result.advance = Object.freeze({
      expectedTip: blockId(value.advance.expectedTip),
      expectedEpoch: value.advance.expectedEpoch,
      nextTip: blockId(value.advance.nextTip),
      dequeueCount: value.advance.dequeueCount,
    })
  }
  if (Object.hasOwn(value, 'enqueue')) {
    invariant(Array.isArray(value.enqueue), 'invalid_head_enqueue')
    result.enqueue = Object.freeze(value.enqueue.map((id) => (invariant(typeof id === 'string', 'invalid_head_enqueue'), blockId(id))))
  }
  if (Object.hasOwn(value, 'interrupt')) {
    invariant(value.interrupt === true, 'invalid_head_interrupt')
    result.interrupt = true
  }
  if (Object.hasOwn(value, 'close')) {
    invariant(value.close === true, 'invalid_head_close')
    result.close = true
  }
  return Object.freeze(result)
}

function decodeHeadState(value: unknown): HeadState {
  invariant(isRecord(value), 'invalid_head_state')
  invariant(typeof value.name === 'string' && typeof value.tip === 'string' && typeof value.epoch === 'number', 'invalid_head_state')
  invariant((value.status === 'open' || value.status === 'closed') && Array.isArray(value.inputQueue), 'invalid_head_state')
  return headState({
    name: headName(value.name),
    tip: blockId(value.tip),
    epoch: value.epoch,
    status: value.status,
    inputQueue: value.inputQueue.map((id) => (invariant(typeof id === 'string', 'invalid_head_queue'), blockId(id))),
  })
}

function emptyState(): StoreState {
  return Object.freeze({
    version: 0,
    blocks: new Map<BlockId, Block>(),
    refs: new Map<RefName, RefState>(),
    heads: new Map<HeadName, HeadState>(),
    appliedRefs: new Set<BlockId>(),
  })
}

function isCode(error: unknown, code: string): boolean {
  return error !== null && typeof error === 'object' && 'code' in error && error.code === code
}
