import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import { FileGraph } from "./files.ts"
import type { Tool, ToolInvocation } from "./tool.ts"
import type { ComputerSessions, PreparedStop, SessionLaunch, SessionWait } from "./process.ts"

export type ComputerLaunch =
  | Readonly<{ kind: "command"; command: string; cwd?: string }>
  | Readonly<{ kind: "program"; bytes: Uint8Array; args: readonly string[]; cwd?: string }>

export type ComputerEvent =
  | Readonly<{ kind: "stdout" | "stderr"; bytes: Uint8Array }>
  | Readonly<{ kind: "exit"; code: number | null; signal: string | null }>

export interface ComputerProcess {
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number>
  close(): Promise<void>
  events(): AsyncIterable<ComputerEvent>
  stop(): Promise<void>
}

/** The external computer boundary. A bounded command is derived above this port. */
export interface Computer {
  spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess>
}

export type ComputerToolsOptions = Readonly<{
  sessions: ComputerSessions
  memory: Memory
  files?: FileGraph
  inlineBytes?: number
}>

class LaunchProjection {
  readonly #memory: Memory
  readonly #json = new CanonicalCodec()

  constructor(memory: Memory) {
    this.#memory = memory
  }

  read(args: Json, invocation?: ToolInvocation): SessionLaunch {
    if (!this.#json.isRecord(args)) throw new Error("computer input must be an object")
    const command = args["command"]
    const program = args["program"]
    if ((typeof command === "string") === (typeof program === "string")) throw new Error("exactly one of command or program is required")
    const cwd = args["cwd"]
    if (cwd !== undefined && typeof cwd !== "string") throw new Error("cwd must be a string")
    if (typeof command === "string") {
      if (command === "") throw new Error("command must not be empty")
      return { kind: "command", command, ...(cwd === undefined ? {} : { cwd }) }
    }
    const argv = args["args"] ?? []
    if (!Array.isArray(argv) || !argv.every((held) => typeof held === "string")) throw new Error("args must be an array of strings")
    if (invocation === undefined) throw new Error("program needs a recorded tool invocation")
    const designation = program as string
    const address = invocation.addresses.get(designation)
    if (address === undefined) throw new Error(`program ${designation} is not one visible block`)
    const block = this.#memory.get(address)
    if (block?.body.kind === "bytes") {
      return { kind: "program", program: address, bytes: Payload.open(this.#memory, address).bytes(), args: argv as readonly string[], ...(cwd === undefined ? {} : { cwd }) }
    }
    if (block?.body.kind === "data" && block.body.content.every((part) => part.kind === "text")) {
      const text = block.body.content.map((part) => part.kind === "text" ? part.text : "").join("")
      return { kind: "program", program: address, bytes: new TextEncoder().encode(text), args: argv as readonly string[], ...(cwd === undefined ? {} : { cwd }) }
    }
    throw new Error(`program ${designation} is not bytes or text`)
  }
}

/** One bounded use of the attached computer, derived from the session algebra. */
export class ComputerTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "computer",
    description: "Run one command or visible program to termination on the attached computer.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command. Mutually exclusive with program." },
        program: { type: "string", description: "Exact visible program label or address. Mutually exclusive with command." },
        args: { type: "array", items: { type: "string" }, description: "Arguments for program." },
        cwd: { type: "string" },
        input: { type: "string", description: "Complete stdin; EOF follows." },
        timeoutMs: { type: "integer", minimum: 1 },
        framing: { type: "string", enum: ["files", "tree"], description: "Decode strict newline file envelopes as separate typed payloads or one nested Tree. Mutually exclusive with stdoutMediaType." },
        stdoutMediaType: { type: "string", description: "Declare stdout bytes as one payload of this media type. Mutually exclusive with framing." },
      },
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #projection: LaunchProjection
  readonly #fileGraph: FileGraph
  readonly #inline: number
  readonly #json = new CanonicalCodec()

