import {EncodedValue, type Json} from './value.ts'

// A derived, evictable cache. Its byte bound counts canonical UTF-8 payloads;
// the entry bound separately limits overhead from many tiny values.
export class ValueCache {
  readonly #capacity: number
  readonly #values = new Map<string, { value: Json; bytes: number }>()
  #bytes = 0

  constructor(capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw new Error('Invalid value cache capacity')
    this.#capacity = capacity
  }
  get bytes(): number { return this.#bytes }
  get size(): number { return this.#values.size }
  get(ref: string): Json | undefined {
    const item = this.#values.get(ref)
    if (!item) return undefined
    this.#values.delete(ref)
    this.#values.set(ref, item)
    return item.value
  }
  put(prepared: EncodedValue): void {
    if (!(prepared instanceof EncodedValue)) throw new Error('Value cache requires an encoded immutable value')
    const {ref, value, bytes} = prepared
    if (this.#capacity === 0 || this.#values.has(ref)) return
    if (bytes > this.#capacity) return
    while (this.#bytes + bytes > this.#capacity || this.#values.size >= 1024) {
      const [key, previous] = this.#values.entries().next().value!
      this.#values.delete(key)
      this.#bytes -= previous.bytes
    }
    this.#values.set(ref, {value, bytes})
    this.#bytes += bytes
  }
  clear(): void { this.#values.clear(); this.#bytes = 0 }
}
