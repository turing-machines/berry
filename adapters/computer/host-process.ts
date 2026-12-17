import {processStatus} from '../process/status.ts'
import type {ProcessContext, ProcessFragment, ProcessHandle, ProcessObservation, ProcessStatus} from '../process/contract.ts'
import type {HostBridge} from './host-bridge.ts'
import type {Value} from '../../runtime/memory/value.ts'
import {HostError} from './host-bridge.ts'
import {Refusal} from '../refusal.ts'
import {OwnerUnavailable} from './owner.ts'
import {ProcessAbsent} from './owner.ts'
import {SandboxUncertain} from '../sandbox/contract.ts'

// All host transports preserve the Computer's typed refusals. A missing
// original owner means nothing launched, independently of host placement.
export function hostProcessError(error: unknown): unknown {
  if (!(error instanceof HostError)) return error
  return error.kind === 'refusal' ? new Refusal(error.message) : error.kind === 'owner-unavailable' ? new OwnerUnavailable(error.message)
    : error.kind === 'process-absent' ? new ProcessAbsent(error.message)
    : error.kind === 'sandbox-uncertain' ? new SandboxUncertain(error.message) : error
}

type Observation = Readonly<{observation: ProcessObservation; finished: boolean; cleanupFailure: string | null}>
type Status = Readonly<{status: ProcessStatus; finished: boolean; cleanupFailure: string | null}>
// Every request has the owner's own operation allowance; a caller's deadline
// may only shorten it. A lost bridge fails its requests at once, so a shorter
// fixed bound measured only the host's load and lost live processes with it.
const allowance = 35000

