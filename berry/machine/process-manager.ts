import { fault, isFault } from "../core/fault.ts"
import type { Bytes, BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, PROCESS_TYPE } from "../core/block.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFor } from "../core/names.ts"
import type { JsonValue } from "../core/json.ts"
import { Head } from "./head.ts"
import { commitWithFenceRetry } from "./fence.ts"
import { ProcessSession } from "./process-session.ts"
import type { SessionDelivery, SessionTerminal } from "./process-session.ts"
import type { Computer, Process, ProcessBridge, ProcessFrame } from "../ports/computer.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"

const processProvenance = { kind: "process", data: null }

export type ProcessManagerParts = Readonly<{
  records: RecordStore
  blobs: BlobStore
  computer: Computer
  /** Composition may supply framing (§11.6); the launch boundary selects
   * the kind (§11.7) — `file` for a files/tree-framed launch, `line`
   * otherwise. Without a bridge, raw events take the opaque blob path. */
  bridge?: (kind: "line" | "file") => ProcessBridge
  /** §11.4 stop grace, composition-fixed. */
  graceMs?: number
  /** §7.5: an idle target becomes runnable when delivery lands. */
  wake?: (head: HeadName) => void
  /** §18.3: the `machine.process` channel — launch, detach, exit;
   * unwired says nothing. */
  log?: Log
  /** §11.16/§18.2: the composition redactor at the record plane — a
   * frame carrying a secret value lands as an evidence mark, never the
   * bytes; unwired, frames land verbatim. */
  redact?: Redactor
}>

/** §11.7: byte artifacts wear the media type their launch boundary
 * declared — `stream` selects the process stream bearing the typed
 * bytes; `framing` selects file units that name their own path and
 * type; the sink never sniffs. */
export type LaunchBoundary = Readonly<{ stream: "stdout" | "stderr"; mediaType?: string; framing?: "files" | "tree" }>

/** One collected delivery of a bounded run (§11.11): `part` is what the
 * frame contributes to the result parts — the process block for text and
 * JSON, the blob descriptor for bytes and files, nothing for terminals;
 * `path` is the file unit's own name (§11.7); `parents` are the ordered
 * ids this unit adds (descriptor before its record). */
export type BoundedUnit = Readonly<{
  part: BlockId | undefined
  path?: string
  parents: readonly BlockId[]
}>

export type BoundedExit =
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ kind: "lost" }>

/**
 * A Computer-backed call is a wait, not a leash (§11.12): the run
 * collects bounded ordered process blocks with no Head change, and
 * `detach()` flips the same session and drain to persistent per-frame
 * delivery — nothing is killed and nothing hangs.
 */
export type BoundedRun = Readonly<{
  id: ProcessId
  write(bytes: Bytes, signal: AbortSignal): Promise<number>
  closeStdin(): Promise<void>
  /** Resolves only after the terminal record is durable (§15.8). */
  terminal: Promise<BoundedExit>
  detach(): void
  collected(): readonly BoundedUnit[]
}>

