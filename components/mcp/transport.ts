import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js'
import {ReadBuffer, serializeMessage} from '@modelcontextprotocol/sdk/shared/stdio.js'
import type {JSONRPCMessage} from '@modelcontextprotocol/sdk/types.js'
import type {ProcessExecutor} from '../computer/contract.ts'
import type {ProcessHandle, Launch} from '../computer/contract.ts'
import type {Environment} from '../../adapters/secrets/environment.ts'

// Official SDK framing over the same owned process used by exec and services.
// Neither this transport nor a remote MCP server acquires a second spawn path.
export class ProcessTransport implements Transport {
  onmessage?: NonNullable<Transport['onmessage']>
  onerror?: NonNullable<Transport['onerror']>
  onclose?: NonNullable<Transport['onclose']>
  readonly #computer: ProcessExecutor
  readonly #launch: Launch
  readonly #environment: Environment
  readonly #admission: AbortSignal
  readonly #lifetime = new AbortController()
  #process: ProcessHandle | undefined
  #reading: Promise<void> | undefined
  #closing: Promise<void> | undefined
  #started = false

  constructor(computer: ProcessExecutor, launch: Launch, environment: Environment, signal: AbortSignal) {
    this.#computer = computer; this.#launch = launch; this.#environment = environment; this.#admission = signal
  }
  async start(): Promise<void> {
    if (this.#started) throw new Error('MCP transport already started')
    this.#started = true
    this.#process = await this.#computer.start(this.#launch, this.#environment, undefined, this.#admission)
    await this.#process.ready
    const process = this.#process, buffer = new ReadBuffer({maxBufferSize: 1048576})
    this.#reading = (async () => {
      let cursor = 0
      try {
        for (;;) {
          const page = await process.observe(cursor, 30000, this.#lifetime.signal)
          buffer.append(Buffer.from(page.stdout))
          for (let message = buffer.readMessage(); message; message = buffer.readMessage()) this.onmessage?.(message)
          cursor = page.cursor
          await process.discard(cursor)
          if (page.state === 'exited' && !page.more) break
        }
      } catch (error) {
        if (!this.#lifetime.signal.aborted) this.onerror?.(new Error('MCP process transport failed', {cause: error}))
      } finally {
        try {await process.stop(); await process.done.catch(() => {})}
        catch {this.onerror?.(new Error('MCP process cleanup could not be confirmed'))}
        finally {this.onclose?.()}
      }
    })()
  }
  async send(message: JSONRPCMessage): Promise<void> {
    if (!this.#process || this.#closing) throw new Error('MCP transport is not open')
    await this.#process.write(serializeMessage(message), false, this.#lifetime.signal)
  }
  close(): Promise<void> {
    return this.#closing ??= (async () => {
      this.#lifetime.abort()
      if (this.#process) {await this.#process.stop(); await this.#process.done.catch(() => {})}
      await this.#reading
    })()
  }
}
