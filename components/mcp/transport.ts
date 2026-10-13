import {ReadBuffer, serializeMessage, type Transport, type JSONRPCMessage} from '@modelcontextprotocol/client'
import type {ServiceIOUse} from '../../machine/services.ts'
import {isObject} from '../../utils/object.ts'

// The existing service owns the process and its exact IO. This adapter owns
// only MCP framing and protocol lifetime; it has no launch or restart loop.
export class ProcessTransport implements Transport {
  onmessage?: NonNullable<Transport['onmessage']>
  onerror?: NonNullable<Transport['onerror']>
  onclose?: NonNullable<Transport['onclose']>
  readonly #acquire: (signal: AbortSignal) => Promise<ServiceIOUse>
  readonly #lifetime = new AbortController()
  #lease: ServiceIOUse | undefined
  #reading: Promise<void> | undefined
  #starting: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #ended = false

  constructor(acquire: (signal: AbortSignal) => Promise<ServiceIOUse>) {this.#acquire = acquire}
  start(): Promise<void> {
    if (this.#starting || this.#closing) return Promise.reject(new Error('MCP transport already started or closed'))
    return this.#starting = this.#start()
  }
  async #start(): Promise<void> {
    const lease = this.#lease = await this.#acquire(this.#lifetime.signal)
    const signal = AbortSignal.any([lease.signal, this.#lifetime.signal]), buffer = new ReadBuffer({maxBufferSize: 1048576})
    signal.throwIfAborted()
    this.#reading = (async () => {
      let cursor = 0
      try {
        for (;;) {
          const page = await lease.io.read(signal, cursor)
          if (!isObject(page.content) || typeof page.content.stdout !== 'string') throw new Error('Process service does not provide stdout observations')
          buffer.append(Buffer.from(page.content.stdout))
          for (let message = buffer.readMessage(); message; message = buffer.readMessage()) this.onmessage?.(message)
          cursor = page.cursor
          await lease.io.acknowledge(cursor)
          if (page.closed) break
        }
      } catch (error) {
        if (!signal.aborted) this.onerror?.(new Error('MCP process transport failed', {cause: error}))
      } finally {this.#ended = true; this.onclose?.()}
    })()
  }
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#lease || this.#closing || this.#ended) throw new Error('MCP transport is not open')
    await this.#lease.io.write(serializeMessage(message), false, this.#lifetime.signal)
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      // Acquisition cannot finish until its owner is cancelled. Once acquired,
      // keep reads alive for the ordinary EOF/exit grace below.
      if (!this.#lease) this.#lifetime.abort()
      await this.#starting?.catch(() => {})
      const lease = this.#lease
      try {
        if (lease && !this.#ended && !lease.signal.aborted) {
          // MCP recommends EOF first. A bounded grace period precedes the
          // process driver's existing terminate/kill and cleanup confirmation.
          await lease.io.write('', true, AbortSignal.timeout(1500)).catch(() => {})
          let timer: ReturnType<typeof setTimeout> | undefined
          try {await Promise.race([lease.done?.catch(() => {}), new Promise<void>(resolve => {timer = setTimeout(resolve, 1500)})].filter(Boolean))}
          finally {if (timer) clearTimeout(timer)}
        }
        await lease?.close()
      } finally {
        this.#lifetime.abort(); await this.#reading
        if (!this.#ended) {this.#ended = true; this.onclose?.()}
      }
    })()
  }
}
