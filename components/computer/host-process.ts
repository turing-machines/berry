import type {ProcessHandle, ProcessObservation} from '../../machine/computer.ts'
import type {HostBridge} from '../../adapters/discovery/bridge.ts'
import type {Json} from '../../machine/memory/value.ts'

type Observation = Readonly<{observation: ProcessObservation; finished: boolean; cleanupFailure: string | null}>
type Fragment = Readonly<{stream: 'stdout' | 'stderr'; text: string}>

// A process owned in another execution scope and reached through its bridge.
// Observation is the only source of its terminal state; losing the bridge
// leaves that state unconfirmed rather than finished.
export class HostProcess implements ProcessHandle {
  readonly ready = Promise.resolve()
  readonly done: Promise<void>
  readonly context?: {cwd: string; deadline: number | null}
  #bridge: HostBridge
  // A durable owner outlives its connection: after an idle connection was
  // released, the next read attaches to the same owner through a new one.
  readonly #reopen: ((signal: AbortSignal) => Promise<HostBridge>) | undefined
  readonly #id: string
  readonly #resolve: () => void
  readonly #reject: (error: Error) => void
  #finished = false
  #failure: Error | undefined
  #cursor = 0
  #stopping: Promise<void> | undefined
  constructor(bridge: HostBridge, id: string, context?: {cwd: string; deadline: number | null}, reopen?: (signal: AbortSignal) => Promise<HostBridge>) {
    this.#bridge = bridge; this.#id = id; this.#reopen = reopen
    if (context) this.context = context
    let resolve!: () => void, reject!: (error: Error) => void
    this.done = new Promise<void>((accept, refuse) => {resolve = accept; reject = refuse})
    this.#resolve = resolve; this.#reject = reject
    void this.done.catch(() => {})
  }
  get finished() {return this.#finished}
  get cleanupFailure() {return this.#failure}
  get cursor() {return this.#cursor}
  #observe(value: Observation) {
    if (value.cleanupFailure) this.#failure = new Error(value.cleanupFailure)
    if (value.finished) this.#finish()
    return value.observation
  }
  #finish() {
    if (this.#finished) return
    this.#finished = true
    if (this.#failure) this.#reject(this.#failure); else this.#resolve()
  }
  // Settle `done` without a caller polling: one bounded long wait at a time
  // until the original owner reports termination. Streaming an output follows
  // the same wait through `observe`, so a finite command needs no other loop.
  watch(emit?: (fragment: Fragment) => Promise<void>): void {
    void (async () => {
      let after = 0, more = false
      while (!this.#finished || more) {
        if (!emit) {
          const value = await this.#bridge.request<{finished: boolean; cleanupFailure: string | null}>({action: 'wait', call: this.#id, milliseconds: 25000}, AbortSignal.timeout(30000), 30000)
          if (value.cleanupFailure) this.#failure = new Error(value.cleanupFailure)
          if (value.finished) this.#finish()
          continue
        }
        const value = await this.#bridge.request<Observation>({action: 'observe', call: this.#id, after, milliseconds: 1000}, AbortSignal.timeout(5000))
        after = value.observation.cursor; more = value.observation.more
        if (value.observation.stdout) await emit({stream: 'stdout', text: value.observation.stdout})
        if (value.observation.stderr) await emit({stream: 'stderr', text: value.observation.stderr})
        this.#observe(value)
      }
    })().catch(error => {
      if (this.#finished) return
      this.#failure = new Error('Original process state is unconfirmed: ' + (error instanceof Error ? error.message : 'bridge failed'))
      this.#finish()
    })
  }
  async #request<T>(value: Json, signal: AbortSignal, milliseconds?: number): Promise<T> {
    if (this.#bridge.failed && this.#reopen) {
      const bridge = await this.#reopen(signal)
      await bridge.request({action: 'attach', call: this.#id}, signal, 35000)
      this.#bridge = bridge
    }
    return this.#bridge.request<T>(value, signal, milliseconds)
  }
  async read(after = this.#cursor): Promise<ProcessObservation> {
    return this.#observe(await this.#request<Observation>({action: 'read', call: this.#id, after}, AbortSignal.timeout(5000)))
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal): Promise<ProcessObservation> {
    return this.#observe(await this.#request<Observation>({action: 'observe', call: this.#id, after, milliseconds}, signal, 5000))
  }
  async discard(after: number): Promise<void> {
    await this.#request({action: 'discard', call: this.#id, after}, AbortSignal.timeout(5000)); this.#cursor = after
  }
  async write(chars: string, end: boolean, signal: AbortSignal): Promise<void> {
    await this.#request({action: 'write', call: this.#id, chars, end}, signal, 5000)
  }
  async resize(cols: number, rows: number): Promise<void> {
    await this.#request({action: 'resize', call: this.#id, cols, rows}, AbortSignal.timeout(5000))
  }
  stop(): Promise<void> {
    return this.#stopping ??= (async () => {
      try {
        const result = await this.#request<{cleanupFailure: string | null}>({action: 'stop', call: this.#id}, AbortSignal.timeout(35000), 35000)
        if (result.cleanupFailure) throw new Error(result.cleanupFailure)
        this.#finish()
      } catch (error) {
        this.#failure = error instanceof Error ? error : new Error('Host cleanup is unconfirmed')
        this.#finished = true; this.#reject(this.#failure); throw this.#failure
      }
    })()
  }
}