  constructor(options: ComputerToolsOptions) {
    this.#sessions = options.sessions
    this.#projection = new LaunchProjection(options.memory)
    this.#fileGraph = options.files ?? new FileGraph(options.memory)
    this.#inline = options.inlineBytes ?? 64_000
    if (!Number.isSafeInteger(this.#inline) || this.#inline < 0) throw new Error("inlineBytes must be a non-negative integer")
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    if (!this.#json.isRecord(args)) throw new Error("computer input must be an object")
    if (Object.keys(args).some((key) => !["command", "program", "args", "cwd", "input", "timeoutMs", "framing", "stdoutMediaType"].includes(key))) throw new Error("computer has an unknown argument")
    const input = args["input"]
    const timeout = args["timeoutMs"]
    const framing = args["framing"]
    const stdoutMediaType = args["stdoutMediaType"]
    if (input !== undefined && typeof input !== "string") throw new Error("computer.input must be a string")
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) <= 0)) throw new Error("computer.timeoutMs must be a positive integer")
    if (framing !== undefined && framing !== "files" && framing !== "tree") throw new Error("computer.framing must be files or tree")
    if (stdoutMediaType !== undefined && (typeof stdoutMediaType !== "string" || stdoutMediaType === "")) throw new Error("computer.stdoutMediaType must be a non-empty string")
    if (framing !== undefined && stdoutMediaType !== undefined) throw new Error("computer.framing and computer.stdoutMediaType are exclusive")
    const launch = this.#projection.read(args, invocation)
    const result = await this.#sessions.run(launch, {
      ...(input === undefined ? {} : { input }),
      ...(timeout === undefined ? {} : { timeoutMs: timeout as number }),
      ...(signal === undefined ? {} : { signal }),
    })
    const stdout = framing === "files" || framing === "tree"
      ? this.#files(result.stdout, framing)
      : typeof stdoutMediaType === "string"
        ? this.#payload("stdout", result.stdout, stdoutMediaType)
        : this.#output("stdout", result.stdout)
    const stderr = this.#output("stderr", result.stderr)
    return [{
      kind: "json",
      value: {
        ok: result.exitCode === 0 && result.signal === null,
        exitCode: result.exitCode,
        signal: result.signal,
        stdoutBytes: stdout.size,
        stderrBytes: stderr.size,
      },
    }, ...stdout.content, ...stderr.content]
  }

  #output(name: "stdout" | "stderr", bytes: Uint8Array): Readonly<{ size: number; content: Content }> {
    if (bytes.length === 0) return { size: 0, content: [] }
    let text: string | undefined
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      text = undefined
    }
    if (text !== undefined && bytes.length <= this.#inline) return { size: bytes.length, content: [{ kind: "text", text: `${name}\n${text}` }] }
    const descriptor = this.#fileGraph.capture({ kind: "file", size: bytes.length, chunks: () => [bytes], mediaType: text === undefined ? "application/octet-stream" : "text/plain" }, "process")
    return {
      size: bytes.length,
      content: [{ kind: "text", text: `${name} payload (${bytes.length} bytes)` }, { kind: "block", block: descriptor }],
    }
  }

  #payload(name: "stdout", bytes: Uint8Array, mediaType: string): Readonly<{ size: number; content: Content }> {
    if (bytes.length === 0) return { size: 0, content: [] }
    const descriptor = this.#fileGraph.capture({ kind: "file", size: bytes.length, chunks: () => [bytes], mediaType }, "process")
    return {
      size: bytes.length,
      content: [{ kind: "text", text: `${name} payload (${bytes.length} bytes, ${mediaType})` }, { kind: "block", block: descriptor }],
    }
  }

  #files(bytes: Uint8Array, framing: "files" | "tree"): Readonly<{ size: number; content: Content }> {
    let text: string
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      return this.#output("stdout", bytes)
    }
    const ordinary: string[] = []
    const files = new Map<string, Readonly<{ mediaType: string; bytes: Uint8Array }>>()
    for (const line of text.split("\n")) {
      const envelope = this.#file(line)
      if (envelope === undefined) {
        ordinary.push(line)
        continue
      }
      if (files.has(envelope.path)) throw new Error(`file envelope path occurs twice: ${envelope.path}`)
      files.set(envelope.path, { mediaType: envelope.mediaType, bytes: envelope.bytes })
    }
    const plain = this.#output("stdout", new TextEncoder().encode(ordinary.join("\n").replace(/\n$/, "")))
    if (files.size === 0) return { size: bytes.length, content: plain.content }
    if (framing === "tree") {
      const root = this.#fileGraph.capturePaths([...files].map(([path, file]) => ({ path, mediaType: file.mediaType, bytes: file.bytes })), "process")
      return {
        size: bytes.length,
        content: [...plain.content, { kind: "json", value: { files: [...files.keys()], kind: "tree" } }, { kind: "block", block: root }],
      }
    }
    const payloads = [...files].map(([path, file]) => ({
      path,
      descriptor: this.#fileGraph.capture({ kind: "file", size: file.bytes.length, chunks: () => [file.bytes], mediaType: file.mediaType }, "process"),
    }))
    const index = Object.fromEntries(payloads.map((payload) => [payload.path, payload.descriptor.value]))
    return {
      size: bytes.length,
      content: [...plain.content, { kind: "json", value: { files: index } }, ...payloads.map((payload) => ({ kind: "block" as const, block: payload.descriptor }))],
    }
  }

  #file(line: string): Readonly<{ path: string; mediaType: string; bytes: Uint8Array }> | undefined {
    if (!line.startsWith("{")) return undefined
    let value: Json
    try {
      value = JSON.parse(line) as Json
    } catch {
      return undefined
    }
    if (!this.#json.isRecord(value) || Object.keys(value).sort().join(",") !== "base64,mediaType,path") return undefined
    if (typeof value["path"] !== "string" || value["path"] === "" || typeof value["mediaType"] !== "string" || typeof value["base64"] !== "string") return undefined
    const encoded = value["base64"]
    if (encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)) return undefined
    try {
      const binary = atob(encoded)
      return { path: value["path"], mediaType: value["mediaType"], bytes: Uint8Array.from(binary, (character) => character.charCodeAt(0)) }
    } catch {
      return undefined
    }
  }
}

