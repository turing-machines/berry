import { reference } from "../processor/references.ts"
import type { Changes, FileChange, Workspace } from "./workspace.ts"
import { encodeUtf8 } from "../utils/utf8.ts"
import { observeSafely } from "../utils/observation.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { ToolDefinition } from "../model.ts"
import { requestId } from "../processor/record.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation, argumentOwners, type ArgumentOwners } from "../processor/invocation.ts"
import { REFERENCE_PATTERN } from "../utils/reference-text.ts"
import type { Computer, ComputerLaunch } from "./computer.ts"
import { Session, type Until } from "./session.ts"
import { livenessWords, sizeWords } from "../processor/liveness.ts"
import { INLINE_BYTES, concat, observed, streamJson, type Observation } from "./receipt.ts"

/** Bounds for a wait the caller did not spell: typed input is expected to echo, a session to show its first words. */
const SPAWN_WAIT_MS = 10_000
const STDIN_WAIT_MS = 2_000
/** The foreground wall: past it a bash command is stopped and the receipt says so with everything it said. */
const BASH_WALL_MS = 120_000
/** One archetype behind one door: any process expected to outlive one foreground wall runs under spawn. Nothing but a
 * child frame's result or operator input wakes this machine; a process is read by stdin. What the process outlives
 * is the computer's own law: the shared computer keeps it, the sandbox ends with the machine. */
const spawnRoad = (persistent: boolean): string => `Any process expected to outlive one foreground wall, a server, a REPL, a watcher, a job whose end is awaited, runs under spawn: its output and its exit are read by stdin {process, waitMs}, which returns when the process exits, its output pauses, or waitMs elapses; nothing but a child frame's result or operator input wakes this machine. ${persistent ? "It stays after this machine stops, as long as the computer stands." : "It ends with this machine's sandbox."}`
const RECEIPT_FIELDS = `The receipt: ok (the line ran, whatever it returned), exitCode and signal, ms, cwd (the directory the line started in), files (the workspace files the line created, changed or removed, a changed or removed file with the address its bytes stand at when the machine had seen them: write_file {path, from} puts them back; the survey does not enter .git, node_modules, .tmp or .berry), stdout and stderr (inline within ${INLINE_BYTES} bytes together, else the larger rests as its own Block the receipt names with its size, the part shown and the head, so a line never trims its output with head, tail or a redirect to spare this window: the receipt is bounded on its own, the journal keeps the whole, and trimming hides a program's own progress from the journal and the liveness), truncated (output past the bound was dropped), concurrent (how many calls the same generation launched alongside), left (processes alive in the line's group after the shell exited, "pid command" each), note (words on the exit code, the wall or the survivors), liveness (past the wall, the kernel's numbers on the line that goes on: CPU time it used and what its youngest process is doing), journal (the directory on the computer whose out and err files hold the line's whole stdout and stderr, kept after it ends: copy bytes from there, never retype an output); past the wall also outcome released, process and delivered.`
const ENDED_REMEMBERED = 256
/** The signals a line most often ends by, spelled so a silent stderr does not hide a crash. */
const SIGNAL_WORDS: Readonly<Record<string, string>> = { SIGSEGV: ", a segmentation fault: a program on the line crashed", SIGABRT: ", an abort: an assertion or a runtime fault", SIGKILL: ", a kill -9, or the kernel's memory killer", SIGBUS: ", a bus error: a program on the line crashed", SIGFPE: ", an arithmetic fault" }
const PROCESS_FIELDS = "The receipt: process (the identity stdin and stop take), state (running or exited), events (ordered stdout, stderr and exit, each with its bytes or code; an exit names in left the processes it left alive and in overflow the bytes at which the journal's bound stopped it), delivered (the journal cursor: bytes of each stream delivered so far), liveness (while it runs, the kernel's numbers: CPU time since the last look, and its youngest process with its state, the function it waits in and its stdin), journal (the directory on the computer holding the process's out and err files, readable with bash at any time), cwd, truncated (output past the bound was dropped), note. until names what the wait is for: output (the default, the next pause in output) or exit."
/** The shell's reserved exit statuses, spelled as the receipt spells a signal: a silenced stderr hides their words. */
const EXIT_WORDS: Readonly<Record<number, string>> = { 124: "exit 124: the timeout utility on the line ended a command at the time limit the line gave it; the command did not fail on its own", 126: "exit 126: a command on the line was found but is not executable", 127: "exit 127: a command on the line was not found", 141: "exit 141: a writer in the pipeline was stopped by SIGPIPE when its reader, such as head, closed early; the output shown is what the reader took, and under pipefail the pipeline's status is 141, so any && stage after it on the line did not run" }
/** The shell reports a stage ended by a signal as 128 plus its number; the receipt spells the signal by name. */
const SIGNAL_NAMES: Readonly<Record<number, string>> = { 1: "SIGHUP", 2: "SIGINT", 3: "SIGQUIT", 6: "SIGABRT", 9: "SIGKILL", 11: "SIGSEGV", 13: "SIGPIPE", 15: "SIGTERM" }
/** A line that kills by pattern reaches every process on the computer whose command line holds the pattern, this
 * machine's among them (caffe-cifar-10 2026-09-09: `pkill -9 -f "pip"` ended the machine's launcher, whose command
 * line held "pipefail"); the shell running the line holds no word of the line, so the line never ends itself by its
 * own words. The receipt names the fact; the verdict is the model's. */
