import type { Hash, Json } from "../tape/hash.ts"
import { digestOf, isJsonRecord, textOr } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import type { Content, Draft } from "../tape/block.ts"
import { draftOf, idOf, recordOfContent } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes, descriptorOf } from "../tape/blob-store.ts"
import type { BlockReader } from "../tape/closure.ts"
import type { Chain } from "../processor/chain.ts"
import { callOf } from "../processor/chain.ts"
import type { Registers } from "../processor/registers.ts"
import type { Handler } from "../processor/handler.ts"
import { argsOf, faultOf, messageOf } from "../processor/handler.ts"
import { resolve } from "../processor/resolve.ts"
import type { Port } from "./port.ts"
import type { Clock } from "./clock.ts"
import { timestamped } from "./clock.ts"
import type { Computer, Launch, Process, ProcessEvent } from "./computer.ts"
import { INLINE_LIMIT, exitReport, materializeFiles, readProgramCall, spawnFailure } from "./computer.ts"
import type { ToolDefinition } from "../processor/handler.ts"

/**
 * Running processes (the legacy's §11.4–13, ported as axioms): the
 * machine gains ATOMS, never protocols — an MCP or ACP client is a
 * program expressed over spawn/stdin/stop and the arriving inputs; the
 * machine never learns those words. One drain per session under its own
 * lifetime signal; only a recorded exit input proves termination; a
 * process id is the ADDRESS of the spawn call that bore it — an event,
 * assigned by the tape, never reused.
 */

/** One decoded unit of process output. */
type Frame = Readonly<{
  stream: "stdout" | "stderr"
  part: Readonly<{ kind: "text"; text: string }> | Readonly<{ kind: "bytes"; bytes: Uint8Array }>
}>

const utf8 = new TextEncoder()

/**
 * The newline framing bridge: complete lines become units, the
 * unfinished tail waits and dies with the session, bytes that are not
 * UTF-8 return as bytes — never dropped, never thrown. A line is a
 * FRAMING boundary, not an admission boundary: consecutive text lines of
 * one event coalesce into one frame — a 12-line interpreter crash
 * arriving in one write is one record, not twelve.
 */
export class LineFramer {
  private readonly buffers = new Map<"stdout" | "stderr", Uint8Array>()

  accept(event: Extract<ProcessEvent, Readonly<{ kind: "stdout" | "stderr" }>>): readonly Frame[] {
    const joined = concatBytes([this.buffers.get(event.kind) ?? new Uint8Array(0), event.bytes])
    const frames: Frame[] = []
    let start = 0
    for (let i = 0; i < joined.length; i += 1) {
      if (joined[i] !== 0x0a) continue
      frames.push(lineFrame(event.kind, joined.slice(start, i)))
      start = i + 1
    }
    this.buffers.set(event.kind, joined.slice(start))
    return coalesce(frames)
  }

  finish(): readonly Frame[] {
    const frames: Frame[] = []
    for (const stream of ["stdout", "stderr"] as const) {
      const held = this.buffers.get(stream)
      if (held !== undefined && held.length > 0) frames.push(lineFrame(stream, held))
      this.buffers.delete(stream)
    }
    return frames
  }
}

const lineFrame = (stream: "stdout" | "stderr", bytes: Uint8Array): Frame => {
  const text = textOr(bytes)
  return text === undefined
    ? { stream, part: { kind: "bytes", bytes } } // total over bytes
    : { stream, part: { kind: "text", text } }
}

/** Consecutive same-stream text frames rejoin over the newline the
 * splitter consumed; a bytes frame breaks the run. */
const coalesce = (frames: readonly Frame[]): readonly Frame[] => {
  const out: Frame[] = []
  for (const frame of frames) {
    const last = out[out.length - 1]
    if (frame.part.kind === "text" && last !== undefined && last.part.kind === "text" && last.stream === frame.stream) {
      out[out.length - 1] = { stream: last.stream, part: { kind: "text", text: `${last.part.text}\n${frame.part.text}` } }
      continue
    }
    out.push(frame)
  }
  return out
}

