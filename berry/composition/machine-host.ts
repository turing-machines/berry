import { Composition, type CompositionOptions } from "./runtime.ts"
import { BerryServer } from "../server/server.ts"
import type { AccessPolicy } from "../server/access.ts"
import type { WriterLock } from "../adapters/storage/writer-lock.ts"

export type MachineHostOptions = Readonly<{
  access: AccessPolicy
  runtime: CompositionOptions
  origins?: readonly string[]
  writer?: WriterLock
}>

/** One machine endpoint and lifecycle, independent of account or placement policy. */
export class MachineHost {
  readonly closed: Promise<void>
  readonly #resolveClosed: () => void
  readonly #rejectClosed: (error: unknown) => void
  readonly #runtime: Composition
  readonly #server: BerryServer
  readonly #writer: WriterLock | undefined
  #closing: Promise<void> | undefined
  #connections = 0
  #lastActivity = performance.now()

  constructor(options: MachineHostOptions) {
    this.#writer = options.writer
    if (!options.runtime.environment.BERRY_DIR || !options.runtime.environment.BERRY_WORKSPACE) {
      throw new Error("machine hosts require explicit state and workspace directories")
    }
    let resolve!: () => void, reject!: (error: unknown) => void
    this.closed = new Promise<void>((yes, no) => { resolve = yes; reject = no })
    this.#resolveClosed = resolve
    this.#rejectClosed = reject
    void this.closed.catch(() => undefined)
    this.#runtime = new Composition(options.runtime)
    this.#server = new BerryServer({
      runtime: this.#runtime,
      access: { authorize: async (request, signal) => {
        if (this.#closing) return { allowed: false, status: 403 }
        const grant = await options.access.authorize(request, signal)
        if (!grant.allowed) return grant
        if (this.#closing || signal.aborted) { grant.release?.(); return { allowed: false, status: 403 } }
        // Agent CDP sockets are background resources; an open MCP process is not an active human.
        const human = !(request.upgrade && /^\/browser\/[^/]+\/drive$/.test(request.url.split("?")[0]!))
        if (human) this.#connections++
        this.#lastActivity = performance.now()
        let released = false
        return { ...grant, release: () => {
          if (released) return
          released = true
          if (human) { this.#connections--; this.#lastActivity = performance.now() }
          grant.release?.()
        } }
      } },
      ...(options.origins === undefined ? {} : { origins: options.origins }),
      models: {
        current: () => this.#runtime.modelName,
        names: () => this.#runtime.modelNames,
        select: name => this.#runtime.select(name),
      },
    })
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<void> {
    if (this.#closing !== undefined) throw new Error("machine host is closed")
    try {
      await this.#runtime.ready
      if (this.#closing) throw new Error("machine host is closed")
      await this.#server.listen(port, host)
      if (this.#closing) throw new Error("machine host is closed")
    }
    catch (error) {
      await this.close()
      throw error
    }
  }

  address(): Readonly<{ host: string; port: number }> | undefined { return this.#server.address() }

  /** Hosting uses the public machine barrier, never an approximation from HTTP traffic. */
  async prepareUpdate(): Promise<Readonly<{ ready: boolean; reason?: string }>> {
    if (this.#closing) return { ready: false, reason: "The hosted runtime is closing." }
    return this.#runtime.prepareUpdate()
  }
  cancelUpdate(): void { this.#runtime.cancelUpdate() }

  /** Predicate and admission closure run in one event-loop turn; no stale remote idle snapshot. */
  async park(idleMs: number, resourceIdleMs: number): Promise<boolean> {
    if (![idleMs, resourceIdleMs].every(value => Number.isSafeInteger(value) && value > 0) || resourceIdleMs < idleMs) throw new Error("invalid parking policy")
    if (this.#closing) return false
    const { busy, processes, browsers, casts } = this.#runtime.activity
    if (busy || this.#connections || performance.now() - this.#lastActivity < (processes || browsers || casts ? resourceIdleMs : idleMs)) return false
    await this.close()
    return true
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      // close() sets its admission gate before an asynchronous authorization can return.
      const server = this.#server.close()
      const runtime = this.#runtime.ready.catch(() => undefined).then(() => this.#runtime.shutdown())
      const settled = await Promise.allSettled([server, runtime])
      const failures = settled.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      if (failures.length) throw new AggregateError(failures, "machine host cleanup failed")
      await this.#writer?.close()
    }).then(() => { this.#resolveClosed() }, error => { this.#rejectClosed(error); throw error })
  }
}
