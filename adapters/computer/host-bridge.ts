import {spawn} from 'node:child_process'
import type {Duplex, Readable, Writable} from 'node:stream'
import {StringDecoder} from 'node:string_decoder'
import {capture, valuePageBytes, type Value} from '../../runtime/memory/value.ts'
import {terminationGrace, terminationConfirmation} from '../process/termination.ts'
import {isObject} from '../../utils/object.ts'
import {JsonLines} from '../../utils/json-lines.ts'
import {Logger, parseLog} from '../../utils/log.ts'

export type HostLaunch = Readonly<{command: string; args: readonly string[]; environment: Readonly<Record<string, string>>}>

/** A helper failure as the helper classified it. `kind` names the original
 * error class across the transport; an unclassified failure has none. */
export class HostError extends Error {
  readonly kind: string | undefined
  constructor(message: string, kind?: string) {super(message); this.kind = kind}
}

const disconnected = (message: string, cause?: unknown) => Object.assign(new Error(message, {cause}), {code: 'ECONNRESET'})

// The transport under one bridge: a helper this process launched, or a stream
// to one that another trusted owner launched (a hosted runtime's sandbox).
type Transport = Readonly<{input: Writable; output: Readable; diagnostics?: Readable;
  exited: Promise<{code: number | null; signal: string | null} | undefined>; running(): boolean; terminate(): void}>

