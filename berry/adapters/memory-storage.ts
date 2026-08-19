import type { Hash } from "../tape/hash.ts"
import { mintHash } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import { verifyServed } from "../tape/tape.ts"
import type { Bytes } from "../tape/bytes.ts"

/** The in-memory medium: the tape and the byte plane held in maps —
 * witnesses and ephemeral machines ride it. */

export class MemoryTape implements Tape {
  private readonly held = new Map<string, Uint8Array>()
  private readonly order: Hash[] = []

  append(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    if (!this.held.has(hash)) {
      // identical content collapses into one block — linking never copies
      this.held.set(hash, bytes.slice())
      this.order.push(hash)
    }
    return hash
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`tape: unknown address ${hash}`)
    return verifyServed(hash, bytes)
  }

  *scan(): Iterable<Hash> {
    yield* this.order
  }
}

export class MemoryBytes implements Bytes {
  private readonly held = new Map<string, Uint8Array>()

  write(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    if (!this.held.has(hash)) this.held.set(hash, bytes.slice())
    return hash
  }

  async pour(chunks: AsyncIterable<Uint8Array>): Promise<Hash> {
    const held: Uint8Array[] = []
    let size = 0
    for await (const chunk of chunks) {
      held.push(chunk)
      size += chunk.length
    }
    const whole = new Uint8Array(size)
    let at = 0
    for (const chunk of held) {
      whole.set(chunk, at)
      at += chunk.length
    }
    return this.write(whole)
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`bytes: unknown payload ${hash}`)
    return verifyServed(hash, bytes)
  }

  async *serve(hash: Hash, start = 0, end?: number): AsyncIterable<Uint8Array> {
    const whole = this.read(hash)
    const cut = whole.slice(start, end)
    if (cut.length > 0) yield cut
  }

  has(hash: Hash): boolean {
    return this.held.has(hash)
  }
}
