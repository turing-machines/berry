import {ndJsonStream, type Stream} from '@agentclientprotocol/sdk'
import type {ProcessHandle} from '../../machine/computer.ts'

// Protocol framing uses the official SDK. Computer remains the process owner;
// this connection holds only its exclusive protocol IO and bounded byte budget.
export class ACPTransport {
  readonly stream: Stream
  readonly #process: ProcessHandle
  readonly #lifetime = new AbortController()
  readonly #signal: AbortSignal
  #cursor = 0
  #bytes = 0
  #frames = 0
  #closing: Promise<void> | undefined
  constructor(process: ProcessHandle, signal: AbortSignal) {
    this.#process = process
    this.#signal = AbortSignal.any([signal, this.#lifetime.signal])
    const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true})
    const input = new ReadableStream<Uint8Array>({pull: async controller => {
      try {
        for (;;) {
          this.#signal.throwIfAborted()
          const page = await process.observe(this.#cursor, 1000, this.#signal)
          if (page.truncated || page.timedOut || page.cursor < this.#cursor)
            throw new Error('ACP process output is incomplete; no protocol recovery was attempted')
          this.#bytes += Buffer.byteLength(page.stdout) + Buffer.byteLength(page.stderr)
          // Framing pressure is bounded before the SDK allocates parsed requests
          // or starts handlers. JSON strings cannot contain literal newlines.
          for (const character of page.stdout) if (character === '\n') this.#frames++
          if (this.#bytes > 4 * 1048576 || this.#frames > 1024) throw new Error('ACP process output exceeds the turn allowance')
          this.#cursor = page.cursor
          await process.discard(this.#cursor)
          if (page.stdout) controller.enqueue(encoder.encode(page.stdout))
          if (page.state === 'exited' && !page.more) {controller.close(); return}
          if (page.stdout) return
        }
      } catch (error) {controller.error(error)}
    }, cancel: () => {this.#lifetime.abort()}}, {highWaterMark: 1})
    const output = new WritableStream<Uint8Array>({write: async bytes => {
      this.#signal.throwIfAborted()
      if (bytes.byteLength > 262145) throw new Error('ACP output frame exceeds 256 KiB')
      await process.write(decoder.decode(bytes), false, AbortSignal.any([this.#signal, AbortSignal.timeout(2000)]))
    }}, {highWaterMark: 1})
    this.stream = ndJsonStream(output, input, {maxMessageBytes: 262144})
  }
  close(): Promise<void> {
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      await this.#process.stop()
      await this.#process.done
      if (this.#process.cleanupFailure) throw new Error('ACP process cleanup is unconfirmed')
    })()
  }
}