function launched(launch: HostLaunch, fail: (error: Error) => void): Transport {
  const child = spawn(launch.command, [...launch.args], {env: launch.environment, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe']})
  child.once('error', cause => fail(new Error('Host helper could not start', {cause})))
  return {input: child.stdin, output: child.stdout, diagnostics: child.stderr,
    exited: new Promise(resolve => child.once('close', (code, signal) => resolve({code, signal}))),
    running: () => child.exitCode === null && child.signalCode === null, terminate: () => {child.kill()}}
}
function streamed(stream: Duplex): Transport {
  return {input: stream, output: stream, exited: new Promise(resolve => stream.once('close', () => resolve(undefined))),
    running: () => !stream.destroyed, terminate: () => {stream.destroy()}}
}

// The frame allowance of the helper connection, which both of its ends keep.
// JSON can escape a one-byte control character into six bytes. Ordered
// output includes the combined stream alongside the two original streams.
export const hostFrames = Object.freeze({request: 8 * valuePageBytes, reply: 16 * valuePageBytes})
export const hostCapacity = Object.freeze({observations: 128})
// Helper shutdown joins a browser's protocol close, group termination and exit,
// then drains callbacks. Its transport cannot interrupt that cleanup allowance.
export const hostShutdown = 2 * terminationGrace + terminationConfirmation + 1000

// One private connection to a shipped observation/process helper. It has no
// durable state. Losing it rejects original requests and never replays them.
export class HostBridge {
  readonly #transport: Transport
  readonly #pending = new Map<number, {stream?: true; resolve(value: Value, more?: boolean): void; reject(error: Error): void}>()
  #retained = 0
  #sequence = 0
  #failure: Error | undefined
  #closing: Promise<void> | undefined
  constructor(connection: HostLaunch | Duplex, log = Logger.silent()) {
    const transport = this.#transport = 'command' in connection ? launched(connection, error => this.#fail(error)) : streamed(connection)
    transport.input.on('error', error => this.#fail(disconnected('Host connection input was lost', error)))
    transport.output.on('error', error => this.#fail(disconnected('Host connection output was lost', error)))
    void transport.exited.then(exit => this.#fail(disconnected('Host connection closed', exit
      ? Object.assign(new Error(`Host helper exited with code ${exit.code}, signal ${exit.signal}`), {code: exit.code}) : undefined)))
    // Diagnostics may contain native output. Consume them with a finite bound;
    // do not turn arbitrary stderr into public discovery/configuration data.
    let stderr = 0
    transport.diagnostics?.on('data', (data: Buffer) => {stderr += data.length; if (stderr > 65536) this.#fail(new Error('Host helper diagnostic allowance exceeded'))})
    const decoder = new StringDecoder('utf8'), frames = new JsonLines(hostFrames.reply)
    transport.output.on('data', (data: Buffer) => {
      try {
        for (const value of frames.push(decoder.write(data))) {
          // Cleanup diagnostics arrive after requests have been retired. Keep
          // draining this same transport until its original helper has exited.
          if (isObject(value) && Object.keys(value).length === 1 && 'log' in value) {
            const record = parseLog(JSON.stringify(value.log))
            if (record) log.scope(record.scope).emit(record.severityText, record.name, record.attributes)
            continue
          }
          if (this.#failure) continue
          if (!isObject(value) || !Number.isSafeInteger(value.id)) throw new Error('Invalid helper response')
          const pending = this.#pending.get(Number(value.id))
          if (!pending) continue // A late original response cannot revive a timed-out request.
          if (value.more === true && !pending.stream) throw new Error('Unexpected streamed helper result')
          if (typeof value.error !== 'string' && !('value' in value)) throw new Error('Missing helper result')
          const content = typeof value.error === 'string' ? null : capture(value.value, hostFrames.reply)
          if (value.more !== true || typeof value.error === 'string') this.#pending.delete(Number(value.id))
          if (typeof value.error === 'string') pending.reject(new HostError(value.error, typeof value.kind === 'string' ? value.kind : undefined))
          else pending.resolve(content, value.more === true)
        }
      } catch (cause) {this.#fail(new Error('Host helper protocol failed', {cause}))}
    })
  }
  get failed(): boolean {return this.#failure !== undefined}
  // Requests awaiting a response, including a process's long wait for its end.
  get pending(): number {return this.#pending.size}
  get inUse(): boolean {return this.#pending.size > 0 || this.#retained > 0}
  // Connection-owned results can outlive their last request. Idle retirement
  // must join their consumer's release; explicit owner closure still ends all uses.
  retain(): () => void {
    if (this.#failure) throw this.#failure
    this.#retained++
    let held = true
    return () => {if (held) {held = false; this.#retained--}}
  }
  #fail(error: Error): void {
    if (this.#failure) return
    this.#failure = error
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    this.#transport.input.end()
  }
  async request<T>(value: Value, signal: AbortSignal, milliseconds: number | null = 10000): Promise<T> {
    signal.throwIfAborted()
    let id: number
    const timeout = milliseconds === null ? signal : AbortSignal.any([signal, AbortSignal.timeout(milliseconds)])
    let abort!: () => void
    const result = new Promise<Value>((resolve, reject) => {
      abort = () => {
        this.#cancel(id)
        reject(Object.assign(new Error('Host request completion is unconfirmed; it was not repeated', {cause: timeout.reason}),
          signal.aborted ? {} : {code: 'ETIMEDOUT'}))
      }
      timeout.addEventListener('abort', abort, {once: true})
      id = this.#send(value, {resolve, reject})
    })
    try {return await result as T} finally {timeout.removeEventListener('abort', abort)}
  }
  #cancel(id: number): void {
    if (this.#pending.delete(id) && !this.#failure)
      this.#transport.input.write(JSON.stringify({cancel: id}) + '\n', error => {if (error) this.#fail(disconnected('Host request cancellation was lost', error))})
  }
  #send(value: Value, pending: {stream?: true; resolve(value: Value, more?: boolean): void; reject(error: Error): void}): number {
    if (this.#failure) throw this.#failure
    // Process observations can wait while later writes/stops make progress.
    // A transport request cap would reject admitted work or strand its control.
    if (pending.stream && [...this.#pending.values()].filter(item => item.stream).length >= hostCapacity.observations)
      throw new HostError('Host observation capacity reached; nothing was sent', 'refusal')
    const id = ++this.#sequence, frame = JSON.stringify({id, value, ...pending.stream ? {stream: true} : {}}) + '\n'
    if (Buffer.byteLength(frame) > hostFrames.request) throw new HostError('Host request exceeds its frame allowance; nothing was sent', 'refusal')
    this.#pending.set(id, pending)
    this.#transport.input.write(frame, error => {if (error) this.#fail(disconnected('Host request delivery is unconfirmed', error))})
    return id
  }
  // Ending a use requests its cleanup. Cancellation is not confirmation that
  // an ordinary request's accepted external effects were undone.
  async *stream(value: Value, signal: AbortSignal): AsyncIterable<Value> {
    signal.throwIfAborted()
    const queue: Value[] = []
    let ended = false, failure: Error | undefined, wake: (() => void) | undefined
    const timer = setTimeout(() => {failure = new Error('Host observation did not start'); wake?.()}, 10000)
    let id: number | undefined
    const abort = () => wake?.()
    signal.addEventListener('abort', abort, {once: true})
    try {
      id = this.#send(value, {stream: true,
        resolve: (value, more) => {
          clearTimeout(timer)
          if (!more) ended = true
          else if (queue.length >= 32) failure = new Error('Host observation consumer fell behind')
          else queue.push(value)
          wake?.()
        }, reject: error => {failure = error; wake?.()}})
      for (;;) {
        signal.throwIfAborted()
        if (failure) throw failure
        if (queue.length) {yield queue.shift()!; continue}
        if (ended) return
        await new Promise<void>(resolve => {wake = resolve})
      }
    } finally {
      clearTimeout(timer); signal.removeEventListener('abort', abort)
      if (id !== undefined) this.#cancel(id)
    }
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#fail(new Error('Host connection released'))
      let timer: ReturnType<typeof setTimeout> | undefined
      try {await Promise.race([this.#transport.exited, new Promise<void>(resolve => {timer = setTimeout(resolve, hostShutdown + terminationConfirmation)})])}
      finally {clearTimeout(timer)}
      if (this.#transport.running()) {
        this.#transport.terminate()
        try {await Promise.race([this.#transport.exited, new Promise<never>((_, reject) => {timer = setTimeout(() => reject(new Error('Host helper termination is unconfirmed')), terminationConfirmation)})])}
        finally {clearTimeout(timer)}
      }
      // This closes the connection only. The native ProcessOwners journal owns
      // termination facts; killing a WSL launcher is never evidence of cleanup.
    })()
  }
}
