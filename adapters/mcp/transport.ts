import {ReadBuffer, serializeMessage, type Transport, type JSONRPCMessage} from '@modelcontextprotocol/client'
import {SecretGuard} from '../secrets/environment.ts'
import {terminationGrace} from '../process/termination.ts'
import type {ProcessHandle} from '../process/contract.ts'

// The explicitly granted supplier owns the process and its exact IO. This adapter owns
// only MCP framing and protocol lifetime; it has no launch or restart loop.
export class ProcessTransport implements Transport {
  onmessage?: NonNullable<Transport['onmessage']>
  onerror?: NonNullable<Transport['onerror']>
  onclose?: NonNullable<Transport['onclose']>
  readonly #acquire: (signal: AbortSignal) => Promise<ProcessHandle>
  readonly #guard: SecretGuard
  readonly #lifetime = new AbortController()
  #process: ProcessHandle | undefined
  #reading: Promise<void> | undefined
  #starting: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #ended = false

  constructor(acquire: (signal: AbortSignal) => Promise<ProcessHandle>, secrets: readonly string[] = []) {
    this.#acquire = acquire
    this.#guard = new SecretGuard(secrets)
  }
  start(): Promise<void> {
    if (this.#starting || this.#closing) return Promise.reject(new Error('MCP transport already started or closed'))
    return this.#starting = this.#start()
  }
  async #start(): Promise<void> {
    const process = this.#process = await this.#acquire(this.#lifetime.signal)
    // A Computer can publish the handle before the OS acknowledges spawn.
    // Keep custody of it during startup so a failed connection can close it.
    await process.ready
    const signal = this.#lifetime.signal, buffer = new ReadBuffer({maxBufferSize: 1048576})
    signal.throwIfAborted()
    this.#reading = (async () => {
      const guard = this.#guard.stream()
      let cursor = process.cursor
      try {
        for (;;) {
          const page = await process.observe(cursor, 60000, signal)
          const closed = process.finished && page.state !== 'running' && !page.more
          buffer.append(Buffer.from(guard.write(page.stdout) + (closed ? guard.end() : '')))
          for (let message = buffer.readMessage(); message; message = buffer.readMessage()) this.onmessage?.(message)
          cursor = page.cursor
          await process.discard(cursor)
          if (closed) break
        }
      } catch (error) {
        if (!signal.aborted) this.onerror?.(new Error('MCP process transport failed', {cause: error}))
      } finally {this.#ended = true; this.onclose?.()}
    })()
  }
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#process || this.#closing || this.#ended) throw new Error('MCP transport is not open')
    await this.#process.write(serializeMessage(message), false, this.#lifetime.signal)
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      // Acquisition cannot finish until its owner is cancelled. Once acquired,
      // keep reads alive for the ordinary EOF/exit grace below.
      if (!this.#process) this.#lifetime.abort()
      await this.#starting?.catch(() => {})
      const process = this.#process
      try {
        if (process && !this.#ended && !process.finished) {
          // MCP closes stdin first and waits for the server to exit; the
          // process's own grace and kill follow when it does not.
          await process.write('', true, AbortSignal.timeout(terminationGrace)).catch(() => {})
          let timer: ReturnType<typeof setTimeout> | undefined
          try {await Promise.race([process.done.catch(() => {}), new Promise<void>(resolve => {timer = setTimeout(resolve, terminationGrace)})])}
          finally {if (timer) clearTimeout(timer)}
        }
        await process?.stop()
        await process?.release?.()
      } finally {
        this.#lifetime.abort(); await this.#reading
        if (!this.#ended) {this.#ended = true; this.onclose?.()}
      }
    })()
  }
}
