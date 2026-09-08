import { encodeUtf8, decodeUtf8 } from "../utils/utf8.ts"
import { observeSafely } from "../utils/observation.ts"
import { encodeHex } from "../utils/hex.ts"
import { encodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { requestId } from "../processor/record.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { REFERENCE_PATTERN, reference } from "../processor/references.ts"
import type { Computer, ComputerEvent, ComputerLaunch, ComputerProcess } from "./computer.ts"

/** An observation of a live process ends when it exits, when its output has been quiet this long, or at the caller's bound. */
const SETTLE_MS = 500
/** Bounds for a wait the caller did not spell: typed input is expected to echo, a session to show its first words. */
const SPAWN_WAIT_MS = 10_000
const STDIN_WAIT_MS = 2_000
/** The foreground wall: past it a bash command is stopped and the receipt says so with everything it said. */
const BASH_WALL_MS = 120_000
/** A stream within this bound rests in the receipt; a longer one rests once as its own Block the receipt names. */
const INLINE_BYTES = 8_192
/** One archetype behind one door: any process expected to outlive one foreground wall runs under spawn. Nothing but a
 * child frame's result or operator input wakes this machine; a process is read by stdin. What the process outlives
 * is the computer's own law: the shared computer keeps it, the sandbox ends with the machine. */
const spawnRoad = (persistent: boolean): string => `Any process expected to outlive one foreground wall, a server, a REPL, a watcher, a job whose end is awaited, runs under spawn: its output and its exit are read by stdin {process, waitMs}, which returns when the process exits, its output pauses, or waitMs elapses; nothing but a child frame's result or operator input wakes this machine. ${persistent ? "It stays after this machine stops, as long as the computer stands." : "It ends with this machine's sandbox."}`
const RECEIPT_FIELDS = `The receipt: ok (the line ran, whatever it returned), exitCode and signal, ms, cwd (the directory the line started in), stdout and stderr (inline within ${INLINE_BYTES} bytes together, else the larger rests as its own Block the receipt names with its size and head), truncated (output past the bound was dropped), concurrent (how many calls the same generation launched alongside), left (processes alive in the line's group after the shell exited, "pid command" each), note (words on the exit code, the wall or the survivors).`
const HEAD_CHARS = 1_024
const ENDED_REMEMBERED = 256
const STILL_RUNNING = "still running: stdin {process, waitMs} returns further output or the exit; stop ends the process"
const PROCESS_FIELDS = "The receipt: process (the identity stdin and stop take), state (running or exited), events (ordered stdout, stderr and exit, each with its bytes or code), cwd, truncated (output past the bound was dropped), note."
/** The shell's reserved exit statuses, spelled as the receipt spells a signal: a silenced stderr hides their words. */
const EXIT_WORDS: Readonly<Record<number, string>> = { 126: "exit 126: a command on the line was found but is not executable", 127: "exit 127: a command on the line was not found", 141: "exit 141: a writer in the pipeline was stopped by SIGPIPE when its reader, such as head, closed early; the output shown is what the reader took" }
const IDENTITY = /^[0-9a-f]{64}$/

type Observation = Readonly<{ state: "running" | "exited"; events: readonly ComputerEvent[]; truncated: boolean }>

/** Process lifecycle observations: launch, exit, the machine letting a process go, and its shutdown. No command text. */
export type ComputerTrace =
  | Readonly<{ kind: "computer.launch"; process: string; tool: "bash" | "spawn" }>
  | Readonly<{ kind: "computer.exit"; process: string; code: number | null; signal: string | null; outputBytes: number; truncated: boolean }>
  | Readonly<{ kind: "computer.release"; process: string; outputBytes: number }>
  | Readonly<{ kind: "computer.shutdown"; sessions: number; foreground: number }>
type Run = Readonly<{ events: readonly ComputerEvent[]; timedOut: boolean; ms: number; truncated: boolean; produced: number }>

/** Output is text when its bytes are UTF-8 and {hex} otherwise: the law every projected Block obeys. */
const textOrHex = (bytes: Uint8Array): Json => {
  try { return decodeUtf8(bytes) } catch { return { hex: encodeHex(bytes) } }
}

const eventJson = (event: ComputerEvent): Json => event.kind === "exit"
  ? { exit: { code: event.code, signal: event.signal } }
  : { [event.kind]: textOrHex(event.bytes) }

const concat = (left: Uint8Array, right: Uint8Array): Uint8Array => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

/** Adjacent chunks of one stream are one chunk: a split point carries no information. */
const coalesce = (events: readonly ComputerEvent[]): ComputerEvent[] => {
  const out: ComputerEvent[] = []
  for (const event of events) {
    const last = out.at(-1)
    if (event.kind !== "exit" && last !== undefined && last.kind === event.kind) out[out.length - 1] = { kind: event.kind, bytes: concat(last.bytes, event.bytes) }
    else out.push(event)
  }
  return out
}

/** The length of a trailing incomplete UTF-8 sequence: 0 through 3 bytes still waiting for their continuation. */
const incompleteTail = (bytes: Uint8Array): number => {
  for (let back = 1; back <= 3 && back <= bytes.length; back += 1) {
    const byte = bytes[bytes.length - back]!
    if ((byte & 0b1100_0000) === 0b1000_0000) continue
    const need = byte >= 0xf0 && byte <= 0xf4 ? 4 : byte >= 0xe0 && byte <= 0xef ? 3 : byte >= 0xc2 && byte <= 0xdf ? 2 : 1
    return need > back ? back : 0
  }
  return 0
}

/** THE OBSERVATION ROAD: a stream within the inline bound rests in the receipt; a longer one rests once as an
 * addressed Block the receipt names with its size and head, so the model pages it with load or places it with
 * write_file {from} without retyping a character. */
const streamJson = (memory: Memory, bytes: Uint8Array, inline = INLINE_BYTES): Json => {
  if (bytes.length === 0) return ""
  if (bytes.length <= inline) return textOrHex(bytes)
  const address = reference(memory.append(bytes, []))
  try {
    const text = decodeUtf8(bytes)
    return { address, bytes: bytes.length, head: text.slice(0, HEAD_CHARS) }
  } catch {
    return { address, bytes: bytes.length }
  }
}

class Session {
  readonly #process: ComputerProcess
  readonly #limit: number
  readonly #events: ComputerEvent[] = []
  readonly #waiters = new Set<() => void>()
  readonly #driving: Promise<void>
  #bytes = 0
  #done = false
  #exit: Extract<ComputerEvent, { kind: "exit" }> | undefined

  readonly #launched = performance.now()

  constructor(process: ComputerProcess, limit: number) {
    this.#process = process
    this.#limit = limit
    this.#driving = this.#drive()
  }

  /** What the ledger says of a live session: its age and how much it has said. */
  get standing(): Readonly<{ ms: number; outputBytes: number }> {
    return { ms: Math.round(performance.now() - this.#launched), outputBytes: this.#bytes }
  }

  get cwd(): string {
    return this.#process.cwd
  }

  /** Resolves when the process has ended, with its exit event when one arrived and the output bytes it produced. */
  get ended(): Promise<Readonly<{ exit: Extract<ComputerEvent, { kind: "exit" }> | undefined; bytes: number; truncated: boolean }>> {
    return this.#driving.then(() => ({ exit: this.#exit, bytes: this.#bytes, truncated: this.#bytes > this.#limit }))
  }

  /** A process that has exited takes nothing: the write is 0 and the exit is delivered by the observation that follows. */
  async write(bytes: Uint8Array, end: boolean, signal?: AbortSignal): Promise<number> {
    if (this.#done) return 0
    const written = bytes.length === 0 ? 0 : await this.#process.write(bytes, signal)
    if (end) await this.#process.close()
    return written
  }

  get exited(): boolean {
    return this.#done
  }

  /** While the process lives, an incomplete trailing UTF-8 sequence waits for its continuation. */
  async observe(timeoutMs: number, signal?: AbortSignal): Promise<Observation> {
    const deadline = performance.now() + timeoutMs
    while (!this.#done) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      const settling = this.#events.length > 0
      const woke = await this.#wait(settling ? Math.min(SETTLE_MS, remaining) : remaining, signal)
      if (settling && !woke) break
    }
    const events = coalesce(this.#events.splice(0))
    const last = events.at(-1)
    if (!this.#done && last !== undefined && last.kind !== "exit") {
      const held = incompleteTail(last.bytes)
      if (held > 0) {
        this.#events.unshift({ kind: last.kind, bytes: last.bytes.slice(last.bytes.length - held) })
        const kept = last.bytes.slice(0, last.bytes.length - held)
        if (kept.length === 0) events.pop()
        else events[events.length - 1] = { kind: last.kind, bytes: kept }
      }
    }
    return { state: this.#done ? "exited" : "running", events, truncated: this.#bytes > this.#limit }
  }

  /** A foreground run: to termination, or to the wall, where the process is stopped. Everything it said is kept. */
  async run(wallMs: number, signal?: AbortSignal): Promise<Run> {
    const started = performance.now()
    const deadline = started + wallMs
    while (!this.#done) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) break
      await this.#wait(remaining, signal)
    }
    const timedOut = !this.#done
    if (timedOut) {
      await this.#process.stop()
      await this.#driving
    }
    return { events: coalesce(this.#events.splice(0)), timedOut, ms: Math.round(performance.now() - started), truncated: this.#bytes > this.#limit, produced: this.#bytes }
  }

  async stop(): Promise<Observation> {
    await this.#process.stop()
    await this.#driving
    return this.observe(0)
  }

  /** The machine lets go: no further output is read, and the process stays as the computer keeps it. */
  release(): void {
    this.#process.release()
  }

  async #drive(): Promise<void> {
    try {
      for await (const event of this.#process.events()) {
        if (event.kind === "exit") { this.#exit = event; this.#events.push(event) }
        else {
          const remaining = this.#limit - this.#bytes
          if (remaining > 0) this.#events.push({ kind: event.kind, bytes: event.bytes.slice(0, remaining) })
          this.#bytes += event.bytes.length
        }
        if (event.kind === "exit") this.#done = true
        this.#notify()
      }
    } finally {
      this.#done = true
      this.#notify()
    }
  }

  /** Resolves true when the process produced an event or ended, false when the bound elapsed first. */
  #wait(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    return new Promise((resolve, reject) => {
      const settle = (woke: boolean) => (): void => {
        clearTimeout(timer)
        this.#waiters.delete(notified)
        signal?.removeEventListener("abort", abort)
        resolve(woke)
      }
      const notified = settle(true)
      const abort = (): void => {
        clearTimeout(timer)
        this.#waiters.delete(notified)
        reject(signal?.reason)
      }
      const timer = setTimeout(settle(false), timeoutMs)
      this.#waiters.add(notified)
      signal?.addEventListener("abort", abort, { once: true })
    })
  }

  #notify(): void {
    for (const waiter of [...this.#waiters]) waiter()
  }
}

/** A WAIT NEVER OUTLIVES THE RUN: a wait stands at the lesser of what was asked and the run's remaining wall clock. */
const withinRun = (ms: number, invocation: ToolInvocation): number => invocation.remainingMs === undefined ? ms : Math.max(1, Math.min(ms, invocation.remainingMs))

const bound = (name: string, value: Json | undefined, fallback: number): number => {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || (value as number) <= 0) throw new Error(`${name} must be a positive integer`)
  return value as number
}

const processName = (value: Json | undefined): string => {
  if (typeof value !== "string" || value === "") throw new Error("process must be a non-empty string")
  return value
}

const launchArguments = (name: string, args: Readonly<Record<string, Json>>, extra: readonly string[]): Readonly<{ command: string; cwd?: string; environment?: Readonly<Record<string, string>> }> => {
  exactArguments(args, ["command"], ["cwd", "environment", ...extra])
  const command = args["command"]
  if (typeof command !== "string" || command === "") throw new Error(`${name}.command must be a non-empty string`)
  const cwd = args["cwd"]
  if (cwd !== undefined && typeof cwd !== "string") throw new Error(`${name}.cwd must be a string`)
  const environment = args["environment"]
  if (environment !== undefined && (!isJsonObject(environment) || Object.values(environment).some((value) => typeof value !== "string"))) throw new Error(`${name}.environment must be a string map`)
  return Object.freeze({ command, ...(cwd === undefined ? {} : { cwd }), ...(environment === undefined ? {} : { environment: environment as Readonly<Record<string, string>> }) })
}

const stdinArguments = (memory: Memory, argument: Address, args: Readonly<Record<string, Json>>): Readonly<{
  process: string
  text?: string
  from?: Address
  end: boolean
  waitMs: number
}> => {
  exactArguments(args, ["process"], ["text", "from", "end", "waitMs"])
  const process = processName(args["process"])
  const text = args["text"]
  const from = args["from"]
  if (text !== undefined && typeof text !== "string") throw new Error("stdin.text must be a string")
  if (from !== undefined && typeof from !== "string") throw new Error("stdin.from must be a reference")
  if (text !== undefined && from !== undefined) throw new Error("stdin takes text or from, not both")
  const end = args["end"] ?? false
  if (typeof end !== "boolean") throw new Error("stdin.end must be boolean")
  return Object.freeze({ process, ...(text === undefined ? {} : { text }), ...(from === undefined ? {} : { from: argumentEdge(memory, argument, from, "stdin.from") }), end, waitMs: bound("waitMs", args["waitMs"], STDIN_WAIT_MS) })
}

/** The receipt of a live process states what stands: the output so far, and the road to the rest. */
const observed = (memory: Memory, process: string, observation: Observation, extra: Readonly<Record<string, Json>> = {}): Address => memory.append(encodeJson({
  process,
  state: observation.state,
  events: observation.events.map(eventJson),
  ...(observation.truncated ? { truncated: true } : {}),
  ...(observation.state === "running" ? { note: STILL_RUNNING } : {}),
  ...extra,
}), [])

export class ComputerTools {
  readonly tools: readonly Tool[]
  readonly #computer: Computer
  readonly #outputBytes: number
  readonly #sessions = new Map<string, Session>()
  readonly #foreground = new Set<Session>()
  readonly #ended = new Set<string>()
  readonly #effects = new Map<string, Promise<Address>>()
  readonly #observe: ((event: ComputerTrace) => void) | undefined
  readonly #persistent: boolean

  /** persistent: whether a process this machine lets go outlives it (the shared computer) or ends with it (a sandbox). */
  constructor(computer: Computer, outputBytes: number, observe?: (event: ComputerTrace) => void, persistent = true) {
    this.#persistent = persistent
    if (!Number.isSafeInteger(outputBytes) || outputBytes <= 0) throw new Error("outputBytes must be a positive integer")
    this.#computer = computer
    this.#outputBytes = outputBytes
    this.#observe = observeSafely(observe)
    this.tools = Object.freeze([this.#bash(), this.#spawn(), this.#stdin(), this.#stop()])
  }

  /** THE PROCESS IS THE COMPUTER'S: shutdown stops the foreground lines it interrupts and lets every session go; a
   * spawned process stays as the computer keeps it, like a file the machine wrote. */
  async shutdown(): Promise<void> {
    this.#observe?.({ kind: "computer.shutdown", sessions: this.#sessions.size, foreground: this.#foreground.size })
    for (const session of this.#sessions.values()) session.release()
    await Promise.all([...this.#foreground].map((session) => session.stop()))
    this.#sessions.clear()
    this.#foreground.clear()
  }

  #once(invocation: ToolInvocation, effect: () => Promise<Address>): Promise<Address> {
    const id = requestId(invocation.request, invocation.slot)
    const standing = this.#effects.get(id)
    if (standing !== undefined) return standing
    const pending = effect()
    this.#effects.set(id, pending)
    return pending
  }

  async #launch(id: string, tool: "bash" | "spawn", launch: Omit<ComputerLaunch, "request">, signal?: AbortSignal): Promise<Session> {
    const process = await this.#computer.spawn({ request: id, ...launch }, signal ?? new AbortController().signal)
    const session = new Session(process, this.#outputBytes)
    if (this.#observe !== undefined) {
      const observe = this.#observe
      observe({ kind: "computer.launch", process: id, tool })
      void session.ended.then(({ exit, bytes, truncated }) => observe(exit === undefined
        ? { kind: "computer.release", process: id, outputBytes: bytes }
        : { kind: "computer.exit", process: id, code: exit.code, signal: exit.signal, outputBytes: bytes, truncated }))
    }
    return session
  }

  /** THE OBSERVATION NAMES WHAT LIVES: the processes attached to this machine, for the observation before a generation. */
  ledger(): readonly Json[] {
    return [...this.#sessions.entries()].filter(([, session]) => !session.exited).map(([process, session]) => ({ process, state: "running", ...session.standing }))
  }

  /** A process identity is the process field of a spawn receipt, <request>:<slot>; an identity spelled without its
   * slot resolves when exactly one live process carries that request. Anything else is refused with the live list. */
  #session(name: string): Session {
    const exact = this.#sessions.get(name)
    if (exact !== undefined) return exact
    if (IDENTITY.test(name)) {
      const matches = [...this.#sessions.keys()].filter((key) => key.startsWith(`${name}:`))
      if (matches.length === 1) return this.#sessions.get(matches[0]!)!
    }
    const ended = this.#ended.has(name) || (IDENTITY.test(name) && [...this.#ended].some((key) => key.startsWith(`${name}:`)))
    const live = [...this.#sessions.keys()]
    throw new Error(`process does not stand: ${name}${ended ? " (it exited and its exit was delivered; a delivered exit needs no stop, and to talk to such a program again, spawn it again)" : ""}. ${live.length === 0 ? "No process is attached to this machine" : `Attached: ${live.slice(0, 5).join(", ")}${live.length > 5 ? ` and ${live.length - 5} more` : ""}`}. A process identity is the process field of a spawn receipt, <request>:<slot>; a finished command needs no stop.`)
  }

  /** A delivered exit ends the session: its output was handed over, its identity is remembered as ended. */
  #settle(id: string, observation: Observation): void {
    if (observation.state !== "exited") return
    this.#sessions.delete(id)
    this.#ended.add(id)
    if (this.#ended.size > ENDED_REMEMBERED) this.#ended.delete(this.#ended.values().next().value as string)
  }

  #bash(): Tool {
    const definition: ToolDefinition = {
      name: "bash",
      description: `Run one shell line to termination under bash -o pipefail -lc (a pipeline fails when any stage fails), starting in the workspace root, or in cwd when given. Pipes, redirects, heredocs and cd work as typed within the line, and the line's directory and variables end with it: the next line starts fresh. Do not wrap the line in bash -c or quote it again. input is complete stdin, written whole before EOF; absent, stdin starts closed. Past timeoutMs (default ${BASH_WALL_MS}) the line's process group is ended and the receipt says so with everything it said; a wall never outlives the run's remaining wall clock. The line returns when the shell exits: a child it leaves in the background, cmd &, is named in the receipt's left field${this.#persistent ? " and stays on the computer untracked, its output going where the line sent it" : " and ends with the line's sandbox"}. ${RECEIPT_FIELDS} ${spawnRoad(this.#persistent)}`,
      parameters: {
        type: "object",
        required: ["command"],
        additionalProperties: false,
        properties: {
          command: { type: "string" },
          cwd: { type: "string" },
          environment: { type: "object", additionalProperties: { type: "string" } },
          input: { type: "string" },
          timeoutMs: { type: "integer", minimum: 1 },
        },
      },
    }
    return {
      definition,
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = argumentObject(memory, invocation.argument, "bash")
        const launch = launchArguments("bash", args, ["input", "timeoutMs"])
        const input = args["input"]
        if (input !== undefined && typeof input !== "string") throw new Error("bash.input must be a string")
        const asked = bound("bash.timeoutMs", args["timeoutMs"], BASH_WALL_MS)
        const wall = withinRun(asked, invocation)
        const id = requestId(invocation.request, invocation.slot)
        const session = await this.#launch(id, "bash", launch, signal)
        this.#foreground.add(session)
        try {
          await session.write(input === undefined ? new Uint8Array() : encodeUtf8(input), true, signal)
          const run = await session.run(wall, signal)
          const exit = run.events.find((event) => event.kind === "exit")
          const words = exit?.kind === "exit" && exit.code !== null ? EXIT_WORDS[exit.code] : undefined
          const stream = (kind: "stdout" | "stderr"): Uint8Array => {
            let held: Uint8Array = new Uint8Array()
            for (const event of run.events) if (event.kind === kind) held = concat(held, event.bytes)
            return held
          }
          const left = exit?.kind === "exit" ? exit.left : undefined
          const out = stream("stdout")
          const err = stream("stderr")
          // THE RECEIPT FITS ITS WINDOW: both streams share one inline bound, so the receipt is read whole.
          const inline = out.length + err.length <= INLINE_BYTES ? INLINE_BYTES : Math.floor(INLINE_BYTES / 2)
          const road = spawnRoad(this.#persistent)
          const notes = [
            words,
            ...(run.timedOut ? [`the foreground wall stood at ${wall} ms${wall < asked ? ` (the run's remaining wall clock, less than the ${asked} ms asked)` : ""} and the line's process group was ended; stdout holds ${out.length} bytes and stderr ${err.length}${run.truncated ? ` of ${run.produced} produced before the ${this.#outputBytes}-byte bound` : ""}${out.length + err.length === 0 ? "; nothing was said" : ""}. ${road}`] : []),
            ...(left === undefined ? [] : [`left alive after the shell exited: ${left.join(", ")}; ${this.#persistent ? "they stay on the computer untracked, their output going where the line sent it" : "they end with the line's sandbox"}. ${road}`]),
          ].filter((note): note is string => note !== undefined)
          return appendValue(memory, {
            ok: true,
            exitCode: exit?.kind === "exit" ? exit.code : null,
            signal: exit?.kind === "exit" ? exit.signal : null,
            ms: run.ms,
            cwd: session.cwd,
            ...(invocation.batch !== undefined && invocation.batch > 1 ? { concurrent: invocation.batch } : {}),
            stdout: streamJson(memory, out, inline),
            stderr: streamJson(memory, err, inline),
            ...(run.truncated ? { truncated: true } : {}),
            ...(left === undefined ? {} : { left }),
            ...(notes.length === 0 ? {} : { note: notes.join(" ") }),
            ...(run.timedOut ? { outcome: "timeout" } : {}),
          }, "bash receipt")
        } finally {
          this.#foreground.delete(session)
        }
      }),
    }
  }

  #spawn(): Tool {
    const definition: ToolDefinition = {
      name: "spawn",
      description: `Start one persistent process from one shell line under bash -lc, in the workspace root or in cwd: any process expected to outlive one foreground wall, a server, a REPL, a watcher, a job whose end is awaited. The process belongs to the computer, like a file this machine writes: ${this.#persistent ? "it stays after this machine stops, as long as the computer stands, until it exits or stop ends it" : "it runs until it exits, stop ends it, or this machine's sandbox ends"}. For a command that runs and finishes within one wall, use bash. ${PROCESS_FIELDS} The response carries the output so far and returns when the process exits, when its output pauses, or after waitMs (default ${SPAWN_WAIT_MS}); the returned process identity works with stdin and stop until the process exits.`,
      parameters: {
        type: "object",
        required: ["command"],
        additionalProperties: false,
        properties: {
          command: { type: "string" },
          cwd: { type: "string" },
          environment: { type: "object", additionalProperties: { type: "string" } },
          waitMs: { type: "integer", minimum: 1 },
        },
      },
    }
    return {
      definition,
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = argumentObject(memory, invocation.argument, "spawn")
        const launch = launchArguments("spawn", args, ["waitMs"])
        const waitMs = withinRun(bound("spawn.waitMs", args["waitMs"], SPAWN_WAIT_MS), invocation)
        const id = requestId(invocation.request, invocation.slot)
        // The process is the computer's: a cancelled run cancels this observation, never the process.
        const session = await this.#launch(id, "spawn", launch)
        this.#sessions.set(id, session)
        const observation = await session.observe(waitMs, signal)
        this.#settle(id, observation)
        return observed(memory, id, observation, { cwd: session.cwd })
      }),
    }
  }

  #stdin(): Tool {
    const definition: ToolDefinition = {
      name: "stdin",
      description: `Write to a running process and observe one bounded response. text is typed input: unless end closes stdin, a missing final newline is appended so a line-reading program receives a complete line. from sends one visible Block's exact bytes. end closes stdin after the write. The response returns when the process exits, its output pauses, or waitMs elapses (default ${STDIN_WAIT_MS}); stdin with neither text nor from only observes.`,
      parameters: {
        type: "object",
        required: ["process"],
        additionalProperties: false,
        properties: {
          process: { type: "string" },
          text: { type: "string" },
          from: { type: "string", pattern: REFERENCE_PATTERN },
          end: { type: "boolean" },
          waitMs: { type: "integer", minimum: 1 },
        },
      },
    }
    return {
      definition,
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = stdinArguments(memory, invocation.argument, argumentObject(memory, invocation.argument, "stdin"))
        const session = this.#session(args.process)
        const id = [...this.#sessions.entries()].find(([, held]) => held === session)![0]
        let bytes: Uint8Array = new Uint8Array()
        let newlineAppended = false
        if (args.text !== undefined) {
          newlineAppended = !args.end && !args.text.endsWith("\n")
          bytes = encodeUtf8(newlineAppended ? `${args.text}\n` : args.text)
        }
        if (args.from !== undefined) {
          const block = memory.get(args.from)
          if (block === undefined) throw new Error(`stdin source does not stand: ${args.from}`)
          bytes = block.data()
        }
        const exited = session.exited
        const written = await session.write(bytes, args.end, signal)
        const observation = await session.observe(withinRun(args.waitMs, invocation), signal)
        this.#settle(id, observation)
        return observed(memory, id, observation, { written, ...(newlineAppended && written > 0 ? { newlineAppended: true } : {}), ...(exited && bytes.length > 0 ? { note: "the process had exited before this input; nothing was written, and its exit is delivered here" } : {}) })
      }),
    }
  }

  #stop(): Tool {
    const definition: ToolDefinition = {
      name: "stop",
      description: "Stop one running process and return its remaining ordered output and exit event. A process whose exit was already delivered needs no stop.",
      parameters: { type: "object", required: ["process"], additionalProperties: false, properties: { process: { type: "string" } } },
    }
    return {
      definition,
      execute: (memory, invocation) => this.#once(invocation, async () => {
        const args = argumentObject(memory, invocation.argument, "stop")
        exactArguments(args, ["process"])
        const session = this.#session(processName(args["process"]))
        const id = [...this.#sessions.entries()].find(([, held]) => held === session)![0]
        const observation = await session.stop()
        this.#settle(id, { ...observation, state: "exited" })
        return observed(memory, id, observation)
      }),
    }
  }
}
