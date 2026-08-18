import { fault, isFault } from "../core/fault.ts"
import type { Bytes, BlockId } from "../core/codec.ts"
import { CODEC } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { Block as BlockClass, BLOB_TYPE, PROCESS_TYPE, processProvenance } from "../core/block.ts"
import type { HeadName, ProcessId } from "../core/names.ts"
import { decodeProcessId, processIdFor } from "../core/names.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { Head } from "./head.ts"
import { commitWithFenceRetry } from "./fence.ts"
import { ProcessSession } from "./process-session.ts"
import type { SessionDelivery, SessionTerminal } from "./process-session.ts"
import { readCastContent } from "./display/cast.ts"
import type { CastRegister } from "./display/cast.ts"
import type { AttachFacts, AttachRegister } from "./display/attach.ts"
import type { SpawnViewAsk } from "../core/process.ts"
import type { Computer, Process, ProcessBridge, ProcessFrame, Program, ProgramHome } from "../ports/computer.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"
import { utf8, utf8Strict } from "../core/codec.ts"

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

/** §11.4: the stop sequence's grace before escalation — the one home of
 * the number; composition names it, tests may override. */
export const DEFAULT_GRACE_MS = 2000

/** §11.13: a REVIVED session is the machine re-establishing standing
 * state, not news — its deliveries enqueue WITHOUT waking the model
 * until the head's NEXT pass (whatever wakes it) delivers them; from
 * that pass on the session is a live voice again. No clock: a fixed
 * window died on its first live contact — a revived gateway's cold
 * `npx` start outlived it and its late ready line woke the model into
 * narrating a restart at the user unprompted. */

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
  /** §11.17: origins the composition reserved for its own trusted
   * pages — a live-view declaration naming one refuses. Only
   * composition knows its listeners. */
  reservedViewOrigins?: readonly string[]
  /** §12: the cast register — a `{"view": {"cast": ...}}` declaration
   * opens a machine-hosted relay session here; unwired, cast-road
   * declarations refuse stating it. */
  casts?: CastRegister
  /** §12: the attach register — a spawn's `view: { transport: "attach" }`
   * ask provisions a client-hosted byte-relay session here (THE ONE
   * entrance to the attach road); unwired, such spawns refuse
   * stating it. */
  attaches?: AttachRegister
  /** §12.8: the machine's own door address for capability HANDOVER —
   * composition states it (the same address it seals into BERRY_URL),
   * and attach provisioning builds the drive wire and guard URLs from
   * it. Absent, attach-view spawns refuse stating it. */
  doorUrl?: string
  /** §11.17: the live register moved for this head — a view published,
   * withdrawn or died with its process. One invalidation, no payload:
   * subscribers re-read the /processes door. */
  viewChanged?: (head: HeadName) => void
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
  /** Redacted inline frame value for bounded protocol classification.
   * Ephemeral: the durable copy is the process record named by `part`. */
  output?: JsonValue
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

/** §12.12: the road-specific evidence riding every view projection —
 * ONE snapshot per live view feeds the MMI region, /processes and the
 * glass, so no layer can say more than the registers prove: on attach
 * the reserved offer, the admitted host and the driver's presence; on
 * cast whether anybody's glass holds the frame stream open. Embed
 * carries nothing — the machine has no presence road there, and an
 * absent fact is honest where a synthesized one is a claim. */
export type ViewFacts = Readonly<{ attach?: AttachFacts; cast?: Readonly<{ watching: boolean }> }>

/** §10.9: one live registry entry as every reader states it — the id
 * and the program's own face. Two ids differing only in a hash tail are
 * indistinguishable to a reader; the face (a `#!` program's first line,
 * a binary's media type) is what tells LIVE processes apart. §11.17:
 * the model-facing entry states a published view's TITLE, raise fact
 * and evidence, never the address — the address is a capability the
 * live registry alone holds. */
export type LiveProcess = Readonly<{ process: ProcessId; face: string; view?: Readonly<{ title: string; raise: boolean; transport: ViewTransport }> & ViewFacts }>

/** §12.8: the road a view reaches the glass by — stated on the live
 * entry, never inferred from the address's shape (inference is
 * sniffing): `embed` and `cast` are pages the glass frames; `attach`
 * is a wire the glass CONNECTS and hosts. */
export type ViewTransport = "embed" | "cast" | "attach"

