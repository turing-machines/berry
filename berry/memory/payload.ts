import { Address } from "./address.ts"
import { BlockDraft } from "./block.ts"
import type { Body, Provenance } from "./block.ts"
import { Memory, MemoryFault } from "./memory.ts"

const CHUNK_BYTES = 256 * 1024

class PayloadWriter {
  readonly #memory: Memory
  readonly #chunks: Array<{ leaf: Address; size: number }> = []
  #pending = new Uint8Array(CHUNK_BYTES)
  #held = 0
  #size = 0

  constructor(memory: Memory) {
    this.#memory = memory
  }

  write(piece: Uint8Array): void {
    let at = 0
    while (at < piece.length) {
      const length = Math.min(CHUNK_BYTES - this.#held, piece.length - at)
      this.#pending.set(piece.subarray(at, at + length), this.#held)
      this.#held += length
      at += length
      this.#size += length
      if (this.#held === CHUNK_BYTES) this.#flush()
    }
  }

  close(mediaType: string, provenance: Provenance): Address {
    this.#flush()
    return this.#memory.append(BlockDraft.bytes(mediaType, this.#size, this.#chunks, provenance))
  }

  #flush(): void {
    if (this.#held === 0) return
    const bytes = this.#pending.slice(0, this.#held)
    this.#chunks.push({ leaf: this.#memory.appendBlob(bytes), size: bytes.length })
    this.#pending = new Uint8Array(CHUNK_BYTES)
    this.#held = 0
  }
}

/** A chunked byte value whose Blobs live in the same Merkle memory. */
const TEXT_SNIFF_BYTES = 64 * 1024

export class Payload {
  readonly #memory: Memory
  readonly descriptor: Address

  private constructor(memory: Memory, descriptor: Address) {
    this.#memory = memory
    this.descriptor = descriptor
  }

  static async write(memory: Memory, pieces: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, mediaType: string, provenance: Provenance): Promise<Payload> {
    const writer = new PayloadWriter(memory)
    for await (const piece of pieces) writer.write(piece)
    return new Payload(memory, writer.close(mediaType, provenance))
  }

  static fromPieces(memory: Memory, pieces: Iterable<Uint8Array>, mediaType: string, provenance: Provenance): Payload {
    const writer = new PayloadWriter(memory)
    for (const piece of pieces) writer.write(piece)
    return new Payload(memory, writer.close(mediaType, provenance))
  }

  static fromBytes(memory: Memory, bytes: Uint8Array, mediaType: string, provenance: Provenance): Payload {
    return Payload.fromPieces(memory, [bytes], mediaType, provenance)
  }

  static open(memory: Memory, descriptor: Address): Payload {
    const block = memory.get(descriptor)
    if (block?.body.kind !== "bytes") throw new MemoryFault("wrong_kind", `${descriptor} is not a payload descriptor`)
    return new Payload(memory, descriptor)
  }

  static textual(mediaType: string): boolean {
    const essence = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
    return essence.startsWith("text/")
      || essence === "application/json"
      || essence === "application/xml"
      || essence === "application/yaml"
      || essence.endsWith("+json")
      || essence.endsWith("+xml")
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

  /** A plain Uint8Array, never a Buffer: the witness law pins the prototype. */
  bytes(): Uint8Array {
    const out = new Uint8Array(this.size)
    let at = 0
    for (const chunk of this.chunks()) {
      out.set(chunk, at)
      at += chunk.length
    }
    return out
  }

  /** THE TEXT SNIFF, bounded: the head of the bytes — up to 64 KB, a
   * partial trailing sequence tolerated — decodes as strict UTF-8 with no
   * NUL. Consulted only where the label claims nothing (an extensionless
   * script labelled application/octet-stream was refused a page it could
   * have read). Empty bytes are empty text. */
  static textHead(chunks: Iterable<Uint8Array>): boolean {
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let seen = 0
    try {
      for (const chunk of chunks) {
        const head = seen + chunk.length > TEXT_SNIFF_BYTES ? chunk.subarray(0, TEXT_SNIFF_BYTES - seen) : chunk
        if (head.includes(0)) return false
        decoder.decode(head, { stream: true })
        seen += head.length
        if (seen >= TEXT_SNIFF_BYTES) break
      }
    } catch {
      return false
    }
    return true
  }

  /** A label that claims nothing about the bytes: the untyped default a
   * name-derived inference falls back to. Only there do the bytes decide. */
  static untyped(mediaType: string): boolean {
    const essence = mediaType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
    return essence === "" || essence === "application/octet-stream"
  }

  /** THE ONE READING of "is this text": a textual media type, or — where
   * the label claims nothing — bytes whose head is UTF-8 text. An explicit
   * claim (image/png over one stray byte) stands as declared. */
  static readsAsText(mediaType: string, chunks: () => Iterable<Uint8Array>): boolean {
    return Payload.textual(mediaType) || (Payload.untyped(mediaType) && Payload.textHead(chunks()))
  }

  isText(): boolean {
    return Payload.readsAsText(this.mediaType, () => this.chunks())
  }

  /** The value as text — total over every value `isText` admits; a stray
   * byte past the sniffed head reads as the replacement character rather
   * than refusing the whole. */
  text(): string {
    if (!this.isText()) throw new MemoryFault("wrong_kind", `${this.descriptor} is ${this.mediaType} of ${this.size} bytes, not text`)
    return new TextDecoder("utf-8", { fatal: false }).decode(this.bytes())
  }

  #body(): Extract<Body, { kind: "bytes" }> {
    const block = this.#memory.get(this.descriptor)
    if (block?.body.kind !== "bytes") throw new MemoryFault("wrong_kind", `${this.descriptor} is not a payload descriptor`)
    return block.body
  }
}
