import type { Hash, Json } from "../tape/hash.ts"
import { textOr } from "../tape/hash.ts"
import type { Content, Draft } from "../tape/block.ts"
import { draftOf, idOf } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import { descriptorOf } from "../tape/bytes.ts"
import type { BlockReader } from "../processor/fold.ts"
import type { Registers } from "../processor/registers.ts"
import type { Handler } from "../processor/instructions.ts"
import { argsOf, failure, resolve } from "../processor/instructions.ts"
import type { Port } from "./port.ts"
import type { Computer, Launch, Process, ProcessEvent } from "./computer.ts"
import { INLINE_LIMIT, exitFact, readProgramCall, spawnFailure } from "./computer.ts"
import type { ToolWire } from "../processor/instructions.ts"

/**
 * Standing processes (the legacy's §11.4–13, ported as axioms): the
 * machine gains ATOMS, never protocols — an MCP or ACP client is a
 * program expressed over spawn/stdin/stop and the arriving inputs; the
 * machine never learns those words. One drain per session under its own
 * lifetime signal; only a recorded exit input proves termination; a
 * process id is the ADDRESS of the spawn call that bore it — an event,
 * minted by the tape, never reused.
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
export class LineBridge {
  private readonly buffers = new Map<"stdout" | "stderr", Uint8Array>()

  accept(event: Extract<ProcessEvent, Readonly<{ kind: "stdout" | "stderr" }>>): readonly Frame[] {
    const held = this.buffers.get(event.kind) ?? new Uint8Array(0)
    const joined = new Uint8Array(held.length + event.bytes.length)
    joined.set(held, 0)
    joined.set(event.bytes, held.length)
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

type Session = Readonly<{ child: Process; life: AbortController; face: string }>

type Died = Readonly<{
  code: number | null
  signal: string | null
  lingers: boolean
  out: readonly Uint8Array[]
  err: readonly Uint8Array[]
}>

type LaunchOutcome = Readonly<{ died: Died }> | Readonly<{ live: Readonly<{ frames: readonly Frame[] }> }>

/**
 * The session manager — the world's half: it holds the living, drains
 * each session once under its own lifetime signal, and writes every
 * frame onto the tape as an input wearing `process` provenance (THE TAPE
 * ACTIVATES — the daemon's words wake the machine the way a user's do).
 * A noisy daemon burning passes is the supervisor's affair, not this
 * one's.
 */
export class Processes {
  private readonly port: Port
  private readonly plane: Bytes
  private readonly inlineLimit: number
  private readonly live = new Map<string, Session>()

  constructor(seat: Readonly<{ port: Port; plane: Bytes; inlineLimit?: number }>) {
    this.port = seat.port
    this.plane = seat.plane
    this.inlineLimit = seat.inlineLimit ?? INLINE_LIMIT
  }

