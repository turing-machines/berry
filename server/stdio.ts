import {filePageBytes} from '../runtime/memory/file.ts'
import {once} from 'node:events'
import {Readable, type Writable} from 'node:stream'
import type {Client} from '../runtime/control/client.ts'
import {JsonLines} from '../utils/json-lines.ts'
import {isObject} from '../utils/object.ts'
import {logError, type Logger} from '../utils/log.ts'
import {interrupted} from '../utils/promise.ts'
import {Semaphore} from '../utils/semaphore.ts'
import {SessionError} from './session-error.ts'
import {isSessionStream} from './session-stream.ts'
import {transferIdleMs} from './routes.ts'
import {isSessionMethod, sessionMethods} from './session-api.ts'

type Id = string | number | null
type Options = Readonly<{connect(): Client; requestBytes: number; concurrency: number; log?: Logger | undefined
  route?(method: keyof typeof sessionMethods, data: Record<string, unknown>, signal: AbortSignal): Promise<((request: string, lifetime: AbortSignal) => Promise<Response>) | undefined>
  views?: Parameters<typeof sessionMethods.openSessionView>[1]['views']}>
const failure = (id: Id, code: number, message: string, data?: unknown) =>
  ({jsonrpc: '2.0', id, error: {code, message, ...(data !== undefined && {data})}})

// Only the decoder can reject a frame. A failed pipe has no JSON-RPC request
// to answer, and its original error belongs to the host.
async function* requestLines(input: Readable, maximum: number, malformed: (message: string) => Promise<void>) {
  const lines = new JsonLines(maximum), decoder = new TextDecoder('utf-8', {fatal: true})
  const chunks = input.iterator()
  try {
    for (;;) {
      const {done, value} = await chunks.next()
      try {yield* lines.lines(decoder.decode(value, {stream: !done}))}
      catch (error) {await malformed('Invalid UTF-8 JSON line'); throw error}
      if (done) break
    }
  } finally {await chunks.return?.()}
  if (lines.pending) await malformed('Incomplete JSON line')
}

