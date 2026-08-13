import { fault, isFault } from "../core/fault.ts"
import type { Bytes, BlockId } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, PROCESS_TYPE, processProvenance } from "../core/block.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFor } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { JsonValue } from "../core/json.ts"
import { Head } from "./head.ts"
import { commitWithFenceRetry } from "./fence.ts"
import { ProcessSession } from "./process-session.ts"
import type { SessionDelivery, SessionTerminal } from "./process-session.ts"
import type { Computer, Process, ProcessBridge, ProcessFrame, Program, ProgramHome } from "../ports/computer.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"

const utf8 = new TextEncoder()

/** §11.7: the hard room under the codec's block bound — the headroom
 * covers the record envelope around the part; no inline part may cross
 * it whatever composition says. */
const INLINE_FRAME_HEADROOM_BYTES = 8 * 1024
const MAX_INLINE_FRAME_BYTES = CODEC.maxEncodedBlockBytes - INLINE_FRAME_HEADROOM_BYTES

/** §11.7: the default inline ceiling — inline text is context material,
 * larger text is bytes and goes blob-first, where content addressing
 * collapses identical output into one blob across records (§17 Priors 5
 * at the byte plane: a failing program re-run four times flooded a live
 * record with four inline copies of one 39 KB error page). */
export const DEFAULT_INLINE_FRAME_BYTES = 8 * 1024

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
  /** §11.5: the launch watch, composition-fixed — the spawn ack settles
   * only after this window or the terminal, whichever is first, so a
   * launch death lands its exit and output before the call settles. */
  launchWindowMs?: number
  /** §11.7: the composition inline ceiling for text and JSON frames;
   * absent, the default holds — the codec block bound stays the hard
   * cap either way. */
  inlineFrameBytes?: number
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
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null; lingering?: true }>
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
  /** §11.12: resolves only after any in-flight sink delivery settled —
   * the flip serializes with the sink, so a frame is either in the
   * collected snapshot or delivered, never neither. */
  detach(): Promise<void>
  collected(): readonly BoundedUnit[]
}>

/** §11.1: an id no active session answers — minted here, matched by
 * the stdin and stop systools. */
export const PROCESS_UNKNOWN = "process_unknown"

/** §10.9: one live registry entry as every surface states it — the id
 * and the program's own face. Two ids differing only in a hash tail are
 * indistinguishable to a reader; the face (a `#!` program's first line,
 * a binary's media type) is what tells LIVE processes apart. */
export type LiveProcess = Readonly<{ process: ProcessId; face: string }>

/** The face derives from the program itself, one way for every launch:
 * decodable bytes show their first line — and past a bare shebang the
 * first non-empty line after it, because `#!/bin/sh` alone tells two
 * wrapper daemons apart exactly as badly as a hash tail; binaries show
 * their declared type. */
