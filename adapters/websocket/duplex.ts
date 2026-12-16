import WebSocket from 'ws'
import {once} from 'node:events'
import type {Duplex} from '../realtime-audio/duplex.ts'

// Bounded receive queue and buffered writes. There is no reconnect or replay.
export class WebSocketDuplex implements Duplex {
  readonly #socket: WebSocket
  readonly #stop = new AbortController()
  readonly #queue: (string | Uint8Array)[] = []
  readonly maximum: number
  readonly closed: Promise<void>
  #bytes = 0
  #wake = Promise.withResolvers<void>()
  constructor(socket: WebSocket, signal: AbortSignal | undefined, maximum: number) {
    this.maximum = maximum
    this.#socket = socket
    this.closed = socket.readyState === WebSocket.CLOSED ? Promise.resolve() : new Promise(resolve => socket.once('close', () => resolve()))
    socket.on('error', error => this.close(error))
    socket.on('close', () => this.close(new Error('Peer disconnected')))
    socket.on('message', (data, binary) => {
      if (this.signal.aborted) return
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data)
      // Empty WebSocket messages are valid. Charge a queue slot so they cannot
      // bypass receive admission; protocol validation belongs to the consumer.
      const bytes = Math.max(1, buffer.length)
      if (this.#bytes + bytes > maximum) {this.close(new Error('Duplex receive allowance exhausted')); return}
      this.#queue.push(binary ? new Uint8Array(buffer) : buffer.toString('utf8'))
      this.#bytes += bytes
      this.#wake.resolve()
    })
    const cancel = () => this.close(new Error('Duplex lifetime ended'))
    if (signal?.aborted) cancel()
    else signal?.addEventListener('abort', cancel, {once: true, signal: this.#stop.signal})
  }
  // A successful handshake transfers the connection to its caller. Further
  // reads have their own signals, independent of the initial exchange.
  static async connect(url: URL, signal: AbortSignal, maximum: number, milliseconds: number, headers?: Record<string, string>): Promise<WebSocketDuplex> {
    signal.throwIfAborted()
    const socket = new WebSocket(url, {headers, maxPayload: maximum, handshakeTimeout: milliseconds, followRedirects: false, perMessageDeflate: false})
    const connection = new WebSocketDuplex(socket, undefined, maximum)
    try {await once(socket, 'open', {signal: AbortSignal.any([signal, connection.signal])}); return connection}
    catch (error) {connection.close(); await connection.closed; throw error}
  }
  get signal() {return this.#stop.signal}
  send(value: string | Uint8Array): void {
    this.signal.throwIfAborted()
    const size = typeof value === 'string' ? Buffer.byteLength(value) : value.byteLength
    if (this.#socket.readyState !== WebSocket.OPEN || this.#socket.bufferedAmount + size > this.maximum) {
      const error = new Error('Duplex write allowance exhausted')
      this.close(error)
      throw error
    }
    this.#socket.send(value)
  }
  async receive(signal: AbortSignal): Promise<string | Uint8Array> {
    const stop = AbortSignal.any([signal, this.signal])
    while (!this.#queue.length) {
      stop.throwIfAborted()
      const wake = this.#wake
      // Data and cancellation settle the same wait; a cancelled reader leaves no reaction behind.
      const abort = () => wake.resolve()
      stop.addEventListener('abort', abort, {once: true})
      try {await wake.promise}
      finally {stop.removeEventListener('abort', abort)}
      if (this.#wake === wake) this.#wake = Promise.withResolvers<void>()
    }
    stop.throwIfAborted()
    const value = this.#queue.shift()!
    this.#bytes -= Math.max(1, typeof value === 'string' ? Buffer.byteLength(value) : value.byteLength)
    return value
  }
  close(error?: Error): void {
    if (this.signal.aborted) return
    this.#stop.abort(error ?? new Error('Duplex connection closed'))
    this.#queue.length = 0; this.#bytes = 0
    if (!error && this.#socket.readyState === WebSocket.OPEN) this.#socket.close(1000)
    else this.#socket.terminate()
  }
}
