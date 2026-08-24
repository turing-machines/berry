import { Address } from "./address.ts"
import { BlockCodec, BlockDraft } from "./block.ts"
import type { MemoryEntry } from "./memory.ts"
import { Memory, MemoryFault } from "./memory.ts"
import { MemoryClosure, MemoryGraph } from "./graph.ts"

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
  readonly closure: MemoryClosure

  constructor(closure: MemoryClosure) {
    this.closure = closure
  }

  static capture(memory: Memory, roots: readonly Address[]): Bundle {
    return new Bundle(new MemoryGraph(memory).closure(roots))
  }

  static decode(bytes: Uint8Array): Bundle {
    const reader = new Reader(bytes)
    const magic = reader.bytes(MAGIC.length)
    if (!Bundle.same(magic, MAGIC)) throw new Error("not a Berry bundle")
    const entries: MemoryEntry[] = []
    const count = reader.u32()
    for (let at = 0; at < count; at += 1) {
      const domainByte = reader.bytes(1)[0]
      if (domainByte !== 0 && domainByte !== 1) throw new Error("unknown bundle domain")
      const payload = reader.bytes(reader.u32())
      const domain = domainByte === 0 ? "leaf" as const : "record" as const
      entries.push({ domain, address: Address.derive(domain, payload), bytes: payload })
    }
    const roots: Address[] = []
    const rootCount = reader.u32()
    for (let at = 0; at < rootCount; at += 1) roots.push(Address.parse(back.decode(reader.bytes(ADDRESS_BYTES))))
    if (!reader.done) throw new Error("bundle has trailing bytes")
    const names = new Set(entries.map((entry) => entry.address.value))
    if (roots.some((root) => !names.has(root.value))) throw new Error("bundle root is absent")
    return new Bundle(new MemoryClosure(roots, entries))
  }

  encode(): Uint8Array {
    const writer = new Writer()
    writer.bytes(MAGIC)
    writer.u32(this.closure.entries.length)
    for (const entry of this.closure.entries) {
      writer.bytes(new Uint8Array([entry.domain === "leaf" ? 0 : 1]))
      writer.u32(entry.bytes.length)
      writer.bytes(entry.bytes)
    }
    writer.u32(this.closure.roots.length)
    for (const root of this.closure.roots) {
      const encoded = text.encode(root.value)
      if (encoded.length !== ADDRESS_BYTES) throw new Error("memory address has an unexpected width")
      writer.bytes(encoded)
    }
    return writer.finish()
  }

  install(memory: Memory): readonly Address[] {
    const codec = new BlockCodec()
    const standing = new Set<string>()
    for (const entry of this.closure.entries) {
      if (entry.domain === "record") {
        const block = codec.decode(entry.address, entry.bytes)
        for (const parent of block.parents) {
          if (!standing.has(parent.value) && !memory.has(parent)) throw new MemoryFault("parents_missing", `bundle record precedes parent ${parent}`)
        }
      }
      standing.add(entry.address.value)
    }
    for (const root of this.closure.roots) {
      if (!standing.has(root.value) && !memory.has(root)) throw new MemoryFault("parents_missing", `bundle root does not stand: ${root}`)
    }

    for (const entry of this.closure.entries) {
      if (entry.domain === "leaf") {
        const written = memory.writeBytes(entry.bytes)
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle leaf changed address: ${entry.address}`)
      } else {
        const block = codec.decode(entry.address, entry.bytes)
        const written = memory.append(new BlockDraft(block.body, block.provenance, block.parents))
        if (!written.equals(entry.address)) throw new MemoryFault("read_law", `bundle record changed address: ${entry.address}`)
      }
    }
    return this.closure.roots
  }

  private static same(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false
    for (let at = 0; at < left.length; at += 1) if (left[at] !== right[at]) return false
    return true
  }
}
