import { Address } from "./address.ts"
import { Blob } from "./blob.ts"
import { BlockCodec, BlockDraft } from "./block.ts"
import { sameBytes } from "./codec.ts"
import type { Entry } from "./memory.ts"
import { Memory, MemoryFault } from "./memory.ts"
import { Closure, Graph } from "./graph.ts"

const MAGIC = new Uint8Array([0x42, 0x45, 0x52, 0x52, 0x59, 0x42, 0x4e, 0x44, 0x01])
const ADDRESS_BYTES = 71
const text = new TextEncoder()
const back = new TextDecoder("utf-8", { fatal: true })

class Writer {
  readonly #parts: Uint8Array[] = []
  #size = 0

  bytes(bytes: Uint8Array): void {
    this.#parts.push(bytes)
    this.#size += bytes.length
  }

  u32(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) throw new Error("bundle field exceeds u32")
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, value)
    this.bytes(bytes)
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.#size)
    let at = 0
    for (const part of this.#parts) {
      out.set(part, at)
      at += part.length
    }
    return out
  }
}

class Reader {
  readonly #bytes: Uint8Array
  #at = 0

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes
  }

  bytes(size: number): Uint8Array {
    if (!Number.isSafeInteger(size) || size < 0 || this.#at + size > this.#bytes.length) throw new Error("truncated bundle")
    const value = this.#bytes.slice(this.#at, this.#at + size)
    this.#at += size
    return value
  }

  u32(): number {
    return new DataView(this.bytes(4).buffer).getUint32(0)
  }

  get done(): boolean {
    return this.#at === this.#bytes.length
  }
}

/** The one byte form of a graph closure. */
export class Bundle {
  readonly closure: Closure

  constructor(closure: Closure) {
    if (closure.roots.length === 0) throw new Error("bundle requires a non-empty rooted closure")
    const byAddress = new Map(closure.entries.map((entry) => [entry.address.value, entry] as const))
    const seen = new Set<string>()
    const canonical: Address[] = []
    const visit = (address: Address): void => {
      if (seen.has(address.value)) return
      seen.add(address.value)
      const entry = byAddress.get(address.value)
      if (entry === undefined) throw new Error(`bundle closure misses ${address}`)
      if (!(entry instanceof Blob)) for (const parent of entry.parents) visit(parent)
      canonical.push(address)
    }
    for (const root of closure.roots) visit(root)
    if (!Address.same(canonical, closure.addresses)) {
      throw new Error("bundle closure is not in canonical parent-before-child order")
    }
    this.closure = closure
  }

  static export(memory: Memory, roots: readonly Address[]): Bundle {
    return new Bundle(new Graph(memory).closure(roots))
  }

  static decode(bytes: Uint8Array): Bundle {
    const reader = new Reader(bytes)
    const blocks = new BlockCodec()
    const magic = reader.bytes(MAGIC.length)
    if (!sameBytes(magic, MAGIC)) throw new Error("not a Berry bundle")
    const entries: Entry[] = []
    const count = reader.u32()
    for (let at = 0; at < count; at += 1) {
      const domainByte = reader.bytes(1)[0]
      if (domainByte !== 0 && domainByte !== 1) throw new Error("unknown bundle domain")
      const payload = reader.bytes(reader.u32())
      const domain = domainByte === 0 ? "blob" as const : "block" as const
      const address = Address.derive(domain, payload)
      entries.push(domain === "blob" ? new Blob(payload) : blocks.decode(address, payload))
    }
    const roots: Address[] = []
    const rootCount = reader.u32()
    for (let at = 0; at < rootCount; at += 1) roots.push(Address.parse(back.decode(reader.bytes(ADDRESS_BYTES))))
    if (!reader.done) throw new Error("bundle has trailing bytes")
    return new Bundle(new Closure(roots, entries))
  }

  encode(): Uint8Array {
    const writer = new Writer()
    const blocks = new BlockCodec()
    writer.bytes(MAGIC)
    writer.u32(this.closure.entries.length)
    for (const entry of this.closure.entries) {
      const bytes = entry instanceof Blob
        ? entry.bytes()
        : blocks.encode(new BlockDraft(entry.body, entry.provenance, entry.parents))
      writer.bytes(new Uint8Array([entry instanceof Blob ? 0 : 1]))
      writer.u32(bytes.length)
      writer.bytes(bytes)
    }
    writer.u32(this.closure.roots.length)
    for (const root of this.closure.roots) {
      const encoded = text.encode(root.value)
      if (encoded.length !== ADDRESS_BYTES) throw new Error("memory address has an unexpected width")
      writer.bytes(encoded)
    }
    return writer.finish()
  }

  import(memory: Memory): readonly Address[] {
    for (const entry of this.closure.entries) {
      if (entry instanceof Blob) {
        const written = memory.appendBlob(entry.bytes())
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle Blob changed address: ${entry.address}`)
      } else {
        const written = memory.append(new BlockDraft(entry.body, entry.provenance, entry.parents))
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle Block changed address: ${entry.address}`)
      }
    }
    return this.closure.roots
  }
}
