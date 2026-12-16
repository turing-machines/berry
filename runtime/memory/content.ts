import {hash} from 'node:crypto'
import {captureEncoded, checkValueBytes, valueByteLimit, type Value} from './value.ts'

export class Content {
  static readonly #captured = new WeakSet<Content>()
  readonly ref: string
  readonly value: Value
  readonly bytes: number

  constructor(input: unknown, byteLimit: number) {
    const {value, bytes, text} = captureEncoded(input, byteLimit)
    this.value = value
    this.ref = 'sha256:' + hash('sha256', text)
    this.bytes = bytes
    // Identity and bytes are inseparable. A content reference grants no access.
    Object.freeze(this)
    Content.#captured.add(this)
  }

  // Only local capture certifies the identity and byte count together.
  static verify(item: Content, limit: number): Content {
    if (Content.#captured.has(item)) {
      checkValueBytes(item.bytes, valueByteLimit(limit))
      return item
    }
    const content = new Content(item.value, limit)
    if (content.ref !== item.ref || content.bytes !== item.bytes) throw new Error('Content identity mismatch')
    return content
  }
}
