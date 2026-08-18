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

  *scan(after?: Hash): Iterable<Hash> {
    let from = 0
    if (after !== undefined) {
      const at = this.order.indexOf(after)
      if (at < 0) throw new Error(`tape: unknown scan point ${after}`)
      from = at + 1
    }
    for (let i = from; i < this.order.length; i++) yield this.order[i] as Hash
  }
}

export class MemoryBytes implements Bytes {
  private readonly held = new Map<string, Uint8Array>()

  write(bytes: Uint8Array): Hash {
    const hash = mintHash(bytes)
    if (!this.held.has(hash)) this.held.set(hash, bytes.slice())
    return hash
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`bytes: unknown payload ${hash}`)
    return verifyServed(hash, bytes)
  }

  has(hash: Hash): boolean {
    return this.held.has(hash)
  }
}
