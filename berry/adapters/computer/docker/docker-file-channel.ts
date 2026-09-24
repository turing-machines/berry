import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { DOCKER_WIRE_BYTES } from "./docker-file-value.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

/** The external watchdog starts before the bridge greeting. An unacknowledged
 * effect fences this resource until that watchdog has ended the old handler. */
export const FILE_CHANNEL_LIFETIME_MS = 60_000
const STARTUP_MS = 7000
const IDLE_MS = 2000
const MAX_PENDING = 8
type Request = { id: number; line: string; bytes: number; timeoutMs: number; deadline: number; timer: ReturnType<typeof setTimeout>; resolve: (value: unknown) => void; reject: (error: Error) => void }
type Connection = { child: ChildProcessWithoutNullStreams; ready: boolean; expires: number; retireAt: number; buffer: string; stderr: string; startup: ReturnType<typeof setTimeout> }

/** One resource pair owns a lazy, sequential file channel. Only unsent work is
 * queued; a sent effect is never replayed, even after a transport failure. */
export class DockerFileChannel {
  readonly #spawn: () => ChildProcessWithoutNullStreams
  readonly #lifetime: AbortSignal
  readonly #queue: Request[] = []
  #active: Request | undefined
  #connection: Connection | undefined
  #idle: ReturnType<typeof setTimeout> | undefined
  #blockedUntil = 0
  #blockedReason = ""
  #bytes = 0
  #serial = 0

  constructor(spawn: () => ChildProcessWithoutNullStreams, lifetime: AbortSignal) {
    this.#spawn = spawn; this.#lifetime = lifetime
  }

