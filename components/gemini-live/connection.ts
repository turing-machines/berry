import {Worker} from 'node:worker_threads'
import type {LiveConnectConfig} from '@google/genai'
import type {Json} from '../../machine/memory/value.ts'

export type GeminiMessage = {kind: 'ready'; generation: number} | {kind: 'submitted'; id: number}
  | {kind: 'event' | 'retired'; id: number; generation: number; value: Json}
  | {kind: 'failure'; reason: string}
  | {kind: 'ended'; reason: 'duration' | 'credits' | 'response-limit'}
export type GeminiCallbacks = Readonly<{message(value: GeminiMessage): void; drain(): Promise<void>; failed(): void; closed(): void}>
/** One actual SDK worker or authenticated Cloud peer. No reconnection or durable ownership. */
export type GeminiConnection = Readonly<{kind: 'sdk-worker' | 'cloud'; inputWindow: number; observation?: Json; send(value: Json): void; close(): Promise<void>}>
export type GeminiConnectionFactory = (prepared: unknown, config: LiveConnectConfig, callbacks: GeminiCallbacks,
  signal: AbortSignal, context?: Readonly<{callId: string}>) => GeminiConnection

export function sdkConnection(key: string, model: string, endpoint: string, continuing: boolean): GeminiConnectionFactory {
  return (_prepared, config, callbacks) => {
    const worker = new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url), {
      workerData: {key, model, endpoint, config, continuing}, execArgv: [],
      resourceLimits: {maxOldGenerationSizeMb: 128}, stdout: true, stderr: true,
    })
    // SDK diagnostics can contain credential-bearing URLs; they are never retained.
    worker.stdout.resume(); worker.stderr.resume()
    worker.on('message', message => {if (message.kind !== 'closed') callbacks.message(message)})
    worker.on('error', () => callbacks.failed())
    const ended = new Promise<void>(resolve => worker.once('exit', () => {callbacks.closed(); resolve()}))
    let closing: Promise<void> | undefined
    return {kind: 'sdk-worker', inputWindow: 1, send: value => worker.postMessage(value), close: () => closing ??= (async () => {await worker.terminate(); await ended})()}
  }
}