  /**
   * Launch under the watch: alive is a FACT, not a hope. The pair
   * settles only after the launch window or the terminal, whichever is
   * first — a program that dies at launch has its exit and output IN THE
   * PAIR (a live machine once narrated success over a corpse in the gap).
   * Frames buffered during the watch return to the caller: the spawn
   * gesture appends them BEHIND its own pair in one commit — the
   * legacy's frame+enqueue atomicity, bought by construction, so the
   * tape's order is the story's order with no race to schedule.
   */
  async launch(
    id: Hash,
    computer: Computer,
    launch: Launch,
    args: readonly string[],
    face: string,
    watchMs: number,
    firstInput?: string,
  ): Promise<LaunchOutcome> {
    const life = new AbortController()
    const child = await computer.spawn(launch, args, life.signal) // a throw is the caller's named fault
    if (firstInput !== undefined && firstInput !== "") {
      void child.writeStdin(utf8.encode(firstInput), life.signal).catch(() => undefined)
    }
    // the watch holds RAW chunks: a program that dies inside it tells its
    // pair exactly as run tells one (exitFact — one telling, and binary
    // output survives); the bridge starts framing only for the living
    const bridge = new LineBridge()
    const held = { stdout: [] as Uint8Array[], stderr: [] as Uint8Array[] }
    let exited: Readonly<{ code: number | null; signal: string | null; lingers: boolean }> | undefined
    let phase: "watch" | "live" = "watch"
    const drained = (async () => {
      for await (const event of child.events()) {
        if (event.kind === "exit") {
          if (phase === "watch") {
            exited = { code: event.code, signal: event.signal, lingers: child.lingers() }
          } else {
            this.live.delete(id as string)
            for (const frame of bridge.finish()) this.deliverFrame(id, frame)
            this.deliverExit(id, event.code, event.signal, child.lingers())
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
    this.live.set(id as string, { child, life, face })
    const frames: Frame[] = []
    for (const stream of ["stdout", "stderr"] as const) {
      for (const bytes of held[stream].splice(0)) frames.push(...bridge.accept({ kind: stream, bytes }))
    }
    return { live: { frames } }
  }

  /** A spawn that died within its watch tells its pair through the ONE
   * telling run uses — same plane, the manager's own inline ceiling. */
  deathFact(died: Died): ReturnType<typeof exitFact> {
    return exitFact(this.plane, this.inlineLimit, died.out, died.err, { code: died.code, signal: died.signal }, died.lingers)
  }

  /** The one spelling of a frame as tape content: inline text is context
   * material; large or undecodable bytes ride the plane as a descriptor
   * the input exposes. Live delivery and the spawn pair's appends both
   * speak through here. */
  frameParts(id: Hash, frame: Frame): Readonly<{ content: Content; descriptors: readonly Draft[] }> {
    if (frame.part.kind === "text" && frame.part.text.length <= this.inlineLimit) {
      return {
        content: [
          { kind: "json", value: { process: id as string, stream: frame.stream } },
          { kind: "text", text: frame.part.text },
        ],
        descriptors: [],
      }
    }
    const payload = frame.part.kind === "text" ? utf8.encode(frame.part.text) : frame.part.bytes
    const descriptor = descriptorOf(this.plane, payload, frame.part.kind === "text" ? "text/plain; charset=utf-8" : "application/octet-stream", "world")
    return {
      content: [
        { kind: "json", value: { process: id as string, stream: frame.stream, size: payload.length } },
        { kind: "block", block: idOf(descriptor) },
      ],
      descriptors: [descriptor],
    }
  }

  /** The one landing of a session's word — the descriptor lands BEFORE
   * the input that exposes it (an edge points only at what is written),
   * and a closed trace takes no input: the word dies with the session,
   * never crashing the drain. */
  private quietDeliver(content: Content, descriptors: readonly Draft[] = []): void {
    try {
      if (descriptors.length > 0) this.port.land(descriptors)
      this.port.deliver(content, "process")
    } catch {
      /* a closed trace takes no input */
    }
  }

  private deliverFrame(id: Hash, frame: Frame): void {
    const { content, descriptors } = this.frameParts(id, frame)
    this.quietDeliver(content, descriptors)
  }

  /** The exit input IS the truth of termination — escapees stated, never
   * settled over. */
  private deliverExit(id: Hash, code: number | null, signal: string | null, lingers: boolean): void {
    this.quietDeliver([
      { kind: "json", value: { process: id as string, exit: { code, signal }, ...(lingers ? { lingers: true } : {}) } },
    ])
  }

  session(id: Hash): Readonly<{ face: string }> | undefined {
    const held = this.live.get(id as string)
    return held === undefined ? undefined : { face: held.face }
  }

  /** Bounded like every trap: a full pipe under a program that stopped
   * reading would wedge the step forever on the write callback — the
   * lifetime signal is no way out of a LIVING process, so the gesture
   * carries its own wall clock.
   *
   * The gesture writes a LINE: a missing trailing newline is appended,
   * the mirror of the output side's line framing — a deterministic hint
   * the machine performs itself, never dictates. A live model sent
   * `initialize` to a line-delimited JSON-RPC server three times without
   * the terminator and the server sat silent on a full buffer; silence
   * never faults, so there was no point of failure to teach at. */
  async write(id: Hash, text: string, end: boolean, budgetMs = 5000): Promise<number> {
    const held = this.live.get(id as string)
    if (held === undefined) throw new Error("no live process wears this id")
    const bytes = utf8.encode(text === "" || text.endsWith("\n") ? text : `${text}\n`)
    let patience: ReturnType<typeof setTimeout> | undefined
    const clock = new Promise<never>((_, refuse) => {
      patience = setTimeout(() => refuse(new Error("the pipe did not accept the bytes — the program is not reading its stdin")), budgetMs)
    })
    try {
      if (bytes.length > 0) await Promise.race([held.child.writeStdin(bytes, held.life.signal), clock])
      if (end) await Promise.race([held.child.closeStdin(), clock])
    } finally {
      if (patience !== undefined) clearTimeout(patience)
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
   * machine as an orphan (revival is the next floor; today's honesty is
   * the TERM). */
  suspendAll(): void {
    for (const held of this.live.values()) held.life.abort()
  }
}

/** The instrument's wire, resident with its handler — control rides the
 * code, never the partition (the ring is content, writable by programs). */
export const SPAWN_WIRE: ToolWire = {
  "name": "spawn",
  "description": "Start a STANDING process on the host computer — a program that must outlive one invocation (servers, watchers, protocol clients). The program resolves exactly as in run: an address or name of a typed bytes descriptor, a #! text, or ONE command line. The pair settles after a short launch watch: a program that dies within it returns its exit and output right here and nothing stands; a live one returns { process, face } — the id its words will carry. Its output then arrives as inputs wearing process provenance ({ process, stream } beside the text; large or binary output arrives as a plane descriptor), and an { exit } input is the ONE truth of termination. Feed it with stdin { process, input }, end it with stop { process }. Waiting is idle: the next input wakes you — never poll or sleep.",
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
      }
    },
    "required": [
      "program"
    ]
  }
}

/**
 * spawn: a program that must outlive one invocation — the persistent
 * gesture beside the bounded run. The program resolves through the ONE
 * road run uses; the id the pair teaches is the call's own address.
 */
export const processSpawn = (
  seat: Readonly<{ computer: Computer; plane: Bytes; processes: () => Processes; watchMs?: number }>,
): Handler => {
  const watchMs = seat.watchMs ?? 1000
  return async ({ read, registers, args, call }) => {
    const gesture = readProgramCall(read, registers, seat.plane, args,
      'spawn { program: address | name | one-line command, args?: ["…"], input?: "first stdin bytes" } starts a standing process')
    if ("refused" in gesture) return gesture.refused
    let outcome: LaunchOutcome
    try {
      outcome = await seat.processes().launch(call, seat.computer, gesture.launch, gesture.argv, gesture.face, watchMs, gesture.note)
    } catch (error) {
      return spawnFailure(error)
    }
    if ("died" in outcome) {
      const death = seat.processes().deathFact(outcome.died)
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
    // the watch's early words ride the pair's own commit as inputs BEHIND
    // it — the frame+enqueue atomicity, by construction (each input an
    // event leading with the moment before it, the monitor's pattern)
    const appends: Draft[] = []
    let moment: Hash = call
    for (const frame of outcome.live.frames) {
      const { content, descriptors } = seat.processes().frameParts(call, frame)
      appends.push(...descriptors)
      const delivered = draftOf({ kind: "input", content }, "process", moment)
      appends.push(delivered)
      moment = idOf(delivered)
    }
    return {
      content: [
        {
          kind: "json",
          value: {
            process: call as string,
            face: gesture.face,
            note: "the program stands; its words arrive as inputs wearing process provenance and carrying this id — stdin { process, input } feeds it, stop { process } ends it, and only a recorded exit input proves termination",
          },
        },
      ],
      ...(appends.length === 0 ? {} : { appends }),
    }
  }
}

/** The shared read of a gesture's process target: a spelled address or a
 * bound name — the id is a tape address, so the addressing law answers. */
const targetOf = (read: BlockReader, registers: Registers, args: Readonly<{ [key: string]: Json }>): Hash | undefined => {
  const spelled = typeof args["process"] === "string" ? args["process"] : undefined
  return spelled === undefined ? undefined : resolve(read, registers, spelled)
}

const PROCESS_HINT = "no live process wears this id — spawn one, or read its exit input on the tape"

/** The pipe's wire, resident like the gesture. */
export const STDIN_WIRE: ToolWire = {
  "name": "stdin",
  "description": "Write a LINE into a standing process's stdin — the pipe, not the tape. A missing trailing newline is appended (line protocols answer on the terminator; the output side frames by lines too). end: true closes the pipe after writing, declaring the LAST write — most servers exit on EOF, so keep the pipe open while the conversation lives. The pair states { written }; the process answers, if it answers, as its own inputs on the tape — do not poll for them.",
  "parameters": {
    "type": "object",
    "properties": {
      "process": {
        "type": "string",
        "description": "the id the spawn pair taught (a tape address; a bound name resolves too)"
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

/** stdin: write into a standing process — the pipe, not the tape. */
export const processStdin = (seat: Readonly<{ processes: () => Processes; budgetMs?: number }>): Handler => {
  return async ({ read, registers, args }) => {
    const input = argsOf(args)
    const target = targetOf(read, registers, input)
    if (target === undefined) {
      return failure("process_unknown", { expected: 'stdin { process: the id the spawn pair taught, input: "bytes", end?: true }' })
    }
    const note = typeof input["input"] === "string" ? input["input"] : ""
    const end = input["end"] === true
    if (note === "" && !end) {
      return failure("stdin_input_missing", { expected: "input: the bytes to write, or end: true to close the pipe" })
    }
    try {
      const written = await seat.processes().write(target, note, end, seat.budgetMs)
      return { content: [{ kind: "json", value: { process: target as string, written, ...(end ? { closed: true } : {}) } }] }
    } catch (error) {
      return failure("stdin_refused", {
        observed: String(error instanceof Error ? error.message : error).slice(0, 120),
        hint: PROCESS_HINT,
      })
    }
  }
}

/** The stop's wire, resident like the gesture. */
export const STOP_WIRE: ToolWire = {
  "name": "stop",
  "description": "End a standing process: TERM to its whole group, KILL after a grace. The ack is only the ask — the { exit } input arriving on the tape is the truth of termination; escapees the program left behind are stated there as lingers.",
  "parameters": {
    "type": "object",
    "properties": {
      "process": {
        "type": "string",
        "description": "the id the spawn pair taught (a tape address; a bound name resolves too)"
      }
    },
    "required": [
      "process"
    ]
  }
}

/** stop: end a standing process — TERM to its whole group, KILL after
 * the grace. The ack is the ask; the exit input is the truth. */
export const processStop = (seat: Readonly<{ processes: () => Processes }>): Handler => {
  return ({ read, registers, args }) => {
    const input = argsOf(args)
    const target = targetOf(read, registers, input)
    if (target === undefined || !seat.processes().stop(target)) {
      return failure("process_unknown", {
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
