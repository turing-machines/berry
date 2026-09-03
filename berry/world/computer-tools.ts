import type { Content } from "../memory/block.ts"
import { faultContent } from "../memory/block.ts"
import type { Address } from "../memory/address.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { INLINE_BYTES, Quote } from "../memory/quote.ts"
import type { ToolDefinition } from "../processor/port.ts"
import { FileGraph, valueBytes } from "./files.ts"
import type { ToolRequest } from "../processor/port.ts"
import type { Tool } from "./tool.ts"
import { invocationKey, toolArguments } from "./tool.ts"
import type { RouteBinding, SessionLaunch, SessionPane, SessionProgram, SessionRoute } from "./launch.ts"
import { jsonPointerSegments, loopbackEndpoint, programToken } from "./launch.ts"
import type { ComputerSessions, PreparedStop, SessionObservation, SessionResult, SessionWait } from "./process.ts"
import { CapacityFault } from "./process.ts"
import { utf8Text } from "./session.ts"

/** The one spelling of a tool's finite wall: absent, or a positive integer. */
const positiveTimeout = (tool: string, timeout: Json | undefined): number | undefined => {
  if (timeout !== undefined && (!Number.isSafeInteger(timeout) || (timeout as number) <= 0)) throw new Error(`${tool}.timeoutMs must be a positive integer`)
  return timeout as number | undefined
}

/** The two awaited-event arguments share one law across spawn, bash and
 * stdin: a known event class, a positive wall, and no wall without a class. */
const awaitedEvent = (tool: string, fields: Readonly<Record<string, Json>>): Readonly<{ waitFor?: SessionWait; timeoutMs?: number }> => {
  const waitFor = fields["waitFor"]
  const timeout = positiveTimeout(tool, fields["timeoutMs"])
  if (waitFor !== undefined && !["event", "stdout", "stderr", "exit"].includes(waitFor as string)) throw new Error(`${tool}.waitFor is invalid`)
  if (timeout !== undefined && waitFor === undefined) throw new Error(`${tool}.timeoutMs requires waitFor`)
  return {
    ...(waitFor === undefined ? {} : { waitFor: waitFor as SessionWait }),
    ...(timeout === undefined ? {} : { timeoutMs: timeout }),
  }
}

/** A literal the shell would run as nothing: every line blank or a comment.
 * It is the silent form of a dangling reference — a label spelled with a
 * leading #, an address with arguments glued onto it — and would answer an
 * empty success, so the launch is refused with the mend stated. */
