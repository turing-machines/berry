import {once} from 'node:events'
import type {ServerResponse} from 'node:http'
import {eventHeartbeatMs} from './routes.ts'
import {isSessionStream} from './session-stream.ts'
import {refusal} from './request.ts'

// Flush before the first event; quiet streams still carry the route heartbeat.
export function startEvents(response: ServerResponse): void {
  response.writeHead(200, {'content-type': 'text/event-stream; charset=utf-8'})
  response.flushHeaders()
  const beat = setInterval(() => {
    if (response.writableEnded || response.destroyed) return
    // A stalled observer must not accumulate heartbeats without a bound.
    if (response.writableNeedDrain) response.destroy()
    else response.write(':\n\n')
  }, eventHeartbeatMs)
  beat.unref()
  response.once('close', () => clearInterval(beat))
}

export async function writeEvent(response: ServerResponse, data: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  if (!response.write(data)) await once(response, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
}

// Once headers are committed, scoped observation failures travel in a final
// frame. The listener retains the original diagnostic for the same request.
export async function serveEvents(response: ServerResponse, stream: AsyncIterable<unknown>, signal: AbortSignal, authorize?: () => void): Promise<void> {
  signal.throwIfAborted()
  startEvents(response)
  const emit = (value: unknown, prefix = '') => writeEvent(response, prefix + 'data: ' + JSON.stringify(value) + '\n\n', signal)
  try {
    for await (const event of stream) {authorize?.(); await emit(event)}
  } catch (error) {
    if (signal.aborted || response.destroyed) return
    authorize?.()
    await emit(refusal(error, 500), 'event: problem\n')
    response.end()
    throw error
  }
  response.end()
}

export async function serveSessionResult(response: ServerResponse, result: unknown, signal: AbortSignal, status: number, authorize?: () => void) {
  if (isSessionStream(result)) return serveEvents(response, result, signal, authorize)
  if (!response.destroyed) response.writeHead(status, {'content-type': 'application/json'}).end(JSON.stringify(result))
}