export class SpawnTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "spawn",
    description: "Start one persistent command or visible program. Its output returns as ordinary process input messages unless the first event is explicitly awaited in this result; use stdin and stop with the returned process name.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        program: { type: "string" },
        args: { type: "array", items: { type: "string" } },
        cwd: { type: "string" },
        waitFor: { type: "string", enum: ["event", "stdout", "stderr", "exit"], description: "Carry the observed prefix through the first selected event in the spawn result." },
        timeoutMs: { type: "integer", minimum: 1, description: "Finite wait for the requested first event." },
      },
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #projection: LaunchProjection
  readonly #pending = new Map<string, Readonly<{ process: string; signal?: AbortSignal; abort?: () => void }>>()

  constructor(options: ComputerToolsOptions) {
    this.#sessions = options.sessions
    this.#projection = new LaunchProjection(options.memory)
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    if (invocation === undefined) throw new Error("spawn needs a recorded tool invocation")
    if (typeof args !== "object" || args === null || Array.isArray(args) || Object.keys(args).some((key) => !["command", "program", "args", "cwd", "waitFor", "timeoutMs"].includes(key))) {
      throw new Error("spawn input is invalid")
    }
    const input = args as Readonly<Record<string, Json>>
    const waitFor = input["waitFor"]
    const timeout = input["timeoutMs"]
    if (waitFor !== undefined && !["event", "stdout", "stderr", "exit"].includes(waitFor as string)) throw new Error("spawn.waitFor is invalid")
    if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) <= 0)) throw new Error("spawn.timeoutMs must be a positive integer")
    if (timeout !== undefined && waitFor === undefined) throw new Error("spawn.timeoutMs requires waitFor")
    const launch = this.#projection.read(args, invocation)
    const process = this.#sessions.name(invocation.output, invocation.at)
    const state = await this.#sessions.open(process, launch)
    const key = this.#key(invocation)
    const abort = signal === undefined ? undefined : () => void this.#sessions.abandon(process)
    if (abort !== undefined) signal?.addEventListener("abort", abort, { once: true })
    this.#pending.set(key, { process, ...(signal === undefined ? {} : { signal }), ...(abort === undefined ? {} : { abort }) })
    try {
      if (signal?.aborted === true) throw new DOMException("spawn interrupted", "AbortError")
      const observed = typeof waitFor === "string" ? await this.#sessions.waitForEvent(process, waitFor as SessionWait, timeout as number | undefined, signal) : []
      return [{
        kind: "json",
        value: { ok: true, process, state, launch: this.#sessions.describe(launch) },
      }, ...(launch.kind === "program" ? [{ kind: "block" as const, block: launch.program }] : []), ...observed]
    } catch (error) {
      this.#pending.delete(key)
      if (abort !== undefined) signal?.removeEventListener("abort", abort)
      await this.#sessions.abandon(process)
      throw error
    }
  }

  committed(invocation: ToolInvocation): void {
    const key = this.#key(invocation)
    const held = this.#pending.get(key)
    if (held === undefined) return
    this.#pending.delete(key)
    if (held.abort !== undefined) held.signal?.removeEventListener("abort", held.abort)
    this.#sessions.commit(held.process)
  }

  abandoned(invocation: ToolInvocation): void {
    const key = this.#key(invocation)
    const held = this.#pending.get(key)
    if (held === undefined) return
    this.#pending.delete(key)
    if (held.abort !== undefined) held.signal?.removeEventListener("abort", held.abort)
    void this.#sessions.abandon(held.process)
  }

  #key(invocation: ToolInvocation): string {
    return `${invocation.output.value}:${invocation.at}`
  }
}

