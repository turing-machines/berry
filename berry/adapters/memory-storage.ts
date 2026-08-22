import type { Hash } from "../tape/hash.ts"
import { addressOf } from "../tape/hash.ts"
import type { Medium } from "../tape/tape.ts"
import { verifyRead } from "../tape/tape.ts"
import type { BlobStore } from "../tape/blob-store.ts"

/** The in-memory media: the record medium and the leaf store held in
 * maps — tests and ephemeral machines ride them. No order is kept: the
 * tape has no scan (M4). */

export class MemoryMedium implements Medium {
  private readonly held = new Map<string, Uint8Array>()

  append(bytes: Uint8Array): Hash {
    const hash = addressOf("record", bytes)
    // identical content collapses into one record — linking never copies
    if (!this.held.has(hash)) this.held.set(hash, bytes.slice())
    return hash
  }

  read(hash: Hash): Uint8Array | undefined {
    return this.held.get(hash) // raw: the port verifies
  }

  has(hash: Hash): boolean {
    return this.held.has(hash)
  }
}

export class MemoryBlobStore implements BlobStore {
  private readonly held = new Map<string, Uint8Array>()

  write(bytes: Uint8Array): Hash {
    const hash = addressOf("leaf", bytes)
    if (!this.held.has(hash)) this.held.set(hash, bytes.slice())
    return hash
  }

  read(hash: Hash): Uint8Array {
    const bytes = this.held.get(hash)
    if (bytes === undefined) throw new Error(`bytes: unknown leaf ${hash}`)
    return verifyRead("leaf", hash, bytes)
  }

  has(hash: Hash): boolean {
    return this.held.has(hash)
  }
}