const faceOf = (program: Program): string => {
  try {
    const lines = new TextDecoder("utf-8", { fatal: true }).decode(program.bytes).split("\n")
    const first = (lines[0] ?? "").trim()
    const body = first.startsWith("#!") ? (lines.slice(1).find((line) => line.trim() !== "")?.trim() ?? "") : ""
    return [first, body].filter((line) => line !== "").join(" ").slice(0, 80)
  } catch {
    return program.mediaType ?? "binary program"
  }
}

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
  /** §10.9: the face rides beside the session for the registry's whole
   * life — set at open, gone with the session's cleanup. */
  private readonly faces = new Map<ProcessId, string>()
  /** §11.13: only a persistent launch suspends and revives — a bounded
   * tool run's stdin is already consumed, so its shutdown death stays an
   * ordinary terminal. */
  private readonly persistent = new Set<ProcessId>()
  private readonly lifetime = new AbortController()

  constructor(parts: ProcessManagerParts) {
    this.parts = parts
  }

  active(id: ProcessId): ProcessSession | undefined {
    return this.sessions.get(id)
  }

  /** §10.9: a head's live processes are invisible state, so the ONE
   * lookup feeds both laws — the §6.7 close refusal and the PROCESSES
   * context region (a live model spawned a second server onto its first
   * one's port and mended EADDRINUSE with a bash kill -9, because
   * nothing showed it its own server was still alive). Each entry
   * carries the program's face: two live daemons of one program read as
   * two instances, never as one id echoing. */
  liveFor(head: HeadName): readonly LiveProcess[] {
    return [...this.sessions.keys()]
      .filter((id) => decodeProcessId(id).head === head)
      .map((id) => ({ process: id, face: this.faces.get(id) ?? "" }))
  }

  /** §6.7: a Head owning an active persistent ProcessSession cannot
   * close — the ephemeral registry is the one lookup (§20). */
  hasActiveFor(head: HeadName): boolean {
    return this.liveFor(head).length > 0
  }

  /** §11.13: restart performs no reattachment — an unrecoverable active
   * session receives one terminal `lost` record through the same
   * admission and delivery as every other process record. */
  async markLost(id: ProcessId): Promise<void> {
    const decoded = decodeProcessId(id)
    await this.deliver(decoded.head, decoded.call, id, { kind: "lost" })
  }

  /** §11.1-2: the id is minted before the process starts; an adapter
   * never associates one id with two processes. §11.5: alive is a fact,
   * not a hope — the ack waits out the launch watch, so a program that
   * dies at launch has its exit and output durable and enqueued before
   * the call settles: the same view that says ok shows the death. A live
   * machine narrated "успешно запущен" over a corpse in the gap. */
  async launch(head: HeadName, call: BlockId, program: Program, args: readonly string[]): Promise<ProcessId> {
    const id = processIdFor(head, call)
    const process = await this.spawn(id, program, args, "bench") // §11.3: a spawned program is the model's, on the model's bench
    this.persistent.add(id)
    const session = this.open(id, process, "line", faceOf(program), (delivery) => this.deliver(head, call, id, delivery))
    const window = this.parts.launchWindowMs ?? 0
    if (window > 0) await session.terminalWithin(window)
    return id
  }

  /** §11.11-12: the bounded sink collects until `detach()` — flipped
   * between deliveries, so no frame is lost or delivered twice; the same
   * registry entry keeps `sys_stop` able to end a detached daemon. */
  async launchBounded(
    head: HeadName,
    call: BlockId,
    program: Program,
    boundary?: LaunchBoundary,
    face?: string,
  ): Promise<BoundedRun> {
    const id = processIdFor(head, call)
    const process = await this.spawn(id, program, [], "isolated") // §11.3: a tool body is the machine's hands
    let detached = false
    let inFlight: Promise<void> = Promise.resolve()
    const units: BoundedUnit[] = []
    let resolveTerminal!: (exit: BoundedExit) => void
    const terminal = new Promise<BoundedExit>((resolve) => {
      resolveTerminal = resolve
    })
    const sink = async (delivery: SessionDelivery): Promise<void> => {
      if (detached) {
        await this.deliver(head, call, id, delivery)
        return
      }
      const made = await this.recordFor(call, id, delivery, boundary)
      await this.parts.records.commit({ blocks: made.blocks, headChanges: [] })
      units.push({ part: made.part, ...(made.path === undefined ? {} : { path: made.path }), parents: made.blocks.map((b) => b.id) })
      if (delivery.kind === "exit") {
        // §11.12: the group-liveness fact rides the terminal — a shell
        // that died leaving backgrounded children alive must not settle
        // a silent ok over escapees.
        resolveTerminal({
          kind: "exit",
          code: delivery.code,
          signal: delivery.signal,
          ...(process.lingers?.() === true ? { lingering: true } : {}),
        })
      }
      if (delivery.kind === "lost") resolveTerminal({ kind: "lost" })
    }
    // §10.9: every bounded run of one tool shares the tool body, so the
    // body's face tells detached runs apart exactly as badly as a hash
    // tail — a live line leaked three identical-faced pollers. The CALL
    // is the telling face; the body only when the caller states none.
    const session = this.open(id, process, boundary?.framing === undefined ? "line" : "file", (face ?? "").slice(0, 80) || faceOf(program), (delivery) => {
      const settled = sink(delivery)
      inFlight = settled.catch(() => undefined)
      return settled
    })
    return {
      id,
      write: (bytes, signal) => session.write(bytes, signal),
      closeStdin: () => session.closeStdin(),
      terminal,
      // §11.12: the flip serializes with the sink — a unit mid-commit at
      // the budget wall finishes into the collected snapshot; every unit
      // arriving after the flip takes the persistent delivery path.
      detach: async () => {
        detached = true
        await inFlight
        this.logPort().info("detach", { process: id })
      },
      collected: () => [...units],
    }
  }

  async write(id: ProcessId, bytes: Bytes, signal: AbortSignal): Promise<number> {
    const session = this.sessions.get(id)
    if (session === undefined) throw this.unknownProcess(id)
    return session.write(bytes, signal)
  }

  /** §17 Priors 3: the refusal answers from the machine's own knowledge
   * — a dead id is not a dead end. A live model stopped a bridge that
   * had already exited and read a bare `{process}` back; the register
   * one lookup away knew everything worth saying. */
  private unknownProcess(id: ProcessId): unknown {
    const live = (() => {
      try {
        return this.liveFor(decodeProcessId(id).head)
      } catch {
        return []
      }
    })()
    return fault(PROCESS_UNKNOWN, {
      process: id,
      live: live as unknown as JsonValue,
      mend: "no LIVE process answers this id — it already ended (its exit record stands on the line) or never launched; `live` lists this head's running processes, the same register PROCESSES states each pass",
    })
  }

  /** §15.6: the declared end — idempotent; a session already gone means
   * the pipe is already closed by death, which is not an error. */
  async closeStdin(id: ProcessId): Promise<void> {
    await this.sessions.get(id)?.closeStdin()
  }

  /** §15.8: resolves with the terminal kind only after the terminal
   * record and its delivery are durable — only `exit` proves termination. */
  async stop(id: ProcessId): Promise<SessionTerminal> {
    const session = this.sessions.get(id)
    if (session === undefined) throw this.unknownProcess(id)
    return session.stop(this.parts.graceMs ?? 2000)
  }

  /** §18.3/§11.13 shutdown: every live session SUSPENDS — the drain
   * records `suspended` (a pause, not a death) durably before the
   * machine exits, and the next boot revives the program from the
   * record; the lifetime signal then sweeps anything that ignored the
   * polite sequence. Awaited by composition: an unawaited exit raced
   * the drains and left nondeterministic terminals on a live machine. */
  async shutdown(): Promise<void> {
    const suspending = [...this.sessions.entries()].filter(([id]) => this.persistent.has(id))
    await Promise.all(suspending.map(([, session]) => session.suspend(this.parts.graceMs ?? 2000)))
    this.lifetime.abort()
  }

  private async spawn(id: ProcessId, program: Program, args: readonly string[], home: ProgramHome): Promise<Process> {
    if (this.sessions.has(id)) throw fault("process_duplicate", { process: id })
    const process = await this.parts.computer.spawn(id, program, args, this.lifetime.signal, home)
    this.logPort().info("launch", { process: id, bytes: program.bytes.byteLength })
    return process
  }

  private open(id: ProcessId, process: Process, kind: "line" | "file", face: string, sink: (delivery: SessionDelivery) => Promise<void>): ProcessSession {
    const session = new ProcessSession(id, process, this.parts.bridge?.(kind), sink)
    this.sessions.set(id, session)
    this.faces.set(id, face)
    void session
      .drive()
      .catch(() => undefined)
      .finally(() => {
        this.sessions.delete(id)
        this.faces.delete(id)
        this.persistent.delete(id)
      })
    return session
  }

  /** §11.7/§11.9: one decoded unit becomes one `process` block — text and
   * JSON inline, bytes blob-first with the descriptor committed
   * immediately before the referencing block in the same transaction —
   * enqueued on the launching Head atomically. */
  private async deliver(head: HeadName, call: BlockId, id: ProcessId, delivery: SessionDelivery): Promise<void> {
    const made = await this.recordFor(call, id, delivery)
    try {
      // §11.9: the fence retry is unbounded — an enqueue conflict is
      // congestion, not uncertainty; the manager's lifetime signal cuts it.
      await commitWithFenceRetry(this.parts.records, head, (state) => new Head(state).enqueue([made.record.id]), made.blocks, this.lifetime.signal)
    } catch (error) {
      if (isFault(error) && (error.fault.code === HEAD_CLOSED || error.fault.code === HEAD_UNKNOWN)) {
        // §6.7/§14.12: the owner closed under the session — the record
        // still lands as unattached evidence parented to its call, and
        // the orphaned process is asked to stop; nothing is silently
        // dropped and nothing delivers to a closed queue.
        await this.parts.records.commit({ blocks: made.blocks, headChanges: [] })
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
    } else if (delivery.kind === "suspended") {
      payload = { process: id, event: "suspended" } // §11.13: a pause, revived at boot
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
    // §11.7: inline text is context material; text over the composition
    // ceiling is bytes — blob-first, so identical output collapses into
    // one blob across records instead of re-recording inline, and no
    // frame ever dies at the block bound and marks a live session lost.
    const ceiling = Math.min(this.parts.inlineFrameBytes ?? DEFAULT_INLINE_FRAME_BYTES, MAX_INLINE_FRAME_BYTES)
    if (frame.part.kind === "text") {
      const text = this.redactText(frame.part.text)
      const part: JsonValue = { kind: "text", text }
      if (CODEC.bytes(part).byteLength <= ceiling) return { part }
      return this.blobPart(utf8.encode(text), "text/plain")
    }
    if (frame.part.kind === "json") {
      const value = redactJson(this.parts.redact, frame.part.value)
      const part: JsonValue = { kind: "json", value }
      if (CODEC.bytes(part).byteLength <= ceiling) return { part }
      return this.blobPart(CODEC.bytes(value), "application/json")
    }
    const bytes = this.parts.redact === undefined || this.parts.redact.empty ? frame.part.bytes : this.parts.redact.bytes(frame.part.bytes)
    const declared = boundary !== undefined && frame.stream === boundary.stream ? boundary.mediaType : undefined
    const mediaType = frame.part.kind === "file" ? frame.part.mediaType : (declared ?? "application/octet-stream") // §11.7: the sink never sniffs
    return this.blobPart(bytes, mediaType)
  }

  /** §11.7/§5.9: the one blob-first path — bytes durable before the
   * referencing commit, the descriptor immediately before its record. */
  private async blobPart(bytes: Bytes, mediaType: string): Promise<Readonly<{ part: JsonValue; descriptor: Block }>> {
    const blob = await this.parts.blobs.put(bytes)
    const descriptor = BlockClass.create({
      type: BLOB_TYPE,
      payload: { blob, mediaType, size: bytes.byteLength },
      provenance: processProvenance,
      parents: [],
    })
    return { part: { kind: "block", block: descriptor.id }, descriptor }
  }
}