const runsNothing = (command: string): boolean => command.split("\n").every((line) => /^\s*(#.*)?$/.test(line))

type PendingSignal = Readonly<{ signal?: AbortSignal; abort?: () => void }>

const takePending = <T extends PendingSignal>(pending: Map<string, T>, key: string): T | undefined => {
  const held = pending.get(key)
  if (held === undefined) return undefined
  pending.delete(key)
  if (held.abort !== undefined) held.signal?.removeEventListener("abort", held.abort)
  return held
}

export type ComputerToolsOptions = Readonly<{
  sessions: ComputerSessions
  memory: Memory
  files?: FileGraph
  inlineBytes?: number
}>

type ProjectedOutput = Readonly<{
  size: number
  content: Content
  declaration?: Readonly<{ value: Json; blocks: readonly Address[] }>
}>

/** The validated argument record every launch reads — the schema gate (toolArguments) already refused anything else. */
type Fields = Readonly<Record<string, Json>>

/** An awaited spawn whose route nothing published yet says so and names
 * the cause its caller cannot see from inside — by the route's binding and
 * by what the wait heard — and the road on which the route still publishes. */
const unpublishedRoute = (route: SessionRoute, observation: SessionObservation, wall: number): string => {
  const heard = observation.content.some((part) => part.kind === "json" && CanonicalCodec.isRecord(part.value) && part.value["event"] === "stdout")
  const why = "url" in route
    ? `the declared endpoint has not answered${observation.outcome === "timeout" ? ` within ${wall} ms` : " yet"}: the server has not bound its port, or listens elsewhere than route.url says`
    : heard
      ? `no complete JSON line on stdout has yet carried a loopback http(s) URL at ${route.from}`
      : `no stdout arrived within ${wall} ms: the program printed nothing yet, or its stdout is block-buffered behind the pipe (a runtime flushes to a pipe only when the buffer fills; write the readiness line and flush it)`
  const when = "url" in route ? "the upstream answers — the machine keeps probing" : "the selected line arrives"
  return `[the route is not published and the glass raises no tab — ${why}; the process keeps running, and the route publishes when ${when}]\n`
}

class LaunchProjection {
  readonly #memory: Memory

  constructor(memory: Memory) {
    this.#memory = memory
  }

  /** A bounded line: the one launch form, run to termination. */
  command(fields: Fields, invocation?: ToolRequest): SessionLaunch {
    const { command, cwd } = this.#arguments(fields)
    return { ...this.#line(command, invocation), ...(cwd === undefined ? {} : { cwd }) }
  }

  spawn(fields: Fields, invocation?: ToolRequest): SessionLaunch {
    const { command, cwd, wake } = this.#arguments(fields)
    const carried = { ...(wake === true ? { wake: true as const } : {}), ...this.#pane(fields), ...this.#route(fields) }
    if (carried.pane !== undefined && carried.route?.title !== undefined) throw new Error("one process cannot present both a pane and a routed live view; omit route.title when the route is API-only")
    return { ...this.#line(command, invocation), ...(cwd === undefined ? {} : { cwd }), ...carried }
  }

  /** THE PROGRAM IN THE LINE: one shell line, the market's one form. Every
   * word that resolves to a visible value — a label under the local mark,
   * a written # address — is an immutable program standing at that word:
   * the line is recorded with the canonical token and the bytes as typed
   * edges, and the computer materializes them there before the shell runs
   * it. A word that resolves to no bytes or text is a refusal that names
   * the value (no argument vector rides beside the line: a model once named
   * its script twice, and two readers guessed which copy it meant). */
  #line(command: string, invocation?: ToolRequest): Readonly<{ kind: "command"; command: string; programs?: readonly SessionProgram[] }> {
    const programs = new Map<string, SessionProgram>()
    const words = command.split(/(\s+)/).map((word) => {
      const address = invocation?.references.get(word)
      if (address === undefined) return word
      const bytes = valueBytes(this.#memory, address)
      if (bytes === undefined) throw new Error(`${word} addresses no bytes or text: a program in a command line is an immutable value — the address shown beside a namespace entry, a Payload, or an all-text data block`)
      programs.set(address.value, { address, bytes })
      return programToken(address)
    })
    const line = words.join("")
    if (runsNothing(words.map((word) => (word.startsWith("#") && programs.size > 0 && word === programToken({ digest: word.slice(1) } as Address) ? "program" : word)).join(""))) {
      throw new Error(`command runs nothing: the shell reads every line of ${JSON.stringify(command)} as a comment. A program stands in the line by its visible label under the local mark or its written # address; a bare label is shell text`)
    }
    return { kind: "command", command: line, ...(programs.size === 0 ? {} : { programs: [...programs.values()] }) }
  }

  #pane(fields: Fields): Readonly<{ pane?: SessionPane }> {
    const asked = fields["pane"]
    if (asked === undefined) return {}
    if (!CanonicalCodec.isRecord(asked)) throw new Error('pane must be an object: {"title": "<pane caption>"}')
    const title = asked["title"]
    if (title !== undefined && (typeof title !== "string" || title === "")) throw new Error("pane.title must be a non-empty string")
    return { pane: { title: (title ?? "pane").slice(0, 64) } }
  }

  #route(fields: Fields): Readonly<{ route?: SessionRoute }> {
    const asked = fields["route"]
    if (asked === undefined) return {}
    if (!CanonicalCodec.isRecord(asked)) throw new Error('route must be an object: {"url":"http://127.0.0.1:<port>/","title":"optional live-view caption"} for a port you know, or {"from":"/url","title":"…"} selecting a dynamic URL from one complete JSON stdout line')
    const from = asked["from"]
    const url = asked["url"]
    // exactly one binding, told apart by shape: the launch enters the
    // record, so a wrong endpoint is refused here, before it is forever
    if ((typeof from === "string") === (typeof url === "string")) throw new Error('route names exactly one endpoint: url — the loopback http(s) URL of a port you know, which the machine probes until it answers — or from, an RFC 6901 JSON Pointer selecting a dynamic URL from one complete JSON stdout line')
    let binding: RouteBinding
    if (typeof from === "string") {
      jsonPointerSegments(from)
      binding = { from }
    } else {
      if (typeof url !== "string" || loopbackEndpoint(url) === undefined) throw new Error("route.url must be an absolute loopback http(s) URL with no userinfo — a process route is a local capability, never a remote address")
      binding = { url }
    }
    const title = asked["title"]
    if (title !== undefined && (typeof title !== "string" || title === "")) throw new Error("route.title must be a non-empty string")
    const raise = asked["raise"]
    if (raise !== undefined && typeof raise !== "boolean") throw new Error("route.raise must be boolean")
    return { route: { ...binding, ...(title === undefined ? {} : { title: title.slice(0, 64) }), ...(raise === undefined ? {} : { raise }) } }
  }

  #arguments(fields: Fields): Readonly<{ command: string; cwd?: string; wake?: boolean }> {
    const command = fields["command"]
    if (typeof command !== "string" || command === "") throw new Error("command must be a non-empty string")
    const cwd = fields["cwd"]
    if (cwd !== undefined && typeof cwd !== "string") throw new Error("cwd must be a string")
    const wake = fields["wake"]
    if (wake !== undefined && typeof wake !== "boolean") throw new Error("wake must be boolean")
    return { command, ...(cwd === undefined ? {} : { cwd }), ...(wake === undefined ? {} : { wake }) }
  }
}

/** Projects one completed process observation into graph values. */
class OutputProjection {
  readonly #fileGraph: FileGraph
  readonly #inline: number
  readonly #conceal: (text: string) => string

  constructor(options: ComputerToolsOptions) {
    this.#fileGraph = options.files ?? new FileGraph(options.memory)
    this.#inline = options.inlineBytes ?? INLINE_BYTES
    // the registry's concealment governs a command's output as it governs a
    // stream frame: an observation is what enters the record
    this.#conceal = (text) => options.sessions.conceal(text)
    if (!Number.isSafeInteger(this.#inline) || this.#inline < 0) throw new Error("inlineBytes must be a non-negative integer")
  }

  /** Textual bytes as the record may hold them; other bytes verbatim. */
  #shown(bytes: Uint8Array, mediaType: string): Uint8Array {
    if (!Payload.readsAsText(mediaType, () => [bytes])) return bytes
    const text = utf8Text(bytes)
    if (text === undefined) return bytes
    const shown = this.#conceal(text)
    return shown === text ? bytes : new TextEncoder().encode(shown)
  }

  content(result: SessionResult, framing?: "files" | "tree", stdoutMediaType?: string): Content {
    const stdout = framing === "files" || framing === "tree"
      ? this.#files(result.stdout, framing)
      : typeof stdoutMediaType === "string"
        ? this.#payload("stdout", result.stdout, stdoutMediaType)
        : this.#output("stdout", result.stdout)
    const stderr = this.#output("stderr", result.stderr)
    const declaration: Content = stdout.declaration === undefined
      ? []
      : [{ kind: "json", value: stdout.declaration.value }, ...stdout.declaration.blocks.map((block) => ({ kind: "block" as const, block }))]
    // THE WALL IS DATA: a foreground wall that stood is an outcome on the
    // receipt beside everything the process said, and the words teach the
    // lawful gesture for a line that outlives it (the fault that once
    // carried a 400-char tail threw the evidence away)
    const wall: Content = result.outcome !== "timeout" ? [] : [{
      kind: "text",
      text: `[the foreground wall stood at ${result.ms} ms and the process was stopped; everything it said follows. A line that outlives the wall belongs in the background: the same command with background true keeps running as a named process whose stream is held for your pull — stdin with empty text and waitFor — and whose end wakes you]`,
    }]
    return [{
      kind: "json",
      value: {
        // the command ran and was observed: its exit code and signal are
        // the terminal truth the reader weighs, never the refusal bit;
        // ms is the wall time every later timeout choice is measured by
        ok: true,
        exitCode: result.exitCode,
        signal: result.signal,
        stdoutBytes: stdout.size,
        stderrBytes: stderr.size,
        ms: result.ms,
        ...(result.outcome === undefined ? {} : { outcome: result.outcome }),
      },
    }, ...wall, ...stdout.content, ...stderr.content, ...declaration]
  }

  /** THE OBSERVATION ROAD: text within the inline bound rests copied in
   * the result; longer text rests once as an addressed value the result
   * quotes, so the model reads it in place and can name it — page it,
   * place it with write_file — without retyping a character; bytes that
   * are not text rest addressed and are named by their descriptor. */
  #output(name: "stdout" | "stderr", observed: Uint8Array): ProjectedOutput {
    if (observed.length === 0) return { size: 0, content: [] }
    const bytes = this.#shown(observed, "text/plain")
    const text = utf8Text(bytes)
    if (text !== undefined && bytes.length <= this.#inline) return { size: bytes.length, content: [{ kind: "text", text: `${name}\n${text}` }] }
    const descriptor = this.#fileGraph.read({ kind: "file", size: bytes.length, chunks: () => [bytes], mediaType: text === undefined ? "application/octet-stream" : "text/plain" }, "process")
    if (text === undefined) {
      return { size: bytes.length, content: [{ kind: "text", text: `${name} payload (${bytes.length} bytes)` }, { kind: "block", block: descriptor }] }
    }
    return { size: bytes.length, content: [{ kind: "text", text: name }, { kind: "quote", block: descriptor }] }
  }

  #payload(name: "stdout", observed: Uint8Array, mediaType: string): ProjectedOutput {
    if (observed.length === 0) return { size: 0, content: [] }
    const bytes = this.#shown(observed, mediaType)
    const descriptor = this.#fileGraph.read({ kind: "file", size: bytes.length, chunks: () => [bytes], mediaType }, "process")
    return {
      size: bytes.length,
      content: [{ kind: "text", text: `${name} payload (${bytes.length} bytes, ${mediaType})` }],
      declaration: { value: { kind: "payload", bindings: [name] }, blocks: [descriptor] },
    }
  }

  #files(bytes: Uint8Array, framing: "files" | "tree"): ProjectedOutput {
    const text = utf8Text(bytes)
    if (text === undefined) return this.#output("stdout", bytes)
    const ordinary: string[] = []
    const files = new Map<string, Readonly<{ mediaType: string; bytes: Uint8Array }>>()
    for (const line of text.split("\n")) {
      const envelope = this.#file(line)
      if (envelope === undefined) {
        ordinary.push(line)
        continue
      }
      if (files.has(envelope.path)) throw new Error(`file envelope path occurs twice: ${envelope.path}`)
      files.set(envelope.path, { mediaType: envelope.mediaType, bytes: this.#shown(envelope.bytes, envelope.mediaType) })
    }
    const plain = this.#output("stdout", new TextEncoder().encode(ordinary.join("\n").replace(/\n$/, "")))
    if (files.size === 0) return { size: bytes.length, content: plain.content }
    if (framing === "tree") {
      const root = this.#fileGraph.readPaths([...files].map(([path, file]) => ({ path, mediaType: file.mediaType, bytes: file.bytes })), "process")
      return {
        size: bytes.length,
        content: plain.content,
        declaration: { value: { files: [...files.keys()], kind: "tree", bindings: ["files"] }, blocks: [root] },
      }
    }
    const payloads = [...files].map(([path, file]) => ({
      path,
      descriptor: this.#fileGraph.read({ kind: "file", size: file.bytes.length, chunks: () => [file.bytes], mediaType: file.mediaType }, "process"),
    }))
    return {
      size: bytes.length,
      content: plain.content,
      declaration: {
        value: { kind: "files", bindings: payloads.map((payload) => payload.path) },
        blocks: payloads.map((payload) => payload.descriptor),
      },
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
    if (!CanonicalCodec.isRecord(value) || Object.keys(value).sort().join(",") !== "base64,mediaType,path") return undefined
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

export class BashTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "bash",
    resource: "computer",
    description: "Run one shell line to termination on the attached computer under Bash with pipefail; stdout, stderr, exitCode, signal and ms return as data whatever the status. stdin is input, written whole and then closed — absent, stdin starts closed. A visible program stands in the line by its label under the local mark or its written # address (#mcp-client, #a1b2…) and the machine materializes its immutable bytes at that word before the shell runs the line; a bare label is shell text. stdout may be declared typed: framing decodes strict newline file envelopes as separate payloads or one nested Tree, stdoutMediaType declares the bytes as one payload of that media type. The run is bounded: every process the line starts ends with it — a launcher's daemon or nohup form included — and past timeoutMs the process is stopped and the receipt states outcome timeout beside everything it said. A program that must outlive the line starts with background true: the same line as one persistent session under the spawn contract — the result names the process, its stream is held for your pull unless wake is set, its end wakes you, and stdin and stop use that name — the lawful form of every `&`, `nohup` or sleep-and-tail polling gesture.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "One shell line; a visible program's #label or # address stands where the program runs, its arguments beside it as shell words." },
        cwd: { type: "string", description: "Existing directory inside the workspace: relative, or the sandbox's own spelling — /workspace for the root, /tmp for the workspace's .tmp." },
        input: { type: "string", description: "Complete stdin, written whole; EOF follows. Foreground only." },
        timeoutMs: { type: "integer", minimum: 1, description: "Bound for a foreground run: past it the process is stopped and the receipt states outcome timeout with everything it said. With background true, the finite wait for the first awaited event." },
        framing: { type: "string", enum: ["files", "tree"], description: "Decode strict newline file envelopes on stdout as separate typed payloads or one nested Tree. Foreground only; exclusive with stdoutMediaType." },
        stdoutMediaType: { type: "string", description: "Declare stdout bytes as one payload of this media type. Foreground only; exclusive with framing." },
        background: { type: "boolean", description: "Start the line as one persistent session under the spawn contract instead of running it to termination." },
        waitFor: { type: "string", enum: ["event", "stdout", "stderr", "exit"], description: "Background only: carry the observed prefix through the first selected event in this result." },
        wake: { type: "boolean", description: "Background only: every stdout and stderr line of this program is a word to this machine and wakes it, as an operator's word would — for a program you wrote to print only events. Off, the default, its lines are held, bounded, for your next selecting act — the pull (stdin with empty text and waitFor), the answer after your own write, the process end — which carries what stood as its prefix; only the end and that answer wake you. Explicit waits still carry what they select." },
      },
      required: ["command"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #launches: LaunchProjection
  readonly #output: OutputProjection
  readonly #spawn: SpawnTool

  constructor(options: ComputerToolsOptions, spawn: SpawnTool) {
    this.#sessions = options.sessions
    this.#launches = new LaunchProjection(options.memory)
    this.#output = new OutputProjection(options)
    this.#spawn = spawn
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const timeout = positiveTimeout("bash", fields["timeoutMs"])
    const background = fields["background"]
    if (background !== undefined && typeof background !== "boolean") throw new Error("bash.background must be boolean")
    const input = fields["input"]
    const framing = fields["framing"]
    const stdoutMediaType = fields["stdoutMediaType"]
    if (input !== undefined && typeof input !== "string") throw new Error("bash.input must be a string")
    if (framing !== undefined && framing !== "files" && framing !== "tree") throw new Error("bash.framing must be files or tree")
    if (stdoutMediaType !== undefined && (typeof stdoutMediaType !== "string" || stdoutMediaType === "")) throw new Error("bash.stdoutMediaType must be a non-empty string")
    if (framing !== undefined && stdoutMediaType !== undefined) throw new Error("bash.framing and bash.stdoutMediaType are exclusive")
    if (background === true) {
      for (const foreground of ["input", "framing", "stdoutMediaType"]) {
        if (fields[foreground] !== undefined) throw new Error(`bash.${foreground} rides a foreground run: a background session takes its stdin through the stdin tool and its stream through the pull`)
      }
      const forwarded: Record<string, Json> = { command: fields["command"] as Json }
      if (fields["cwd"] !== undefined) forwarded["cwd"] = fields["cwd"]
      if (fields["waitFor"] !== undefined) forwarded["waitFor"] = fields["waitFor"]
      if (fields["wake"] !== undefined) forwarded["wake"] = fields["wake"]
      if (timeout !== undefined) forwarded["timeoutMs"] = timeout
      return this.#spawn.invoke(forwarded, signal, invocation)
    }
    if (fields["waitFor"] !== undefined) throw new Error("bash.waitFor requires background true")
    if (fields["wake"] !== undefined) throw new Error("bash.wake requires background true")
    const result = await this.#sessions.run(this.#launches.command(fields, invocation), {
      ...(input === undefined ? {} : { input }),
      ...(timeout === undefined ? {} : { timeoutMs: timeout }),
      ...(signal === undefined ? {} : { signal }),
    })
    return this.#output.content(result, framing as "files" | "tree" | undefined, stdoutMediaType as string | undefined)
  }

  /** A background bash rides the spawn contract whole: the session pending
   * under this invocation settles through the same hooks. A foreground bash
   * leaves no pending session, so the forward is a no-op. */
  committed(invocation: ToolRequest): void {
    this.#spawn.committed(invocation)
  }

  abandoned(invocation: ToolRequest): void {
    this.#spawn.abandoned(invocation)
  }
}

export class SpawnTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "spawn",
    resource: "computer",
    description: "Start one persistent command: one shell line. A visible program stands in it by its label under the local mark or its written # address — #shared-terminal --title 'my shell' — and the machine materializes its immutable bytes at that word before the shell runs the line; a bare label is shell text. The acknowledgement's launch.command states the line as the record keeps it. A command the shell would read as only comments is refused before launch; so is a command whose first word is a workspace file without the execute bit — a script runs under its interpreter (python3 app.py). An explicit wait carries its selected prefix in this result; afterwards its lines are held for your pull and its end wakes you, unless wake makes every line a word. An earlier terminal makes the result unsuccessful and remains attached with its observed prefix. The returned process name is this session's exact lifecycle identity: use stdin and stop on that name, never a host command/PID pattern.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "One shell line; a visible program's #label or # address stands where the program runs, its arguments beside it as shell words." },
        cwd: { type: "string" },
        waitFor: { type: "string", enum: ["event", "stdout", "stderr", "exit"], description: "Carry the observed prefix through the first selected event in the spawn result." },
        timeoutMs: { type: "integer", minimum: 1, description: "Finite wait for the requested first event; a session quiet past the wall stays running and the receipt states outcome timeout." },
        wake: { type: "boolean", description: "Every stdout and stderr line of this program is a word to this machine and wakes it, as an operator's word would — for a program you wrote to print only events, never a server whose stream is telemetry. Off, the default, its lines are held, bounded, for your next selecting act — the pull (stdin with empty text and waitFor), the answer after your own write, the process end — which carries what stood as its prefix; only the end and that answer wake you. Explicit waits always carry what they select; live-route controls remain admitted facts." },
        pane: {
          type: "object",
          properties: { title: { type: "string" } },
          additionalProperties: false,
          description: "Present this process as a real browser pane on the glass: the client renders it natively, the operator drives it directly off the record, and the machine hands this process its drive wire as the BERRY_PANE_WIRE environment variable (Chrome DevTools Protocol over WebSocket).",
        },
        route: {
          type: "object",
          properties: {
            url: { type: "string", description: "Bind early: the loopback http(s) URL this process will serve on a port you know — your own server, or a package with a fixed port. The machine probes it until it answers and publishes the route on the first answer; the program owes no readiness line. Exclusive with from." },
            from: { type: "string", description: "Bind late: an RFC 6901 JSON Pointer selecting a dynamic loopback http(s) URL from one complete JSON stdout line the program prints. The URL is redacted before it enters Memory. Exclusive with url." },
            title: { type: "string", description: "When present, project the process route as a live view with this caption." },
            raise: { type: "boolean", description: "Whether a newly published live view asks the glass to raise it; defaults to true." },
          },
          additionalProperties: false,
          description: "Publish a process-owned HTTP route through Berry's server: exactly one of url and from names the endpoint. The declaration rides the recorded launch and is reapplied after revival; process death removes the route. This is transport, not stdin. With waitFor, the receipt carries the route's standing: its route field says published or unpublished, and a published receipt carries the upstream's own answer to the machine's probe — the liveness evidence, owed to no further act.",
        },
      },
      required: ["command"],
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

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    if (invocation === undefined) throw new Error("spawn needs a recorded tool invocation")
    const fields = toolArguments(this.definition, args)
    const { waitFor, timeoutMs } = awaitedEvent("spawn", fields)
    const launch = this.#projection.spawn(fields, invocation)
    const process = this.#sessions.name(invocation.output, invocation.at)
    let opened: "running" | "exited"
    try {
      opened = await this.#sessions.open(process, launch)
    } catch (error) {
      if (error instanceof CapacityFault) return faultContent("capacity", error.message)
      throw error
    }
    const key = invocationKey(invocation)
    const abort = signal === undefined ? undefined : () => void this.#sessions.abandon(process)
    if (abort !== undefined) signal?.addEventListener("abort", abort, { once: true })
    this.#pending.set(key, { process, ...(signal === undefined ? {} : { signal }), ...(abort === undefined ? {} : { abort }) })
    try {
      if (signal?.aborted === true) throw new DOMException("spawn interrupted", "AbortError")
      const observation = waitFor === undefined ? undefined : await this.#sessions.waitForEvent(process, waitFor, timeoutMs, signal)
      // The spawn happened either way: a wall that passed with nothing
      // observed, or a process that ended before its first selected event,
      // is an outcome on the receipt — data beside the observed prefix,
      // never the refusal bit. A timed-out process keeps running and its
      // later output follows the recorded observation policy.
      const outcome = observation === undefined ? undefined : observation.outcome === "timeout" ? "timeout" : observation.selected ? undefined : "terminated"
      // THE STATE IS READ WHEN THE RECEIPT IS WRITTEN: a process that ended
      // inside the wait is exited here, beside its terminal (a receipt once
      // said running, terminated and exit code 1 in one breath)
      const state = observation?.ended === true ? "exited" : opened
      // THE ROUTE'S STANDING is a fact of this receipt: a requested route that
      // nothing has published yet is said so, with the class a model cannot
      // see from inside — the readiness line sitting in a runtime's pipe
      // buffer, the declared port not yet bound (a live model read a timed-out
      // wait as "route registered" twice and sent the operator to an empty glass)
      const standing = launch.route === undefined ? undefined : this.#sessions.route(process)
      const published = launch.route === undefined ? undefined : standing !== undefined
      const view = launch.route?.title === undefined || standing === undefined ? {} : { view: standing.presentable === true ? "raised" : "waiting" }
      const unpublished = launch.route !== undefined && observation !== undefined && published === false && state === "running"
        ? [{ kind: "text" as const, text: unpublishedRoute(launch.route, observation, this.#sessions.wall(timeoutMs)) }]
        : []
      return [{
        kind: "json",
        value: { ok: true, process, state, launch: this.#sessions.describe(launch), ...(outcome === undefined ? {} : { awaited: waitFor as string, outcome }), ...(published === undefined ? {} : { route: published ? "published" : "unpublished" }), ...view },
      }, ...(launch.kind === "command" ? (launch.programs ?? []).map((program) => ({ kind: "block" as const, block: program.address })) : []), ...(observation?.content ?? []), ...unpublished]
    } catch (error) {
      takePending(this.#pending, key)
      await this.#sessions.abandon(process)
      throw error
    }
  }

  committed(invocation: ToolRequest): void {
    const held = takePending(this.#pending, invocationKey(invocation))
    if (held !== undefined) this.#sessions.commit(held.process)
  }

  abandoned(invocation: ToolRequest): void {
    const held = takePending(this.#pending, invocationKey(invocation))
    if (held !== undefined) void this.#sessions.abandon(held.process)
  }

}

export class StdinTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "stdin",
    resource: "computer",
    description: "Write to one live process — exactly one of text and from; end true closes its stdin after the complete write. With waitFor, the same result carries the observed prefix through the first selected event — write a command and read its answer in one pass; the events consumed here never arrive again as process input messages, and on timeout the write still stands while later output follows the session's observation policy. Output the policy held instead of recording leads that prefix; the receipt's held counts the frames it carried and dropped what its bound let fall.",
    parameters: {
      type: "object",
      properties: {
        process: { type: "string" },
        text: { type: "string", description: "The bytes to write. Empty text writes nothing — with waitFor that is the pull: this result carries what the session said since its last observation (the output its policy held rather than recorded) and, when no held frame is of the selected kind, the next selected event — read a quiet server's recent lines, or an answer that outlived its wall, without resending anything. Exclusive with from." },
        from: { type: "string", description: "Exact visible address of one byte or textual value — a Payload's bytes, an all-text data block, or a returned output's words: the record's content reaches the process without a re-typed copy. Exclusive with text and line." },
        line: { type: "boolean", description: "Append one newline when the text lacks it — a shell acts on completed lines; leave unset when sending keys to a full-screen app. Rides text alone: a payload's bytes cross verbatim." },
        end: { type: "boolean" },
        waitFor: { type: "string", enum: ["event", "stdout", "stderr", "exit"], description: "Carry the observed prefix through the first selected event in this result." },
        timeoutMs: { type: "integer", minimum: 1, description: "Finite wait for the awaited event; requires waitFor." },
        filter: { type: "string", description: "Regular expression over the carried stdout and stderr lines: only matching lines ride this result and the receipt counts the lines it left out — the pull's answer to a chatty program. The lines a filter leaves out are consumed like the rest, never resent. Requires waitFor." },
      },
      required: ["process"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions

  readonly #memory: Memory

  constructor(sessions: ComputerSessions, memory: Memory) {
    this.#sessions = sessions
    this.#memory = memory
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    const fields = toolArguments(this.definition, args)
    const process = fields["process"]
    const text = fields["text"]
    const from = fields["from"]
    if (typeof process !== "string") throw new Error("stdin needs process")
    if ((typeof text === "string") === (typeof from === "string")) throw new Error("stdin takes exactly one of text and from: drop from to write the text you wrote, or drop text and name one visible value in from")
    const { waitFor, timeoutMs } = awaitedEvent("stdin", fields)
    const filter = this.#filter(fields["filter"], waitFor)
    let bytes: Uint8Array
    if (typeof from === "string") {
      if (fields["line"] === true) throw new Error("line rides text alone — a payload's bytes cross verbatim")
      const address = invocation?.references.get(from)
      if (address === undefined) throw new Error("stdin.from is not one visible address")
      const held = valueBytes(this.#memory, address)
      if (held === undefined) throw new Error("stdin.from must name one byte or textual value — a Payload's bytes, an all-text data block, or a returned output's words")
      bytes = held
    } else {
      bytes = new TextEncoder().encode(fields["line"] === true && !(text as string).endsWith("\n") ? `${text as string}\n` : (text as string))
    }
    if (waitFor === undefined) {
      const written = await this.#sessions.write(process, bytes, signal)
      if (written !== bytes.length) throw new Error(`stdin accepted ${written} of ${bytes.length} bytes`)
      if (fields["end"] === true) await this.#sessions.close(process)
      return [{ kind: "json", value: { ok: true, process, written, ended: fields["end"] === true } }]
    }
    const awaited = await this.#sessions.writeAwaiting(process, bytes, waitFor, timeoutMs, signal)
    if (awaited.written !== bytes.length) throw new Error(`stdin accepted ${awaited.written} of ${bytes.length} bytes`)
    if (fields["end"] === true) await this.#sessions.close(process)
    const carried: Readonly<{ content: Content; filtered?: Readonly<{ matched: number; omitted: number }> }> = filter === undefined ? { content: awaited.content } : this.#filtered(awaited.content, filter)
    return [
      { kind: "json", value: {
        ok: true,
        process,
        written: awaited.written,
        ended: fields["end"] === true,
        awaited: waitFor,
        outcome: awaited.outcome,
        ...(awaited.held === 0 ? {} : { held: awaited.held }),
        ...(awaited.dropped.bytes === 0 ? {} : { dropped: awaited.dropped }),
        ...(carried.filtered === undefined ? {} : { filter: (fields["filter"] as string), filtered: carried.filtered }),
      } },
      ...carried.content,
    ]
  }

  /** THE FILTERED PULL: the regular expression the caller wrote, refused
   * with the engine's own words when it does not parse. */
  #filter(asked: Json | undefined, waitFor: SessionWait | undefined): RegExp | undefined {
    if (asked === undefined) return undefined
    if (typeof asked !== "string" || asked === "") throw new Error("stdin.filter must be a non-empty regular expression over lines")
    if (asked.length > 256) throw new Error("stdin.filter is bounded to 256 characters")
    if (waitFor === undefined) throw new Error("stdin.filter rides an awaited observation: add waitFor (the pull is empty text with waitFor)")
    try {
      return new RegExp(asked)
    } catch (error) {
      throw new Error(`stdin.filter is not a regular expression: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** The carried stream frames projected through the filter: a frame's text
   * keeps its matching lines only, an addressed frame keeps its typed edge
   * beside the matching lines (the record stays complete), and the receipt
   * counts what the filter left out — evidence, never a silent absence. */
  #filtered(content: Content, filter: RegExp): Readonly<{ content: Content; filtered: Readonly<{ matched: number; omitted: number }> }> {
    const out: Content[number][] = []
    let matched = 0
    let omitted = 0
    for (let at = 0; at < content.length; at += 1) {
      const part = content[at] as Content[number]
      const event = part.kind === "json" && CanonicalCodec.isRecord(part.value) ? part.value["event"] : undefined
      const body = content[at + 1]
      const stream = (event === "stdout" || event === "stderr") && body !== undefined && (body.kind === "text" || body.kind === "quote")
      if (!stream) {
        out.push(part)
        continue
      }
      out.push(part)
      const text = body.kind === "text" ? body.text : Quote.of(this.#memory, body)
      const lines = text.split(/(?<=\n)/)
      const kept = lines.filter((line) => filter.test(line.replace(/\n$/, "")))
      matched += kept.length
      omitted += lines.length - kept.length
      if (body.kind === "quote") out.push({ kind: "block", block: body.block })
      if (kept.length > 0) out.push({ kind: "text", text: kept.join("") })
      at += 1
    }
    return { content: out, filtered: { matched, omitted } }
  }
}

export class StopTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "stop",
    resource: "computer",
    description: "Ensure that exactly one Berry session, named by the process value returned from its launch, has terminated. This is the lifecycle operation for a spawned session; it never pattern-matches host PIDs or commands.",
    parameters: {
      type: "object",
      properties: { process: { type: "string" } },
      required: ["process"],
      additionalProperties: false,
    },
  }
  readonly #sessions: ComputerSessions
  readonly #pending = new Map<string, Readonly<{ prepared: PreparedStop; signal?: AbortSignal; abort?: () => void }>>()

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  async invoke(args: Json, signal?: AbortSignal, invocation?: ToolRequest): Promise<Content> {
    if (invocation === undefined) throw new Error("stop needs a recorded tool invocation")
    const process = toolArguments(this.definition, args)["process"]
    if (typeof process !== "string") throw new Error("stop needs one process")
    const prepared = await this.#sessions.prepareStop(process)
    const key = invocationKey(invocation)
    const abort = signal === undefined ? undefined : () => this.#abandonKey(key)
    this.#pending.set(key, { prepared, ...(signal === undefined ? {} : { signal }), ...(abort === undefined ? {} : { abort }) })
    if (abort !== undefined) signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted === true) {
      this.#abandonKey(key)
      throw new DOMException("stop interrupted", "AbortError")
    }
    // the stop was performed: which terminal the process reached is data
    return [{ kind: "json", value: { ok: true, process, terminal: prepared.terminal } }]
  }

  committed(invocation: ToolRequest): void {
    takePending(this.#pending, invocationKey(invocation))?.prepared.commit()
  }

  abandoned(invocation: ToolRequest): void {
    this.#abandonKey(invocationKey(invocation))
  }

  #abandonKey(key: string): void {
    takePending(this.#pending, key)?.prepared.abandon()
  }

}

export class ProcessesTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "processes",
    resource: "computer",
    description: "List the attached computer's currently live process sessions.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  }
  readonly #sessions: ComputerSessions

  constructor(sessions: ComputerSessions) {
    this.#sessions = sessions
  }

  invoke(args: Json): Promise<Content> {
    toolArguments(this.definition, args)
    return Promise.resolve([{ kind: "json", value: { ok: true, processes: this.#sessions.live() } }])
  }
}

export class ComputerTools {
  readonly tools: readonly Tool[]

  constructor(options: ComputerToolsOptions) {
    const spawn = new SpawnTool(options)
    this.tools = Object.freeze([
      new BashTool(options, spawn),
      spawn,
      new StdinTool(options.sessions, options.memory),
      new StopTool(options.sessions),
      new ProcessesTool(options.sessions),
    ])
  }
}