/** §11.17: one published live view as the registry holds it — the raw
 * address included, served only to the glass through the /processes
 * door, never composed into a pass and never a block. */
export type LiveView = Readonly<{ process: ProcessId; url: string; title: string; raise: boolean; transport: ViewTransport }> & ViewFacts

/** §11.17: what the immutable record keeps in an ACCEPTED declaration's
 * place — a non-actionable marker, because an address pinned once could
 * never be revoked and would ride every closure export. */
export const VIEW_ADDRESS_MARKER = "[live view address — held only by the live registry]"

/** §11.17: a stdout line that IS a view declaration — one JSON object
 * with the single key `view`: an object publishes, null withdraws.
 * Anything else is ordinary output. */
const readViewDeclaration = (line: string): Readonly<{ declared: JsonValue }> | undefined => {
  const lead = line.trimStart()
  if (!lead.startsWith("{")) return undefined
  let value: JsonValue
  try {
    value = JSON.parse(line) as JsonValue
  } catch {
    return undefined
  }
  if (!isJsonObject(value)) return undefined
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== "view") return undefined
  return { declared: value["view"] as JsonValue }
}

/** §12: what the immutable record keeps in an ACCEPTED cast-road
 * declaration's place — the feed token is the program's capability to
 * feed its view, held by the live register alone. */
export const CAST_FEED_MARKER = "[cast feed token — held only by the live registry]"

/** The face derives from the program itself, one way for every launch:
 * decodable bytes show their first line — and past a bare shebang the
 * first non-empty line after it, because `#!/bin/sh` alone tells two
 * wrapper daemons apart exactly as badly as a hash tail; binaries show
 * their declared type. */