/** The exit vocabulary, one composer: { process, exit: { code, signal },
 * orphans?, note? } — the ONE truth of termination, whoever records it:
 * the drain at the session's close, or power-on's reconciliation of a
 * death the power gave no exit. A reader asks for `exit` on a process
 * input and nothing else. */
const exitRecord = (
  id: Hash,
  exit: Readonly<{ code: number | null; signal: string | null }>,
  extra: Readonly<{ orphans?: boolean; note?: string }> = {},
): Content => [
  {
    kind: "json",
    value: {
      process: id as string,
      exit: { code: exit.code, signal: exit.signal },
      ...(extra.orphans === true ? { orphans: true } : {}),
      ...(extra.note === undefined ? {} : { note: extra.note }),
    },
  },
]

type Session = Readonly<{ child: Process; life: AbortController; command: string }>

type Died = Readonly<{
  code: number | null
  signal: string | null
  orphans: boolean
  out: readonly Uint8Array[]
  err: readonly Uint8Array[]
}>

type LaunchOutcome = Readonly<{ died: Died }> | Readonly<{ live: Readonly<{ frames: readonly Frame[] }> }>

/**
 * The session manager — the world's half: it holds the living, drains
 * each session once under its own lifetime signal, and writes every
 * frame onto the tape as an input wearing `process` provenance (THE TAPE
 * ACTIVATES — the daemon's messages wake the machine the way a user's do).
 * A noisy daemon burning passes is the supervisor's affair, not this
 * one's.
 */
export class Processes {
  private readonly port: Port
  private readonly blobs: BlobStore
  private readonly inlineLimit: number
  /** The world's clock: a program's message is timestamped by the hand nearest
   * it — the manager, the one composer of a frame (the watch's frames
   * ride the result's own commit and never meet the port). */
  private readonly clock: Clock | undefined
  private readonly live = new Map<string, Session>()

  constructor(deps: Readonly<{ port: Port; blobs: BlobStore; inlineLimit?: number; clock?: Clock }>) {
    this.port = deps.port
    this.blobs = deps.blobs
    this.inlineLimit = deps.inlineLimit ?? INLINE_LIMIT
    this.clock = deps.clock
  }