// The host grants its parent access to this pipe. Each call borrows that
// authority the same way an authenticated HTTP request borrows a client.
export async function serveStdio(input: Readable, output: Writable, options: Options, lifetime: AbortSignal, endObservationOnEof = true) {
  const closed = new AbortController(), signal = AbortSignal.any([lifetime, closed.signal])
  const eof = new AbortController(), observation = AbortSignal.any([signal, eof.signal])
  const permits = new Semaphore(options.concurrency), pending = new Set<Promise<void>>()
  const disconnect = (error?: unknown) => closed.abort(error)
  const stopReading = () => input.destroy()
  const write = async (value: unknown) => {
    signal.throwIfAborted()
    const sent = new Promise<void>((resolve, reject) => {
      output.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve())
    })
    await interrupted(sent, AbortSignal.any([signal, AbortSignal.timeout(transferIdleMs)]))
      .catch(error => {disconnect(error); throw error})
  }
  const call = async (value: unknown) => {
    if (!isObject(value) || value.jsonrpc !== '2.0' || typeof value.method !== 'string' || Object.hasOwn(value, 'id')
      && !(value.id === null || typeof value.id === 'string' || typeof value.id === 'number' && Number.isFinite(value.id)))
      return failure(null, -32600, 'Invalid Request')
    const id = value.id as Id | undefined, reply = (result: unknown) => id === undefined ? undefined : result
    const method = value.method
    if (!isSessionMethod(method)) return reply(failure(id ?? null, -32601, 'Method not found'))
    let client: Client | undefined
    try {
      const params = value.params === undefined ? {} : value.params
      if (!isObject(params)) throw new SessionError('invalid', 'Expected named parameters')
      const data = {...params}
      let stream = false
      if (method === 'startSession' && Object.hasOwn(data, 'stream')) {
        if (typeof data.stream !== 'boolean') throw new SessionError('invalid', 'Expected a boolean stream option')
        stream = data.stream
        delete data.stream
      }
      const streaming = stream || method === 'streamSessionEvents'
      if (streaming && id === undefined) throw new SessionError('invalid', 'A stream needs a request ID')
      const forward = await options.route?.(method, data, signal)
      if (forward) {
        const lifetime = streaming ? observation : signal
        const remote = await forward(JSON.stringify(value), lifetime)
        if (!remote.ok || !remote.body) {
          await remote.body?.cancel()
          throw new SessionError('unavailable', 'Session coordinator is unavailable')
        }
        let result: unknown
        const body = Readable.from(remote.body)
        for await (const line of requestLines(body, options.requestBytes * 2, async () => {
          throw new Error('Invalid coordinator response')
        })) {
          const event = JSON.parse(line)
          if (event.method === 'session.event') await write(event)
          else result = event
        }
        return reply(result)
      }
      const release = await permits.acquire(signal)
      let result
      try {
        options.log?.emit('trace', 'stdio.dispatch', {operation: method})
        client = options.connect()
        if (method === 'history.readFile') {
          // One JSON-RPC reply carries one bounded slice of the immutable file.
          const {offset, length, ...source} = data
          if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
            typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > filePageBytes)
            throw new SessionError('invalid', 'Supply a byte offset and a length from 1 to ' + filePageBytes)
          const file = await sessionMethods[method](client, {data: source, signal})
          if (offset > file.bytes) throw new SessionError('invalid', 'Offset exceeds file size')
          const size = Math.min(length, file.bytes - offset)
          const chunks: Uint8Array[] = []
          if (size) for await (const chunk of file.read(offset, size, signal)) chunks.push(chunk)
          result = {size: file.bytes, data: Buffer.concat(chunks).toString('base64')}
        } else result = await sessionMethods[method](client, {data, signal, ...(streaming && {output: observation}), views: options.views})
      } finally {release()}
      if (isSessionStream(result)) {
        // Only the client stays borrowed while events stream. A later input
        // or cancellation can use the admission capacity immediately.
        for await (const event of result) await write({jsonrpc: '2.0', method: 'session.event', params: {request: id, event}})
        result = null
      }
      return reply({jsonrpc: '2.0', id, result})
    } catch (error) {
      if (observation.aborted && !signal.aborted && error === observation.reason)
        return reply(failure(id ?? null, -32000, 'Observation closed'))
      const problem = SessionError.from(error).problem
      const failed = problem.code === 'internal' || problem.code === 'unavailable', redacted = problem.reason === 'REJECTED'
      options.log?.emit(failed ? 'error' : redacted ? 'warn' : 'debug', 'stdio.request-failed',
        () => ({operation: method, reason: problem.reason, ...((failed || redacted) && logError(error))}))
      if (problem.code === 'invalid') return reply(failure(id ?? null, -32602, 'Invalid params', problem))
      return reply(failure(id ?? null, failed ? -32603 : -32000, problem.message, problem))
    } finally {client?.dispose()}
  }
  const malformed = (message: string) => write(failure(null, -32700, message))
  const frame = async (line: string) => {
    let value: unknown
    try {value = JSON.parse(line)} catch {return malformed('Parse error')}
    if (Array.isArray(value) && value.length === 0) return write(failure(null, -32600, 'Invalid Request'))
    if (!Array.isArray(value)) {
      const result = await call(value)
      if (result !== undefined) await write(result)
      return
    }
    const replies: Promise<unknown>[] = []
    let responses: unknown[]
    try {
      for (const item of value) {
        await permits.ready(signal)
        replies.push(call(item))
      }
    } finally {responses = await Promise.all(replies)}
    const result = responses.filter(item => item !== undefined)
    if (result.length) await write(result)
  }
  signal.addEventListener('abort', stopReading, {once: true})
  output.once('close', disconnect)
  output.on('error', disconnect)
  try {
    signal.throwIfAborted()
    for await (const line of requestLines(input, options.requestBytes, malformed)) {
      await permits.ready(signal)
      const work = frame(line).catch(disconnect).finally(() => pending.delete(work))
      pending.add(work)
      // Let a slow stdout apply backpressure to the next frame as well.
      if (output.writableNeedDrain) await once(output, 'drain', {signal: AbortSignal.any([signal, AbortSignal.timeout(transferIdleMs)])})
    }
  } catch (error) {
    if (!lifetime.aborted) throw signal.aborted ? signal.reason : error
  } finally {
    if (endObservationOnEof) eof.abort()
    await Promise.all(pending)
    signal.removeEventListener('abort', stopReading)
    output.off('close', disconnect)
    output.off('error', disconnect)
  }
  if (!lifetime.aborted) signal.throwIfAborted()
}