const faceOf = (program: Program): string => {
  try {
    const lines = utf8Strict.decode(program.bytes).split("\n")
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
  /** §11.17: the published live views — a field of the ONE live-process
   * registry (set with the session, gone with its cleanup), never a
   * second truth. The raw address lives here and only here. */
  private readonly views = new Map<ProcessId, Readonly<{ url: string; title: string; raise: boolean; transport: ViewTransport }>>()
  private readonly lifetime = new AbortController()

  constructor(parts: ProcessManagerParts) {
    this.parts = parts
    this.records = parts.records
  }

  /** §10.6 totality: the Machine rebinds the manager's writes to its
   * own ANNOUNCING store at construction — a process frame's enqueue
   * then announces itself like every out-of-settlement write (a frame
   * once landed on a head's queue silently and no mirror learned of it
   * until an unrelated notice happened by). */
  private records: RecordStore
  rebindRecords(records: RecordStore): void {
    this.records = records
  }

  active(id: ProcessId): ProcessSession | undefined {
    return this.sessions.get(id)
  }

  /** §10.9: a head's live processes are invisible state, so the ONE
   * lookup feeds both laws — the §6.7 close refusal and the PROCESSES
   * context region (a live model spawned a second server onto its first
   * one's port and fixed EADDRINUSE with a bash kill -9, because
   * nothing showed it its own server was still alive). Each entry
   * carries the program's face: two live daemons of one program read as
   * two instances, never as one id echoing. */
  /** §12.12: the ONE evidence snapshot per live view — derived from
   * the registers the wires mutate, at the moment of asking, so the
   * MMI region, /processes and the glass can never disagree (the
   * door once ran its own host lookup while the glass dropped the
   * host field, and a fallback window read as dock success). */
  private viewFactsFor(id: ProcessId, transport: ViewTransport): ViewFacts {
    if (transport === "attach") {
      const facts = this.parts.attaches?.sessionOf(id)?.facts()
      return facts === undefined ? {} : { attach: facts }
    }
    if (transport === "cast") {
      const session = this.parts.casts?.sessionOf(id)
      return session === undefined ? {} : { cast: { watching: session.watching() } }
    }
    return {}
  }

  liveFor(head: HeadName): readonly LiveProcess[] {
    return [...this.sessions.keys()]
      .filter((id) => decodeProcessId(id).head === head)
      .map((id) => {
        const view = this.views.get(id)
        return {
          process: id,
          face: this.faces.get(id) ?? "",
          ...(view === undefined ? {} : { view: { title: view.title, raise: view.raise, transport: view.transport, ...this.viewFactsFor(id, view.transport) } }),
        }
      })
  }

  /** §11.17: the glass's road to a published view — the registry's raw
   * address, served through the /processes door for exactly the
   * process's lifetime; the model-facing region above never carries it. */
  liveViewsFor(head: HeadName): readonly LiveView[] {
    return [...this.views.entries()]
      .filter(([id]) => decodeProcessId(id).head === head && this.sessions.has(id))
      .map(([id, view]) => ({ process: id, ...view, ...this.viewFactsFor(id, view.transport) }))
  }

  /** §6.7: a Head owning ANY active ProcessSession cannot close — a
   * daemon must be stopped first, and a mid-flight bounded run ends
   * with its own call (a foreign close retried then lands clean). The
   * ephemeral registry is the one lookup (§20). */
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
   * machine narrated "successfully launched" over a corpse in the gap. */
  /** §11.13: sessions muted by revival — deliveries enqueue but never
   * wake, until the owner's next pass hears them (`heard`). */
  private readonly muted = new Set<ProcessId>()

  /** §11.13: boot recovery MUTES a session before stating its crash —
   * the lost mark is restart housekeeping like the rest; a runtime
   * loss (a live daemon dying mid-operation) stays loud. */
  mute(id: ProcessId): void {
    this.muted.add(id)
  }

  isQuiet(id: ProcessId): boolean {
    return this.muted.has(id)
  }

  /** §11.13: a pass on the owning head delivers everything held — the
   * model has now SEEN the revived state, and its sessions speak loud
   * again. */
  heard(head: HeadName): void {
    for (const id of this.muted) {
      if (decodeProcessId(id).head === head) this.muted.delete(id)
    }
  }

  async launch(
    head: HeadName,
    call: BlockId,
    program: Program,
    args: readonly string[],
    options?: Readonly<{ revived?: boolean; view?: SpawnViewAsk }>,
  ): Promise<ProcessId> {
    const id = processIdFor(head, call)
    if (options?.revived === true) this.muted.add(id)
    try {
      return await this.launchLoud(head, call, program, args, options?.view)
    } catch (error) {
      // A launch that never was must not leave a muted ghost: the mute
      // lands before the spawn (deliveries may race the return), so a
      // spawn refusal cleans it — but only while no session opened; a
      // session that opened and then failed its launch watch cleans its
      // own registry rows at death, mute included.
      if (!this.sessions.has(id)) this.muted.delete(id)
      throw error
    }
  }

  /** §12.8: THE ONE ENTRANCE to the attach road — provisioning happens
   * BEFORE the program runs (launch and revival alike), so the drive
   * capabilities stand in the environment at exec by construction: the
   * two-process era once raced a revived gateway against its adapter's
   * rewritten endpoint file and drove a dead token in silence. */
  private provisionView(head: HeadName, id: ProcessId, ask: SpawnViewAsk): Readonly<{ [name: string]: string }> {
    const attaches = this.parts.attaches
    if (attaches === undefined) throw fault("attach_unavailable", { expected: "a composition with the attach register wired" })
    const door = this.parts.doorUrl
    if (door === undefined) throw fault("attach_unavailable", { expected: "a composition stating its door address (doorUrl)" })
    const provisioned = attaches.provision(head, id, { offer: ask.offer, label: ask.label, raise: ask.raise })
    this.views.set(id, { url: provisioned.path, title: provisioned.label, raise: provisioned.raise, transport: "attach" })
    this.parts.viewChanged?.(head)
    this.logPort().info("attach view provisioned", { process: id })
    const base = door.replace(/\/$/, "")
    return {
      BERRY_VIEW_WIRE: `${base.replace(/^http/, "ws")}${provisioned.drivePath}`,
      BERRY_VIEW_GUARD: `${base}${provisioned.drivePath}/guard`,
    }
  }

  private async launchLoud(head: HeadName, call: BlockId, program: Program, args: readonly string[], view?: SpawnViewAsk): Promise<ProcessId> {
    const id = processIdFor(head, call)
    const env = view === undefined ? undefined : this.provisionView(head, id, view)
    let process: Process
    try {
      process = await this.spawn(id, program, args, "workspace", env) // §11.3: a spawned program is the model's, on the model's workspace
    } catch (error) {
      // A provisioned view must not outlive a launch that never was.
      if (view !== undefined) {
        this.parts.attaches?.close(id)
        this.views.delete(id)
        this.parts.viewChanged?.(head)
      }
      throw error
    }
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
      // §11.17: the bounded road walks the same declaration reading — a
      // raw view address must never reach the record through ANY sink.
      for (const piece of this.readDeclarations(head, id, delivery)) {
        const made = await this.recordFor(call, id, piece, boundary)
        await this.records.commit({ blocks: made.blocks, headChanges: [] })
        units.push({
          part: made.part,
          ...(made.path === undefined ? {} : { path: made.path }),
          ...(made.output === undefined ? {} : { output: made.output }),
          parents: made.blocks.map((b) => b.id),
        })
      }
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
      hint: "no LIVE process answers this id — it already ended (its exit record stands on the line) or never launched; `live` lists this head's running processes, the same register PROCESSES states each pass",
    })
  }

  /** §15.6: the declared end — idempotent; a session already gone means
   * the pipe is already closed by death, which is not an error. */
  async closeStdin(id: ProcessId): Promise<void> {
    await this.sessions.get(id)?.closeStdin()
  }

  /** §15.8: resolves with the terminal kind only after the terminal
   * record and its delivery are durable — only `exit` proves
   * termination. §15.6/§6.7 against §11.1: stop ENSURES not-running,
   * but only a REAL id can be "already gone" — the id names its
   * launching call (proc:<head>:<call>), so a call the record holds
   * proves the process lived and its absence from the register IS the
   * ensured state (death stopped it first; a live model cleaning up
   * after a detached job lost that race by two seconds and was
   * faulted for tidiness). An id the record never saw is a typo, and
   * answers the register's teaching refusal with the live faces
   * listed — a false ok there would leave a humming server behind. */
  async stop(id: ProcessId): Promise<SessionTerminal | "gone"> {
    const session = this.sessions.get(id)
    if (session === undefined) {
      const launched = (await this.records.snapshot()).block(decodeProcessId(id).call) !== undefined
      if (launched) return "gone"
      throw this.unknownProcess(id)
    }
    return session.stop(this.parts.graceMs ?? DEFAULT_GRACE_MS)
  }

  /** §18.3/§11.13 shutdown: every live session SUSPENDS — the drain
   * records `suspended` (a pause, not a death) durably before the
   * machine exits, and the next boot revives the program from the
   * record; the lifetime signal then sweeps anything that ignored the
   * polite sequence. Awaited by composition: an unawaited exit raced
   * the drains and left nondeterministic terminals on a live machine. */
  async shutdown(): Promise<void> {
    const suspending = [...this.sessions.entries()].filter(([id]) => this.persistent.has(id))
    await Promise.all(suspending.map(([, session]) => session.suspend(this.parts.graceMs ?? DEFAULT_GRACE_MS)))
    this.lifetime.abort()
  }

  private async spawn(id: ProcessId, program: Program, args: readonly string[], home: ProgramHome, env?: Readonly<{ [name: string]: string }>): Promise<Process> {
    if (this.sessions.has(id)) throw fault("process_duplicate", { process: id })
    const process = await this.parts.computer.spawn(id, program, args, this.lifetime.signal, home, env)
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
        this.muted.delete(id)
        // §11.17/§12: death disconnects — the registry forgets the
        // view and its relay sessions with the process, and a dead
        // process's historical address never shows again.
        const hadCast = this.parts.casts?.close(id) ?? false
        const hadAttach = this.parts.attaches?.close(id) ?? false
        if (this.views.delete(id) || hadCast || hadAttach) {
          try {
            this.parts.viewChanged?.(decodeProcessId(id).head)
          } catch {
            // a mangled id at cleanup loses a notice, never the cleanup
          }
        }
      })
    return session
  }

  /** §11.7/§11.9: one decoded unit becomes one `process` block — text and
   * JSON inline, bytes blob-first with the descriptor committed
   * immediately before the referencing block in the same transaction —
   * enqueued on the launching Head atomically. */
  private async deliver(head: HeadName, call: BlockId, id: ProcessId, delivery: SessionDelivery): Promise<void> {
    for (const piece of this.readDeclarations(head, id, delivery)) {
      await this.deliverOne(head, call, id, piece)
    }
  }

  private async deliverOne(head: HeadName, call: BlockId, id: ProcessId, delivery: SessionDelivery): Promise<void> {
    const made = await this.recordFor(call, id, delivery)
    // §11.13: BOOT IS BOOT — the machine's own lifecycle bookkeeping (a
    // suspension at shutdown) and everything a muted revived session
    // says land as UNATTACHED graph evidence: never the head's input,
    // never the feed, never a wake. Whoever cares reads the graph. The
    // model meets the present through the PROCESSES region; the session
    // speaks loud again once the owner's next pass hears it.
    if (delivery.kind === "suspended" || this.isQuiet(id)) {
      await this.records.commit({ blocks: made.blocks, headChanges: [] })
      return
    }
    try {
      // §11.9: the fence retry is unbounded — an enqueue conflict is
      // congestion, not uncertainty; the manager's lifetime signal cuts it.
      await commitWithFenceRetry(this.records, head, (state) => new Head(state).enqueue([made.record.id]), made.blocks, this.lifetime.signal)
    } catch (error) {
      if (isFault(error) && (error.fault.code === HEAD_CLOSED || error.fault.code === HEAD_UNKNOWN)) {
        // §6.7/§14.12: the owner closed under the session — the record
        // still lands as unattached evidence parented to its call, and
        // the orphaned process is asked to stop; nothing is silently
        // dropped and nothing delivers to a closed queue.
        await this.records.commit({ blocks: made.blocks, headChanges: [] })
        this.logPort().warn("delivery to closed head", { process: id, head })
        if (delivery.kind === "frame") void this.sessions.get(id)?.stop(this.parts.graceMs ?? DEFAULT_GRACE_MS)
        return
      }
      throw error
    }
    if (delivery.kind === "exit") this.logPort().info("exit", { process: id, code: delivery.code, signal: delivery.signal })
    if (delivery.kind === "lost") this.logPort().warn("lost", { process: id })
    // §7.11 THE RECORD WAKES: the enqueue commit above already woke the owner.
  }

  /** §11.17: view declarations ride ordinary stdout, and the one
   * framing (§11.6) may coalesce a declaration with neighbor lines —
   * so the walk is per line: declaration lines become their own JSON
   * pieces carrying the admission verdict (an accepted address replaced
   * by the marker), neighbor lines stay text, order preserved. A
   * non-declaration delivery passes through untouched. */
  private readDeclarations(head: HeadName, id: ProcessId, delivery: SessionDelivery): readonly SessionDelivery[] {
    if (delivery.kind !== "frame" || delivery.frame.stream !== "stdout" || delivery.frame.part.kind !== "text") return [delivery]
    const lines = delivery.frame.part.text.split("\n")
    if (!lines.some((line) => readViewDeclaration(line) !== undefined)) return [delivery]
    const pieces: SessionDelivery[] = []
    let plain: string[] = []
    const flush = (): void => {
      if (plain.length === 0) return
      pieces.push({ kind: "frame", frame: { stream: "stdout", part: { kind: "text", text: plain.join("\n") } } })
      plain = []
    }
    for (const line of lines) {
      const declaration = readViewDeclaration(line)
      if (declaration === undefined) {
        plain.push(line)
        continue
      }
      flush()
      pieces.push({ kind: "frame", frame: { stream: "stdout", part: { kind: "json", value: this.admitView(head, id, declaration.declared) } } })
    }
    flush()
    return pieces
  }

  /** §11.17: the view admission — validation is structural (loopback
   * http(s) only, no userinfo, never a composition-reserved origin), a
   * refusal states itself in the landed record (never silence: a silent
   * refusal is indistinguishable from agreement and teaches a false
   * law), and only an ACCEPTED declaration is redacted, because
   * redaction implies the registry holds the original. */
  /** §11.17/§12: the ONE stdout view admission. The declaration's
   * shape chooses the road whole — `url` is the embed road (the
   * program serves its own interface), `cast` is the cast road (the
   * machine relays the program's frames); the ATTACH road is not
   * declarable here — it is provisioned at spawn (§12.8, the one
   * entrance) and a stdout attach ask refuses teaching that. Either
   * way the capability is redacted from the record (the address / the
   * feed token), the view is a field of the one live-process entry, a
   * refusal states itself, and null withdraws — a spawn-provisioned
   * attach view included: the process's view is the process's to
   * withdraw or replace, whatever entrance opened it. */
  private admitView(head: HeadName, id: ProcessId, declared: JsonValue): JsonValue {
    const closeRelays = (): boolean => {
      const hadCast = this.parts.casts?.close(id) ?? false
      const hadAttach = this.parts.attaches?.close(id) ?? false
      return hadCast || hadAttach
    }
    if (declared === null) {
      const hadRelay = closeRelays()
      if (this.views.delete(id) || hadRelay) this.parts.viewChanged?.(head)
      return { view: null }
    }
    const refuse = (code: string, expected: string): JsonValue => {
      this.logPort().warn("view refused", { process: id, code })
      return { view: declared, refused: { code, expected } }
    }
    // §12.8: the attach road has ONE entrance — spawn provisioning —
    // so a stdout attach declaration refuses TEACHING it, never
    // silently reads as an embed ask.
    if (isJsonObject(declared) && declared["attach"] !== undefined) {
      return refuse(
        "attach_not_declarable",
        'the attach transport is provisioned at spawn: sys_spawn view: { transport: "attach", offer: "<an announced attach offer — the ANNOUNCEMENTS region lists them>", label?, raise? } — the machine reserves the view, mints the relay and hands BERRY_VIEW_WIRE / BERRY_VIEW_GUARD to the program\'s environment',
      )
    }
    if (!isJsonObject(declared) || typeof declared["title"] !== "string") {
      return refuse("view_invalid", "{ url: string | cast: string, title: string, raise?: boolean } | null")
    }
    if (typeof declared["cast"] === "string") {
      const casts = this.parts.casts
      if (casts === undefined)
        return refuse(
          "cast_unavailable",
          'the cast transport is not wired in this composition (the operator enables it with BERRY_CAST=on) — cast is the road of LAST RESORT: present through an announced ATTACH offer instead (sys_spawn view: { transport: "attach", offer: "<an announced attach offer — the ANNOUNCEMENTS region lists them>" }), or the embed road (a loopback url view) when the program serves its own interface',
        )
      const content = readCastContent(declared)
      if ("refused" in content) return refuse(content.refused, content.expected)
      // The register refuses a colliding token BEFORE anything closes —
      // a refused declaration changes nothing; only an accepted one
      // swaps the other road's relay out (one view per process).
      const opened = casts.open(id, content)
      if ("refused" in opened) return refuse(opened.refused, opened.expected)
      this.parts.attaches?.close(id)
      this.views.set(id, { url: opened.path, title: opened.title, raise: opened.raise, transport: "cast" })
      this.parts.viewChanged?.(head)
      this.logPort().info("cast view opened", { process: id })
      return { view: { cast: CAST_FEED_MARKER, title: opened.title, ...(opened.raise ? { raise: true } : {}) } }
    }
    if (typeof declared["url"] !== "string") {
      return refuse("view_invalid", "{ url: string | cast: string, title: string, raise?: boolean } | null")
    }
    let url: URL
    try {
      url = new URL(declared["url"])
    } catch {
      return refuse("view_url_invalid", "an absolute http(s) URL")
    }
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]" || url.hostname === "::1"
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !loopback || url.username !== "" || url.password !== "") {
      return refuse("view_origin_invalid", "loopback http(s) with no userinfo — a live view is a local capability, never a remote address")
    }
    if ((this.parts.reservedViewOrigins ?? []).includes(url.origin)) {
      return refuse("view_origin_reserved", "an origin the composition reserved for its own pages")
    }
    const title = declared["title"].slice(0, 80)
    const raise = declared["raise"] === true
    closeRelays()
    this.views.set(id, { url: url.href, title, raise, transport: "embed" })
    this.parts.viewChanged?.(head)
    this.logPort().info("view published", { process: id })
    return { view: { url: VIEW_ADDRESS_MARKER, title, ...(raise ? { raise: true } : {}) } }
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
  ): Promise<Readonly<{ blocks: readonly Block[]; record: Block; part?: BlockId; path?: string; output?: JsonValue }>> {
    const blocks: Block[] = []
    let payload: JsonValue
    let part: BlockId | undefined
    let path: string | undefined
    let output: JsonValue | undefined
    if (delivery.kind === "exit") {
      payload = { process: id, event: "exit", code: delivery.code, signal: delivery.signal }
    } else if (delivery.kind === "lost") {
      payload = { process: id, event: "lost" }
    } else if (delivery.kind === "suspended") {
      payload = { process: id, event: "suspended" } // §11.13: a pause, revived at boot
    } else {
      const framed = await this.framePart(delivery.frame, boundary)
      output = framed.part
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
    return {
      blocks,
      record,
      ...(part === undefined ? {} : { part }),
      ...(path === undefined ? {} : { path }),
      ...(output === undefined ? {} : { output }),
    }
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
