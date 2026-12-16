import type {Clock} from '../../runtime/time/clock.ts'
import type {ProcessHandle, ProcessObservation} from '../process/contract.ts'
import {processStatus} from '../process/status.ts'
import {Refusal} from '../refusal.ts'
import {type ProcessBoot} from './boot.ts'
import {errorText} from '../../utils/error.ts'
import {Logger, logError} from '../../utils/log.ts'
import {OwnerUnavailable, ownerAllowance, ownerRequest, ownerOutput, ownerTermination, ownerState, OwnerJournal, type OwnerIdentity, type OwnerState} from './owner.ts'

export class OwnedProcess implements ProcessHandle {
  readonly ready: Promise<void>
  readonly done: Promise<void>
  readonly #directory: string
  readonly #identity: OwnerIdentity
  readonly #boot: Promise<ProcessBoot | undefined>
  readonly #log: Logger
  readonly #clock: Clock
  readonly #observing = new AbortController()
  #observation: ProcessObservation = {stdout: '', stderr: '', cursor: 0, more: false, state: 'unknown', exitCode: null, signal: null, timedOut: false, truncated: false}
  #finished = false
  #cleanupFailure: Error | undefined
  #offset = 0
  #stopping: Promise<void> | undefined
  constructor(directory: string, identity: OwnerIdentity, boot: Promise<ProcessBoot | undefined>, clock: Clock, log = Logger.silent()) {
    this.#directory = directory; this.#identity = identity
    this.#boot = boot; this.#clock = clock; this.#log = log
    this.ready = this.#refresh(this.#observing.signal)
    this.done = this.ready.then(async () => {
      while (!this.#finished) await this.#refresh(this.#observing.signal, true)
      if (this.#cleanupFailure) throw this.#cleanupFailure
      if (this.#observation.reason) throw new Error(this.#observation.reason)
    })
    void this.done.catch(() => {})
  }
  get finished() {return this.#finished}
  get context() {return this.#identity.context}
  get cleanupFailure() {return this.#cleanupFailure}
  get status() {
    const status = processStatus(this.#observation)
    return this.#cleanupFailure ? {...status, state: 'unknown', reason: errorText(this.#cleanupFailure)} : status
  }
  get cursor() {return this.#offset}
  get #confirmed() {return this.#finished && !this.#cleanupFailure && this.#observation.state === 'exited'}
  // Releasing a temporary reset observer never kills or confirms an OS process.
  async release(): Promise<void> {this.#observing.abort(); await this.done.catch(() => {})}
  async #refresh(signal?: AbortSignal, wait = false) {
    try {
      const value = ownerState(await this.#request({action: 'status', wait}, signal), this.#identity)
      this.#accept(value)
    } catch (error) {
      if (this.#confirmed) return
      // Releasing this observer says nothing about the original OS resource.
      if (this.#observing.signal.aborted) throw error
      const failures = [error]
      try {
        const retained = await OwnerJournal.open(this.#directory, this.#identity)
        try {this.#accept(retained.state)} finally {retained.close()}
        if (this.#confirmed) return
      } catch (error) {failures.push(error)}
      const termination = await ownerTermination(this.#directory, this.#identity, await this.#boot, this.#clock, 'observe', signal)
        .catch(error => {failures.push(error); return undefined})
      if (termination) {
        this.#cleanupFailure = undefined
        this.#observation = {...this.#observation, state: 'exited', exitCode: null, signal: null, reason: termination.reason}
        this.#log.emit('debug', 'owner.observation', {outcome: 'exited', complete: true, reason: 'pid' in termination ? 'orphan-ended' : 'reboot'})
      } else {
        this.#cleanupFailure = new OwnerUnavailable('Original process owner is unavailable; retained output does not confirm current process state or termination',
          {cause: new AggregateError(failures, 'Live and retained process observations did not confirm termination')})
        this.#log.emit('warn', 'owner.observation', {outcome: 'unknown', complete: false, ...logError(error)})
      }
      this.#finished = true
    }
  }
  #accept(value: OwnerState) {
    if (this.#confirmed) return
    const terminal = value.finished && !this.#finished
    this.#observation = value.observation; this.#finished = value.finished
    this.#offset = Math.max(this.#offset, value.offset)
    if (value.failure) this.#observation = {...this.#observation, reason: value.failure}
    this.#cleanupFailure = value.cleanupFailure ? new Error(value.cleanupFailure) : undefined
    if (terminal) this.#log.emit(this.#confirmed && !this.#observation.timedOut ? 'debug' : 'warn', 'owner.observation', {
      outcome: this.#confirmed ? 'exited' : 'unknown', complete: this.#confirmed, exitCode: this.#observation.exitCode ?? undefined,
      reason: this.#observation.timedOut ? 'deadline' : typeof this.#observation.signal === 'number' ? 'signal-' + this.#observation.signal : this.#observation.signal ?? undefined})
  }
  async #request(value: unknown, signal?: AbortSignal): Promise<unknown> {
    return ownerRequest(this.#identity, value, this.#boot, signal)
  }
  async read(after?: number) {
    const page = await ownerOutput(this.#directory, this.#identity, this.#boot, after, this.#finished)
    return this.#finished ? {...page, ...this.status} : page
  }
  async observe(after: number, milliseconds: number, signal: AbortSignal) {
    if (this.#finished) return this.read(after)
    return await this.#request({action: 'observe', after, milliseconds}, signal) as ProcessObservation
  }
  async discard(after: number) {await this.#request({action: 'discard', after}); this.#offset = after}
  async write(chars: string, end: boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!chars && !end) return
    const started = end ? this.#log.time() : 0
    let outcome = 'unknown'
    if (end) this.#log.emit('debug', 'owner.stdin-eof', {outcome: 'started'})
    try {
      if (!chars && this.#confirmed) {outcome = 'ended'; return}
      if (this.#finished) {outcome = 'refused'; throw new Refusal('Original process is no longer writable; no input was repeated')}
      try {await this.#request({action: 'write', chars, end}, signal); outcome = 'accepted'}
      catch (error) {
        if (chars || signal.aborted) throw error
        // The owner may exit between observing it and closing its empty input.
        // Reconcile that same process; never repeat bytes or infer termination.
        await this.#refresh(signal)
        signal.throwIfAborted()
        if (!this.#confirmed) throw error
        outcome = 'ended'
      }
    } finally {
      if (end) this.#log.emit(outcome === 'unknown' || outcome === 'refused' ? 'warn' : 'debug', 'owner.stdin-eof',
        {outcome, durationMs: this.#log.elapsed(started)})
    }
  }
  async resize(cols: number, rows: number) {await this.#request({action: 'resize', cols, rows})}
  stop(): Promise<void> {
    return this.#stopping ??= (async () => {
      // Termination belongs to the original owner, not the HTTP reply. Never
      // repeat a stop whose reply was lost; reconcile its terminal evidence.
      const allowance = AbortSignal.timeout(ownerAllowance)
      // An ended observer is not an ended process. The original authenticated
      // owner still receives the first stop after a failed observation.
      if (!this.#confirmed) {
        try {await this.#request({action: 'stop'}, allowance)}
        catch (error) {
          await this.#refresh(allowance)
          if (!this.#confirmed) throw this.#cleanupFailure ?? error
          return
        }
        await this.#refresh(allowance)
      }
      if (this.#cleanupFailure) throw this.#cleanupFailure
    })()
  }
}
