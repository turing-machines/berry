import {address, immutable, type Json} from './value.ts'
import {reference, references, type Reference} from './reference.ts'

export type ContentReader = Readonly<{get(ref: string): Promise<Json>}>
export type ContentWriter = ContentReader & Readonly<{put(value: Json): Reference}>

// A computation reads only its retained operands and their explicit closure.
// Proposed values remain private until the owner commits the complete transition.
export class Retained {
  readonly #read: ContentReader['get']
  readonly #has: (ref: string) => boolean
  readonly #allowed: Set<string>
  readonly #values = new Map<string, Json>()
  readonly #reads = new Map<string, Promise<Json>>()
  readonly memory: ContentWriter
  readonly reader: ContentReader

  constructor(read: ContentReader['get'], has: (ref: string) => boolean, roots: readonly string[]) {
    this.#read = read
    this.#has = has
    this.#allowed = new Set(roots)
    this.memory = Object.freeze({get: ref => this.#get(ref), put: value => this.#put(value)})
    this.reader = Object.freeze({get: this.memory.get})
  }

  get values(): readonly Json[] { return [...this.#values.values()] }

  #put(value: Json): Reference {
    const held = immutable(value), ref = address(held)
    if (!this.#has(ref)) this.#values.set(ref, held)
    this.#allowed.add(ref)
    return reference(ref)
  }

  async #get(ref: string): Promise<Json> {
    if (!this.#allowed.has(ref)) throw new Error('Content is outside the captured computation')
    let reading = this.#reads.get(ref)
    if (!reading) {
      reading = (async () => {
        const value = this.#values.has(ref) ? this.#values.get(ref)! : await this.#read(ref)
        for (const child of references(value)) this.#allowed.add(child)
        return value
      })().finally(() => { this.#reads.delete(ref) })
      this.#reads.set(ref, reading)
    }
    return reading
  }
}
