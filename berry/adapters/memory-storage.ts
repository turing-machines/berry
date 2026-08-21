import type { Hash } from "../tape/hash.ts"
import { addressOf } from "../tape/hash.ts"
import type { Tape } from "../tape/tape.ts"
import { verifyRead } from "../tape/tape.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { concatBytes } from "../tape/blob-store.ts"

/** The in-memory medium: the tape and the blob store held in maps —
 * tests and ephemeral machines ride it. */

export class MemoryTape implements Tape {
  private readonly held = new Map<string, Uint8Array>()
  private readonly order: Hash[] = []

  append(bytes: Uint8Array): Hash {
    const hash = addressOf(bytes)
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
    return verifyRead(hash, bytes)
  }

  scan(): readonly Hash[] {
    return this.order
  }
}

export class MemoryBlobStore implements BlobStore {
  private readonly held = new Map<string, Uint8Array>()

  write(bytes: Uint8Array): Hash {
    const hash = addressOf(bytes)
    if (!this.held.has(hash)) this.held.set(hash, bytes.slice())
    return hash
  }

  async writeStream(chunks: AsyncIterable<Uint8Array>): Promise<Hash> {
    const held: Uint8Array[] = []
    for await (const chunk of chunks) held.push(chunk)
    return this.write(concatBytes(held))
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`bytes: unknown payload ${hash}`)
    return verifyRead(hash, bytes)
  }

  async *readRange(hash: Hash, start = 0, end?: number): AsyncIterable<Uint8Array> {
    const whole = this.read(hash)
    const cut = whole.slice(start, end)
    if (cut.length > 0) yield cut
  }

  has(hash: Hash): boolean {
    return this.held.has(hash)
  }
}
