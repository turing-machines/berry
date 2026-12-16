import {hash} from 'node:crypto'
import type {ResponseCreateParamsStreaming, ResponseStreamEvent} from 'openai/resources/responses/responses'
import type {InvocationContext} from '../../../runtime/control/executor.ts'
import type {GenerationInput} from '../../../runtime/models/generation.ts'
import type {Value} from '../../../runtime/memory/value.ts'
import type {Logger} from '../../../utils/log.ts'
import {isObject, sameValue} from '../../../utils/object.ts'
import {WebSocketDuplex} from '../../websocket/duplex.ts'
import {openAIClient, openAIEndpoint} from './client.ts'

const path = '/responses'
const endpoint = new URL(openAIEndpoint + path)
endpoint.protocol = 'wss:'

type Cursor = {socket: WebSocketDuplex; credential: string; call: string; prefix: string; output: unknown; count: number; response: string}
type Connections = {idle: Map<string, Cursor>; enabled: boolean}
type Request = {stream: true; input: Value[]}

// Only the last completed response on the same connection can replace a
// verified local prefix. A restored session always has a complete request.
export class Responses {
  readonly #send: typeof fetch
  readonly #sockets: boolean
  readonly #bytes: number
  constructor(send: typeof fetch, sockets: boolean, bytes: number) {
    this.#send = send
    // An operator-supplied transport must never be bypassed by a direct socket.
    this.#sockets = sockets && send === fetch
    this.#bytes = bytes
  }

  async open(): Promise<Connections> {return {idle: new Map(), enabled: true}}
  async close(_session: string, connections?: Connections) {
    for (const cursor of connections?.idle.values() ?? []) cursor.socket.close()
    connections?.idle.clear()
  }

  async *events(ctx: InvocationContext, key: string, body: Value, input: GenerationInput,
    prefix: string, signal: AbortSignal, prepare: <T extends {input: Value[]}>(request: T) => Promise<T>,
    opened: (headers: Headers) => void, log?: Logger): AsyncGenerator<ResponseStreamEvent> {
    const full = body as unknown as Request
    const connections = this.#sockets && await ctx.use?.(this)
    if (connections && connections.enabled) {
      const {idle} = connections, {threadId} = ctx
      const credential = hash('sha256', key)
      const last = input.turns.at(-1)
      const prior = idle.get(threadId)
      idle.delete(threadId)
      const state = last?.response.state
      const resume = prior && prior.credential === credential && !prior.socket.signal.aborted &&
        (input.portable ?? 0) < input.turns.length && prior.call === last?.id && isObject(state) &&
        state.prefix === prior.prefix && sameValue(state.content, prior.output)
      if (!resume) prior?.socket.close()
      let socket: WebSocketDuplex | undefined
      let phase: 'connect' | 'prepare' | 'send' | 'receive' = 'connect', observed = false
      try {
        socket = resume ? prior.socket : await WebSocketDuplex.connect(endpoint, signal, this.#bytes, 5000, {authorization: 'Bearer ' + key})
        if (!resume) void socket.closed.then(() => {
          if (idle.get(threadId)?.socket === socket) idle.delete(threadId)
        })
        signal.throwIfAborted()
        const {stream: _, ...request} = full
        phase = 'prepare'
        const event = await prepare({type: 'response.create', ...request, ...(resume && {
          previous_response_id: prior.response, input: full.input.slice(prior.count),
        })})
        signal.throwIfAborted()
        phase = 'send'
        log?.emit('debug', 'generation.websocket', {count: event.input.length, cached: !!resume})
        socket.send(JSON.stringify(event))
        phase = 'receive'
        for (;;) {
          const data = await socket.receive(signal)
          if (typeof data !== 'string') throw new Error('Expected text response event')
          const message: unknown = JSON.parse(data)
          if (!isObject(message) || typeof message.type !== 'string') throw new Error('Invalid response event')
          if (!observed && resume && message.type === 'error') {
            const error = isObject(message.error) ? message.error : message
            if (error.code === 'previous_response_not_found' || message.status === 400 &&
              error.type === 'invalid_request_error' && error.message === 'Invalid `previous_response_id`.') break
          }
          if (!observed) opened(new Headers())
          observed = true
          const frame = message as unknown as ResponseStreamEvent
          if (frame.type === 'response.completed' && frame.response.id && frame.response.status === 'completed' && Array.isArray(frame.response.output)) {
            const {id, output} = frame.response
            idle.get(threadId)?.socket.close()
            idle.set(threadId, {socket, credential, call: ctx.id, prefix, response: id, output, count: full.input.length + output.length})
          }
          yield frame
        }
      } catch (error) {
        signal.throwIfAborted()
        if (phase === 'prepare' || phase === 'receive') throw error
        connections.enabled = false
      } finally {
        if (socket && idle.get(threadId)?.socket !== socket) socket.close()
      }
      log?.emit('debug', 'generation.websocket.unavailable', {reason: resume ? 'context' : 'handshake'})
    }
    signal.throwIfAborted()
    const request = await prepare(full)
    const client = openAIClient(key, path, this.#bytes, this.#send)
    const {data, response} = await client.responses.create(request as unknown as ResponseCreateParamsStreaming, {signal}).withResponse()
    opened(response.headers)
    yield* data
  }
}