  /**
   * Launch under the watch: alive is a FACT, not a hope. The pair
   * settles only after the launch window or the terminal, whichever is
   * first — a program that dies at launch has its exit and output IN THE
   * PAIR (a live machine once narrated success over a corpse in the gap).
   * Frames buffered during the watch return to the caller: the spawn
   * tool call appends them BEHIND its own pair in one commit — the
   * legacy's frame+enqueue atomicity, bought by construction, so the
   * tape's order is the story's order with no race to schedule.
   */
  async launch(
    id: Hash,
    computer: Computer,
    launch: Launch,
    args: readonly string[],
    command: string,
    watchMs: number,
    firstInput?: string,
  ): Promise<LaunchOutcome> {
    const life = new AbortController()
    const child = await computer.spawn(launch, args, life.signal) // a throw is the caller's named fault
    if (firstInput !== undefined && firstInput !== "") {
      void child.writeStdin(utf8.encode(firstInput), life.signal).catch(() => undefined)
    }
    // the watch holds RAW chunks: a program that dies inside it tells its
    // pair exactly as run tells one (exitReport — one telling, and binary
    // output survives); the bridge starts framing only for the living
    const bridge = new LineFramer()
    const held = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] }
    let exited: Readonly<{ code: number | null; signal: string | null; orphans: boolean }> | undefined
    let phase: "watch" | "live" = "watch"
    const drained = (async () => {
      for await (const event of child.events()) {
        if (event.kind === "exit") {
          if (phase === "watch") {
            exited = { code: event.code, signal: event.signal, orphans: child.orphans() }
          } else {
            this.live.delete(id as string)
            for (const frame of bridge.finish()) this.deliverFrame(id, frame)
            // the exit input IS the truth of termination — escapees stated, never settled over
            this.tryDeliver(exitRecord(id, event, { orphans: child.orphans() }))
          }
          return
        }
        if (phase === "watch") held[event.kind].push(event.bytes)
        else for (const frame of bridge.accept(event)) this.deliverFrame(id, frame)
      }
    })()
    let window: ReturnType<typeof setTimeout> | undefined
    await Promise.race([drained, new Promise<void>((wake) => { window = setTimeout(wake, watchMs) })])
    if (window !== undefined) clearTimeout(window)
    if (exited !== undefined) return { died: { ...exited, out: held.stdout, err: held.stderr } }
    // no await between here and the phase flip: the drain cannot slip a
    // frame past the buffer while we promote the session; the watch's
    // chunks pump through the bridge now, its unfinished tail waiting for
    // the live drain
    phase = "live"
    this.live.set(id as string, { child, life, command })
    const frames: Frame[] = []
    for (const stream of ["stdout", "stderr"] as const) {
      for (const bytes of held[stream].splice(0)) frames.push(...bridge.accept({ kind: stream, bytes }))
    }
    return { live: { frames } }
  }

  /** A spawn that died within its watch tells its pair through the ONE
   * telling run uses — same blob store, the manager's own inline ceiling. */
  deathFact(died: Died): ReturnType<typeof exitReport> {
    return exitReport(this.blobs, this.inlineLimit, died.out, died.err, { code: died.code, signal: died.signal }, died.orphans)
  }

  /** The one statement of a frame as tape content: inline text is context
   * material; large or undecodable bytes ride the blob store as a descriptor
   * the input references. Live delivery and the spawn pair's appends both
   * speak through here. */
  frameParts(id: Hash, frame: Frame): Readonly<{ content: Content; descriptors: readonly Draft[] }> {
    if (frame.part.kind === "text" && frame.part.text.length <= this.inlineLimit) {
      return {
        content: timestamped(
          [
            { kind: "json", value: { process: id as string, stream: frame.stream } },
            { kind: "text", text: frame.part.text },
          ],
          this.clock,
        ),
        descriptors: [],
      }
    }
    const payload = frame.part.kind === "text" ? utf8.encode(frame.part.text) : frame.part.bytes
    const descriptor = descriptorOf(this.blobs, payload, frame.part.kind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream", "process")
    return {
      content: timestamped(
        [
          { kind: "json", value: { process: id as string, stream: frame.stream, size: payload.length } },
          { kind: "block", block: idOf(descriptor) },
        ],
        this.clock,
      ),
      descriptors: [descriptor],
    }
  }

  /** The one commit of a session's message — the descriptor commits BEFORE
   * the input that references it (an edge points only at what is written),
   * and a closed trace takes no input: the message dies with the session,
   * never crashing the drain. */
  private tryDeliver(content: Content, descriptors: readonly Draft[] = []): void {
    try {
      if (descriptors.length > 0) this.port.commit(descriptors)
      this.port.deliver(content, "process")
    } catch {
      /* a closed trace takes no input */
    }
  }

  deliverFrame(id: Hash, frame: Frame): void {
    const { content, descriptors } = this.frameParts(id, frame)
    this.tryDeliver(content, descriptors)
  }

  session(id: Hash): Readonly<{ command: string }> | undefined {
    const held = this.live.get(id as string)
    return held === undefined ? undefined : { command: held.command }
  }

  /** Bounded like every trap: a full pipe under a program that stopped
   * reading would wedge the step forever on the write callback — the
   * lifetime signal is no way out of a LIVING process, so the tool call
   * carries its own wall clock.
   *
   * The tool call writes a LINE: a missing trailing newline is appended,
   * the mirror of the output side's line framing — a deterministic hint
   * the machine performs itself, never dictates. A live model sent
   * `initialize` to a line-delimited JSON-RPC server three times without
   * the terminator and the server sat silent on a full buffer; silence
   * never faults, so there was no point of failure to state at. */
  async write(id: Hash, text: string, end: boolean, budgetMs = 5000): Promise<number> {
    const held = this.live.get(id as string)
    if (held === undefined) throw new Error("no live process wears this id")
    const bytes = utf8.encode(text === "" || text.endsWith("\n") ? text : `${text}\n`)
    let timer: ReturnType<typeof setTimeout> | undefined
    const clock = new Promise<never>((_, refuse) => {
      timer = setTimeout(() => refuse(new Error("the pipe did not accept the bytes — the program is not reading its stdin")), budgetMs)
    })
    try {
      if (bytes.length > 0) await Promise.race([held.child.writeStdin(bytes, held.life.signal), clock])
      if (end) await Promise.race([held.child.closeStdin(), clock])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    return bytes.length
  }

  /** TERM to the whole group, KILL after the grace — the lifetime signal
   * is the one stop mechanism. The ack is not the truth: the exit input
   * is. */
  stop(id: Hash): boolean {
    const held = this.live.get(id as string)
    if (held === undefined) return false
    held.life.abort()
    return true
  }

  /** Power-off: end every session's group so no daemon outlives its
   * machine as an orphan. The tape still says they stand — power-on
   * reconciles by respawnSessions, the way recovery reconciles pairs. */
  suspendAll(): void {
    for (const held of this.live.values()) held.life.abort()
  }
}

/** The tool's wire, resident with its handler — control rides the
 * code, never the partition (the workspace is content, writable by programs). */
export const SPAWN_TOOL: ToolDefinition = {
  "name": "spawn",
  "description": "Start a RUNNING process on the host computer — a program that must outlive one invocation (servers, emitter, protocol clients). The program resolves exactly as in run: an address or name of a typed bytes descriptor, a #! text, or ONE command line. It runs in the machine's workspace (the disk/workspace partition): files it writes appear there — load them by path (disk/workspace/…), never hunt the filesystem for them. The pair settles after a short launch watch: a program that dies within it returns its exit and output right here and nothing stands; a live one returns { process, command } — the id its words will carry. Its output then arrives as inputs wearing process provenance ({ process, stream } beside the text; large or binary output arrives as a blob store descriptor), and an { exit } input is the ONE truth of termination. Feed it with stdin { process, input }, end it with stop { process }. Waiting is idle: the next input wakes you — never poll or sleep, and never narrate waiting: with nothing to send, end your turn with no words.",
  "parameters": {
    "type": "object",
    "properties": {
      "program": {
        "type": "string",
        "description": "address, name, #! text, or one command line"
      },
      "args": {
        "type": "array",
        "items": {
          "type": "string"
        },
        "description": "arguments handed to the program"
      },
      "input": {
        "type": "string",
        "description": "first bytes written to its stdin; the pipe stays open"
      },
      "files": {
        "type": "object",
        "additionalProperties": {
          "type": "string"
        },
        "description": "tape payloads for the program to read, as { \"file name\": \"sha256:… or bound name\" } — each is written into the workspace under the file name you give it before the program starts"
      }
    },
    "required": [
      "program"
    ]
  }
}

/**
 * spawn: a program that must outlive one invocation — the persistent
 * tool call beside the bounded run. The program resolves through the ONE
 * road run uses; the id the result states is the call's own address.
 */
export const processSpawn = (
  deps: Readonly<{ computer: Computer; blobs: BlobStore; processes: () => Processes; watchMs?: number }>,
): Handler => {
  const watchMs = deps.watchMs ?? 1000
  return async ({ read, scan, registers, args, call }) => {
    const request = readProgramCall(read, scan, registers, deps.blobs, args,
      'spawn { program: address | name | one-line command, args?: ["…"], input?: "first stdin bytes" } starts a running process')
    if ("refused" in request) return request.refused
    // the channel's input side: named payloads commit in the workspace
    // BEFORE the program starts (materializeFiles — one road with run)
    const committed = materializeFiles(read, scan, registers, deps.blobs, deps.computer, args)
    if ("refused" in committed) return committed.refused
    let outcome: LaunchOutcome
    try {
      outcome = await deps.processes().launch(call, deps.computer, request.launch, request.argv, request.command, watchMs, request.note)
    } catch (error) {
      return spawnFailure(error)
    }
    if ("died" in outcome) {
      const death = deps.processes().deathFact(outcome.died)
      return {
        content: [
          {
            kind: "json",
            value: {
              ...death.value,
              note: "the program died within the launch watch — nothing stands; this pair is its whole story",
            },
          },
        ],
        ...(death.appends.length === 0 ? {} : { appends: death.appends }),
      }
    }
    // the watch's early words ride the result's own commit as inputs BEHIND
    // it — the frame+enqueue atomicity, by construction (each input an
    // event leading with the predecessor before it, the monitor's pattern)
    const appends: Draft[] = []
    let predecessor: Hash = call
    for (const frame of outcome.live.frames) {
      const { content, descriptors } = deps.processes().frameParts(call, frame)
      appends.push(...descriptors)
      const delivered = draftOf({ kind: "input", content }, "process", predecessor)
      appends.push(delivered)
      predecessor = idOf(delivered)
    }
    return {
      content: [
        {
          kind: "json",
          value: {
            process: call as string,
            command: request.command,
            ...(committed.placed.length === 0 ? {} : { files: [...committed.placed] }),
            note: "the program stands; its messages arrive as inputs wearing process provenance and carrying this id — stdin { process, input } feeds it, stop { process } ends it, and only a recorded exit input proves termination",
          },
        },
      ],
      ...(appends.length === 0 ? {} : { appends }),
    }
  }
}

/** The shared read of a tool call's process target: a written address or a
 * bound name — the id is a tape address, so the addressing law answers. */
const targetOf = (read: BlockReader, scan: () => Iterable<Hash>, registers: Registers, args: Readonly<{ [key: string]: Json }>): Hash | undefined => {
  const written = typeof args["process"] === "string" ? args["process"] : undefined
  return written === undefined ? undefined : resolve(read, registers, written, scan)
}

const PROCESS_HINT = "no live process wears this id — spawn one, or read its exit input on the tape"

/** The pipe's wire, resident like the tool call. */
export const STDIN_TOOL: ToolDefinition = {
  "name": "stdin",
  "description": "Write a LINE into a running process's stdin — the pipe, not the tape. A missing trailing newline is appended (line protocols answer on the terminator; the output side frames by lines too). end: true closes the pipe after writing, declaring the LAST write — most servers exit on EOF, so keep the pipe open while the conversation lives. The pair states { written }; the process answers, if it answers, as its own inputs on the tape — do not poll for them, and if the reply has not arrived and you have nothing further to send, end your turn with NO words: the reply wakes you, and narrated waiting is noise on the record.",
  "parameters": {
    "type": "object",
    "properties": {
      "process": {
        "type": "string",
        "description": "the id the spawn pair stated (a tape address; a bound name resolves too)"
      },
      "input": {
        "type": "string",
        "description": "the bytes to write"
      },
      "end": {
        "type": "boolean",
        "description": "close the pipe after writing"
      }
    },
    "required": [
      "process"
    ]
  }
}

/** stdin: write into a running process — the pipe, not the tape. */
export const processStdin = (deps: Readonly<{ processes: () => Processes; budgetMs?: number }>): Handler => {
  return async ({ read, scan, registers, args }) => {
    const input = argsOf(args)
    const target = targetOf(read, scan, registers, input)
    if (target === undefined) {
      return faultOf("process_unknown", { expected: 'stdin { process: the id the spawn pair stated, input: "bytes", end?: true }' })
    }
    const note = typeof input["input"] === "string" ? input["input"] : ""
    const end = input["end"] === true
    if (note === "" && !end) {
      return faultOf("stdin_input_missing", { expected: "input: the bytes to write, or end: true to close the pipe" })
    }
    try {
      const written = await deps.processes().write(target, note, end, deps.budgetMs)
      return { content: [{ kind: "json", value: { process: target as string, written, ...(end ? { closed: true } : {}) } }] }
    } catch (error) {
      return faultOf("stdin_refused", {
        observed: messageOf(error).slice(0, 120),
        hint: PROCESS_HINT,
      })
    }
  }
}

/** The stop's wire, resident like the tool call. */
export const STOP_TOOL: ToolDefinition = {
  "name": "stop",
  "description": "End a running process: TERM to its whole group, KILL after a grace. The ack is only the ask — the { exit } input arriving on the tape is the truth of termination; escapees the program left behind are stated there as orphans.",
  "parameters": {
    "type": "object",
    "properties": {
      "process": {
        "type": "string",
        "description": "the id the spawn pair stated (a tape address; a bound name resolves too)"
      }
    },
    "required": [
      "process"
    ]
  }
}

/** stop: end a running process — TERM to its whole group, KILL after
 * the grace. The ack is the ask; the exit input is the truth. */
export const processStop = (deps: Readonly<{ processes: () => Processes }>): Handler => {
  return ({ read, scan, registers, args }) => {
    const input = argsOf(args)
    const target = targetOf(read, scan, registers, input)
    if (target === undefined || !deps.processes().stop(target)) {
      return faultOf("process_unknown", {
        observed: typeof input["process"] === "string" ? input["process"].slice(0, 80) : typeof input["process"],
        hint: PROCESS_HINT,
      })
    }
    return {
      content: [
        {
          kind: "json",
          value: {
            stopping: target as string,
            note: "TERM went to the whole group, KILL follows the grace; the exit input on the tape is the truth of termination",
          },
        },
      ],
    }
  }
}

/**
 * Respawn (init's respawn, 1971): the tape is the truth of what should
 * stand — a spawn pair says the program stands and only an exit input
 * ends it. Power-off TERMs every group with no chance to record (a crash
 * records nothing by definition), so power-on reconciles the way
 * recovery reconciles the pairing law: derive the outstanding sessions, record
 * each power death in the exit vocabulary, and launch a NEW incarnation.
 * An id is an event assigned by the tape and never reused, so the respawn
 * record's OWN address is the new session's id, and it names the
 * original spawn — the chain of incarnations reads off the tape.
 */

export type OutstandingSession = Readonly<{ origin: Hash; incarnation: Hash; args: Json; command: string }>

/** The derivation: running spawns, followed through their respawns,
 * minus the ones whose CURRENT incarnation has a recorded exit. */
export const outstandingSessions = (tape: Pick<Tape, "scan">, read: BlockReader): readonly OutstandingSession[] => {
  // an exit SETTLES the current incarnation, never erases the biography:
  // the power-on act records the death and THEN the respawn, so a
  // respawn must re-stand a settled origin — the two records commit in
  // that order by construction
  const sessions = new Map<string, { incarnation: string; args: Json; command: string; settled: boolean }>()
  const originOf = new Map<string, string>()
  for (const hash of tape.scan()) {
    const block = read(hash)
    if (block === undefined) continue
    if (block.body.kind === "result") {
      // the result's own slot of the bundle names the spawn it answers
      const spawned = callOf(read, block.body.call, block.body.at ?? 0)
      if (spawned?.tool !== "spawn") continue
      const value = recordOfContent(block.body.content) ?? {}
      const id = value["process"]
      if (typeof id !== "string") continue // died within the watch: nothing stands
      sessions.set(id, { incarnation: id, args: spawned.args, command: typeof value["command"] === "string" ? value["command"] : "?", settled: false })
      originOf.set(id, id)
      continue
    }
    if (block.body.kind !== "input") continue
    const value = recordOfContent(block.body.content)
    if (value === undefined) continue
    const respawn = value["respawn"]
    if (isJsonRecord(respawn) && typeof respawn["of"] === "string") {
      const held = sessions.get(respawn["of"])
      if (held !== undefined) { // a respawn record for an unknown origin is inert
        held.incarnation = block.id as string
        held.settled = false
        originOf.set(block.id as string, respawn["of"])
      }
      continue
    }
    const pid = value["process"]
    if (typeof pid === "string" && value["exit"] !== undefined) {
      const origin = originOf.get(pid)
      const held = origin === undefined ? undefined : sessions.get(origin)
      if (held !== undefined && held.incarnation === pid) held.settled = true
    }
  }
  return [...sessions.entries()].filter(([, held]) => !held.settled).map(([origin, held]) => ({
    origin: origin as Hash,
    incarnation: held.incarnation as Hash,
    args: held.args,
    command: held.command,
  }))
}

/** The power-on act: for every outstanding session, the death record commits in
 * the exit vocabulary (the one truth of termination — the power gave it
 * no exit, and the record says so), then the new incarnation launches
 * through the ONE program road the spawn tool call used. */
/** The respawned session's bound name: a register the model can read
 * and resolve — a current fact lives in the registers, never only in
 * prose (a live model, told the new id was "this record's own address",
 * could not read it — a record cannot write its own address — quoted the
 * DEAD id, got refused, and spawned a duplicate). Wire-safe, slash-free:
 * a slash would read as a path walk. */
const respawnName = (command: string, origin: Hash): string =>
  `${command.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "process"}-${digestOf(origin).slice(0, 6)}`

export const respawnSessions = async (
  deps: Readonly<{
    tape: Pick<Tape, "scan">
    read: BlockReader
    registers: () => Registers
    chain: () => Chain
    /** the power-on register write: the respawned session's name binds here */
    bind: (name: string, block: Hash) => void
    port: Port
    blobs: BlobStore
    computer: Computer
    processes: () => Processes
    watchMs?: number
  }>,
): Promise<number> => {
  if (deps.chain().status !== "open") return 0 // a closed trace takes no input; its daemons stay down
  const outstanding = outstandingSessions(deps.tape, deps.read)
  const watchMs = deps.watchMs ?? 1000
  for (const session of outstanding) {
    deps.port.deliver(exitRecord(session.incarnation, { code: null, signal: null }, { note: "the machine powered off; the session did not survive it" }), "process")
    const request = readProgramCall(deps.read, () => deps.tape.scan(), deps.registers(), deps.blobs, session.args, "respawn replays the spawn tool call's own args")
    if ("refused" in request) {
      deps.port.deliver(
        [{ kind: "json", value: { respawn_failed: session.origin as string, ...(recordOfContent(request.refused.content) ?? {}) } }],
        "process",
      )
      continue
    }
    // the new incarnation: the respawn record's own address is its id,
    // and the id BINDS under a bound name — the model addresses the
    // session by the register, never by an address it cannot read
    const name = respawnName(request.command, session.origin)
    const committed = deps.port.deliver(
      [
        {
          kind: "json",
          value: {
            respawn: { of: session.origin as string, prior: session.incarnation as string },
            program: request.command,
            register: name,
            note: `power-on respawned the running program as a FRESH incarnation — its memory did not survive the power. The new session stands in your registers as \`${name}\`: stdin { process: "${name}", input } feeds it, stop { process: "${name}" } ends it.`,
          },
        },
      ],
      "process",
    )
    deps.bind(name, committed)
    let outcome: Awaited<ReturnType<Processes["launch"]>>
    try {
      outcome = await deps.processes().launch(committed, deps.computer, request.launch, request.argv, request.command, watchMs)
    } catch (error) {
      deps.port.deliver(exitRecord(committed, { code: null, signal: null }, { note: `respawn could not execute the program: ${String(error).slice(0, 160)}` }), "process")
      continue
    }
    if ("died" in outcome) {
      deps.port.deliver(exitRecord(committed, outcome.died, { note: "the respawned program died within the launch watch" }), "process")
      continue
    }
    for (const frame of outcome.live.frames) deps.processes().deliverFrame(committed, frame)
  }
  return outstanding.length
}
