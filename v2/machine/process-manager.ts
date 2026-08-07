import {
  createBlobBlock,
  createBlobId,
  type Block,
  type BlockId,
  type HeadName,
  type ProcessId,
  type Provenance,
} from '../core/block.ts'
import { json } from '../core/codec.ts'
import { BerryError, invariant } from '../core/fault.ts'
import type { MessagePart } from '../core/message.ts'
import { createProcessBlock, parseProcessId, processId } from '../core/process.ts'
import type { BlobStore } from '../ports/blob-store.ts'
import type { Computer } from '../ports/computer.ts'
import type { ProcessBridge, ProcessFrame } from '../ports/process-bridge.ts'
import type { RecordStore } from '../ports/record-store.ts'
import { ProcessSession, type ProcessSink, type ProcessTerminal } from './process-session.ts'

export type ProcessAudit = Readonly<{
  records: readonly BlockId[]
  outputs: readonly BlockId[]
}>

type ActiveProcess = {
  session: ProcessSession
  persistent: boolean
  records: BlockId[]
  outputs: BlockId[]
  ready: boolean
  release: boolean
}

type ProcessManagerOptions = Readonly<{
  records: RecordStore
  blobs: BlobStore
  computer?: Computer
  bridge?: (process: ProcessId) => ProcessBridge | undefined
  source: Provenance
  graceMs: number
  wake(head: HeadName): void
}>

export class ProcessManager implements ProcessSink {
  private readonly records: RecordStore
  private readonly blobs: BlobStore
  private readonly computer: Computer | undefined
  private readonly bridge: ((process: ProcessId) => ProcessBridge | undefined) | undefined
  private readonly source: Provenance
  private readonly graceMs: number
  private readonly wake: (head: HeadName) => void
  private readonly active = new Map<ProcessId, ActiveProcess>()

  constructor(options: ProcessManagerOptions) {
    this.records = options.records
    this.blobs = options.blobs
    this.computer = options.computer
    this.bridge = options.bridge
    this.source = options.source
    this.graceMs = options.graceMs
    this.wake = options.wake
  }

  has(id: ProcessId): boolean {
    return this.active.get(id)?.session.active === true
  }

  hasPersistent(head: HeadName): boolean {
    return [...this.active.entries()].some(([id, active]) => active.persistent
      && active.session.active
      && parseProcessId(id).head === head)
  }

  async start(
    head: HeadName,
    call: BlockId,
    program: Uint8Array,
    args: readonly string[],
    persistent: boolean,
  ): Promise<ProcessId> {
    invariant(this.computer !== undefined, 'computer_unavailable')
    const id = processId(head, call)
    invariant(!this.active.has(id), 'process_already_active')
    const lifetime = new AbortController()
    const process = await this.computer.exec(id, program, args, lifetime.signal)
    const session = new ProcessSession(id, process, this, this.bridge?.(id), this.graceMs)
    this.active.set(id, {
      session,
      persistent,
      records: [],
      outputs: [],
      ready: false,
      release: false,
    })
    return id
  }

  ready(id: ProcessId): void {
    const active = this.active.get(id)
    if (active !== undefined) active.ready = true
  }

  async write(id: ProcessId, bytes: Uint8Array, signal: AbortSignal): Promise<number> {
    return this.require(id).session.write(bytes, signal)
  }

  async closeInput(id: ProcessId): Promise<void> {
    await this.require(id).session.closeInput()
  }

  async wait(id: ProcessId, signal: AbortSignal): Promise<ProcessTerminal> {
    if (signal.aborted) throw new BerryError('tool_interrupted')
    const session = this.require(id).session
    let rejectAbort: ((reason: BerryError) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject })
    const onAbort = (): void => rejectAbort?.(new BerryError('tool_interrupted'))
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      return await Promise.race([session.settled(), aborted])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  async stop(id: ProcessId): Promise<void> {
    await this.require(id).session.stop()
  }

  async stopHead(head: HeadName): Promise<void> {
    const sessions = [...this.active.entries()]
      .filter(([id]) => parseProcessId(id).head === head)
      .map(([, active]) => active.session)
    await Promise.all(sessions.map((session) => session.stop().catch(() => undefined)))
  }

  audit(id: ProcessId): ProcessAudit {
    const active = this.require(id)
    return Object.freeze({
      records: Object.freeze([...active.records]),
      outputs: Object.freeze([...active.outputs]),
    })
  }

  release(id: ProcessId): void {
    const active = this.active.get(id)
    if (active === undefined) return
    active.release = true
    if (!active.session.active) this.active.delete(id)
  }

  async frame(id: ProcessId, frame: ProcessFrame): Promise<void> {
    const active = this.require(id)
    const prepared = await this.framePart(frame)
    const record = createProcessBlock({ process: id, event: frame.stream, part: prepared.part }, this.source)
    await this.commit(active, record, prepared.blocks)
    active.outputs.push(prepared.blocks[0]?.id ?? record.id)
  }

  async terminal(id: ProcessId, event: ProcessTerminal): Promise<void> {
    const active = this.require(id)
    const record = createProcessBlock(event.kind === 'lost'
      ? { process: id, event: 'lost' }
      : { process: id, event: 'exit', code: event.code, signal: event.signal }, this.source)
    await this.commit(active, record)
    active.outputs.push(record.id)
    if (active.persistent || active.release) this.active.delete(id)
  }

  private require(id: ProcessId): ActiveProcess {
    const active = this.active.get(id)
    invariant(active !== undefined, 'process_unavailable')
    return active
  }

  private async framePart(frame: ProcessFrame): Promise<Readonly<{ part: MessagePart; blocks: readonly Block[] }>> {
    if (frame.part.kind === 'text') {
      return Object.freeze({ part: Object.freeze({ kind: 'text', text: frame.part.text }), blocks: [] })
    }
    if (frame.part.kind === 'json') {
      return Object.freeze({ part: Object.freeze({ kind: 'json', value: json(frame.part.value) }), blocks: [] })
    }
    const id = await this.blobs.put(frame.part.bytes)
    invariant(createBlobId(frame.part.bytes) === id, 'blob_id_mismatch')
    const descriptor = createBlobBlock(id, 'application/octet-stream', frame.part.bytes.byteLength, this.source)
    return Object.freeze({ part: Object.freeze({ kind: 'block', block: descriptor.id }), blocks: [descriptor] })
  }

  private async commit(active: ActiveProcess, record: Block, descriptors: readonly Block[] = []): Promise<void> {
    const source = parseProcessId((record.payload as { process: ProcessId }).process)
    await this.records.commit({
      blocks: [...descriptors, record],
      applyRefs: [],
      headChanges: active.persistent ? [{ name: source.head, enqueue: [record.id] }] : [],
    })
    active.records.push(record.id)
    if (active.persistent && active.ready) this.wake(source.head)
  }
}
