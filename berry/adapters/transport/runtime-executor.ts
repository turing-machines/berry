import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { RuntimeChannel, runtimeRoute, type RuntimeRoute } from "./runtime-channel.ts"
import type { Json } from "../../utils/json.ts"

export type RuntimeEndpoint = Readonly<{
  ready: Promise<Json>
  request(value: Json, signal: AbortSignal): Promise<Json>
  close(): Promise<void>
}>
export type ExecutorCapacity = Readonly<{ resident: number; starting: number }>
const capacity = (value: ExecutorCapacity): ExecutorCapacity => {
  if (!value || ![value.resident, value.starting].every(n => Number.isSafeInteger(n) && n > 0 && n <= 64)
    || value.starting > value.resident) throw new Error("invalid executor capacity")
  return Object.freeze({ resident: value.resident, starting: value.starting })
}

/** Physical process and IPC ownership. Payloads and placement policy belong to
 * its host; this adapter never constructs another machine implementation. */
export class RuntimeExecutor {
  readonly exited: Promise<void>
  readonly #ready: Promise<Json>
  readonly #child: ChildProcess
  readonly #channel: RuntimeChannel
  readonly #route: RuntimeRoute
  readonly #capacity: ExecutorCapacity
  readonly #mounts = new Set<RuntimeMount>()
  readonly #exitListeners = new Set<() => void>()
  #starts = 0
  #issued = 0
  #gone = false
  #closing: Promise<void> | undefined

  constructor(options: Readonly<{ command: string; args: readonly string[]; capacity: ExecutorCapacity; environment: Readonly<Record<string, string>> }>) {
    this.#capacity = capacity(options.capacity)
    this.#route = { machine: randomUUID(), revision: "executor", incarnation: randomUUID() }
    const child = this.#child = spawn(options.command, [...options.args], { env: options.environment, stdio: ["ignore", "pipe", "pipe", "ipc"] })
    child.stdout?.resume(); child.stderr?.resume()
    const channel = this.#channel = new RuntimeChannel(message => new Promise((resolve, reject) => {
      if (!child.connected) { reject(new Error("executor IPC disconnected")); return }
      child.send(message as object, error => error ? reject(error) : resolve())
    }))
    child.on("message", channel.receive)
    child.once("disconnect", () => channel.close())
    this.exited = new Promise(resolve => {
      const gone = (): void => {
        this.#gone = true
        for (const listener of this.#exitListeners) listener()
        this.#exitListeners.clear()
        channel.close(); resolve()
      }
      child.once("exit", gone)
      child.once("error", () => { if (child.pid === undefined) gone(); else channel.close() })
    })
    channel.signal.addEventListener("abort", () => { void this.close().catch(() => undefined) }, { once: true })
    this.#ready = channel.request(this.#route, { kind: "initialize", parentPid: process.pid, capacity: this.#capacity }, { timeoutMs: 30_000 })
    void this.#ready.catch(() => this.close()).catch(() => undefined)
  }

  get pid(): number | undefined { return this.#child.pid }
  get size(): number { return this.#mounts.size }
  get available(): boolean { return !this.#closing && !this.#gone && this.size < this.#capacity.resident && this.#starts < this.#capacity.starting && this.#issued < 512 }

  async sample(): Promise<Json> { await this.#ready; return this.#channel.request(this.#route, { kind: "sample" }) }

  mount(route: RuntimeRoute, value: Json, observe: (value: Json, signal: AbortSignal) => Promise<Json>): RuntimeMount {
    if (!this.available) throw new Error("executor admission is full or closed")
    route = runtimeRoute(route)
    const retire = this.#channel.bind(route, observe)
    this.#starts++; this.#issued++
    const ready = this.#ready.then(() => this.#channel.request(this.#route, { kind: "mount", route, value }, { timeoutMs: 30_000 }))
      .finally(() => { this.#starts-- })
    const mount = new RuntimeMount(ready, listener => {
      this.#exitListeners.add(listener)
      return () => { this.#exitListeners.delete(listener) }
    }, value => this.#channel.request(route, value), async () => {
      try {
        await this.#ready
        await this.#channel.request(this.#route, { kind: "unmount", route }, { timeoutMs: 10_000 })
      } catch {
        // An uncertain release cannot free a slot while its process can write.
        await this.close()
      }
      retire()
      this.#mounts.delete(mount)
    })
    this.#mounts.add(mount)
    void ready.catch(() => mount.close()).catch(() => undefined)
    return mount
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.#channel.close()
      if (this.#gone) return
      this.#child.kill("SIGTERM")
      const kill = setTimeout(() => this.#child.kill("SIGKILL"), 5000)
      let timer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([this.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("executor stop unconfirmed")), 10_000) })]) }
      finally { clearTimeout(kill); clearTimeout(timer) }
    })
  }
}