// A process owned in another execution scope and reached through its bridge.
// Observation is the only source of its terminal state; losing the bridge
// leaves that state unconfirmed rather than finished.
export class HostProcess implements ProcessHandle {
  readonly ready = Promise.resolve()
  readonly done: Promise<void>
  readonly context?: ProcessContext
  readonly release: () => Promise<void>
  readonly #observing = new AbortController()
  #bridge: HostBridge
  // A durable owner outlives its connection: after an idle connection was
  // released, the next read attaches to the same owner through a new one.
  readonly #reopen: ((signal: AbortSignal) => Promise<HostBridge>) | undefined
  readonly #id: string
  readonly #completion = Promise.withResolvers<void>()
  #settled = false
  #finished = false
  #failure: Error | undefined
  #cursor = 0
  #status: ProcessStatus = {state: 'unknown', exitCode: null, signal: null, timedOut: false, truncated: false}
  #stopping: Promise<void> | undefined
  #releasing: Promise<void> | undefined
  static async open(bridge: HostBridge, request: {action: 'start' | 'own' | 'attach'; call: string; [field: string]: Value},
    signal: AbortSignal, reopen?: (signal: AbortSignal) => Promise<HostBridge>, emit?: (fragment: ProcessFragment) => Promise<void>) {
    const value = await bridge.request<{context: ProcessContext | null}>(request, signal, allowance)
      .catch(error => {throw hostProcessError(error)})
    return new HostProcess(bridge, request.call, value.context ?? undefined, reopen, emit)
  }
  constructor(bridge: HostBridge, id: string, context?: ProcessContext, reopen?: (signal: AbortSignal) => Promise<HostBridge>,
    emit?: (fragment: ProcessFragment) => Promise<void>) {
    this.#bridge = bridge; this.#id = id; this.#reopen = reopen
    if (context) this.context = context
    const watching = this.#watch(emit)
    this.done = (emit ? this.#completion.promise.finally(() => watching) : this.#completion.promise).finally(() => {this.#finished = true})
    void this.done.catch(() => {})
    // Durable results remain in their journal. A finite result belongs to this
    // connection until its consumer explicitly releases it, even after exit.
    if (reopen) {
      // A durable attachment owns only this status subscription. Cancelling
      // its long poll must leave the bridge, peer observers and OS owner live.
      this.release = () => {
        this.#observing.abort()
        return this.#releasing ??= watching
      }
    } else {
      const release = bridge.retain()
      this.release = () => {
        if (!this.#settled || this.#failure) return Promise.reject(new Refusal('Process termination must be confirmed before releasing its result'))
        return this.#releasing ??= (async () => {
          await this.done.catch(() => {})
          try {await this.#bridge.request({action: 'release', call: this.#id}, AbortSignal.timeout(allowance), allowance)}
          catch (error) {
            // Disposing observed output has no process effect. A lost reply
            // cannot revoke confirmed execution; owner refusals still surface.
            if (error instanceof HostError) throw hostProcessError(error)
          } finally {release()}
        })()
      }
    }
  }
  get finished() {return this.#finished}
  get cleanupFailure() {return this.#failure}
  get cursor() {return this.#cursor}
  get status() {return this.#failure ? {...this.#status, state: 'unknown', reason: this.#failure.message} : this.#status}
  #observe(value: Observation) {
    this.#accept({...value, status: processStatus(value.observation)})
    const {reason: _reason, ...observation} = value.observation
    return Object.assign(observation, this.#status)
  }
  #accept(value: Status) {
    // An earlier read can arrive after the owner's terminal notification.
    if (this.#settled && !this.#failure) return
    this.#status = value.status
    if (value.cleanupFailure) this.#failure = new Error(value.cleanupFailure)
    else if (value.finished) this.#failure = undefined
    if (value.finished) this.#finish()
  }
  #finish() {
    if (this.#settled) return
    this.#settled = true
    const failure = this.#failure ?? (this.#status.reason ? new Error(this.#status.reason) : undefined)
    if (failure) this.#completion.reject(failure); else this.#completion.resolve()
  }
  // Termination facts settle independently; completion also joins every output
  // page and its callback. An external read cannot end this output traversal.
  async #watch(emit?: (fragment: ProcessFragment) => Promise<void>): Promise<void> {
    try {
      let after = 0
      while (emit || !this.#settled) {
        if (!emit) {
          this.#accept(await this.#bridge.request<Status>({action: 'wait', call: this.#id, milliseconds: 25000}, AbortSignal.any([this.#observing.signal, AbortSignal.timeout(30000)]), 30000))
          continue
        }
        const value = await this.#bridge.request<Observation>({action: 'observe', call: this.#id, after, milliseconds: 1000}, AbortSignal.timeout(allowance), allowance)
        this.#observe(value)
        after = value.observation.cursor
        if (value.observation.stdout) await emit({stream: 'stdout', text: value.observation.stdout})
        if (value.observation.stderr) await emit({stream: 'stderr', text: value.observation.stderr})
        if (value.finished && !value.observation.more) return
      }
    } catch (error) {
      if (this.#observing.signal.aborted) {
        // The caller ended its own wait. Only an owner reply can settle the
        // process status, including for a later stop on this released handle.
        if (!this.#settled) this.#completion.reject(this.#observing.signal.reason)
        return
      }
      if (!this.#settled) {
        this.#failure = new Error('Original process state is unconfirmed: ' + (error instanceof Error ? error.message : 'bridge failed'), {cause: error})
        this.#finish()
      } else if (emit) throw error
    }
  }
  async #request<T>(value: Value, signal: AbortSignal, milliseconds?: number): Promise<T> {
    if (this.#releasing) throw new Refusal('This process result has been released')
    if (this.#bridge.failed && this.#reopen) {
      const bridge = await this.#reopen(signal).catch(error => {throw hostProcessError(error)})
      await bridge.request({action: 'attach', call: this.#id}, signal, allowance).catch(error => {throw hostProcessError(error)})
      this.#bridge = bridge
    }
    return this.#bridge.request<T>(value, signal, milliseconds).catch(error => {throw hostProcessError(error)})
  }
  async read(after = this.#cursor): Promise<ProcessObservation> {
    return this.#observe(await this.#request<Observation>({action: 'read', call: this.#id, after}, AbortSignal.timeout(allowance), allowance))
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal): Promise<ProcessObservation> {
    return this.#observe(await this.#request<Observation>({action: 'observe', call: this.#id, after, milliseconds}, signal, allowance))
  }
  async discard(after: number): Promise<void> {
    await this.#request({action: 'discard', call: this.#id, after}, AbortSignal.timeout(allowance), allowance); this.#cursor = after
  }
  async write(chars: string, end: boolean, signal: AbortSignal): Promise<void> {
    await this.#request({action: 'write', call: this.#id, chars, end}, signal, allowance)
  }
  async resize(cols: number, rows: number): Promise<void> {
    await this.#request({action: 'resize', call: this.#id, cols, rows}, AbortSignal.timeout(allowance), allowance)
  }
  stop(): Promise<void> {
    return this.#stopping ??= (async () => {
      if (this.#settled && !this.#failure) return
      try {
        const result = await this.#request<Status>({action: 'stop', call: this.#id}, AbortSignal.timeout(allowance), allowance)
        this.#accept(result)
        if (result.cleanupFailure) throw new Error(result.cleanupFailure)
      } catch (error) {
        // The original owner may have confirmed termination while this request
        // was in flight. Losing its redundant acknowledgement cannot undo that.
        if (this.#settled && !this.#failure) return
        this.#failure = error instanceof Error ? error : new Error('Host cleanup is unconfirmed')
        this.#finish(); throw this.#failure
      }
    })()
  }
}
