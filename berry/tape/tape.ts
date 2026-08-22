import type { Domain, Hash } from "./hash.ts"
import { addressOf } from "./hash.ts"
import type { Block, Draft } from "./block.ts"
import { decodeBlock, encodeDraft } from "./block.ts"
import type { BlobStore } from "./blob-store.ts"

/**
 * THE TAPE — the one memory, append-only, content-addressed. This file is
 * the single home of the medium's laws (M1–M4 of the foundation); the
 * media beneath it (memory, file — adapters/) hold bytes and know no law.
 *
 * M1  the address is the hash of the record's canonical bytes — the write
 *     RETURNS the address, it is never supplied (idOf before, addressOf
 *     after — the same function).
 * M2  the store only grows: there is no overwrite, no delete, no is-free.
 * M3  the insertion discipline: one record per append, and every parent it
 *     names must already STAND — a record or a leaf — or the append
 *     refuses. Acyclicity needs no cryptography after this; the closure of
 *     any name is total.
 * M4  access by name only: no enumeration, no "latest", no scan. The tip
 *     of a computation lives in a register outside the tape (the ref),
 *     never in a node and never in a walk over the medium.
 *
 * Identical content collapses into one record (linking never copies); a
 * repeated append is the identity. The same address with DIFFERENT bytes
 * is a collision witness — the one trap the medium can raise — and it
 * throws. The append never says whether the record was new: that answer
 * would lift the store above consensus number 1 (Herlihy).
 *
 * Leaves: large payloads are chunk trees whose leaves are raw byte blocks
 * under the same address law; the leaf store is a physical adapter of the
 * tape (tape.leaves), a leaf stands like a record (M3 checks both), and a
 * leaf can never be missing under a reachable descriptor — there is no
 * tombstone. Reclamation is a re-root above plus garbage collection of
 * what no ref reaches, never a hole.
 */

/** The port. Two kinds of bytes stand under one address law: records
 * (append/read) and leaves (the leaf store). `has` answers the M3 question
 * for both. */
export interface Tape {
  append(draft: Draft): Hash
  read(hash: Hash): Block | undefined
  has(hash: Hash): boolean
  readonly leaves: BlobStore
}

/** A byte medium: records by address, no order, no law — the adapters.
 * It serves raw bytes; the port verifies them (the read law has one gate). */
export interface Medium {
  /** Store a record's bytes under their address — the record domain (idempotent); returns the address. */
  append(bytes: Uint8Array): Hash
  /** The bytes behind an address, or nothing. */
  read(hash: Hash): Uint8Array | undefined
  has(hash: Hash): boolean
}

/** The tape's refusals, typed by the law they enforce: `parents_missing` —
 * M3, an edge at what is not written; `name_clash` — M1, two contents under
 * one address (the collision witness); `read_law` — bytes that no longer
 * hash to their name (the medium lied). A processor reads the code; a
 * message alone would be a string to match. */
export class TapeError extends Error {
  readonly code: "parents_missing" | "name_clash" | "read_law"
  constructor(code: "parents_missing" | "name_clash" | "read_law", message: string) {
    super(message)
    this.code = code
  }
}

/** The read law, written once: wrong bytes cannot be served — under the
 * domain the name was written in. The port applies it to every record it
 * reads or compares; the leaf store, which has no port above it, applies
 * it to every leaf it reads. */
export const verifyRead = (domain: Domain, hash: Hash, bytes: Uint8Array): Uint8Array => {
  if (addressOf(domain, bytes) !== hash) throw new TapeError("read_law", `tape: bytes no longer hash to ${hash}`)
  return bytes
}

/** The decode memo's bound: enough for any working window; misses re-decode. */
const DECODED = 4096

/** The tape over a medium and a leaf store — the laws, once. */
export const openTape = (medium: Medium, leaves: BlobStore): Tape => {
  const decoded = new Map<string, Block>()
  const has = (hash: Hash): boolean => medium.has(hash) || leaves.has(hash)
  return {
    leaves,
    has,
    /**
     * APPEND — the one write. Refuses a draft whose parent does not stand
     * (M3); collapses identical content (idempotent); throws on a collision
     * witness (same address, different bytes). Returns the address.
     */
    append(draft: Draft): Hash {
      for (const parent of draft.parents) {
        if (!has(parent)) throw new TapeError("parents_missing", `tape: an edge points only at what is written — ${parent} does not stand`)
      }
      const bytes = encodeDraft(draft)
      const hash = addressOf("record", bytes)
      const standing = medium.read(hash)
      if (standing !== undefined) {
        // corruption reads as the read law (wrong bytes are never served);
        // what survives it and still differs is a true collision witness
        if (!sameBytes(verifyRead("record", hash, standing), bytes)) throw new TapeError("name_clash", `tape: collision witness at ${hash} — two contents under one address`)
        return hash
      }
      return medium.append(bytes)
    },
    /**
     * READ — a name answers its record, or nothing. Nothing means: no
     * record stands under this name here (a leaf, or a name this tape never
     * held); absence is never cached — an address unknown now may commit
     * later. The bytes behind an address are immutable, so a cached decode
     * can never be wrong.
     */
    read(hash: Hash): Block | undefined {
      const hit = decoded.get(hash as string)
      if (hit !== undefined) {
        decoded.delete(hash as string) // recency rides the Map's insertion order
        decoded.set(hash as string, hit)
        return hit
      }
      const bytes = medium.read(hash)
      if (bytes === undefined) return undefined
      const block = decodeBlock(hash, verifyRead("record", hash, bytes))
      if (block !== undefined) {
        decoded.set(hash as string, block)
        if (decoded.size > DECODED) decoded.delete(decoded.keys().next().value as string)
      }
      return block
    },
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) return false
  return true
}
