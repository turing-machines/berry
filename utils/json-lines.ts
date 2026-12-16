import {utf8Length} from './utf8.ts'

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

  *push(text: string): Iterable<unknown> {
    for (const line of this.lines(text)) yield JSON.parse(line)
  }

  *lines(text: string): Iterable<string> {
    this.#buffer += text
    let end: number
    while ((end = this.#buffer.indexOf('\n')) !== -1) {
      const line = this.#buffer.slice(0, end)
      this.#bound(line)
      this.#buffer = this.#buffer.slice(end + 1)
      yield line
    }
    this.#bound(this.#buffer)
  }

  end(): void { if (this.pending) throw new Error('Stream ended with an incomplete JSON line') }

  #bound(text: string): void {
    if (utf8Length(text) + 1 > this.#bytes) throw new Error(`JSON line exceeds ${this.#bytes} bytes`)
  }
}