/**
 * ProcessManager — the active ProcessId registry and process-record
 * admission (§20). Every launch shares one record shape, one blob-first
 * law and one drain; only the sink differs: persistent delivery commits
 * each process block with its enqueue on the launching Head atomically
 * (FIFO order is observed order, §11.9), a bounded run commits the same
 * blocks with no Head change and collects them (§11.11). A ProcessId
 * becomes unavailable after its terminal record and never resolves to
 * another process (§11.1).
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

  /** §6.7: a Head owning an active persistent ProcessSession cannot
   * close — the ephemeral registry is the one lookup (§20). */
  hasActiveFor(head: HeadName): boolean {
    for (const id of this.sessions.keys()) {
      if (decodeProcessId(id).head === head) return true
    }
    return false
  }

  /** §11.13: restart performs no reattachment — an unrecoverable active
   * session receives one terminal `lost` record through the same
   * admission and delivery as every other process record. */
  async markLost(id: ProcessId): Promise<void> {
    const decoded = decodeProcessId(id)
    await this.deliver(decoded.head, decoded.call, id, { kind: "lost" })
  }

  /** §11.1-2: the id is minted before the process starts; an adapter
   * never associates one id with two processes. */
  async launch(head: HeadName, call: BlockId, program: Bytes, args: readonly string[]): Promise<ProcessId> {
    const id = processIdFor(head, call)
    const process = await this.spawn(id, program, args)
    this.open(id, process, "line", (delivery) => this.deliver(head, call, id, delivery))
    return id
  }

  /** §11.11-12: the bounded sink collects until `detach()` — flipped
   * between deliveries, so no frame is lost or delivered twice; the same
   * registry entry keeps `sys_stop` able to end a detached daemon. */
  async launchBounded(
    head: HeadName,
    call: BlockId,
    program: Bytes,
    boundary?: LaunchBoundary,
  ): Promise<BoundedRun> {
    const id = processIdFor(head, call)
    const process = await this.spawn(id, program, [])
    let detached = false
    const units: BoundedUnit[] = []
    let resolveTerminal!: (exit: BoundedExit) => void
    const terminal = new Promise<BoundedExit>((resolve) => {
      resolveTerminal = resolve
    })
    const session = this.open(id, process, boundary?.framing === undefined ? "line" : "file", async (delivery) => {
      if (detached) {
        await this.deliver(head, call, id, delivery)
        return
      }
      const made = await this.recordFor(call, id, delivery, boundary)
      await this.parts.records.commit({ blocks: made.blocks, applyRefs: [], headChanges: [] })
      units.push({ part: made.part, ...(made.path === undefined ? {} : { path: made.path }), parents: made.blocks.map((b) => b.id) })
      if (delivery.kind === "exit") resolveTerminal({ kind: "exit", code: delivery.code, signal: delivery.signal })
      if (delivery.kind === "lost") resolveTerminal({ kind: "lost" })
    })
    return {
      id,
      write: (bytes, signal) => session.write(bytes, signal),
      closeStdin: () => session.closeStdin(),
      terminal,
      detach: () => {
        detached = true
        this.logPort().info("detach", { process: id })
      },
      collected: () => [...units],
    }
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

  /** §18.3 shutdown: the lifetime signal ends every child the Computer
   * spawned under it; sessions drain their exits through the usual door. */
  shutdown(): void {
    this.lifetime.abort()
  }

  private async spawn(id: ProcessId, program: Bytes, args: readonly string[]): Promise<Process> {
    if (this.sessions.has(id)) throw fault("process_duplicate", { process: id })
    const process = await this.parts.computer.spawn(id, program, args, this.lifetime.signal)
    this.logPort().info("launch", { process: id, bytes: program.byteLength })
    return process
  }

  private open(id: ProcessId, process: Process, kind: "line" | "file", sink: (delivery: SessionDelivery) => Promise<void>): ProcessSession {
    const session = new ProcessSession(id, process, this.parts.bridge?.(kind), sink)
    this.sessions.set(id, session)
    void session
      .drive()
      .catch(() => undefined)
      .finally(() => this.sessions.delete(id))
    return session
  }

  /** §11.7/§11.9: one decoded unit becomes one `process` block — text and
   * JSON inline, bytes blob-first with the descriptor committed
   * immediately before the referencing block in the same transaction —
   * enqueued on the launching Head atomically. */
  private async deliver(head: HeadName, call: BlockId, id: ProcessId, delivery: SessionDelivery): Promise<void> {
    const made = await this.recordFor(call, id, delivery)
    try {
      await commitWithFenceRetry(this.parts.records, head, (state) => new Head(state).enqueue([made.record.id]), made.blocks)
    } catch (error) {
      if (isFault(error) && (error.fault.code === "head_closed" || error.fault.code === "head_unknown")) {
        // §6.7/§14.12: the owner closed under the session — the record
        // still lands as unattached evidence parented to its call, and
        // the orphaned process is asked to stop; nothing is silently
        // dropped and nothing delivers to a closed queue.
        await this.parts.records.commit({ blocks: made.blocks, applyRefs: [], headChanges: [] })
        this.logPort().warn("delivery to closed head", { process: id, head })
        if (delivery.kind === "frame") void this.sessions.get(id)?.stop(this.parts.graceMs ?? 2000)
        return
      }
      throw error
    }
    if (delivery.kind === "exit") this.logPort().info("exit", { process: id, code: delivery.code, signal: delivery.signal })
    if (delivery.kind === "lost") this.logPort().warn("lost", { process: id })
    this.parts.wake?.(head)
  }

  private logPort(): Log {
    return this.parts.log ?? SILENT
  }

  private redactText(text: string): string {
    const redact = this.parts.redact
    return redact === undefined || redact.empty ? text : redact.text(text)
  }

  /** The one process-record admission (§20): payload shape, blob-first
   * descriptor order and parenthood are identical for every sink. */
  private async recordFor(
    call: BlockId,
    id: ProcessId,
    delivery: SessionDelivery,
    boundary?: LaunchBoundary,
  ): Promise<Readonly<{ blocks: readonly Block[]; record: Block; part?: BlockId; path?: string }>> {
    const blocks: Block[] = []
    let payload: JsonValue
    let part: BlockId | undefined
    let path: string | undefined
    if (delivery.kind === "exit") {
      payload = { process: id, event: "exit", code: delivery.code, signal: delivery.signal }
    } else if (delivery.kind === "lost") {
      payload = { process: id, event: "lost" }
    } else {
      const framed = await this.framePart(delivery.frame, boundary)
      if (framed.descriptor !== undefined) {
        blocks.push(framed.descriptor)
        part = framed.descriptor.id // §11.11: byte frames stand as blob descriptors directly
      }
      if (delivery.frame.part.kind === "file") path = delivery.frame.part.path // §11.7: the unit names its own path
      payload = { process: id, event: delivery.frame.stream, part: framed.part, ...(path === undefined ? {} : { path }) }
    }
    const record = BlockClass.create({
      type: PROCESS_TYPE,
      payload,
      provenance: processProvenance,
      parents: [call, ...blocks.map((b) => b.id)],
    })
    blocks.push(record)
    if (part === undefined && delivery.kind === "frame") part = record.id // §11.11: text and JSON contribute their process blocks
    return { blocks, record, ...(part === undefined ? {} : { part }), ...(path === undefined ? {} : { path }) }
  }

  private async framePart(
    frame: ProcessFrame,
    boundary?: LaunchBoundary,
  ): Promise<Readonly<{ part: JsonValue; descriptor?: Block }>> {
    // §11.16 at the one record door: an environment secret's value is
    // never a block — text, JSON and bytes each pass the composition
    // redactor, and the evidence mark says exactly what flowed. A live
    // machine printed `env` and its search key became immutable.
    if (frame.part.kind === "text") return { part: { kind: "text", text: this.redactText(frame.part.text) } }
    if (frame.part.kind === "json") return { part: { kind: "json", value: redactJson(this.parts.redact, frame.part.value) } }
    const bytes = this.parts.redact === undefined || this.parts.redact.empty ? frame.part.bytes : this.parts.redact.bytes(frame.part.bytes)
    const declared = boundary !== undefined && frame.stream === boundary.stream ? boundary.mediaType : undefined
    const mediaType = frame.part.kind === "file" ? frame.part.mediaType : (declared ?? "application/octet-stream") // §11.7: the sink never sniffs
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
