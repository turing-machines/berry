import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { isAbsolute } from "node:path"
import { DockerSandbox, sandboxName } from "./docker-sandbox.ts"
import { DOCKER_WIRE_BYTES, packFile, unpackFile } from "./docker-file-value.ts"
import { DockerFileChannel, FILE_CHANNEL_LIFETIME_MS } from "./docker-file-channel.ts"
import { SURVEY_MS } from "../host-computer.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import type { Computer, ComputerLaunch, ComputerProcess, ComputerEvent, ProcessStatus } from "../../../world/computer.ts"
import type { Files, FileStat } from "../../../world/files.ts"

/** One container namespace supplies both existing public resource ports. */
export class DockerResources implements Computer {
  /** The shell's words and what the container hosts, as its own survey said when this resource pair opened. */
  get description(): string { return `Bash with pipefail inside the Linux container. Use $NAME for environment variables and Bash syntax.${this.#facts === "" ? "" : ` ${this.#facts}`}` }
  readonly files: Files
  #facts = ""
  readonly #sandbox: DockerSandbox
  readonly #id: string
  readonly #bridge: string
  readonly #lifetime: AbortSignal
  readonly #active = new Map<string, DockerProcess>()
  readonly #fileChannel: DockerFileChannel

  private constructor(sandbox: DockerSandbox, id: string, bridge: string, lifetime: AbortSignal) {
    this.#sandbox = sandbox; this.#id = id; this.#bridge = bridge; this.#lifetime = lifetime
    this.#fileChannel = new DockerFileChannel(() => spawn("docker", this.#args("files"), {
      env: { PATH: "/usr/local/bin:/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"],
    }), lifetime)
    this.files = {
      read: async path => { const value = await this.#file({ op: "read", path }); return value === null ? undefined : unpackFile(value) },
      write: async (path, value) => { await this.#file({ op: "write", path, value: await packFile(value) }) },
      stat: async path => { const value = await this.#file({ op: "stat", path }); return value === null ? undefined : fileStat(value) },
      list: async path => {
        const value = await this.#file({ op: "list", path })
        if (value === null) return undefined
        if (!Array.isArray(value) || value.length > 10_000 || value.some(name => typeof name !== "string" || name.length > 255)) throw new Error("invalid Docker directory listing")
        return value as string[]
      },
      survey: async entries => {
        const value = await this.#file({ op: "survey", entries }) as { files: unknown[]; partial: boolean }
        if (!value || !Array.isArray(value.files) || value.files.length > entries || typeof value.partial !== "boolean") throw new Error("invalid Docker survey")
        return { files: value.files.map(fileStat), partial: value.partial }
      },
    }
  }

  static async open(sandbox: DockerSandbox, id: string, bridge: string, lifetime: AbortSignal): Promise<DockerResources> {
    lifetime.throwIfAborted()
    if (!isAbsolute(bridge) || bridge.includes("\0") || bridge.length > 4096) throw new Error("Docker bridge must have an explicit absolute image path")
    if (!await sandbox.running(id)) throw new Error("Docker sandbox is not running")
    lifetime.throwIfAborted()
    const resources = new DockerResources(sandbox, id, bridge, lifetime)
    // The container surveys itself within its own bound, well inside this request's, so the answer always arrives and
    // never leaves the file channel fenced at birth; a survey that fails is said, and the machine is born without it.
    try {
      const facts = await resources.#file({ op: "facts" }, SURVEY_MS + 5000)
      resources.#facts = typeof facts === "string" ? facts : ""
    } catch (error) { resources.#facts = `The survey of this container failed: ${error instanceof Error ? error.message : String(error)}.` }
    lifetime.throwIfAborted()
    return resources
  }

  #args(mode: string): string[] {
    this.#lifetime.throwIfAborted()
    return ["--host", `unix://${this.#sandbox.control.socket}`, "exec", "--interactive", "--user", "65534:65534", "--workdir", "/workspace", sandboxName(this.#id),
      ...(mode === "files" ? ["/usr/bin/timeout", "--signal=KILL", `${FILE_CHANNEL_LIFETIME_MS / 1000}s`] : []), "/usr/local/bin/node", this.#bridge, mode]
  }

  async #file(args: unknown, timeoutMs = 7000): Promise<unknown> {
    return this.#fileChannel.request(args, timeoutMs)
  }

  async spawn(launch: ComputerLaunch, lifetime: AbortSignal): Promise<ComputerProcess> {
    return this.#connect(launch, lifetime)
  }

  async reset(): Promise<void> {
    await Promise.all([...this.#active.values()].map(process => process.stop()))
    // The trusted guardian and its lease stay alive; only tenant resources reset.
    await this.#file({ op: "reset" }, 32_000)
  }

  async attached(): Promise<readonly string[]> {
    const value = await this.#file({ op: "attached" })
    if (!Array.isArray(value) || value.length > 10_000 || value.some(id => typeof id !== "string" || !identity.test(id))) throw new Error("invalid Docker process inventory")
    return value
  }

  async attach(request: string, lifetime: AbortSignal): Promise<ComputerProcess | undefined> {
    lifetime.throwIfAborted()
    if (!identity.test(request)) throw new Error("invalid Docker process identity")
    if (!await this.files.stat!(`/tmp/berry-journal/${request}/pid`)) return undefined
    return this.#connect({ request, attach: true }, lifetime)
  }

  async #connect(launch: ComputerLaunch | { request: string; attach: true }, lifetime: AbortSignal): Promise<ComputerProcess> {
    if (!identity.test(launch.request)) throw new Error("invalid Docker process identity")
    const signal = AbortSignal.any([lifetime, this.#lifetime])
    signal.throwIfAborted()
    if (this.#active.has(launch.request)) throw new Error("Docker process already has an attachment")
    if (this.#active.size >= 64) throw new Error("Docker process attachment limit reached")
    const input = JSON.stringify(launch) + "\n"
    if (Buffer.byteLength(input) > DOCKER_WIRE_BYTES) throw new Error("Docker launch exceeds its bound")
    const child = spawn("docker", this.#args("process"), { env: { PATH: "/usr/local/bin:/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"] })
    const held = new DockerProcess(child, launch.request, signal, () => this.#active.delete(launch.request), () => this.#sandbox.stop(this.#id))
    this.#active.set(launch.request, held)
    child.stdin.write(input)
    try { await held.ready; signal.throwIfAborted(); return held } catch (error) { try { await held.stop() } finally { held.release() }; throw error }
  }
}

const identity = /^[0-9a-f]{64}:\d{1,16}$/
function fileStat(value: unknown): FileStat {
  const stat = value as FileStat
  if (!stat || typeof stat.path !== "string" || stat.path.length > 4096 || !Number.isSafeInteger(stat.size) || stat.size < 0 || !Number.isFinite(stat.mtimeMs)) throw new Error("invalid Docker file observation")
  return { path: stat.path, size: stat.size, mtimeMs: stat.mtimeMs }
}

export class DockerProcess implements ComputerProcess {
  cwd = "/workspace"
  journal: string | undefined
  attached?: true
  readonly ready: Promise<void>
  readonly #child: ChildProcessWithoutNullStreams
  readonly #identity: string
  readonly #signal: AbortSignal
  readonly #detached: () => void
  readonly #fallback: () => Promise<void>
  readonly #queue: ComputerEvent[] = []
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  #serial = 0
  #bytes = 0
  #released = false
  #end: "observed" | "unknown" | undefined
  #wake: (() => void) | undefined
  #stop: Promise<void> | undefined
  readonly #abort = (): void => { void this.stop().finally(() => this.release()).catch(() => {}) }

  constructor(child: ChildProcessWithoutNullStreams, identity: string, signal: AbortSignal, detached: () => void, fallback: () => Promise<void>) {
    this.#child = child; this.#identity = identity; this.#signal = signal; this.#detached = detached; this.#fallback = fallback
    child.stderr.resume()
    child.stdin.on("error", () => {})
    this.ready = new Promise<void>((resolve, reject) => {
      const startup = setTimeout(() => { reject(new Error("Docker process startup timed out")) }, 10_000)
      startup.unref()
      let pending = ""
      let ready = false
      child.stdout.setEncoding("utf8")
      child.stdout.on("data", (chunk: string) => {
        if (this.#released) return
        try {
          pending += chunk
          if (Buffer.byteLength(pending) > DOCKER_WIRE_BYTES) throw new Error("Docker process response exceeds its bound")
          let at: number
          while ((at = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, at); pending = pending.slice(at + 1)
            const message = parseJson(line) as { ready?: { cwd: string; journal?: string; attached: boolean }; event?: ComputerEvent & { base64?: string }; id?: number; value?: unknown; error?: string; fatal?: string }
            if (!message || typeof message !== "object") throw new Error("invalid Docker process response")
            if (typeof message.fatal === "string") {
              if (this.#end) throw new Error("Docker process failure is out of order")
              clearTimeout(startup)
              // The bridge refuses before dispatch, or stops its owned command
              // before sending fatal. This is a confirmed refusal, not pipe loss.
              this.#end = "observed"
              reject(new Error(message.fatal))
              this.#queue.push({ kind: "exit", code: null, signal: null, unknown: true })
              this.#wake?.()
              this.#child.stdin.end()
            } else if (message.ready) {
              if (ready || typeof message.ready.cwd !== "string" || message.ready.cwd.length > 4096 || (message.ready.journal !== undefined && message.ready.journal !== `/tmp/berry-journal/${this.#identity}`) || typeof message.ready.attached !== "boolean") throw new Error("invalid Docker process greeting")
              ready = true
              this.cwd = message.ready.cwd; this.journal = message.ready.journal
              if (message.ready.attached) this.attached = true
              clearTimeout(startup); resolve()
            } else if (message.event) {
              if (!ready || this.#end) throw new Error("Docker process event is out of order")
              const event = processEvent(message.event)
              if (event.kind !== "exit") this.#bytes += event.bytes.length
              if (this.#bytes > 8 * 1024 * 1024 || this.#queue.length >= 4096) throw new Error("Docker unread process output exceeds its bound")
              this.#queue.push(event)
              if (event.kind === "exit") this.#end = event.unknown ? "unknown" : "observed"
              this.#wake?.()
            } else if (message.id !== undefined && Number.isSafeInteger(message.id)) {
              const waiting = this.#pending.get(message.id)
              if (waiting) { clearTimeout(waiting.timer); this.#pending.delete(message.id); if (message.error) waiting.reject(new Error(message.error)); else waiting.resolve(message.value) }
            } else throw new Error("invalid Docker process response")
          }
        } catch (error) { reject(error); child.stdout.destroy(); child.kill("SIGKILL"); this.#abort() }
      })
      const gone = (): void => {
        clearTimeout(startup)
        reject(new Error("Docker process bridge disconnected"))
        if (!this.#end && !this.#released) this.#queue.push({ kind: "exit", code: null, signal: null, unknown: true })
        this.#end ??= "unknown"
        this.#wake?.()
        for (const waiting of this.#pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error("Docker process bridge disconnected")) }
        this.#pending.clear()
      }
      child.once("error", gone); child.once("close", gone)
    })
    signal.addEventListener("abort", this.#abort, { once: true })
    if (signal.aborted) this.#abort()
  }

  async #request(op: string, base64?: string): Promise<unknown> {
    if (this.#released || !this.#child.stdin.writable) throw new Error("Docker process attachment is closed")
    if (this.#pending.size >= 64) throw new Error("Docker process control limit reached")
    const id = ++this.#serial
    const line = JSON.stringify({ id, op, ...(base64 === undefined ? {} : { base64 }) }) + "\n"
    if (Buffer.byteLength(line) > DOCKER_WIRE_BYTES) throw new Error("Docker stdin exceeds its bound")
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error("Docker process control timed out")) }, 10_000)
      timer.unref()
      this.#pending.set(id, { resolve, reject, timer })
      this.#child.stdin.write(line, error => { if (error) { clearTimeout(timer); this.#pending.delete(id); reject(error) } })
    })
  }

  async write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    const result = await this.#request("write", Buffer.from(bytes).toString("base64"))
    signal?.throwIfAborted()
    if (!Number.isSafeInteger(result) || Number(result) < 0 || Number(result) > bytes.length) throw new Error("invalid Docker stdin acknowledgement")
    return Number(result)
  }
  async close(): Promise<void> { if (!this.#end) await this.#request("close") }
  async status(): Promise<ProcessStatus | undefined> {
    if (this.#end || this.#released) return undefined
    return processStatus(await this.#request("status"))
  }
  async *events(): AsyncIterable<ComputerEvent> {
    while (!this.#released) {
      const event = this.#queue.shift()
      if (event) { if (event.kind !== "exit") this.#bytes -= event.bytes.length; yield event; if (event.kind === "exit") return }
      else if (this.#end) return
      else await new Promise<void>(resolve => { this.#wake = resolve })
    }
  }
  stop(): Promise<void> {
    if (this.#stop) return this.#stop
    if (this.#end === "observed") return Promise.resolve()
    return this.#stop = this.#request("stop").then(() => {}, async () => {
      // Exit and the stop acknowledgement travel independently. A consumer may
      // release after the observed exit, rejecting the still-pending control reply.
      // Only missing termination evidence authorizes capsule-wide containment.
      if (this.#end !== "observed") await this.#fallback()
    })
  }
  release(): void {
    if (this.#released) return
    this.#released = true
    this.#signal.removeEventListener("abort", this.#abort)
    for (const waiting of this.#pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error("Docker process attachment is closed")) }
    this.#pending.clear()
    this.#queue.length = 0
    this.#bytes = 0
    this.#child.stdin.end()
    // A lost daemon must not keep the local attachment and pipes alive forever.
    const timer = setTimeout(() => { this.#child.kill("SIGKILL"); this.#child.stdin.destroy(); this.#child.stdout.destroy(); this.#child.stderr.destroy() }, 7000)
    timer.unref()
    this.#child.once("close", () => clearTimeout(timer))
    this.#child.unref()
    this.#wake?.()
    this.#detached()
  }
}

function processEvent(value: unknown): ComputerEvent {
  const event = value as Record<string, unknown>
  if (!event || typeof event !== "object") throw new Error("invalid Docker process event")
  if ((event.kind === "stdout" || event.kind === "stderr") && typeof event.base64 === "string") {
    const bytes = Buffer.from(event.base64, "base64")
    if (bytes.toString("base64") !== event.base64) throw new Error("invalid Docker process bytes")
    return { kind: event.kind, bytes }
  }
  if (event.kind !== "exit" || (event.code !== null && !Number.isSafeInteger(event.code)) || (event.signal !== null && typeof event.signal !== "string") ||
    (event.left !== undefined && (!Array.isArray(event.left) || event.left.some(line => typeof line !== "string"))) ||
    (event.overflow !== undefined && (!Number.isSafeInteger(event.overflow) || Number(event.overflow) < 0)) ||
    (event.unknown !== undefined && event.unknown !== true)) throw new Error("invalid Docker process exit")
  return event as ComputerEvent
}

function processStatus(value: unknown): ProcessStatus | undefined {
  if (value === null) return undefined
  const status = value as ProcessStatus
  if (!status || !Number.isFinite(status.cpuMs) || status.cpuMs < 0 || !Number.isFinite(status.writtenBytes) || status.writtenBytes < 0) throw new Error("invalid Docker process observation")
  const young = status.youngest
  if (young !== undefined && (!young || typeof young.command !== "string" || typeof young.state !== "string" || (young.wchan !== undefined && typeof young.wchan !== "string") || (young.stdin !== undefined && typeof young.stdin !== "string"))) throw new Error("invalid Docker process observation")
  return status
}
