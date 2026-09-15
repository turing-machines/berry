import { randomUUID } from "node:crypto"
import { isJsonObject, type Json } from "../../utils/json.ts"

export type RuntimeRoute = Readonly<{ machine: string; revision: string; incarnation: string }>
type Handler = (value: Json, signal: AbortSignal) => Promise<Json>
type Pending = { route: string; expires: number; resolve(value: Json): void; reject(error: Error): void; dispose(): void }
type Active = { route: string; controller: AbortController }

export const runtimeRoute = (value: unknown): RuntimeRoute => {
  if (!isJsonObject(value) || Object.keys(value).length !== 3
    || ![value.machine, value.revision, value.incarnation].every(item => typeof item === "string" && item.length > 0 && item.length <= 256)) throw new Error("invalid runtime route")
  return { machine: value.machine as string, revision: value.revision as string, incarnation: value.incarnation as string }
}
const key = (route: RuntimeRoute): string => JSON.stringify([route.machine, route.revision, route.incarnation])

/** Bounded bidirectional control RPC over one trusted IPC connection. A route
 * names a particular mount, never just a machine or a reusable request number. */
export class RuntimeChannel {
  readonly #write: (message: Json) => Promise<void>
  readonly #handlers = new Map<string, Handler>()
  readonly #retired = new Set<string>()
  readonly #pending = new Map<string, Pending>()
  readonly #active = new Map<string, Active>()
  readonly #lifetime = new AbortController()
  #closed = false
  #sending = 0
  #bytes = 0

  constructor(write: (message: Json) => Promise<void>) { this.#write = write }

  get signal(): AbortSignal { return this.#lifetime.signal }

  bind(route: RuntimeRoute, handler: Handler): () => void {
    const address = key(runtimeRoute(route))
    if (this.#closed || this.#handlers.has(address) || this.#retired.has(address) || this.#handlers.size >= 128 || this.#retired.size >= 4096) throw new Error("runtime route unavailable")
    this.#handlers.set(address, handler)
    return () => {
      if (this.#handlers.get(address) !== handler) return
      this.#handlers.delete(address)
      this.#retired.add(address)
      for (const active of this.#active.values()) if (active.route === address) active.controller.abort(new Error("runtime route retired"))
      for (const [id, pending] of this.#pending) if (pending.route === address) {
        this.#pending.delete(id); pending.dispose(); pending.reject(new Error("runtime route retired"))
      }
    }
  }

  request(route: RuntimeRoute, value: Json, options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }> = {}): Promise<Json> {
    route = runtimeRoute(route)
    const address = key(route), timeoutMs = options.timeoutMs ?? 10_000
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) return Promise.reject(new Error("invalid runtime request deadline"))
    if (this.#closed || this.#retired.has(address)) return Promise.reject(new Error("runtime channel is closed or retired"))
    if (options.signal?.aborted) return Promise.reject(new Error("runtime request cancelled"))
    if (this.#pending.size >= 128) return Promise.reject(new Error("runtime request admission is full"))
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const end = (reason: string): void => {
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id); pending.dispose(); reject(new Error(reason))
        void this.#send({ kind: "cancel", route, id }).catch(() => {})
      }
      const abort = (): void => end("runtime request cancelled")
      const timer = setTimeout(() => end("runtime request timed out"), timeoutMs)
      const dispose = (): void => { clearTimeout(timer); options.signal?.removeEventListener("abort", abort) }
      options.signal?.addEventListener("abort", abort, { once: true })
      this.#pending.set(id, { route: address, expires: performance.now() + timeoutMs, resolve, reject, dispose })
      void this.#send({ kind: "request", route, id, value }).catch(error => {
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id); dispose(); reject(error)
      })
    })
  }

  receive = (message: unknown): void => {
    if (this.#closed) return
    try {
      if (!isJsonObject(message) || Buffer.byteLength(JSON.stringify(message)) > 65_536
        || typeof message.id !== "string" || message.id.length > 128 || !message.id) throw new Error("invalid runtime frame")
      const route = runtimeRoute(message.route), address = key(route), id = message.id
      if (message.kind === "response") {
        const pending = this.#pending.get(id)
        if (!pending || pending.route !== address) return
        this.#pending.delete(id); pending.dispose()
        if (performance.now() >= pending.expires) {
          pending.reject(new Error("runtime request timed out"))
          void this.#send({ kind: "cancel", route, id }).catch(() => {})
        } else if (message.error === true) pending.reject(new Error("remote runtime operation failed"))
        else if (message.value !== undefined) pending.resolve(message.value)
        else pending.reject(new Error("invalid runtime response"))
        return
      }
      if (message.kind === "cancel") {
        const active = this.#active.get(id)
        if (active?.route === address) active.controller.abort(new Error("runtime request cancelled"))
        return
      }
      if (message.kind !== "request" || message.value === undefined) throw new Error("invalid runtime request")
      const handler = this.#handlers.get(address)
      // No replay cache: connected control requests are unique, and transport
      // retries must not repeat a lifecycle operation whose effect is uncertain.
      if (this.#active.has(id)) return
      if (!handler || this.#active.size >= 128 || [...this.#active.values()].filter(active => active.route === address).length >= 64) {
        void this.#send({ kind: "response", route, id, error: true }).catch(() => {})
        return
      }
      const controller = new AbortController()
      this.#active.set(id, { route: address, controller })
      const expires = performance.now() + 30_000
      const check = (): void => { if (performance.now() >= expires) controller.abort(new Error("runtime handler deadline exceeded")) }
      const timer = setTimeout(() => controller.abort(new Error("runtime handler deadline exceeded")), 30_000)
      void Promise.resolve().then(() => {
        check()
        controller.signal.throwIfAborted()
        return handler(message.value!, controller.signal)
      }).then(async value => {
        check()
        if (!controller.signal.aborted) await this.#send({ kind: "response", route, id, value })
      }, async () => {
        check()
        if (!controller.signal.aborted) await this.#send({ kind: "response", route, id, error: true })
      }).catch(() => {}).finally(() => { clearTimeout(timer); this.#active.delete(id) })
    } catch { this.close() }
  }

  async #send(message: Json): Promise<void> {
    const bytes = Buffer.byteLength(JSON.stringify(message))
    if (this.#closed) throw new Error("runtime channel is closed")
    if (bytes > 65_536 || this.#sending >= 128 || this.#bytes + bytes > 8 * 1024 * 1024) throw new Error("runtime control output exceeds its bound")
    this.#sending++; this.#bytes += bytes
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([this.#write(message), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { this.close(); reject(new Error("runtime transport stalled")) }, 5000)
      })])
    } finally { clearTimeout(timer); this.#sending--; this.#bytes -= bytes }
  }

  close(): void {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) { pending.dispose(); pending.reject(new Error("runtime channel closed")) }
    this.#pending.clear()
    for (const active of this.#active.values()) active.controller.abort(new Error("runtime channel closed"))
    this.#handlers.clear()
    this.#retired.clear()
    this.#lifetime.abort(new Error("runtime channel closed"))
  }
}
