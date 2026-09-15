import { realpathSync } from "node:fs"
import { dirname, basename, resolve, sep } from "node:path"
import { FileIo, type FileIoOptions } from "../adapters/resources/file-io.ts"
import { RuntimeUsage, type RuntimeObservation } from "../adapters/resources/runtime-usage.ts"
import { MachineHost, type MachineHostOptions } from "./machine-host.ts"
import { HostScheduler, createHostYield, type HostSchedulerOptions } from "../adapters/scheduling/host-yield.ts"
import type { WriterLock, WriterLocks } from "../adapters/storage/writer-lock.ts"

export type RuntimePoolOptions = Readonly<{
  resident: number
  starting: number
  fileIo?: FileIoOptions
  scheduling?: HostSchedulerOptions
  writers?: WriterLocks
}>

type Resident = { paths: readonly string[]; ready: Promise<MachineHost>; lifetime: AbortController; host?: MachineHost; uncertain?: Error; writer?: WriterLock; release?: Promise<void> }

/** One trusted physical executor. Slots include startup and uncertain teardown;
 * removing a slot requires confirmed cleanup, not a failed health observation. */
export class RuntimePool {
  readonly #options: RuntimePoolOptions
  readonly #fileIo: FileIo
  readonly #usage: RuntimeUsage
  readonly #scheduler: HostScheduler
  readonly #residents = new Map<string, Resident>()
  #starting = 0
  #closing: Promise<void> | undefined

  constructor(options: RuntimePoolOptions) {
    if (![options.resident, options.starting].every(value => Number.isSafeInteger(value) && value > 0)
      || options.starting > options.resident) throw new Error("invalid runtime pool capacity")
    this.#options = Object.freeze({ ...options })
    this.#fileIo = new FileIo(options.fileIo)
    this.#scheduler = new HostScheduler(options.scheduling)
    this.#usage = new RuntimeUsage()
  }

  get size(): number { return this.#residents.size }
  has(id: string): boolean { return this.#residents.has(id) }
  sample(): RuntimeObservation { return this.#usage.sample() }

  /** Explicit rejection before construction; no unbounded hidden wake queue.
   * The host supplies placement authority and either a lock adapter or an
   * already held physical writer. */
  mount(id: string, options: MachineHostOptions, listener: Readonly<{ port?: number; host?: string }> = {}): Promise<MachineHost> {
    if (this.#closing) return Promise.reject(new Error("runtime pool is closed"))
    if (!id || id.length > 256) return Promise.reject(new Error("invalid mounted machine identity"))
    if (this.#residents.has(id)) return Promise.reject(new Error("machine is already mounted or draining"))
    if (this.size >= this.#options.resident || this.#starting >= this.#options.starting) return Promise.reject(new Error("runtime pool admission is full"))
    let paths: readonly string[]
    try {
      const { BERRY_DIR: state, BERRY_WORKSPACE: workspace } = options.runtime.environment
      if (!state || !workspace) throw new Error("pooled machines require explicit state and workspace directories")
      // A supplied Computer has its own resource namespace. Its /workspace can
      // legitimately have the same spelling in several isolated capsules.
      paths = [canonical(state), ...(options.runtime.computer ? [] : [canonical(workspace)]),
        ...[options.runtime.environment.BERRY_WIRE_DIR, options.runtime.environment.BERRY_JOURNAL_DIR,
          options.runtime.environment.LOG_FILE].filter((path): path is string => !!path).map(canonical)]
      for (const resident of this.#residents.values()) {
        if (paths.some(path => resident.paths.some(held => overlaps(path, held)))) throw new Error("machine directories overlap a mounted owner")
      }
      if (options.runtime.fileIo) throw new Error("pooled native files use the executor I/O allocator")
      if (options.runtime.yield) throw new Error("pooled machines use the executor scheduler")
      if (options.writer) throw new Error("pooled writer ownership belongs to the executor")
    } catch (error) { return Promise.reject(error) }
    this.#starting++
    const resident: Resident = { paths, ready: undefined!, lifetime: new AbortController() }
    this.#residents.set(id, resident)
    resident.ready = Promise.resolve().then(async () => {
      if (this.#closing) throw new Error("runtime pool is closed")
      const writer = await this.#options.writers?.acquire(paths[0]!, resident.lifetime.signal)
      if (writer) resident.writer = writer
      if (this.#closing) throw new Error("runtime pool is closed")
      const configured = { ...options.runtime, yield: createHostYield(this.#scheduler, resident.lifetime.signal) }
      const runtime = configured.computer ? configured : { ...configured, fileIo: this.#fileIo }
      resident.uncertain = new Error("machine host construction did not return its cleanup owner")
      const host = new MachineHost({ ...options, runtime, writer: { close: () => this.#release(id, resident) } })
      resident.host = host
      delete resident.uncertain
      void host.closed.then(() => {
        resident.lifetime.abort()
      }, () => { resident.lifetime.abort() })
      await host.listen(listener.port ?? 0, listener.host ?? "127.0.0.1")
      if (this.#closing) { await host.close(); throw new Error("runtime pool is closed") }
      return host
    }).catch(async error => {
      resident.lifetime.abort()
      // A failed cleanup retains the slot and its directories until executor
      // containment. Never admit a second writer after an uncertain release.
      if (resident.host) await resident.host.close()
      if (resident.uncertain) throw new Error(resident.uncertain.message, { cause: error })
      await this.#release(id, resident)
      throw error
    }).finally(() => { this.#starting-- })
    return resident.ready
  }

  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.#usage.close()
      const results = await Promise.allSettled([...this.#residents.values()].map(async resident => {
        resident.lifetime.abort()
        const stopping = resident.host?.close()
        // Attach rejection observation immediately while startup is still
        // awaited; cleanup failure must retain ownership, not go unhandled.
        void stopping?.catch(() => undefined)
        await resident.ready.catch(() => undefined)
        await (stopping ?? resident.host?.close())
        if (resident.uncertain) throw resident.uncertain
        await resident.release
      }))
      const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
      this.#scheduler.close()
      if (failures.length) throw new AggregateError(failures, "runtime pool cleanup failed")
    })
  }

  #release(id: string, resident: Resident): Promise<void> {
    return resident.release ??= Promise.resolve().then(async () => {
      await resident.writer?.close()
      if (this.#residents.get(id) === resident) this.#residents.delete(id)
    })
  }
}

// Resolve existing ancestors as well as complete paths, so a not-yet-created
// state directory behind a symlink cannot receive a second in-process writer.
const canonical = (path: string): string => {
  const absolute = resolve(path)
  try { return realpathSync.native(absolute) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(absolute) === absolute) throw error
    return resolve(canonical(dirname(absolute)), basename(absolute))
  }
}
const overlaps = (left: string, right: string): boolean => {
  const a = process.platform === "win32" ? left.toLowerCase() : left
  const b = process.platform === "win32" ? right.toLowerCase() : right
  return a === b || a.startsWith(b.endsWith(sep) ? b : `${b}${sep}`) || b.startsWith(a.endsWith(sep) ? a : `${a}${sep}`)
}
