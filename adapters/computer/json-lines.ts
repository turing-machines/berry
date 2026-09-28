import type { Message } from '../../machine/ports/port.ts'

// Stream chunks are not messages. Preserve a bounded incomplete frame across
// reads; binary payloads use the same base64 content convention as other IO.
export class JsonLines {
  readonly #bytes: number
  #buffer = ''
  constructor(bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 2) throw new Error('Invalid message byte limit')
    this.#bytes = bytes
  }
  get pending(): boolean { return this.#buffer.length !== 0 }

  push(text: string): readonly Message[] {
    this.#buffer += text
    const messages: Message[] = []
    let end: number
    while ((end = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, end)
      this.#bound(line)
      messages.push(JSON.parse(line) as Message)
      this.#buffer = this.#buffer.slice(end + 1)
    }
    this.#bound(this.#buffer)
    return messages
  }

  end(): void { if (this.pending) throw new Error('Service ended with an incomplete request') }

  #bound(text: string): void {
    if (Buffer.byteLength(text) + 1 > this.#bytes) throw new Error(`Service request exceeds ${this.#bytes} bytes`)
  }
}
