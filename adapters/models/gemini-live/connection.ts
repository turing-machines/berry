import {Worker} from 'node:worker_threads'
import type {LiveConnectConfig} from '@google/genai'
import type {Value} from '../../../runtime/memory/value.ts'

export type GeminiMessage = {kind: 'ready'; generation: number} | {kind: 'submitted'; id: number}
  | {kind: 'event' | 'retired'; id: number; generation: number; value: Value}
  | {kind: 'failure'; reason: string}
  | {kind: 'ended'; reason: 'duration' | 'credits' | 'response-limit'}
export type GeminiCallbacks = Readonly<{message(value: GeminiMessage): void; drain(): Promise<void>; failed(refused?: 'not-dispatched'): void; closed(): void}>
/** One admitted provider operation. Only a provider checkpoint can continue it. */
export type GeminiConnection = Readonly<{responseLimit: 'runtime' | 'provider'; inputWindow: number; observation?: Value
  send(value: Value): void; close(): Promise<void>; resume?(checkpoint: string | true, signal: AbortSignal): Promise<void>}>
export function sdkConnection(key: string, model: string, endpoint: string, authorize: ((signal: AbortSignal) => Promise<void>) | undefined,
  config: LiveConnectConfig, callbacks: GeminiCallbacks, signal: AbortSignal): GeminiConnection {
  signal.throwIfAborted()
  const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url), {
    workerData: {key, model, endpoint, config, continuing: !!authorize}, execArgv: [],
    resourceLimits: {maxOldGenerationSizeMb: 128}, stdout: true, stderr: true,
  })
  // SDK diagnostics can contain credential-bearing URLs; they are never retained.
  worker.stdout.resume()
  worker.stderr.resume()
  let closed = false
  let closing: Promise<void> | undefined
  const ended = new Promise<void>(resolve => worker.once('exit', () => {
    closed = true
    signal.removeEventListener('abort', abort)
    resolve()
    callbacks.closed()
  }))
  // The SDK can still be waiting for the upgrade. Terminating the owning
  // worker releases that socket even before the SDK can return a Session.
  function close() {
    if (!closed) {
      closed = true
      closing = worker.terminate().then(() => ended)
    }
    return closing ?? ended
  }
  const abort = () => {void close().catch(() => callbacks.failed())}
  signal.addEventListener('abort', abort, {once: true})
  worker.on('message', message => {if (!closed && message.kind !== 'closed') callbacks.message(message)})
  worker.on('error', () => {if (!closed) callbacks.failed()})
  return {responseLimit: 'runtime', inputWindow: 1, close, ...(authorize && {async resume(checkpoint: string | true, signal: AbortSignal) {
    if (typeof checkpoint !== 'string') throw new Error('Missing Gemini checkpoint handle')
    await authorize(signal)
    signal.throwIfAborted()
    if (closed) throw new Error('Original Gemini connection is closed')
    worker.postMessage({kind: 'resume', handle: checkpoint})
  }}), send(value) {
    if (closed) throw new Error('Original Gemini connection is closed')
    worker.postMessage(value)
  }}
}
