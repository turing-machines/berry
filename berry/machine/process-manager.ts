import { fault } from "../core/fault.ts"
import type { Bytes, BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, PROCESS_TYPE } from "../core/block.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { processIdFor } from "../core/names.ts"
import type { JsonValue } from "../core/json.ts"
import { Head } from "./head.ts"
import { commitWithFenceRetry } from "./fence.ts"
import { ProcessSession } from "./process-session.ts"
import type { SessionDelivery, SessionTerminal } from "./process-session.ts"
import type { Computer, ProcessBridge, ProcessFrame } from "../ports/computer.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"

const processProvenance = { kind: "process", data: null }

export type ProcessManagerParts = Readonly<{
  records: RecordStore
  blobs: BlobStore
  computer: Computer
  /** Composition may supply framing (§11.6); without it, raw events take
   * the opaque blob path. */
  bridge?: () => ProcessBridge
  /** §11.4 stop grace, composition-fixed. */
  graceMs?: number
  /** §7.5: an idle target becomes runnable when delivery lands. */
  wake?: (head: HeadName) => void
}>

/**
 * ProcessManager — the active ProcessId registry and process-record
 * admission (§20). Each process block, its new descriptors and one
 * enqueue on the launching Head commit atomically; FIFO order is
 * observed order (§11.9). A ProcessId becomes unavailable after its
 * exit or lost record and never resolves to another process (§11.1).
 */
export class ProcessManager {
  private readonly parts: ProcessManagerParts
  private readonly sessions = new Map<ProcessId, ProcessSession>()
  private readonly lifetime = new AbortController()

  constructor(parts: ProcessManagerParts) {
    this.parts = parts
  }

  active(id: ProcessId): ProcessSession | undefined {
    return this.sessions.get(id)
  }

  /** §11.1-2: the id is minted before the process starts; an adapter
   * never associates one id with two processes. */
  async launch(head: HeadName, call: BlockId, program: Bytes, args: readonly string[]): Promise<ProcessId> {
    const id = processIdFor(head, call)
    if (this.sessions.has(id)) throw fault("process_duplicate", { process: id })
    const process = await this.parts.computer.exec(id, program, args, this.lifetime.signal)
    const session = new ProcessSession(id, process, this.parts.bridge?.(), (delivery) => this.deliver(head, call, id, delivery))
    this.sessions.set(id, session)
    void session
      .drive()
      .catch(() => undefined)
      .finally(() => this.sessions.delete(id))
    return id
  }

  async write(id: ProcessId, bytes: Bytes, signal: AbortSignal): Promise<number> {
    const session = this.sessions.get(id)
    if (session === undefined) throw fault("process_unknown", { process: id })
    return session.write(bytes, signal)
  }

  /** §15.8: resolves with the terminal kind only after the terminal
   * record and its delivery are durable — only `exit` proves termination. */
  async stop(id: ProcessId): Promise<SessionTerminal> {
    const session = this.sessions.get(id)
    if (session === undefined) throw fault("process_unknown", { process: id })
    return session.stop(this.parts.graceMs ?? 2000)
  }

  /** §11.7/§11.9: one decoded unit becomes one `process` block — text and
   * JSON inline, bytes blob-first with the descriptor committed
   * immediately before the referencing block in the same transaction —
   * enqueued on the launching Head atomically. */
  private async deliver(head: HeadName, call: BlockId, id: ProcessId, delivery: SessionDelivery): Promise<void> {
    const blocks: Block[] = []
    let payload: JsonValue
    if (delivery.kind === "exit") {
      payload = { process: id, event: "exit", code: delivery.code, signal: delivery.signal }
    } else if (delivery.kind === "lost") {
      payload = { process: id, event: "lost" }
    } else {
      const { part, descriptor } = await this.framePart(delivery.frame)
      if (descriptor !== undefined) blocks.push(descriptor)
      payload = { process: id, event: delivery.frame.stream, part }
    }
    const record = BlockClass.create({
      type: PROCESS_TYPE,
      payload,
      provenance: processProvenance,
      parents: [call, ...blocks.map((b) => b.id)],
    })
    blocks.push(record)
    await commitWithFenceRetry(this.parts.records, head, (state) => new Head(state).enqueue([record.id]), blocks)
    this.parts.wake?.(head)
  }

  private async framePart(
    frame: ProcessFrame,
  ): Promise<Readonly<{ part: JsonValue; descriptor?: Block }>> {
    if (frame.part.kind === "text") return { part: { kind: "text", text: frame.part.text } }
    if (frame.part.kind === "json") return { part: { kind: "json", value: frame.part.value } }
    const bytes = frame.part.kind === "file" ? frame.part.bytes : frame.part.bytes
    const mediaType = frame.part.kind === "file" ? frame.part.mediaType : "application/octet-stream" // §11.7: the sink never sniffs
    const blob = await this.parts.blobs.put(bytes) // §5.9: durable before the referencing commit
    const descriptor = BlockClass.create({
      type: BLOB_TYPE,
      payload: { blob, mediaType, size: bytes.byteLength },
      provenance: processProvenance,
      parents: [],
    })
    return { part: { kind: "block", block: descriptor.id }, descriptor }
  }
}