/** A scoped remote owner. Its closure is confirmed unmount OR physical exit,
 * never merely a disconnected channel or an expired request. */
export class RuntimeMount {
  readonly ready: Promise<Json>
  readonly closed: Promise<void>
  readonly #release: () => Promise<void>
  readonly #request: (value: Json) => Promise<Json>
  readonly #resolve: () => void
  readonly #unsubscribe: () => void
  #closing: Promise<void> | undefined
  #ended = false

  constructor(ready: Promise<Json>, onExit: (listener: () => void) => () => void, request: (value: Json) => Promise<Json>, release: () => Promise<void>) {
    this.ready = ready.then(value => {
      if (this.#closing || this.#ended) throw new Error("runtime closed during startup")
      return value
    })
    void this.ready.catch(() => undefined)
    this.#release = release; this.#request = request
    let resolve!: () => void
    this.closed = new Promise<void>(done => { resolve = done })
    this.#resolve = () => { this.#ended = true; this.#unsubscribe(); resolve() }
    this.#unsubscribe = onExit(this.#resolve)
  }
  async request(value: Json): Promise<Json> {
    await this.ready
    if (this.#closing || this.#ended) throw new Error("runtime mount is closed")
    return this.#request(value)
  }
  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(() => this.#release()).then(this.#resolve)
  }
}

type Mounted = { route: RuntimeRoute; endpoint: RuntimeEndpoint; retire(): void; closing?: Promise<void> }

/** Trusted child-side lifecycle over the same channel. The factory returns its
 * cleanup owner before asynchronous startup can open resources. */
export class RuntimeExecutorServer {
  readonly #capacity: ExecutorCapacity
  readonly #mounts = new Map<string, Mounted>()
  readonly #create: (value: Json, route: RuntimeRoute) => RuntimeEndpoint
  readonly #fatal: () => void
  #starts = 0
  #closing: Promise<void> | undefined

  constructor(channel: RuntimeChannel, route: RuntimeRoute, limits: ExecutorCapacity, create: (value: Json, route: RuntimeRoute) => RuntimeEndpoint, fatal: () => void, sample: () => Json = () => null) {
    this.#capacity = capacity(limits); this.#create = create; this.#fatal = fatal
    channel.bind(route, async input => {
      const value = input as { kind?: string; route?: RuntimeRoute; value?: Json }
      if (this.#closing || !value) throw new Error("executor is closed")
      if (value.kind === "initialize") return { ready: true }
      if (value.kind === "sample") return sample()
      const address = runtimeRoute(value.route), id = address.machine
      if (value.kind === "unmount") {
        const mounted = this.#mounts.get(id)
        if (mounted && JSON.stringify(mounted.route) === JSON.stringify(address)) await this.#unmount(id, mounted)
        return { closed: true }
      }
      if (value.kind !== "mount" || value.value === undefined || this.#mounts.has(id)
        || this.#mounts.size >= this.#capacity.resident || this.#starts >= this.#capacity.starting) throw new Error("executor mount admission refused")
      this.#starts++
      let mounted: Mounted | undefined
      try {
        const endpoint = this.#create(value.value, address)
        const retire = channel.bind(address, (value, signal) => endpoint.request(value, signal))
        mounted = { route: address, endpoint, retire }
        this.#mounts.set(id, mounted)
        const ready = await endpoint.ready
        if (mounted.closing || this.#closing) throw new Error("runtime closed during mount")
        return ready
      } catch (error) {
        if (mounted) await this.#unmount(id, mounted)
        else this.#fatal()
        throw error
      } finally { this.#starts-- }
    })
  }

  #unmount(id: string, mounted: Mounted): Promise<void> {
    return mounted.closing ??= Promise.resolve().then(async () => {
      try { await mounted.endpoint.close() }
      catch (error) { this.#fatal(); throw error }
      mounted.retire()
      if (this.#mounts.get(id) === mounted) this.#mounts.delete(id)
    })
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      const settled = await Promise.allSettled([...this.#mounts].map(([id, mounted]) => this.#unmount(id, mounted)))
      const errors = settled.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (errors.length) throw new AggregateError(errors, "executor cleanup failed")
    })
  }
}