  async request(args: unknown, timeoutMs: number): Promise<unknown> {
    this.#lifetime.throwIfAborted()
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > FILE_CHANNEL_LIFETIME_MS - STARTUP_MS) return Promise.reject(new Error("invalid Docker file request deadline"))
    // The fence says when it lifts: without the seconds, four exec lines were retried into it in 35 s, each refused
    // at once (dev tape 2026-09-23 06:38:57–06:39:33).
    const fenced = this.#blockedUntil - performance.now()
    if (fenced > 0) return Promise.reject(new Error(`Docker file channel frees in ${Math.ceil(fenced / 1000)} s, when the handler of an earlier request is past its deadline; that request's effect is uncertain: ${this.#blockedReason}`))
    const id = ++this.#serial
    const line = JSON.stringify({ id, args }) + "\n"
    const bytes = Buffer.byteLength(line)
    if (bytes > DOCKER_WIRE_BYTES || this.#bytes + bytes > DOCKER_WIRE_BYTES || this.#queue.length + Number(!!this.#active) >= MAX_PENDING) return Promise.reject(new Error("Docker file request queue exceeds its bound"))
    return new Promise((resolve, reject) => {
      const request: Request = { id, line, bytes, timeoutMs, deadline: performance.now() + timeoutMs, resolve, reject, timer: setTimeout(() => {
        const error = new Error("Docker file request timed out")
        if (this.#active === request) this.#fail(error)
        else {
          const index = this.#queue.indexOf(request)
          if (index >= 0) { this.#queue.splice(index, 1); this.#settle(request, error); this.#pump() }
        }
      }, timeoutMs) }
      this.#bytes += bytes
      this.#queue.push(request)
      this.#pump()
    })
  }

  #pump(): void {
    clearTimeout(this.#idle)
    if (this.#active) return
    if (!this.#queue.length) {
      if (this.#connection) this.#idle = setTimeout(() => this.#disconnect(), IDLE_MS)
      return
    }
    if (this.#lifetime.aborted) { this.#fail(new Error("Docker file channel aborted")); return }
    if (performance.now() >= this.#queue[0]!.deadline) {
      this.#settle(this.#queue.shift()!, new Error("Docker file request timed out"))
      this.#pump()
      return
    }
    try {
      if (!this.#connection) this.#open()
      let connection = this.#connection!
      if (!connection.ready) return
      if (connection.retireAt - performance.now() < this.#queue[0]!.timeoutMs + 2000) {
        this.#disconnect()
        this.#open()
        connection = this.#connection!
        if (!connection.ready) return
      }
      const request = this.#queue.shift()!
      this.#active = request
      connection.child.stdin.write(request.line, error => { if (error && this.#connection === connection) this.#fail(error) })
    } catch (error) { this.#fail(error instanceof Error ? error : new Error("Docker file channel could not start")) }
  }

  #open(): void {
    this.#lifetime.throwIfAborted()
    const began = performance.now()
    const child = this.#spawn()
    const connection: Connection = { child, ready: false, expires: 0, retireAt: began + FILE_CHANNEL_LIFETIME_MS, buffer: "", stderr: "", startup: setTimeout(() => {
      if (this.#connection === connection) this.#fail(new Error("Docker file channel startup timed out"))
    }, STARTUP_MS) }
    this.#connection = connection
    const abort = (): void => { if (this.#connection === connection) this.#fail(new Error("Docker file channel aborted")) }
    this.#lifetime.addEventListener("abort", abort, { once: true })
    child.once("close", () => { this.#lifetime.removeEventListener("abort", abort); clearTimeout(connection.startup) })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk: string) => { connection.stderr = (connection.stderr + chunk).slice(-2048) })
    child.stdin.on("error", error => { if (this.#connection === connection) this.#fail(error) })
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (this.#connection !== connection) return
      try {
        connection.buffer += chunk
        if (Buffer.byteLength(connection.buffer) > DOCKER_WIRE_BYTES) throw new Error("Docker file response exceeds its bound")
        let at: number
        while ((at = connection.buffer.indexOf("\n")) >= 0) {
          const line = connection.buffer.slice(0, at)
          connection.buffer = connection.buffer.slice(at + 1)
          const reply = parseJson(line, { repair: false }) as { ready?: boolean; id?: number; value?: unknown; error?: string }
          if (!reply || typeof reply !== "object") throw new Error("invalid Docker file response")
          if (!connection.ready) {
            if (reply.ready !== true || Object.keys(reply).length !== 1) throw new Error("invalid Docker file greeting")
            connection.ready = true
            connection.expires = performance.now() + FILE_CHANNEL_LIFETIME_MS
            clearTimeout(connection.startup)
          } else {
            const request = this.#active
            if (!request || reply.id !== request.id || Object.keys(reply).some(key => !["id", "value", "error"].includes(key)) ||
              (("value" in reply) === ("error" in reply)) || ("error" in reply && typeof reply.error !== "string")) throw new Error("unexpected Docker file response")
            this.#active = undefined
            // Timers can be delayed by CPU work. A late acknowledgement proves
            // the handler ended, but cannot turn an expired request into success.
            this.#settle(request, performance.now() >= request.deadline ? new Error("Docker file request timed out") :
              typeof reply.error === "string" ? new Error(reply.error) : undefined, reply.value)
          }
        }
        this.#pump()
      } catch (error) { this.#fail(error instanceof Error ? error : new Error("invalid Docker file response")) }
    })
    child.once("error", error => { if (this.#connection === connection) this.#fail(error) })
    child.once("close", (code, signal) => {
      if (this.#connection === connection) this.#fail(new Error(`Docker file channel disconnected (exit ${code}, signal ${signal})${connection.stderr.trim() ? `: ${connection.stderr.trim()}` : ""}`))
    })
  }

  #settle(request: Request, error?: Error, value?: unknown): void {
    clearTimeout(request.timer)
    this.#bytes -= request.bytes
    if (error) request.reject(error)
    else request.resolve(value)
  }

  #fail(error: Error): void {
    if (this.#active) {
      this.#blockedReason = error.message.slice(0, 2304)
      this.#blockedUntil = Math.max(this.#blockedUntil, (this.#connection?.expires ?? performance.now()) + 2000)
      this.#settle(this.#active, error)
      this.#active = undefined
    }
    for (const request of this.#queue.splice(0)) this.#settle(request, error)
    this.#disconnect()
  }

  #disconnect(): void {
    clearTimeout(this.#idle)
    const connection = this.#connection
    this.#connection = undefined
    if (!connection) return
    clearTimeout(connection.startup)
    connection.child.stdin.end()
    // EOF retires an idle bridge. A lost Docker daemon cannot retain local pipes.
    const kill = setTimeout(() => { connection.child.kill("SIGKILL"); connection.child.stdin.destroy(); connection.child.stdout.destroy(); connection.child.stderr.destroy() }, 1000)
    kill.unref()
    connection.child.once("close", () => clearTimeout(kill))
  }
}
