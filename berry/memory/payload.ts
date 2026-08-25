import { Address } from "./address.ts"
import { BlockDraft } from "./block.ts"
import type { Body, Provenance } from "./block.ts"
import { Memory, MemoryFault } from "./memory.ts"

const CHUNK_BYTES = 256 * 1024

/** A chunked byte value whose Blobs live in the same Merkle memory. */
export class Payload {
  readonly #memory: Memory
  readonly descriptor: Address

  private constructor(memory: Memory, descriptor: Address) {
    this.#memory = memory
    this.descriptor = descriptor
  }

  static async write(memory: Memory, pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance): Promise<Payload> {
    const chunks: Array<{ leaf: Address; size: number }> = []
    let pending = new Uint8Array(CHUNK_BYTES)
    let held = 0
    let size = 0
    const flush = (): void => {
      if (held === 0) return
      const bytes = pending.slice(0, held)
      chunks.push({ leaf: memory.appendBlob(bytes), size: bytes.length })
      pending = new Uint8Array(CHUNK_BYTES)
      held = 0
    }
    for await (const piece of pieces) {
      let at = 0
      while (at < piece.length) {
        const length = Math.min(CHUNK_BYTES - held, piece.length - at)
        pending.set(piece.subarray(at, at + length), held)
        held += length
        at += length
        size += length
        if (held === CHUNK_BYTES) flush()
      }
    }
    flush()
    const descriptor = memory.append(BlockDraft.bytes(mediaType, size, chunks, provenance))
    return new Payload(memory, descriptor)
  }

  static fromBytes(memory: Memory, bytes: Uint8Array, mediaType: string, provenance: Provenance): Payload {
    const chunks: Array<{ leaf: Address; size: number }> = []
    for (let at = 0; at < bytes.length; at += CHUNK_BYTES) {
      const chunk = bytes.slice(at, at + CHUNK_BYTES)
      chunks.push({ leaf: memory.appendBlob(chunk), size: chunk.length })
    }
    const descriptor = memory.append(BlockDraft.bytes(mediaType, bytes.length, chunks, provenance))
    return new Payload(memory, descriptor)
  }

  static open(memory: Memory, descriptor: Address): Payload {
    const block = memory.get(descriptor)
    if (block?.body.kind !== "bytes") throw new MemoryFault("wrong_kind", `${descriptor} is not a payload descriptor`)
    return new Payload(memory, descriptor)
  }

  get mediaType(): string {
    return this.#body().mediaType
  }

  get size(): number {
    return this.#body().size
  }

  *chunks(): Iterable<Uint8Array> {
    for (const chunk of this.#body().chunks) {
      const bytes = this.#memory.getBlob(chunk.leaf).bytes()
      if (bytes.length !== chunk.size) throw new MemoryFault("read_law", `payload chunk has the wrong size at ${chunk.leaf}`)
      yield bytes
    }
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.size)
    let at = 0
    for (const chunk of this.chunks()) {
      out.set(chunk, at)
      at += chunk.length
    }
    return out
  }

  #body(): Extract<Body, { kind: "bytes" }> {
    const block = this.#memory.get(this.descriptor)
    if (block?.body.kind !== "bytes") throw new MemoryFault("wrong_kind", `${this.descriptor} is not a payload descriptor`)
    return block.body
  }
}