export class StdinTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "stdin",
    description: "Write text to one live process; end true closes its stdin after the complete write.",
    parameters: {
      type: "object",
      properties: {
        process: { type: "string" },
        text: { type: "string" },
        line: { type: "boolean" },
        end: { type: "boolean" },
      },
      required: ["process", "text"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #json = new CanonicalCodec()

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!this.#json.isRecord(args)) throw new Error("stdin input must be an object")
    const input = args
    const process = input["process"]
    const text = input["text"]
    if (typeof process !== "string" || typeof text !== "string") throw new Error("stdin needs process and text")
    if (Object.keys(input).some((key) => !["process", "text", "line", "end"].includes(key))) throw new Error("stdin has an unknown argument")
    const bytes = new TextEncoder().encode(input["line"] === true && !text.endsWith("\n") ? `${text}\n` : text)
    const written = await this.#sessions.write(process, bytes, signal)
    if (written !== bytes.length) throw new Error(`stdin accepted ${written} of ${bytes.length} bytes`)
    if (input["end"] === true) await this.#sessions.close(process)
    return [{ kind: "json", value: { ok: true, process, written, ended: input["end"] === true } }]
  }
}

export class StopTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "stop",
    description: "Ensure that one live process has terminated.",
    parameters: {
      type: "object",
      properties: { process: { type: "string" } },
      required: ["process"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #json = new CanonicalCodec()
  readonly #pending = new Map<string, Readonly<{ prepared: PreparedStop; signal?: AbortSignal; abort?: () => void }>>()

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolInvocation): Promise<Content> {
    if (invocation === undefined) throw new Error("stop needs a recorded tool invocation")
    if (!this.#json.isRecord(args) || typeof args["process"] !== "string" || Object.keys(args).some((key) => key !== "process")) {
      throw new Error("stop needs one process")
    }
    const process = args["process"] as string
    const prepared = await this.#sessions.prepareStop(process)
    const key = this.#key(invocation)
    const abort = signal === undefined ? undefined : () => this.#abandonKey(key)
    this.#pending.set(key, { prepared, ...(signal === undefined ? {} : { signal }), ...(abort === undefined ? {} : { abort }) })
    if (abort !== undefined) signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted === true) {
      this.#abandonKey(key)
      throw new DOMException("stop interrupted", "AbortError")
    }
    const terminal = prepared.terminal
    return [{ kind: "json", value: { ok: terminal === "exit" || terminal === "gone", process, terminal } }]
  }

  committed(invocation: ToolInvocation): void {
    this.#commitKey(this.#key(invocation))
  }

  abandoned(invocation: ToolInvocation): void {
    this.#abandonKey(this.#key(invocation))
  }

  #commitKey(key: string): void {
    const held = this.#take(key)
    held?.prepared.commit()
  }

  #abandonKey(key: string): void {
    const held = this.#take(key)
    held?.prepared.abandon()
  }

  #take(key: string): Readonly<{ prepared: PreparedStop; signal?: AbortSignal; abort?: () => void }> | undefined {
    const held = this.#pending.get(key)
    if (held === undefined) return undefined
    this.#pending.delete(key)
    if (held.abort !== undefined) held.signal?.removeEventListener("abort", held.abort)
    return held
  }

  #key(invocation: ToolInvocation): string {
    return `${invocation.output.value}:${invocation.at}`
  }
}

export class ProcessesTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "processes",
    description: "List the attached computer's currently live process sessions.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  }
  readonly #sessions: ComputerSessions
  readonly #json = new CanonicalCodec()

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  invoke(args: Json): Promise<Content> {
    if (!this.#json.isRecord(args) || Object.keys(args).length !== 0) throw new Error("processes takes no arguments")
    return Promise.resolve([{ kind: "json", value: { ok: true, processes: this.#sessions.live() } }])
  }
}

export class ComputerTools {
  readonly tools: readonly Tool[]

  constructor(options: ComputerToolsOptions) {
    this.tools = Object.freeze([
      new ComputerTool(options),
      new SpawnTool(options),
      new StdinTool(options.sessions),
      new StopTool(options.sessions),
      new ProcessesTool(options.sessions),
    ])
  }
}