const killsByPattern = (command: string): string => /\b(pkill|killall)\b/.test(command) ? "; this line kills by pattern: every process on the computer whose command line holds the pattern ends with it, this machine's processes among them" : ""

const exitWords = (code: number, cwd: string, command = ""): string | undefined => {
  // A relative path that was there on the last line is not there on this one: the line started fresh in cwd
  // (caffe 2026-09-09: one build tool run four times as ./build/tools/... from /app, each time exit 127); a program
  // missing by name is no matter of cwd, and the clause stays off those lines (28 of 28 such notes said it).
  if (code === 127) return /(^|[\s;&|(])\.{1,2}\//.test(command) ? `${EXIT_WORDS[127]}; the line started in ${cwd}, a relative path resolves from there, and every line starts in the workspace root` : EXIT_WORDS[127]
  if (EXIT_WORDS[code] !== undefined) return EXIT_WORDS[code]
  if (code <= 128 || code >= 160) return undefined
  const name = SIGNAL_NAMES[code - 128]
  return `exit ${code}: a stage on the line was ended by signal ${code - 128}${name === undefined ? "" : ` (${name})${SIGNAL_WORDS[name] ?? ""}`}`
}
const IDENTITY = /^[0-9a-f]{64}$/

/** Process lifecycle observations: launch, exit, the machine letting a process go, and its shutdown. No command text. */
export type ComputerTrace =
  | Readonly<{ kind: "computer.files"; files: number; bytes: number; skipped: number; partial: boolean }>
  | Readonly<{ kind: "computer.launch"; process: string; tool: "bash" | "spawn" }>
  | Readonly<{ kind: "computer.exit"; process: string; code: number | null; signal: string | null; outputBytes: number; truncated: boolean }>
  | Readonly<{ kind: "computer.release"; process: string; outputBytes: number }>
  | Readonly<{ kind: "computer.shutdown"; sessions: number; foreground: number }>

/** A wait never outlives the run: a wait stands at the lesser of what was asked and the run's remaining wall clock. */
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

const launchArguments = (name: string, args: Readonly<Record<string, Json>>, extra: readonly string[], owners: ArgumentOwners): Readonly<{ command: string; cwd?: string; environment?: Readonly<Record<string, string>> }> => {
  exactArguments(args, ["command"], ["cwd", "environment", ...extra], name, owners)
  const command = args["command"]
  if (typeof command !== "string" || command === "") throw new Error(`${name}.command must be a non-empty string`)
  const cwd = args["cwd"]
  if (cwd !== undefined && typeof cwd !== "string") throw new Error(`${name}.cwd must be a string`)
  const environment = args["environment"]
  if (environment !== undefined && (!isJsonObject(environment) || Object.values(environment).some((value) => typeof value !== "string"))) throw new Error(`${name}.environment must be a string map`)
  return Object.freeze({ command, ...(cwd === undefined ? {} : { cwd }), ...(environment === undefined ? {} : { environment: environment as Readonly<Record<string, string>> }) })
}

/** The names a receipt gives to what a line did to the files: bounded, each removed or changed file with the road back. */
const NAMED_FILES = 20
/** Changes and creations named in the note one by one, with their new size; past this count the note counts. */
const NAMED_CHANGES = 5
const filesJson = (changes: Changes): Json => ({
  ...(changes.created.length === 0 ? {} : { created: [...changes.created.slice(0, NAMED_FILES).map(changeJson), ...(changes.created.length > NAMED_FILES ? [`and ${changes.created.length - NAMED_FILES} more`] : [])] }),
  ...(changes.changed.length === 0 ? {} : { changed: changes.changed.slice(0, NAMED_FILES).map(changeJson) }),
  ...(changes.removed.length === 0 ? {} : { removed: changes.removed.slice(0, NAMED_FILES).map(changeJson) }),
  ...(changes.partial ? { partial: "the survey stopped at its entries bound; files past it were not compared" } : {}),
})
const changeJson = (change: FileChange): Json => ({ path: change.path, bytes: change.size, ...(change.stood === undefined ? {} : { stood: reference(change.stood) }), ...(change.earlier === undefined ? {} : { earlier: reference(change.earlier) }) })
/** The note names what a removal took, since a removed file is the one act the model cannot see again, and counts
 * the rest: the paths and the addresses stand once, in the receipt's files field, and the road once in the note
 * (build tapes 2026-09-09: a note that re-narrated every path files listed doubled the receipt). */
/** The repair, literal: the call that puts a file's seen bytes back, filled in, since a model that reads the address
 * first looks for it as a file (db-wal-recovery 2026-09-09: two searched the journal and find / for the address). */
const repair = (change: FileChange): string => change.stood !== undefined
  ? `write_file ${JSON.stringify({ path: change.path, from: reference(change.stood) })} puts its bytes as last seen back`
  : change.earlier !== undefined ? `write_file ${JSON.stringify({ path: change.path, from: reference(change.earlier) })} puts back the earlier version the machine saw` : "the machine had not seen its bytes"
const filesWords = (changes: Changes): string => {
  const plural = (n: number): string => n === 1 ? "file" : "files"
  const words: string[] = []
  if (changes.removed.length > 0) words.push(`removed ${changes.removed.slice(0, NAMED_FILES).map((change) => `${change.path}: ${repair(change)}`).join("; ")}${changes.removed.length > NAMED_FILES ? `; and ${changes.removed.length - NAMED_FILES} more` : ""}`)
  if (changes.changed.length > 0) words.push(changes.changed.length <= NAMED_CHANGES
    ? `changed ${changes.changed.map((change) => `${change.path} (now ${sizeWords(change.size)}${change.stood !== undefined ? `; ${repair(change)}` : change.earlier !== undefined ? `; ${repair(change)}` : ""})`).join("; ")}`
    : `changed ${changes.changed.length} files, named in files with the addresses of what stood where the machine had seen them`)
  if (changes.created.length > 0) words.push(`created ${changes.created.length} ${plural(changes.created.length)}${changes.created.length <= NAMED_CHANGES ? ` (${changes.created.map((change) => `${change.path} ${sizeWords(change.size)}`).join(", ")})` : ""}`)
  return `the line ${words.join("; ")}.`
}

const untilArgument = (name: string, value: Json | undefined): Until | undefined => {
  if (value === undefined) return undefined
  if (value !== "output" && value !== "exit") throw new Error(`${name}.until must be "output" or "exit"`)
  return value
}

const stdinArguments = (memory: Memory, argument: Address, args: Readonly<Record<string, Json>>, owners: ArgumentOwners): Readonly<{
  process: string
  text?: string
  from?: Address
  end: boolean
  waitMs?: number
  until?: Until
}> => {
  exactArguments(args, ["process"], ["text", "from", "end", "waitMs", "until"], "stdin", owners)
  const process = processName(args["process"])
  const text = args["text"]
  const from = args["from"]
  if (text !== undefined && typeof text !== "string") throw new Error("stdin.text must be a string")
  if (from !== undefined && typeof from !== "string") throw new Error("stdin.from must be a reference")
  if (text !== undefined && from !== undefined) throw new Error("stdin takes text or from, not both")
  const end = args["end"] ?? false
  if (typeof end !== "boolean") throw new Error("stdin.end must be boolean")
  const waitMs = args["waitMs"] === undefined ? undefined : bound("stdin.waitMs", args["waitMs"], STDIN_WAIT_MS)
  const until = untilArgument("stdin", args["until"])
  return Object.freeze({ process, ...(text === undefined ? {} : { text }), ...(from === undefined ? {} : { from: argumentEdge(memory, argument, from, "stdin.from") }), end, ...(waitMs === undefined ? {} : { waitMs }), ...(until === undefined ? {} : { until }) })
}

export class ComputerTools {
  readonly tools: readonly Tool[]
  /** The tools each argument belongs to, read from this world's own definitions: the road of an unknown argument. */
  readonly #owners: ArgumentOwners
  readonly #computer: Computer
  readonly #outputBytes: number
  readonly #sessions = new Map<string, Session>()
  readonly #foreground = new Set<Session>()
  readonly #ended = new Set<string>()
  readonly #effects = new Map<string, Promise<Address>>()
  readonly #observe: ((event: ComputerTrace) => void) | undefined
  readonly #persistent: boolean
  readonly #workspace: Workspace | undefined

  readonly #revived: Promise<void>

  /** persistent: whether a process this machine lets go outlives it (the shared computer) or ends with it (a sandbox). */
  constructor(computer: Computer, outputBytes: number, observe?: (event: ComputerTrace) => void, persistent = true, workspace?: Workspace) {
    this.#persistent = persistent
    this.#workspace = workspace
    if (!Number.isSafeInteger(outputBytes) || outputBytes <= 0) throw new Error("outputBytes must be a positive integer")
    this.#computer = computer
    this.#outputBytes = outputBytes
    this.#observe = observeSafely(observe)
    this.tools = Object.freeze([this.#bash(), this.#spawn(), this.#stdin(), this.#stop()])
    this.#owners = argumentOwners(this.tools.map((tool) => tool.definition))
    this.#revived = this.#revive()
  }

  /** The attachment survives through the journal: at birth every process the computer still keeps under a journal
   * is attached again under its own identity, so a machine that restarts reads on from what it left running. */
  async #revive(): Promise<void> {
    const identities = this.#computer.attached?.() ?? []
    for (const identity of identities) {
      if (this.#sessions.has(identity)) continue
      try {
        const process = await this.#computer.attach?.(identity, new AbortController().signal)
        if (process === undefined) continue
        const session = new Session(process, this.#outputBytes)
        this.#sessions.set(identity, session)
        this.#observe?.({ kind: "computer.launch", process: identity, tool: "spawn" })
      } catch { /* a journal whose process is gone is not an attachment */ }
    }
  }

  /** Resolves once the computer's standing processes are attached; the tools wait for it before naming one. */
  get revived(): Promise<void> {
    return this.#revived
  }

  /** The process is the computer's: shutdown stops the foreground lines it interrupts and lets every session go; a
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

  async #launch(id: string, tool: "bash" | "spawn", launch: Omit<ComputerLaunch, "request">, signal?: AbortSignal, survey = this.#workspace?.survey()): Promise<Session> {
    const process = await this.#computer.spawn({ request: id, ...launch }, signal ?? new AbortController().signal)
    const session = new Session(process, this.#outputBytes, tool === "bash", launch.command)
    session.survey = survey
    if (this.#observe !== undefined) {
      const observe = this.#observe
      observe({ kind: "computer.launch", process: id, tool })
      void session.ended.then(({ exit, bytes, truncated }) => observe(exit === undefined
        ? { kind: "computer.release", process: id, outputBytes: bytes }
        : { kind: "computer.exit", process: id, code: exit.code, signal: exit.signal, outputBytes: bytes, truncated }))
    }
    return session
  }

  /** The observation names what lives and what ended: every process attached to this machine with its liveness, and
   * each process that ended since the last observation, once, with its exit and its journal. A delivered end leaves
   * the ledger, so a death is never an absence the model must infer (caffe-cifar-10 2026-09-09: a build died 5 s
   * after its spawn and the model probed ps for 400 s; over rounds h and i, 16 of 27 ends were never delivered and
   * the model stood blind for 660 s on median). */
  ledger(): readonly Json[] {
    const entries: Json[] = []
    for (const [process, session] of this.#sessions) {
      const named = { process, ...(session.command === undefined ? {} : { command: session.command }) }
      if (!session.exited) { entries.push({ ...named, state: "running", ...session.standing() }); continue }
      const exit = session.exit
      const { ms, outputBytes } = session.standing()
      entries.push({ ...named, state: "exited", ...(exit === undefined ? {} : { code: exit.code, signal: exit.signal }), ms, outputBytes, ...(session.journal === undefined ? {} : { journal: session.journal }) })
      this.#settle(process, "exited")
    }
    return entries
  }

  /** A process identity is the process field of a spawn receipt, <request>:<slot>; an identity spelled without its
   * slot resolves when exactly one live process carries that request. Anything else is refused with the live list. */
  async #session(name: string): Promise<Session> {
    const exact = this.#sessions.get(name)
    if (exact !== undefined) return exact
    // The attachment survives through the journal: an identity this machine never held may stand on the computer
    // from an earlier life; its journal is attached on demand, live or ended.
    if (IDENTITY.test(name.split(":")[0] ?? "") && !this.#ended.has(name)) {
      const process = await this.#computer.attach?.(name, new AbortController().signal).catch(() => undefined)
      if (process !== undefined) {
        const session = new Session(process, this.#outputBytes)
        this.#sessions.set(name, session)
        return session
      }
    }
    // The window speaks short for processes as for blocks: a request's prefix of twelve characters or more, with or
    // without the slot, resolves when exactly one attached process carries it (caffe-cifar-10 2026-09-09: a 64-hex
    // identity retyped with a duplicated chunk sent the model from stdin to ps and kill).
    const [request, slot] = name.split(":")
    if (/^[0-9a-f]{12,64}$/.test(request ?? "")) {
      const matches = [...this.#sessions.keys()].filter((key) => key.startsWith(request!) && (slot === undefined || key.endsWith(`:${slot}`)))
      if (matches.length === 1) return this.#sessions.get(matches[0]!)!
    }
    const ended = this.#ended.has(name) || (IDENTITY.test(name) && [...this.#ended].some((key) => key.startsWith(`${name}:`)))
    const live = [...this.#sessions.keys()]
    throw new Error(`process does not stand: ${name}${ended ? " (it exited and its exit was delivered; a delivered exit needs no stop, and to talk to such a program again, spawn it again)" : ""}. A child invocation listed in the observation is not a process: it delivers its result on its own and is not stopped. ${live.length === 0 ? "No process is attached to this machine" : `Attached: ${live.slice(0, 5).join(", ")}${live.length > 5 ? ` and ${live.length - 5} more` : ""}`}. A process identity is the process field of a spawn receipt, <request>:<slot>, its first 12 characters and the slot suffice; a finished command needs no stop.`)
  }

  /** A delivered exit ends the session: its output was handed over, its identity is remembered as ended. */
  #settle(id: string, state: Observation["state"]): void {
    if (state !== "exited") return
    this.#sessions.delete(id)
    this.#ended.add(id)
    if (this.#ended.size > ENDED_REMEMBERED) this.#ended.delete(this.#ended.values().next().value as string)
  }

  #bash(): Tool {
    const definition: ToolDefinition = {
      name: "bash",
      description: `Run one shell line to termination under a login bash with pipefail (a pipeline fails when any stage fails), the line evaluated by the shell and not in its command line, starting in the workspace root, or in cwd when given. Pipes, redirects, heredocs and cd work as typed within the line, and the line's directory and variables end with it: the next line starts fresh. Do not wrap the line in bash -c or quote it again. A line is an argument this generation writes: past the generation's output limit it is lost whole, so a long heredoc goes through write_file in parts and one short line runs it. input is complete stdin, written whole before EOF; absent, stdin starts closed. Past timeoutMs (default ${BASH_WALL_MS}) the wait ends and the line does not: the receipt says so with everything it said so far and names the line as a process (outcome released, process, journal, delivered) that stdin {process, until: "exit", waitMs} reads on and stop ends; a wall never outlives the run's remaining wall clock. The line returns when the shell exits: a child it leaves in the background, cmd &, is named in the receipt's left field${this.#persistent ? " and stays on the computer untracked, its output going where the line sent it" : " and ends with the line's sandbox"}. ${RECEIPT_FIELDS} ${spawnRoad(this.#persistent)}`,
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
        const args = argumentObject(memory, invocation.argument, definition)
        const launch = launchArguments("bash", args, ["input", "timeoutMs"], this.#owners)
        const input = args["input"]
        if (input !== undefined && typeof input !== "string") throw new Error("bash.input must be a string")
        const asked = bound("bash.timeoutMs", args["timeoutMs"], BASH_WALL_MS)
        const wall = withinRun(asked, invocation)
        const id = requestId(invocation.request, invocation.slot)
        // The world's files are observed at the boundary: a survey before and after the line, so the receipt names
        // what the line created, changed or removed, with the address of what stood when the machine had seen it.
        const before = this.#workspace?.survey()
        const session = await this.#launch(id, "bash", launch, signal, before)
        this.#foreground.add(session)
        try {
          await session.write(input === undefined ? new Uint8Array() : encodeUtf8(input), true, signal)
          const run = await session.run(wall, signal)
          const after = before === undefined ? undefined : this.#workspace?.survey()
          const changes = before !== undefined && after !== undefined ? this.#workspace!.absorb(memory, this.#workspace!.changes(before, after)) : undefined
          // A line let go keeps writing: its stop names what it wrote from here on.
          session.survey = after
          const moved = changes !== undefined && changes.created.length + changes.changed.length + changes.removed.length > 0
          const exit = run.events.find((event) => event.kind === "exit")
          const words = exit?.kind === "exit" && exit.code !== null ? exitWords(exit.code, session.cwd, launch.command) : exit?.kind === "exit" && exit.signal !== null ? `signal ${exit.signal} ended the line${SIGNAL_WORDS[exit.signal] ?? ""}${killsByPattern(launch.command)}` : undefined
          // A last stage that holds its input says nothing until the input ends: the receipt names the stage, so a
          // silent wall is read as the filter's silence and not as the line's (build-pmars, compile-compcert, caffe
          // 2026-09-08: apt lines behind `| tail` walled with "nothing was said").
          const stream = (kind: "stdout" | "stderr"): Uint8Array => {
            let held: Uint8Array = new Uint8Array()
            for (const event of run.events) if (event.kind === kind) held = concat(held, event.bytes)
            return held
          }
          const left = exit?.kind === "exit" ? exit.left : undefined
          const out = stream("stdout")
          const err = stream("stderr")
          // A silent wall says nothing reached the journal: a last stage that holds its input to the end (tail, sort,
          // wc, tac) or the stdio buffering of any program writing to a file (4 to 8 KiB before its first write) keeps
          // the words back; the note states the fact and the roads (build-pmars, compile-compcert, caffe 2026-09-08).
          const silent = run.timedOut && out.length + err.length === 0
          const holding = /\|\s*(tail|sort|wc|tac)\b[^|]*$/.exec(launch.command)?.[1]
          // The receipt fits its window: both streams share one inline bound, so the receipt is read whole.
          const inline = out.length + err.length <= INLINE_BYTES ? INLINE_BYTES : Math.floor(INLINE_BYTES / 2)
          const road = spawnRoad(this.#persistent)
          // The wall releases the line: past its wall the line is not killed but let go as a process the machine
          // holds, so no work is lost and the model reads on with stdin or ends it with stop.
          if (run.timedOut) this.#sessions.set(id, session)
          const notes = [
            words,
            ...(silent ? [`nothing reached the journal before the wall: ${holding === undefined ? "a program writing to a file buffers its output, 4 to 8 KiB before its first write, and a last stage may hold its input until the input ends" : `the line ends in ${holding}, which holds its input until the input ends`}; read the journal's out file later, run the filter as its own line, or put stdbuf -oL before the stage that buffers.`] : []),
            ...(run.timedOut ? [`the foreground wall stood at ${wall} ms${wall < asked ? ` (the run's remaining wall clock less the return's reserve, less than the ${asked} ms asked)` : ""}: the wait ended, the line did not; it continues on the computer as process ${id}${session.journal === undefined ? "" : ` (journal ${session.journal})`}, and its stdout and stderr so far hold ${out.length} and ${err.length} bytes${run.truncated ? ` of ${run.produced} produced before the ${this.#outputBytes}-byte bound` : ""}. stdin {process, until: "exit", waitMs} returns the rest of its output and its exit; stop ends it. ${road}`] : []),
            ...(left === undefined ? [] : [`left alive after the shell exited: ${left.join(", ")}; ${this.#persistent ? "they stay on the computer untracked, their output going where the line sent it" : "they end with the line's sandbox"}. ${road}`]),
            ...(run.truncated ? [`the line said more than the ${sizeWords(this.#outputBytes)} bound: the first ${sizeWords(this.#outputBytes)} of a stream stand at its address and the journal on the computer holds the whole`] : []),
            // Lines that ran together share one survey span: a change in it is any of theirs, and the note says so
            // (build-cython-ext 2026-09-10: a look-only grep's receipt charged with the sed beside it).
            ...(moved ? [`${invocation.batch !== undefined && invocation.batch > 1 ? `while ${invocation.batch} lines ran together, any of them the author, ` : ""}${filesWords(changes!)}`] : []),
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
            ...(run.liveness === undefined ? {} : { liveness: livenessWords(run.liveness) }),
            // the receipt names the journal: every line's whole output rests on the computer, so bytes the receipt showed
            // are copied from there and never retyped (db-wal-recovery 2026-09-08: 11 of 50 xxd lines retyped, 176 bytes typed and 624 omitted).
            ...(session.journal === undefined ? {} : { journal: session.journal }),
            ...(run.timedOut ? { outcome: "released", process: id, delivered: { stdout: out.length, stderr: err.length } } : {}),
            ...(moved ? { files: filesJson(changes!) } : {}),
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
      description: `Start one persistent process from one shell line under bash -lc, in the workspace root or in cwd: any process expected to outlive one foreground wall, a server, a REPL, a watcher, a job whose end is awaited. Its output rests in a journal on the computer the receipt names: a file, never a terminal, so a program's C stdio holds up to 4 KiB (a prompt, a last line) until it flushes, exits or writes more, and the receipt shows what reached the file. The process belongs to the computer, like a file this machine writes: ${this.#persistent ? "it stays after this machine stops, as long as the computer stands, until it exits or stop ends it" : "it runs until it exits, stop ends it, or this machine's sandbox ends"}. For a command that runs and finishes within one wall, use bash. ${PROCESS_FIELDS} The response carries the output so far and returns when the process exits, when its output pauses, or after waitMs (default ${SPAWN_WAIT_MS}); the returned process identity works with stdin and stop until the process exits.`,
      parameters: {
        type: "object",
        required: ["command"],
        additionalProperties: false,
        properties: {
          command: { type: "string" },
          cwd: { type: "string" },
          environment: { type: "object", additionalProperties: { type: "string" } },
          waitMs: { type: "integer", minimum: 1 },
          until: { type: "string", enum: ["output", "exit"] },
        },
      },
    }
    return {
      definition,
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = argumentObject(memory, invocation.argument, definition)
        const launch = launchArguments("spawn", args, ["waitMs", "until"], this.#owners)
        const waitMs = withinRun(bound("spawn.waitMs", args["waitMs"], SPAWN_WAIT_MS), invocation)
        const until = untilArgument("spawn", args["until"])
        const id = requestId(invocation.request, invocation.slot)
        await this.#revived
        // The process is the computer's: a cancelled run cancels this observation, never the process.
        const session = await this.#launch(id, "spawn", launch)
        this.#sessions.set(id, session)
        const observation = await session.observe(waitMs, signal, until)
        this.#settle(id, observation.state)
        return observed(memory, id, observation, { cwd: session.cwd, ...(session.journal === undefined ? {} : { journal: session.journal }) })
      }),
    }
  }

  #stdin(): Tool {
    const definition: ToolDefinition = {
      name: "stdin",
      description: `Write to a running process and observe one bounded response. text is typed input: unless end closes stdin, a missing final newline is appended so a line-reading program receives a complete line. from sends one visible Block's exact bytes. end closes stdin after the write. The response returns when the process exits, its output pauses, or waitMs elapses (default ${STDIN_WAIT_MS} for a spawned process); for a line the wall released, until defaults to exit and waitMs to the run's remaining wall clock less the return's reserve (${BASH_WALL_MS} without a clock), so one call reads it to its end. process is the identity a receipt names, <request>:<slot>; its first 12 characters and the slot suffice. stdin with neither text nor from only observes.`,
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
          until: { type: "string", enum: ["output", "exit"] },
        },
      },
    }
    return {
      definition,
      execute: (memory, invocation, signal) => this.#once(invocation, async () => {
        const args = stdinArguments(memory, invocation.argument, argumentObject(memory, invocation.argument, definition), this.#owners)
        await this.#revived
        const session = await this.#session(args.process)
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
        // A released line is a job whose end is wanted: read it to its exit by default, within the foreground wall.
        // A wait to the exit waits the run's clock by default, for a released line and a spawned process alike: one
        // call reads a job to its end (caffe-cifar-10 2026-09-09: 48 ls and ps probes after one stdin returned running).
        const observation = await session.observe(withinRun(args.waitMs ?? (session.line || args.until === "exit" ? invocation.remainingMs ?? BASH_WALL_MS : STDIN_WAIT_MS), invocation), signal, args.until ?? (session.line ? "exit" : "output"))
        this.#settle(id, observation.state)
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
        const args = argumentObject(memory, invocation.argument, definition)
        exactArguments(args, ["process"], [], "stop", this.#owners)
        await this.#revived
        const session = await this.#session(processName(args["process"]))
        const id = [...this.#sessions.entries()].find(([, held]) => held === session)![0]
        const observation = await session.stop()
        this.#settle(id, "exited")
        // The stop's receipt names the files the process wrote since its launch or release, as a line's does.
        const after = this.#workspace?.survey()
        const changes = session.survey !== undefined && after !== undefined ? this.#workspace!.absorb(memory, this.#workspace!.changes(session.survey, after)) : undefined
        const moved = changes !== undefined && changes.created.length + changes.changed.length + changes.removed.length > 0
        return observed(memory, id, observation, moved ? { files: filesJson(changes!), note: filesWords(changes!).replace(/^the line /, "the process ") } : {})
      }),
    }
  }
}
