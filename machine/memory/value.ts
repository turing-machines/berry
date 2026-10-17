import { createHash } from 'node:crypto'
import {jsonCodec, type Json} from './json.ts'
import {utf8Length} from '../../utils/utf8.ts'
export type {Json} from './json.ts'

export const {encode, immutable, append, parse} = jsonCodec()

export function digest(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

export function address(value: unknown): string {
  return digest(encode(value))
}

// One transient preparation owns a snapshot and its exact canonical identity.
// Packing and bounded caches reuse those facts; encoded payloads are not retained.
export class EncodedValue {
  readonly #value: Json
  readonly #ref: string
  readonly #bytes: number
  constructor(value: unknown, expected?: string) {
    this.#value = immutable(value) as Json
    const text = encode(this.#value)
    if (expected !== undefined && text !== expected) throw new Error('Invalid canonical JSON value')
    this.#ref = digest(text)
    this.#bytes = utf8Length(text)
    Object.freeze(this)
  }
  static parse(text: string): EncodedValue {return new EncodedValue(parse(text), text)}
  get value(): Json {return this.#value}
  get ref(): string {return this.#ref}
  get bytes(): number {return this.#bytes}
}

export function byteDigest() {
  const hash = createHash('sha256')
  return {update(bytes: Uint8Array): void {hash.update(bytes)}, finish(): string {return `sha256:${hash.digest('hex')}`}}
}
